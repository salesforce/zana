import { createHash } from 'node:crypto';
import type { Result } from '@zana-ai/zcc-domain/product';
import type { MainDispatchRefusal, PtyDispatchAdmissionInput } from './dispatch-admission.js';
import { codePointLength, type PromptAudit } from './cli-agent-prompt-audit.js';
import { createAdmittedTerminalInsert, createAdmittedTerminalSubmit } from './host-plugin-gates.js';

/**
 * Main-side handlers behind the `term.insert` / `term.submit` control ops (#861).
 * Everything the renderer, a plugin or the product server asserts is re-checked
 * here; the host-daemon `PtyManager` supplies the byte rules, readiness and the
 * per-session write queue. Injected dependencies keep the fail-closed branches
 * unit-testable without Electron.
 *
 * Trust: `pluginId` arrives over the shared product-server credential, so it is an
 * advisory audit/admission field and is never used to authorize anything here.
 */

export type PromptOpMode = 'insert' | 'submit';

export interface PromptTextFailureLike {
  ok: false;
  code: string;
  index?: number;
  codepoint?: number;
  reason?: string;
  max?: number;
  length?: number;
  retryAfterMs?: number;
  submitted?: false;
}

/** The slice of `PtyManager` these ops call. */
export interface PromptOpsPty {
  getSession(sessionId: string): { id: string; projectId: string } | null;
  preflightPromptText(sessionId: string, text: string, mode: PromptOpMode): PromptTextFailureLike | null;
  insert(sessionId: string, text: string): Promise<{ ok: true; draftWasPending: boolean } | PromptTextFailureLike>;
  submit(sessionId: string, text: string): Promise<{ ok: true; submitted: true } | PromptTextFailureLike>;
}

/** What main shows the user for one submit. The sheet (chunk 4) renders `text` itself; nothing here is plugin-styled. */
export interface SubmitApprovalRequest {
  pluginId?: string;
  sessionId: string;
  projectId: string;
  /** The exact text that will be written if approved. */
  text: string;
  /** sha256 hex of `text`, computed by main. */
  sha256: string;
  /** Epoch ms after which the caller has been told the request failed; the answer must not outlive it. */
  deadlineAt?: number;
  /** Aborts when the caller's request ended (deadline or closed connection). */
  signal?: AbortSignal;
}

/** End-to-end limits of one op call, owned by the control plane. */
export interface PromptOpContext {
  deadlineAt?: number;
  signal?: AbortSignal;
}

export type SubmitApprovalOutcome = 'approved' | 'denied' | 'timeout' | 'busy' | 'unavailable';
export type RequestSubmitApproval = (request: SubmitApprovalRequest) => Promise<SubmitApprovalOutcome>;

/** Default until the approval sheet is wired: no approval can be drawn, so submit is refused. */
export const unavailableSubmitApproval: RequestSubmitApproval = async () => 'unavailable';

export interface PromptOpInput {
  sessionId: string;
  projectId: string;
  pluginId?: string;
  text: string;
}

export interface PromptOpsDeps {
  pty: PromptOpsPty;
  /** A registered project's root, or null when the id is not registered. `remote` roots are not realpath-checked locally. */
  getProject(projectId: string): { path: string; remote?: boolean } | null | undefined;
  /** Resolve symlinks of a local project root; throws when the path no longer exists. */
  realpath(path: string): string;
  /** True when the session belongs to another host daemon (not main's PtyManager). */
  isForeignSession?(sessionId: string): boolean;
  admit(input: PtyDispatchAdmissionInput): Promise<MainDispatchRefusal | null>;
  /** Registered by the approval-sheet chunk; defaults to {@link unavailableSubmitApproval}. */
  requestSubmitApproval?: RequestSubmitApproval;
  /** Main-owned audit trail. Insert fails open (logged); submit fails closed (no audit record, no write). */
  audit?: PromptAudit;
  log?(message: string): void;
}

const MAX_ID_CHARS = 256;
const MAX_PLUGIN_ID_CHARS = 128;

