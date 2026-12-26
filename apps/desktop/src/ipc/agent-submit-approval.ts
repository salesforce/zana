import type { BrowserWindow } from 'electron';
import type { PluginApprovalRequest } from '@zana-ai/zcc-server/http/plugin-approval-proof';
import type { RequestSubmitApproval, SubmitApprovalOutcome, SubmitApprovalRequest } from '../runtime/cli-agent-prompt-ops.js';
import type { ApprovalSheetOutcome, ApprovalSheetView } from '../window/approval-sheet.js';

/** The user has this long to answer before the call resolves `timeout`. */
export const SUBMIT_APPROVAL_TIMEOUT_MS = 120_000;
/** A sheet shown with less budget than this is pointless; the request answers `timeout` instead. */
export const SUBMIT_APPROVAL_MIN_SHEET_MS = 10_000;
/** Requests that may wait behind the open sheet; one more answers `busy`. */
export const SUBMIT_APPROVAL_MAX_QUEUED = 2;
/** Shown when main has no plugin record (plugin id absent, uninstalled or unreadable). */
export const UNKNOWN_PLUGIN_NAME = 'An unknown plugin';

export interface AgentSubmitApprovalDeps {
  /** Main's own view of installed plugins, never the server's or a renderer's. */
  listApps(): Promise<ReadonlyArray<{ id: string; name: string; enabled: boolean; status: string }>>;
  /** Labels for the sheet from main's own session and project records; null when the session is gone. */
  describe(sessionId: string, projectId: string): { agentTitle: string; projectName: string } | null;
  showSheet(parent: BrowserWindow, view: ApprovalSheetView, timeoutMs?: number): Promise<ApprovalSheetOutcome>;
  /** The focused window, else the main one; `null` while no window exists (headless). */
  pickParent(): BrowserWindow | null;
  now?(): number;
  timeoutMs?: number;
  maxQueued?: number;
  log?(message: string, error?: unknown): void;
}

/**
 * The fixed request that gives the sheet its sizing and chrome. Every string is main's own:
 * the plugin's title, summary or subject are never read, so a plugin cannot influence what
 * the person sees beyond the text itself (which is exactly what will be written).
 */
function sheetRequest(sha256: string): PluginApprovalRequest {
  return {
    title: 'Send this text to your agent?',
    tone: 'danger',
    confirmLabel: 'Send',
    binding: {
      action: 'cli-agent.submit',
      target: 'cli-agent',
      targetLabel: 'CLI Agent prompt',
      subject: `sha256:${sha256.slice(0, 12)}`
    }
  };
}

/**
 * Approval for `term.submit` (#861). Main draws the sheet from the raw text it is about to
 * write, so the answer is bound structurally: nothing is signed or returned to the plugin.
 * One sheet at a time (its timeout is capped by the request's end-to-end deadline, queue time included); later requests queue up to {@link SUBMIT_APPROVAL_MAX_QUEUED} and
 * past that answer `busy`. No window (headless) answers `unavailable`. The returned handler
 * holds no timers or listeners of its own (the sheet owns its timeout); `dispose` makes any
 * waiting request answer `unavailable` on shutdown.
 */
export function createAgentSubmitApproval(deps: AgentSubmitApprovalDeps): { request: RequestSubmitApproval; dispose(): void } {
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? SUBMIT_APPROVAL_TIMEOUT_MS;
  const maxQueued = deps.maxQueued ?? SUBMIT_APPROVAL_MAX_QUEUED;
  const log = deps.log ?? (() => undefined);
  let open = false;
  let disposed = false;
  const waiters: Array<() => void> = [];
  const minSheetMs = Math.min(SUBMIT_APPROVAL_MIN_SHEET_MS, timeoutMs);
  const expired = (req: SubmitApprovalRequest) => req.signal?.aborted === true || (req.deadlineAt !== undefined && now() >= req.deadlineAt);

  const present = async (req: SubmitApprovalRequest): Promise<SubmitApprovalOutcome> => {
    const parent = deps.pickParent();
    if (!parent || parent.isDestroyed()) return 'unavailable';
    const labels = deps.describe(req.sessionId, req.projectId);
    if (!labels) return 'denied';
    let pluginName = UNKNOWN_PLUGIN_NAME;
    if (req.pluginId) {
      const app = (await deps.listApps()).find((row) => row.id === req.pluginId);
      if (!app || !app.enabled || app.status === 'disabled') return 'denied';
      pluginName = app.name;
    }
    if (disposed) return 'unavailable';
    // The caller's deadline covers queue time too: the sheet only gets what is left of it.
    const sheetMs = req.deadlineAt === undefined ? timeoutMs : Math.min(timeoutMs, req.deadlineAt - now());
    if (expired(req) || sheetMs < minSheetMs) return 'timeout';
    const startedAt = now();
    const outcome = await deps.showSheet(parent, {
      pluginName,
      request: sheetRequest(req.sha256),
      exactText: { text: req.text, sha256: req.sha256, agentTitle: labels.agentTitle, projectName: labels.projectName }
    }, sheetMs);
    // An answer after the caller was told the request failed must never authorize a write.
    if (expired(req)) return 'timeout';
    if (outcome.kind === 'approved') return disposed ? 'unavailable' : 'approved';
    // The sheet reports a timeout as a plain cancel; the elapsed time tells them apart.
    return now() - startedAt >= sheetMs ? 'timeout' : 'denied';
  };

  const request: RequestSubmitApproval = async (req) => {
    if (disposed) return 'unavailable';
    if (expired(req)) return 'timeout';
    if (open) {
      if (waiters.length >= maxQueued) return 'busy';
      // The slot is handed over still marked open, so a new caller cannot slip in between.
      const abandoned = await new Promise<boolean>((resolve) => {
        const wake = () => { req.signal?.removeEventListener('abort', onAbort); resolve(false); };
        const onAbort = () => {
          const index = waiters.indexOf(wake);
          if (index >= 0) waiters.splice(index, 1);
          resolve(true);
        };
        waiters.push(wake);
        req.signal?.addEventListener('abort', onAbort, { once: true });
      });
      if (abandoned) return 'timeout';
      if (disposed) { open = false; return 'unavailable'; }
    }
    open = true;
    try {
      return await present(req);
    } catch (error) {
      log('agent submit approval failed', error);
      return 'unavailable';
    } finally {
      const next = waiters.shift();
      if (next) next();
      else open = false;
    }
  };

  return {
    request,
    dispose() {
      disposed = true;
      for (const wake of waiters.splice(0)) wake();
      open = false;
    }
  };
}
