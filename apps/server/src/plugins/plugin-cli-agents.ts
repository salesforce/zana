import type { CliAgentWriteErrorCode, PluginSdkCliAgents } from '@zana-ai/zcc-plugin-sdk/server';
import type { PluginCliAgentGrant } from '@zana-ai/zcc-domain';
import type { ProductHttpContext } from '../http/product-context.js';
import { asControlResult } from '../http/cli-agent-ops.js';
import { cliAgentWriteLimiter, type CliAgentWriteLimiter } from './plugin-cli-agent-limits.js';
import { CLI_AGENT_LIST_MAX, getPluginCliAgent, listPluginCliAgents } from '../services/cli-agents/cli-agent-records.js';

export interface PluginCliAgentsDeps {
  pluginId: string;
  /** Throws when the plugin generation is stale. */
  assertLive(): void;
  isStale(): boolean;
  context(): ProductHttpContext;
  /** Register a disposer for plugin unload; returns a function that unregisters it. */
  addDisposeHook(hook: () => void): () => void;
  /**
   * #861 permission gate: throws unless the plugin's manifest declared `zcc.cliAgents` with this token.
   * UNSET MEANS DENY, whatever the sandbox state or platform, and bundled plugins get no exemption.
   */
  authorizeCliAgents?: (token: PluginCliAgentGrant) => void;
  /** #861 kill switch (`AppConfig.pluginCliAgentWrites: 'off'` / env). UNSET MEANS DISABLED (fail closed); the host wires it from `pluginCliAgentWritesEnabled`. */
  writesEnabled?: () => boolean;
  /** Rate-limit state; defaults to the process-wide limiter so it survives a plugin restart. Injectable for fake-clock tests. */
  limiter?: CliAgentWriteLimiter;
}

const WRITE_METHOD = { insert: 'insertText', submit: 'submitText' } as const;
/** Codes the host/main may return. Anything else surfaces as UNAVAILABLE. */
const HOST_CODES = new Set<CliAgentWriteErrorCode>([
  'NOT_FOUND', 'INVALID_TEXT', 'TEXT_TOO_LONG', 'DRAFT_PENDING', 'SESSION_BUSY', 'RECONNECTING', 'AGENT_BUSY',
  'WRITE_FAILED', 'PARTIAL', 'HOST_UNSUPPORTED', 'ADMISSION_REFUSED', 'APPROVAL_DENIED', 'APPROVAL_TIMEOUT',
  'APPROVAL_BUSY', 'APPROVAL_UNAVAILABLE', 'BAD_ARGS', 'UNAVAILABLE', 'RATE_LIMITED', 'PERMISSION_DENIED'
]);
/** Explicit refusals main returned before anything touched the prompt or opened a sheet: the rate-limit slot is refunded. A thrown call or an unrecognized code is never refunded (main may already have acted). */
const REFUNDED_CODES = new Set<CliAgentWriteErrorCode>([
  'NOT_FOUND', 'INVALID_TEXT', 'TEXT_TOO_LONG', 'DRAFT_PENDING', 'SESSION_BUSY', 'RECONNECTING', 'AGENT_BUSY',
  'HOST_UNSUPPORTED', 'APPROVAL_BUSY', 'APPROVAL_UNAVAILABLE', 'BAD_ARGS'
]);
const DETAIL_NUMBER_KEYS = ['index', 'codepoint', 'retryAfterMs', 'max', 'length'] as const;
const DETAIL_STRING_KEYS = ['reason'] as const;
const MESSAGE_MAX = 240;

type WriteMode = 'insert' | 'submit';

/** Typed SDK error: `code` plus whitelisted numeric/string details; never carries prompt text. */
export function cliAgentWriteError(code: CliAgentWriteErrorCode, message: string, details: Record<string, unknown> = {}): Error {
  const error = new Error(message.length > MESSAGE_MAX ? `${message.slice(0, MESSAGE_MAX)}...` : message) as Error & Record<string, unknown>;
  error.name = 'CliAgentWriteError';
  error.code = code;
  for (const key of DETAIL_NUMBER_KEYS) if (typeof details[key] === 'number' && Number.isFinite(details[key])) error[key] = details[key];
  for (const key of DETAIL_STRING_KEYS) if (typeof details[key] === 'string') error[key] = (details[key] as string).slice(0, 64);
  return error;
}