const FAILURE_MESSAGES: Record<string, string> = {
  NOT_FOUND: 'No such CLI Agent session in this project',
  INVALID_TEXT: 'Text contains characters that cannot be written to a prompt',
  TEXT_TOO_LONG: 'Text is too long',
  DRAFT_PENDING: 'The prompt already holds text; clear it first',
  SESSION_BUSY: 'The session is busy with another write',
  RECONNECTING: 'The session is reconnecting',
  AGENT_BUSY: 'The agent is not ready for input',
  WRITE_FAILED: 'Writing to the terminal failed',
  PARTIAL: 'The text was written but the Return was not',
  HOST_UNSUPPORTED: 'This session is hosted by a daemon that does not support prompt text',
  ADMISSION_REFUSED: 'A plugin refused this input',
  APPROVAL_DENIED: 'The user declined',
  APPROVAL_TIMEOUT: 'The approval request timed out',
  APPROVAL_BUSY: 'Another approval request is open',
  APPROVAL_UNAVAILABLE: 'No approval can be shown right now',
  BAD_ARGS: 'sessionId, projectId and text are required'
};

type Details = Record<string, unknown>;
type Failure = Extract<Result<never>, { ok: false }>;

function fail(code: string, details?: Details): Failure {
  const clean = details && Object.keys(details).length ? { details } : {};
  return { ok: false, code, message: FAILURE_MESSAGES[code] ?? code, ...clean };
}

/** Map a host-op failure to a control failure. Never echoes text. */
export function promptFailureToResult(failure: PromptTextFailureLike): Failure {
  const { ok: _ok, code, ...rest } = failure;
  const details: Details = {};
  for (const [key, value] of Object.entries(rest)) if (value !== undefined) details[key] = value;
  return fail(code, details);
}

/** Shape-check a control-op payload. Text content is validated by the host op, not here. */
export function parsePromptOpInput(args: Record<string, unknown>): PromptOpInput | null {
  const { sessionId, projectId, pluginId, text } = args;
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > MAX_ID_CHARS) return null;
  if (typeof projectId !== 'string' || !projectId || projectId.length > MAX_ID_CHARS) return null;
  if (typeof text !== 'string') return null;
  if (pluginId !== undefined && (typeof pluginId !== 'string' || !pluginId || pluginId.length > MAX_PLUGIN_ID_CHARS)) return null;
  return { sessionId, projectId, ...(typeof pluginId === 'string' ? { pluginId } : {}), text };
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Who produced the text: a plugin via the product server, otherwise the operator's own shell. */
export function promptOpOrigin(callerClass: string | undefined): 'plugin' | 'user' {
  return callerClass === 'product-server' ? 'plugin' : 'user';
}

