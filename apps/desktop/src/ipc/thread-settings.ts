import type { BrowserWindow } from 'electron';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { signUiSettings } from '@zana-ai/zcc-server/http/ui-send-proof';

export const THREAD_SETTINGS_CHANNEL = IPC.threadSettings;

const THREAD_ID = /^[a-zA-Z0-9_-]{1,128}$/u;
const MODES = new Set(['accept-edits', 'auto', 'full']);
const MAX_BODY_BYTES = 64 * 1024;
/** The server holds the request until the provider acknowledges (interrupt, restart), so allow for that. */
const REQUEST_TIMEOUT_MS = 60_000;
/** How long a `confirmOnly` Full Access confirmation stays usable by the follow-up call. */
const CONFIRM_GRANT_MS = 30_000;

export interface FullAccessConfirmRequest {
  /** Advisory copy hint from the renderer; never used to authorize. */
  hasPendingApproval: boolean;
}

export interface ThreadSettingsIpcDeps {
  /**
   * Native main-process confirmation for widening to Full Access. Resolves true only on an explicit
   * confirm. Required for `full`; absent means Full Access is refused.
   */
  confirmFullAccess?(win: BrowserWindow | undefined, request: FullAccessConfirmRequest): Promise<boolean>;
  serverUrl(): string;
  secret(): string;
  fetchImpl?: typeof fetch;
  now?(): number;
}

export interface ThreadSettingsUiResult {
  status: number;
  body: unknown;
  /** The person declined the native Full Access prompt: nothing was signed or sent. */
  cancelled?: true;
  /** `confirmOnly`: the person confirmed Full Access; a one-time grant is held in main for the follow-up call. */
  confirmed?: true;
}

export const FULL_ACCESS_CONFIRM_COPY = {
  message: 'Switch to Full Access?',
  detail: 'The agent will run commands and edit files without asking.',
  pendingApprovalDetail: 'The approval waiting now will be cancelled.',
  confirm: 'Switch to Full Access',
  cancel: 'Cancel'
} as const;

/** Show the native Full Access prompt. Cancel is the default so a stray Enter never widens. */
export async function showFullAccessDialog(
  showMessageBox: (win: BrowserWindow, options: Electron.MessageBoxOptions) => Promise<{ response: number }>,
  win: BrowserWindow,
  request: FullAccessConfirmRequest
): Promise<boolean> {
  const copy = FULL_ACCESS_CONFIRM_COPY;
  const result = await showMessageBox(win, {
    type: 'warning',
    title: copy.message,
    message: copy.message,
    detail: request.hasPendingApproval ? `${copy.detail} ${copy.pendingApprovalDetail}` : copy.detail,
    buttons: [copy.cancel, copy.confirm],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  return result.response === 1 && !win.isDestroyed();
}

/**
 * Main authorizes and signs a permission change (zana#772, D6/D7). The proof is minted only after the
 * arguments validate, is bound to this thread and target mode, and never returned to the renderer.
 * Full Access additionally needs an explicit confirmation on a native main-process dialog (D7); a
 * renderer-reported confirmation is never trusted.
 */
export function createThreadSettingsUpdater(deps: ThreadSettingsIpcDeps) {
  const doFetch = deps.fetchImpl ?? fetch;
  const grants = new Map<string, number>();
  return async function updateThreadSettings(threadId: unknown, input: unknown, win?: BrowserWindow): Promise<ThreadSettingsUiResult> {
    if (typeof threadId !== 'string' || !THREAD_ID.test(threadId)) throw new Error('Invalid thread');
    if (!input || typeof input !== 'object') throw new Error('Invalid permission change');
    const { permissionMode, expectedRevision, hasPendingApproval } = input as Record<string, unknown>;
    if (typeof permissionMode !== 'string' || !MODES.has(permissionMode)) throw new Error('Invalid permission mode');
    if (expectedRevision !== undefined
      && (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
      throw new Error('Invalid revision');
    }
    const confirmOnly = (input as Record<string, unknown>).confirmOnly === true;
    if (confirmOnly && permissionMode !== 'full') throw new Error('Only Full Access needs confirmation');
    if (permissionMode === 'full') {
      // Widest mode: always confirm natively (a no-op 'full' -> 'full' is never requested by the UI).
      // A confirmation taken earlier by this window for this thread (restart flow) is used once, so
      // the person is asked a single time. The grant lives in main; the renderer cannot mint one.
      const key = `${win?.id ?? 0}:${threadId}`;
      const now = deps.now?.() ?? Date.now();
      const grantExpiry = grants.get(key) ?? 0;
      const granted = grantExpiry > now;
      grants.delete(key);
      if (!granted) {
        if (!deps.confirmFullAccess) throw new Error('Full Access needs confirmation');
        const confirmed = await deps.confirmFullAccess(win, { hasPendingApproval: hasPendingApproval === true });
        if (confirmed !== true) return { status: 0, body: null, cancelled: true };
      }
      if (confirmOnly) {
        // A repeat confirmOnly keeps the original expiry; only a fresh native confirmation starts a new window.
        grants.set(key, granted ? grantExpiry : now + CONFIRM_GRANT_MS);
        return { status: 0, body: null, confirmed: true };
      }
    }

    const proof = signUiSettings(deps.secret(), threadId, permissionMode, deps.now?.());
    const response = await doFetch(new URL(`api/v1/threads/${encodeURIComponent(threadId)}/settings`, deps.serverUrl()), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-zcc-ui-settings-proof': proof },
      body: JSON.stringify({ permissionMode, ...(expectedRevision !== undefined ? { expectedRevision } : {}) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const text = await readCapped(response);
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    // A confirmed Full Access that needs "Restart and apply" is followed by a confirmOnly call: carry
    // the confirmation across so the person sees one prompt, not two.
    if (permissionMode === 'full' && response.ok && restartRequired(body)) {
      grants.set(`${win?.id ?? 0}:${threadId}`, (deps.now?.() ?? Date.now()) + CONFIRM_GRANT_MS);
    }
    return { status: response.status, body };
  };
}

function restartRequired(body: unknown): boolean {
  const result = (body as { result?: { status?: unknown } } | null)?.result;
  return result?.status === 'restart-required';
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) throw new Error('Permission change response is too large');
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
    if (size > MAX_BODY_BYTES) await response.body.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function registerThreadSettingsIpc(
  register: (channel: string, handler: (win: BrowserWindow, threadId: unknown, input: unknown) => Promise<unknown>, onError: (error: unknown) => never) => void,
  deps: ThreadSettingsIpcDeps
) {
  const update = createThreadSettingsUpdater(deps);
  // The shared registrar verifies the sender frame belongs to a live app window.
  register(THREAD_SETTINGS_CHANNEL, async (win, threadId, input) => {
    if (win.isDestroyed()) throw new Error('Window closed');
    return update(threadId, input, win);
  }, error => { throw error; });
}