/** Builds the `authorizeCliAgents` closure from the manifest's declared tokens. */
export function cliAgentsGrantGate(grants: ReadonlySet<PluginCliAgentGrant>): (token: PluginCliAgentGrant) => void {
  return (token) => {
    if (!grants.has(token)) {
      throw cliAgentWriteError('PERMISSION_DENIED', `cliAgents.${WRITE_METHOD[token]} denied: manifest does not declare zcc.cliAgents "${token}"`);
    }
  };
}

/** Kill switch: `ZCC_PLUGIN_CLI_AGENT_WRITES=off` (env wins) or `AppConfig.pluginCliAgentWrites: 'off'` disables the write methods. */
export function pluginCliAgentWritesEnabled(config: { pluginCliAgentWrites?: 'off' | 'enabled' } | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ZCC_PLUGIN_CLI_AGENT_WRITES?.trim().toLowerCase() === 'off') return false;
  return config?.pluginCliAgentWrites !== 'off';
}

/**
 * `sdk.cliAgents`: reads (`list`/`get`/`subscribe`) stay ungated and global-read (like `sdk.threads`/`sdk.hosts`),
 * through the same record builder as `GET /api/v1/cli-agents`. `insertText`/`submitText` need the `zcc.cliAgents`
 * manifest grant, pass the kill switch, and are rate limited.
 */