export function createTerminalPromptOps(deps: PromptOpsDeps) {
  const requestApproval = deps.requestSubmitApproval ?? unavailableSubmitApproval;
  const log = deps.log ?? (() => {});

  /** Steps 3-4 of the plan's check order: ownership, then registered project; both unknowns are NOT_FOUND. */
  function resolveSession(input: PromptOpInput): { session: { id: string; projectId: string } } | { failure: Failure } {
    const session = deps.pty.getSession(input.sessionId);
    if (!session) {
      return { failure: deps.isForeignSession?.(input.sessionId) ? fail('HOST_UNSUPPORTED') : fail('NOT_FOUND') };
    }
    if (session.projectId !== input.projectId) return { failure: fail('NOT_FOUND') };
    const project = deps.getProject(input.projectId);
    if (!project) return { failure: fail('NOT_FOUND') };
    if (!project.remote) {
      try {
        deps.realpath(project.path);
      } catch {
        return { failure: fail('NOT_FOUND') };
      }
    }
    return { session };
  }

  /** Admission failures (a refusal or a throw) both mean nothing was written. */
  function refusalResult(refusal: MainDispatchRefusal): Failure {
    return { ...fail('ADMISSION_REFUSED', { admission: refusal.code }), message: refusal.message };
  }

  function preflight(input: PromptOpInput, mode: PromptOpMode): { session: { id: string; projectId: string } } | { failure: Failure } {
    const resolved = resolveSession(input);
    if ('failure' in resolved) return resolved;
    const bad = deps.pty.preflightPromptText(input.sessionId, input.text, mode);
    return bad ? { failure: promptFailureToResult(bad) } : resolved;
  }

  /** Record one outcome. Never carries the text, only its length and sha256. Resolves false when not persisted. */
  async function record(input: PromptOpInput, mode: PromptOpMode, origin: 'plugin' | 'user', outcome: string): Promise<boolean> {
    if (!deps.audit) return true;
    try {
      return await deps.audit.append({
        ...(input.pluginId ? { pluginId: input.pluginId } : {}),
        sessionId: input.sessionId,
        projectId: input.projectId,
        mode,
        origin,
        textLength: codePointLength(input.text),
        textSha256: sha256Hex(input.text),
        outcome
      });
    } catch (error) {
      log(`prompt audit threw: ${error instanceof Error ? error.name : 'error'}`);
      return false;
    }
  }

  /** Insert fails open: the write already happened or was refused, so a lost record is only logged. */
  function auditInsert(input: PromptOpInput, origin: 'plugin' | 'user', outcome: string): void {
    void record(input, 'insert', origin, outcome).then((ok) => {
      if (!ok) log('prompt insert audit record was not persisted');
    });
  }

  const admittedInsert = createAdmittedTerminalInsert({ admit: deps.admit, insert: (id, text) => deps.pty.insert(id, text) });

  return {
    async insert(input: PromptOpInput, callerClass?: string): Promise<Result<{ inserted: true; draftWasPending: boolean }>> {
      const origin = promptOpOrigin(callerClass);
      const prepared = preflight(input, 'insert');
      if ('failure' in prepared) {
        auditInsert(input, origin, prepared.failure.code);
        return prepared.failure;
      }
      let outcome: Awaited<ReturnType<typeof admittedInsert>>;
      try {
        outcome = await admittedInsert({ ...input, origin });
      } catch (error) {
        log(`prompt insert admission threw; refusing: ${error instanceof Error ? error.name : 'error'}`);
        auditInsert(input, origin, 'ADMISSION_REFUSED');
        return fail('ADMISSION_REFUSED', { admission: 'DISPATCH_REJECTED' });
      }
      if ('refused' in outcome) {
        auditInsert(input, origin, 'ADMISSION_REFUSED');
        return refusalResult(outcome.refused);
      }
      if (!outcome.written.ok) {
        auditInsert(input, origin, outcome.written.code);
        return promptFailureToResult(outcome.written);
      }
      auditInsert(input, origin, 'OK');
      return { ok: true, value: { inserted: true, draftWasPending: outcome.written.draftWasPending } };
    },

    async submit(input: PromptOpInput, callerClass?: string, ctx: PromptOpContext = {}): Promise<Result<{ submitted: true }>> {
      const origin = promptOpOrigin(callerClass);
      /** A refusal never writes, so its record is best effort; the write path below is fail closed. */
      const refuse = async (result: Failure, outcome = result.code) => {
        await record(input, 'submit', origin, outcome);
        return result;
      };
      const prepared = preflight(input, 'submit');
      if ('failure' in prepared) return refuse(prepared.failure);
      let auditBlocked = false;
      const admittedSubmit = createAdmittedTerminalSubmit<SubmitApprovalOutcome, Awaited<ReturnType<PromptOpsPty['submit']>>>({
        admit: deps.admit,
        approve: async (request) => {
          try {
            return await requestApproval({
              ...(request.pluginId ? { pluginId: request.pluginId } : {}),
              sessionId: request.sessionId,
              projectId: request.projectId,
              text: request.text,
              sha256: sha256Hex(request.text),
              ...(ctx.deadlineAt !== undefined ? { deadlineAt: ctx.deadlineAt } : {}),
              ...(ctx.signal ? { signal: ctx.signal } : {})
            });
          } catch (error) {
            log(`submit approval threw: ${error instanceof Error ? error.name : 'error'}`);
            return 'unavailable';
          }
        },
        // The sheet is open while the queue is free: the live session may have been replaced meanwhile.
        submit: async (id, text) => {
          if (deps.pty.getSession(id) !== prepared.session) return { ok: false as const, code: 'NOT_FOUND' };
          // The caller was already told the request timed out: never write on its behalf.
          if (ctx.signal?.aborted) return { ok: false as const, code: 'APPROVAL_TIMEOUT' };
          // Fail closed: the intent must be on disk before a single byte reaches the PTY.
          if (!(await record(input, 'submit', origin, 'INTENT'))) {
            auditBlocked = true;
            log('prompt submit refused: audit record could not be written');
            return { ok: false as const, code: 'WRITE_FAILED', reason: 'audit_unavailable' };
          }
          // The audit await may have outlived the deadline.
          if (ctx.signal?.aborted) return { ok: false as const, code: 'APPROVAL_TIMEOUT' };
          return deps.pty.submit(id, text);
        }
      });
      let outcome: Awaited<ReturnType<typeof admittedSubmit>>;
      try {
        outcome = await admittedSubmit({ ...input, origin: promptOpOrigin(callerClass) });
      } catch (error) {
        log(`prompt submit admission threw; refusing: ${error instanceof Error ? error.name : 'error'}`);
        return refuse(fail('ADMISSION_REFUSED', { admission: 'DISPATCH_REJECTED' }));
      }
      if ('refused' in outcome) return refuse(refusalResult(outcome.refused), 'ADMISSION_REFUSED');
      if ('approval' in outcome) {
        const answer = outcome.approval;
        if (answer === 'denied') return refuse(fail('APPROVAL_DENIED'), 'DENIED');
        if (answer === 'timeout') return refuse(fail('APPROVAL_TIMEOUT'), 'TIMEOUT');
        if (answer === 'busy') return refuse(fail('APPROVAL_BUSY'), 'BUSY');
        return refuse(fail('APPROVAL_UNAVAILABLE'), 'UNAVAILABLE');
      }
      const failure = outcome.written.ok ? null : promptFailureToResult(outcome.written);
      // The INTENT record already exists once the host op ran; this closes it with the result.
      if (!auditBlocked) await record(input, 'submit', origin, failure ? failure.code : 'OK');
      return failure ?? { ok: true, value: { submitted: true } };
    }
  };
}

/**
 * The resolved agent state main hands the host-daemon `PtyManager`. Mirrors the
 * readiness input of `squad-proposals/pty-report-queue.ts` (`atRest`): the raw
 * tracked state, and nothing for a session main does not own. `waiting` counts as
 * rest only where the manager's harness allows it (it re-derives that from the
 * adapter, matching `sessionRestsInWaiting`), so this passes the raw state through.
 */
export function createAgentStateProbe(deps: {
  getSession(sessionId: string): unknown;
  getState(sessionId: string): string | undefined;
}): (sessionId: string) => string | undefined {
  return (sessionId) => {
    if (!deps.getSession(sessionId)) return undefined;
    const state = deps.getState(sessionId);
    return state === undefined || state === 'unknown' ? undefined : state;
  };
}

/**
 * Stamp the sticky `inputDirty` guard onto a session for control-plane reads, so a
 * plugin's `CliAgentRecord` carries it next to `draftPending`/`lastKeyInputAt`. An
 * exited or unknown session has no input state and is returned untouched. Returns a
 * copy: the live session object is never mutated (`PtyManager` owns it).
 */
export function withInputState<S extends { id: string }>(
  session: S,
  getInputState: (sessionId: string) => { inputDirty: boolean } | null
): S & { inputDirty?: boolean } {
  const state = getInputState(session.id);
  return state ? { ...session, inputDirty: state.inputDirty } : session;
}

let submitApprovalHandler: RequestSubmitApproval = unavailableSubmitApproval;

/**
 * Register the approval-sheet implementation for `term.submit`. Called once at app
 * init by the sheet module; until then every submit answers APPROVAL_UNAVAILABLE.
 * Passing nothing restores the fail-closed default.
 */
export function setSubmitApprovalHandler(handler?: RequestSubmitApproval): void {
  submitApprovalHandler = handler ?? unavailableSubmitApproval;
}

/** Late-bound, so registering the handler after the ops were created still takes effect. */
export const requestRegisteredSubmitApproval: RequestSubmitApproval = (request) => submitApprovalHandler(request);