export function createPluginCliAgents(deps: PluginCliAgentsDeps): PluginSdkCliAgents {
  const limiter = deps.limiter ?? cliAgentWriteLimiter;

  /** Check order step 1: manifest grant (deny when the gate is unset), then the kill switch. */
  function checkPermission(mode: WriteMode): void {
    const method = WRITE_METHOD[mode];
    if (!deps.authorizeCliAgents) {
      throw cliAgentWriteError('PERMISSION_DENIED', `cliAgents.${method} denied: manifest does not declare zcc.cliAgents "${mode}"`);
    }
    try {
      deps.authorizeCliAgents(mode);
    } catch (error) {
      throw cliAgentWriteError('PERMISSION_DENIED', error instanceof Error ? error.message : `cliAgents.${method} denied`);
    }
    if (!deps.writesEnabled?.()) {
      throw cliAgentWriteError('PERMISSION_DENIED', `cliAgents.${method} denied: disabled by the pluginCliAgentWrites setting`);
    }
  }

  /** Steps 1, 2, 7, then the control op; maps its Result to a value or a typed error. */
  async function write(mode: WriteMode, id: unknown, text: unknown, args: unknown): Promise<Record<string, unknown>> {
    const method = WRITE_METHOD[mode];
    deps.assertLive();
    checkPermission(mode);
    const projectId = (args as { projectId?: unknown } | undefined)?.projectId;
    if (typeof id !== 'string' || !id) throw cliAgentWriteError('BAD_ARGS', `cliAgents.${method} requires a session id`);
    if (typeof text !== 'string') throw cliAgentWriteError('BAD_ARGS', `cliAgents.${method} requires text to be a string`);
    if (typeof projectId !== 'string' || !projectId) throw cliAgentWriteError('BAD_ARGS', `cliAgents.${method} requires { projectId }`);
    const ctx = deps.context();
    const op = mode === 'insert' ? ctx.cliAgentOps?.insertText : ctx.cliAgentOps?.submitText;
    if (!op) throw cliAgentWriteError('UNAVAILABLE', `cliAgents.${method} is not available: the desktop is not connected`);

    // Steps 3-6 run in main; the slot is taken first (one cheap in-process check) and refunded when main refuses before any write.
    const slot = mode === 'insert' ? limiter.acquireInsert(deps.pluginId, id) : limiter.acquireSubmit(deps.pluginId);
    if (!slot.ok) {
      throw cliAgentWriteError(slot.code, slot.code === 'RATE_LIMITED' ? `cliAgents.${method} rate limited` : `cliAgents.${method}: another approval is already open for this plugin`, { retryAfterMs: slot.retryAfterMs });
    }
    let refund = false;
    try {
      let result: ReturnType<typeof asControlResult<Record<string, unknown>>>;
      try {
        result = asControlResult<Record<string, unknown>>(await op.call(ctx.cliAgentOps, { sessionId: id, projectId, pluginId: deps.pluginId, text }));
      } catch (error) {
        // Transport failure may follow a sheet opening or a PTY write: keep the charge, and never echo error.message (it could carry prompt text).
        throw cliAgentWriteError('UNAVAILABLE', `cliAgents.${method} failed: host call failed`);
      }
      if (result.ok) return (result.value ?? {}) as Record<string, unknown>;
      if (!HOST_CODES.has(result.code as CliAgentWriteErrorCode)) {
        throw cliAgentWriteError('UNAVAILABLE', `cliAgents.${method} failed: unexpected host response`);
      }
      const code = result.code as CliAgentWriteErrorCode;
      refund = REFUNDED_CODES.has(code);
      // NOT_FOUND can also mean a wrong projectId for a live session, so it never wipes limiter state; the refund and the 60 s window expiry cover it.
      throw cliAgentWriteError(code, result.message || `cliAgents.${method} failed`, (result as { details?: Record<string, unknown> }).details);
    } finally {
      if (refund) slot.release(); else slot.settle();
    }
  }

  return {
    async insertText(id, text, args) {
      const value = await write('insert', id, text, args);
      return { inserted: true, draftWasPending: value.draftWasPending === true };
    },
    async submitText(id, text, args) {
      await write('submit', id, text, args);
      return { submitted: true };
    },
    canSubmit() {
      if (deps.isStale()) return false;
      try { checkPermission('submit'); } catch { return false; }
      try { return typeof deps.context().cliAgentOps?.submitText === 'function'; } catch { return false; }
    },
    async list(args) {
      deps.assertLive();
      args?.signal?.throwIfAborted();
      const records = await listPluginCliAgents(deps.context(), { projectId: args?.projectId, limit: args?.limit });
      deps.assertLive();
      args?.signal?.throwIfAborted();
      return records;
    },
    async get(id, args) {
      deps.assertLive();
      args?.signal?.throwIfAborted();
      const record = await getPluginCliAgent(deps.context(), id);
      deps.assertLive();
      args?.signal?.throwIfAborted();
      return record;
    },
    subscribe(args) {
      deps.assertLive();
      if (typeof args?.onEvent !== 'function' || typeof args.onError !== 'function') {
        throw new Error('cliAgents.subscribe requires onEvent and onError callbacks');
      }
      if (args.projectId !== undefined && typeof args.projectId !== 'string') throw new Error('cliAgents.subscribe projectId must be a string');
      const ctx = deps.context();
      const { onEvent, onError } = args;
      const handle = ctx.cliAgentFanout.attach({
        pluginId: deps.pluginId,
        projectId: args.projectId,
        onEvent: (event) => { if (!deps.isStale()) return onEvent(event); },
        onError: (error) => { if (!deps.isStale()) onError(error); }
      });
      let disposed = false;
      const unregister = deps.addDisposeHook(() => dispose());
      function dispose(): void {
        if (disposed) return;
        disposed = true;
        handle.dispose();
        unregister();
      }
      // The listener is attached (and the feed live) before the read, so no edge falls between them.
      void listPluginCliAgents(ctx, { projectId: args.projectId, limit: CLI_AGENT_LIST_MAX }).then(
        (records) => {
          if (disposed || deps.isStale()) return;
          ctx.cliAgentFeed.prime(records);
          handle.begin(records);
        },
        (error) => {
          if (disposed || deps.isStale()) return;
          handle.fail(error instanceof Error ? error : new Error(String(error)));
        }
      );
      return { dispose };
    }
  };
}
