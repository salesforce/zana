/**
 * Local control plane for the `zcc` CLI — a Unix-domain socket the CLI talks to
 * so a human (or a script) can drive the *running* app: list/spawn/close
 * terminals, message agents, fire schedules, read live status.
 *
 * Why a UDS and not another HTTP port (the MCP server already exists):
 *   - The socket path is fixed (`~/.zcc/control.sock`), so there's no ephemeral
 *     port to discover — the MCP server deliberately binds `:0` and we keep it
 *     undiscoverable. A fixed control path is the opposite need.
 *   - Filesystem perms (`0600`, dir `0700`) gate access to the owning uid and
 *     close the entire browser/CSRF/DNS-rebinding class that a loopback TCP port
 *     opens (browsers cannot open AF_UNIX).
 *
 * Trust model (mirrors the rest of main — see CLAUDE.md #1/#2):
 *   - The CLI is just another UNTRUSTED client. It asserts an intent; main
 *     authorizes. Path confinement on `term.create` runs the SAME code the IPC
 *     handler runs (injected as `createTerminal`), so the trust boundary does
 *     not move out to the caller.
 *   - A bearer token (`~/.zcc/control.token`, `0600`) + a per-boot nonce
 *     authenticate "a process that can read a 0600 file in my home AND is
 *     talking to THIS app instance". The nonce makes a stale token from a prior
 *     boot un-replayable.
 *   - That token alone does NOT distinguish a human from an agent the app
 *     spawned. Each pty therefore receives a boot-local, session-bound MAC. The
 *     CLI forwards it with the session id; main verifies it before granting the
 *     bounded orchestrator surface. A missing/invalid MAC never promotes a
 *     caller. Requests with no bound session are operator-class: the 0600
 *     control token is the gate. Production does not prompt.
 *
 *     HONEST LIMITATION: same-uid processes can still read the shared control
 *     token and omit their session fields. Such a request is treated as
 *     operator and can mutate. Preventing that requires per-process OS
 *     isolation or an operator credential unavailable to all child processes.
 *
 * Protocol: one request per connection. The client connects, writes a single
 * JSON object followed by `\n`, and reads a single JSON response line back; the
 * server then closes. No streaming in v1 — `run --wait` polls `session.status`.
 */

import { createServer, type Server, type Socket } from 'node:net';
import type { CliPeerSend } from '@zana-ai/zcc-server/http/cli-agent-ops';
import { chmodSync, mkdirSync, rmSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { dirname } from 'node:path';
import {
  Result,
  TerminalSession,
  AgentState,
  ScheduledTask,
  ScheduleReloadResult,
  ScheduleUpdateInput,
  ScheduleRunQuery,
  ScheduleRunQueryResult,
  ScheduleRunRef,
  ScheduleRetryResult,
  PersonaSummary,
  ProductTeamOps,
  TeamSummary,
  TEAM_GOAL_MAX_CHARS,
  TEAM_PLAN_TEXT_MAX_CHARS,
  TEAM_ID_MAX_CHARS,
  TEAM_LAUNCH_CONTROL_TIMEOUT_MS,
  TEAM_REPLY_MAX_CHARS,
  TEAM_TITLE_MAX_CHARS
} from '@zana-ai/zcc-domain/product';
import type { CreateTerminalRequest } from '@zana-ai/zcc-domain/product';
import { VIEW_AI_BRIDGE_TIMEOUT_MS } from '@zana-ai/zcc-domain/view-customization';
import { parseProfile } from '@zana-ai/zcc-domain/launch-provider';
import { scheduleSummary } from '@zana-ai/zcc-domain/schedule-spec';
import { scheduleRunQuerySchema, scheduleRunRefsSchema } from '@zana-ai/zcc-server/services/scheduler/schedule-run-schemas';
import { scheduleDefinitionPatchSchema } from '@zana-ai/zcc-server/services/scheduler/schedule-manage-mcp-tools';
import { PLUGIN_APPROVAL_TTL_MS, parsePluginToolApprovalRequest, type PluginApprovalResult } from '@zana-ai/zcc-server/http/plugin-approval-proof';
import { TERM_SUBMIT_REQUEST_TIMEOUT_MS } from '@zana-ai/zcc-server/http/cli-agent-ops';
import { parsePromptOpInput, type PromptOpContext, type PromptOpInput } from '../runtime/cli-agent-prompt-ops.js';

/** Caps a single request line so a malformed/hostile client can't balloon memory. */
const MAX_REQUEST_BYTES = 256 * 1024;
/** Slow-loris guard: a client that connects and dribbles is dropped. */
const REQUEST_TIMEOUT_MS = 10_000;
/**
 * Ops that start an agent process and so run harness discovery before spawning
 * (OpenCode role/model/version probes). Everything else keeps the 10s guard.
 *
 * Budget math: OPENCODE_DISCOVERY_BUDGET_MS (7s) bounds one role discovery; the model
 * probe (6s) and version probe run CONCURRENTLY with it, so one discovery pass is <= ~7s.
 * Preflight and the pre-spawn re-check share that pass (and a failed pass is briefly
 * remembered), so a launch pays it once; the rest is spawn + registration headroom on a
 * loaded machine with a slow telemetry shim. 30s leaves >4x the discovery budget.
 * Callers must wait at least this long: the product server's control client uses 40s
 * (apps/server/src/http/cli-agent-ops.ts) and `zcc run` 45s. Squads get a separate
 * budget for multiple providers and the server waits five seconds longer.
 */
export const LAUNCH_REQUEST_TIMEOUT_MS = 30_000;
const LAUNCH_OPS: ReadonlySet<string> = new Set(['term.create', 'team.launch']);

/** Whole-request deadline for an authenticated op: launch-class ops get the longer budget. */
export function requestTimeoutMsForOp(op: string): number {
  if (op === 'team.launch') return TEAM_LAUNCH_CONTROL_TIMEOUT_MS;
  if (op === 'term.submit') return TERM_SUBMIT_REQUEST_TIMEOUT_MS;
  return LAUNCH_OPS.has(op) ? LAUNCH_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
}
/** Authenticated plugin scripts/install preparation may take several minutes. */
const PLUGIN_CLI_TIMEOUT_MS = 300_000;

/** Approval timer length: the parser already bounds it; clamp again where the timer is armed. */
export function boundedApprovalTimerMs(requested: number | undefined): number {
  if (requested === undefined || !(requested >= 1)) return requested === undefined || Number.isNaN(requested) ? PLUGIN_APPROVAL_TTL_MS : 1;
  if (requested > PLUGIN_APPROVAL_TTL_MS) return PLUGIN_APPROVAL_TTL_MS;
  return Math.trunc(requested);
}
/**
 * Ceiling on simultaneous in-flight connections (CLAUDE.md #5 — bound unbounded
 * work on the main event loop). The CLI is one-request-per-connection and short;
 * a same-uid process opening thousands of sockets is the only way to exceed
 * this, and that's exactly what we cap. Excess connections are destroyed
 * immediately, before any buffering or timer is allocated.
 */
const MAX_INFLIGHT_CONNECTIONS = 64;

/**
 * Constant-time string compare for the bearer token / nonce. `===` short-
 * circuits at the first differing byte, leaking a timing oracle on the secret.
 *
 * We SHA-256 both sides first, then timingSafeEqual the two 32-byte digests.
 * Hashing makes the compared buffers unconditionally equal-length, so there is
 * NO length branch to leak through (an earlier version burned a comparison on a
 * length mismatch, but that compared the *caller's* buffer — it still revealed
 * the secret's length via timing). Digest comparison is uniform regardless of
 * input length and never throws.
 */
function constantTimeEqual(a: string, b: string): boolean {
  const ah = createHash('sha256').update(a, 'utf8').digest();
  const bh = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ah, bh);
}

/**
 * The dependencies the control plane needs, injected so this module imports no
 * electron and stays unit-testable. Each closure is the SAME authority the IPC
 * handlers use — main authorizes, the CLI just asks.
 */
export interface ControlPlaneDeps {
  /** Live app config for the process-local plugin service (install-policy opt-in). */
  getAppConfig?: () => { pluginFolderInstallEnabled?: boolean };
  requestPluginToolApproval?: (input: unknown) => Promise<PluginApprovalResult>;
  respondInteraction?: (input: unknown, actor: import('@zana-ai/zcc-domain').InteractionActor, source: string) => Promise<unknown>;
  invokeSharedProduct?: (input: unknown) => Promise<unknown>;
  invalidateModelCatalog?: (providerId: string) => void;
  /** Count of kept Done entries a proposed retention policy would remove now; normalizes the untrusted policy itself. */
  previewCliFinishedRetention?: (policy: unknown) => number;
  /** List registered projects (read surface + name/id resolution). */
  listProjects: () => Array<{ id: string; name: string; tag?: string; path: string }>;
  /** Live terminal sessions for a project (or all when omitted). */
  listTerminals: (projectId?: string) => TerminalSession[];
  /** Look up one live session by id, bypassing the project-scoped list. */
  getSession?: (sessionId: string) => TerminalSession | null;
  /**
   * Spawn a terminal. MUST run the same realpath path-confinement the IPC
   * handler runs — passed in from index.ts so there's one copy of the gate.
   */
  createTerminal: (
    req: CreateTerminalRequest,
    caller: { class: CallerClass; sessionId?: string }
  ) => Result<TerminalSession> | Promise<Result<TerminalSession>>;
  /** Close a live session. Returns false when the id is unknown. */
  closeTerminal: (sessionId: string) => boolean;
  /**
   * Summarize the given sessions' work to the inbox (when `summarize`), then
   * close them — the `term close-summary` op. Confined to `projectId`: only ids
   * resolving to a live session in that project are summarized/closed. Operator-
   * only (not in {@link AGENT_ALLOWED_OPS}).
   */
  summarizeAndCloseTerminals: (
    projectId: string,
    sessionIds: string[],
    summarize: boolean
  ) => Promise<{ closed: number; summarized: number; entryId?: string }>;
  /** Inject a line at a session's prompt (the reply() primitive). */
  /**
   * Deliver text to a live session. Resolves to a `refused` verdict when plugin
   * dispatch admission turned the input away, so the caller sees why.
   */
  replyTerminal: (
    sessionId: string,
    text: string,
    callerClass?: CallerClass
  ) => boolean | Promise<boolean | { refused: { code: string; message: string } }>;
  /**
   * `term.insert` (#861): append text at a live CLI Agent's prompt without submitting. Main validates
   * session ownership, the registered project, the text and readiness. Absent: the op answers UNAVAILABLE.
   */
  insertTerminalText?: (input: PromptOpInput, callerClass: CallerClass) => Promise<Result<{ inserted: true; draftWasPending: boolean }>>;
  /**
   * `term.submit` (#861): type text and press Return after the user approves THIS exact text in a sheet
   * main draws. Main hashes and writes the text itself; nothing is returned to approve later. Absent: UNAVAILABLE.
   */
  submitTerminalText?: (input: PromptOpInput, callerClass: CallerClass, ctx?: PromptOpContext) => Promise<Result<{ submitted: true }>>;
  /** Live agent state for a session — drives `run --wait` and `status`. */
  getAgentStatus: (sessionId: string) => AgentState;
  /** True when the session id is a currently-live pty (caller-class attestation). */
  isLiveSession: (sessionId: string) => boolean;
  /**
   * True when the session id is an app-attested ORCHESTRATOR (host-stamped at
   * team launch, cleared on exit — never self-declared). Promotes an otherwise
   * agent-class caller to the bounded {@link ORCHESTRATOR_ALLOWED_OPS} surface.
   * Optional: when absent, no caller is ever promoted past agent-class, so the
   * gate degrades safe.
   */
  isOrchestratorSession?: (sessionId: string) => boolean;
  /** Verify the boot-local credential main bound to a spawned session. */
  verifySessionCredential?: (sessionId: string, credential: unknown) => boolean;
  /**
   * Verify the boot-injected product-server credential. Absence of a session
   * id plus a matching credential promotes the caller to product-server
   * (unattended term.create/reply/close). Human `zcc` cannot present it.
   */
  verifyProductServerCredential?: (credential: unknown) => boolean;
  /**
   * Optional extra gate for an unbound operator mutation. Absent or resolving
   * true grants; false cancels. Production omits this — the control-socket
   * token is the operator gate.
   */
  confirmOperatorMutation?: (op: string, args: Record<string, unknown>) => Promise<boolean>;
  authorizeOrchestratorMutation?: (
    sessionId: string,
    op: 'term.create' | 'term.close' | 'term.close-summary',
    args: Record<string, unknown>
  ) => { ok: true } | { ok: false; reason: string };
  /**
   * The inter-agent registry, fused with live status for `agent ls`.
   * `handle` is the authoritative name (present only once the agent registered);
   * `displayName` is the live tab title. An auto-seeded agent has only the latter.
   */
  listAgents: () => Array<{
    sessionId: string;
    projectId: string;
    handle?: string;
    displayName?: string;
    role?: string;
    capabilities?: string[];
    cwd: string;
  }>;
  sendPeerMessage?: (input: CliPeerSend) => { ok: true; id: string; delivered: boolean } | { ok: false; error: string };
  /**
   * Send a peer message (mirrors agent_send: resolve handle/id, inject-if-idle,
   * queue). `handle` in the result is the resolved label actually addressed
   * (authoritative handle, else tab title) — always present on success.
   */
  sendToAgent: (
    to: string,
    message: string
  ) => { ok: true; delivered: boolean; handle: string; id: string } | { ok: false; error: string };
  /**
   * Persona catalogue (built-ins + user/project files), projected to
   * non-sensitive metadata. Read-only and agent-allowed — it carries no system
   * prompts or secrets, and an operator needs it to resolve a `--persona <name>`
   * to its id before `term.create`.
   */
  listPersonas: () => PersonaSummary[];
  /**
   * Team catalogue (built-ins + user/project files + extension registrations),
   * projected to non-sensitive metadata. Read-only and agent-allowed.
   */
  listTeams: () => TeamSummary[];
  /** Scheduler reads and definition/runtime mutations exposed by the CLI. */
  listSchedules: () => ScheduledTask[];
  getSchedule?: (id: string) => Result<ScheduledTask> | Promise<Result<ScheduledTask>>;
  reloadSchedule?: (id: string) => Result<ScheduleReloadResult> | Promise<Result<ScheduleReloadResult>>;
  updateSchedule?: (id: string, patch: ScheduleUpdateInput) => Result<ScheduledTask> | Promise<Result<ScheduledTask>>;
  /** Run history and recovery. Query is agent-readable; retry and dismiss are operator-only. */
  queryScheduleRuns?: (query: ScheduleRunQuery) => Result<ScheduleRunQueryResult> | Promise<Result<ScheduleRunQueryResult>>;
  retryScheduleRuns?: (refs: ScheduleRunRef[]) => Result<ScheduleRetryResult[]> | Promise<Result<ScheduleRetryResult[]>>;
  dismissScheduleRuns?: (refs: ScheduleRunRef[]) => Result<number> | Promise<Result<number>>;
  runScheduleNow: (id: string) => Result<ScheduledTask> | Promise<Result<ScheduledTask>>;
  setScheduleEnabled: (id: string, enabled: boolean) => Result<ScheduledTask> | Promise<Result<ScheduledTask>>;
  /** Team operations remain owned and authorized by Electron main. */
  teamOps?: ProductTeamOps;
  /**
   * Optional live plugin host. When present, CLI plugin/marketplace ops go
   * through the running server PluginService (so `plugin.dev` remounts panels).
   * Absent in unit tests; those fall back to a process-local PluginService.
   */
  pluginHost?: {
    install(source: string): Promise<unknown>;
    enable(id: string): Promise<unknown>;
    disable(id: string): Promise<unknown>;
    remove(id: string): Promise<unknown>;
    reload(id: string): Promise<unknown>;
    search(query: string): Promise<unknown>;
    outdated(): Promise<unknown>;
    update(id: string): Promise<unknown>;
    updateAll?(): Promise<unknown>;
    listMarketplaces(): Promise<unknown>;
    addMarketplace(url: string): Promise<unknown>;
    refreshMarketplace(url: string): Promise<unknown>;
    removeMarketplace(url: string): Promise<unknown>;
    cliContributions(): Promise<unknown>;
    runCliCommand(
      id: string,
      argv: string[],
      context?: { projectId?: string; threadId?: string; cwd?: string }
    ): Promise<unknown>;
    logs(id: string, n?: number): Promise<unknown>;
  };
  /** Dev's separate product server owns SDK commands and its live plugin policy inventory. */
  pluginCommands?: Pick<NonNullable<ControlPlaneDeps['pluginHost']>, 'cliContributions' | 'runCliCommand'>
    & Partial<Pick<NonNullable<ControlPlaneDeps['pluginHost']>, 'enable' | 'disable' | 'remove' | 'reload' | 'update' | 'updateAll'>>;
  log?: (msg: string) => void;
}

export interface ControlPlaneOptions extends ControlPlaneDeps {
  /** Absolute path to the socket, e.g. `~/.zcc/control.sock`. */
  socketPath: string;
  /** Absolute path to the token file, e.g. `~/.zcc/control.token`. */
  tokenPath: string;
}

export interface ControlPlaneHandle {
  /** The per-boot nonce, surfaced for tests. */
  nonce: string;
  /** Stop the listener and remove the socket + token file. */
  close(): Promise<void>;
}

/** A request as it arrives on the wire (before validation). */
export interface ControlRequest {
  token?: unknown;
  nonce?: unknown;
  /** The CLI fills this from `ZCC_SESSION_ID` when present (i.e. it's an agent). */
  callerSessionId?: unknown;
  /** Session-bound MAC forwarded from ZCC_SESSION_TOKEN. */
  callerCredential?: unknown;
  op?: unknown;
  args?: unknown;
}

export type CallerClass = 'operator' | 'orchestrator' | 'agent' | 'product-server';

/** Ops an agent-class caller may invoke — the read surface only. */
const AGENT_ALLOWED_OPS = new Set<string>([
  'interaction.respond',
  'status',
  'project.list',
  'persona.list',
  'team.list',
  'team.status',
  'agent.list',
  'term.list',
  'term.get',
  'sched.list',
  'sched.get',
  'sched.runs'
]);

/**
 * Ops the boot-injected product-server utility may invoke without native
 * confirmation. The credential is env-only (never a file under ~/.zcc) and
 * is not inherited by PTY children. Do not add these to PLUGIN_CONTROL_OPS
 * and do not skip confirm based on a forgeable args.source field.
 */
const PRODUCT_SERVER_ALLOWED_OPS = new Set<string>([
  'plugin.toolApproval.request',
  'agent.list',
  'agent.peer.send',
  'product.invoke',
  'harness.models.invalidate',
  'config.cliFinishedRetention.preview',
  'term.create',
  'term.reply',
  'term.insert',
  'term.submit',
  'term.close',
  'term.list',
  'term.get',
  'session.status'
]);

/**
 * Plugin/marketplace control ops. Token-authenticated CLI callers (operator or
 * agent) may run these without an optional confirmOperatorMutation hook: the
 * authoring loop (`zcc plugin install` / `reload` / `dev`) must not block on
 * a per-rebuild prompt. The token file still gates who can reach the socket.
 */
const PLUGIN_CONTROL_OPS = new Set<string>([
  'plugin.install',
  'plugin.enable',
  'plugin.disable',
  'plugin.remove',
  'plugin.reload',
  'plugin.logs',
  'plugin.search',
  'plugin.outdated',
  'plugin.update',
  'plugin.contributions',
  'plugin.cli',
  'marketplace.list',
  'marketplace.add',
  'marketplace.refresh',
  'marketplace.remove'
]);

/**
 * Ops an ORCHESTRATOR-class caller may invoke — the agent read surface PLUS the
 * project-targeted open/clean-up ops it needs to drive a fleet: spawn an agent
 * into a project (`term.create`), close one (`term.close`), and
 * summarize-then-close a batch (`term.close-summary`). This is the deliberate,
 * bounded exception to the agent gate (CLAUDE.md #7 in spirit): a privileged
 * app-spawned session may open/close agents, but every such op STILL runs the
 * same `createTerminalConfined` path — cwd is realpath-confined to a registered
 * project, so the exception widens *which ops* an attested caller may invoke,
 * never *where* it may reach. The remaining mutating ops (`term.reply`,
 * `agent.send`, `sched.*`) stay operator-only — the orchestrator coordinates
 * peers through the MCP mesh, not the CLI.
 */
const ORCHESTRATOR_ALLOWED_OPS = new Set<string>([
  ...AGENT_ALLOWED_OPS,
  'term.create',
  'term.close',
  'term.close-summary'
]);

/** Every op the control plane understands. */
const KNOWN_OPS = new Set<string>([
  'plugin.toolApproval.request',
  'product.invoke',
  ...AGENT_ALLOWED_OPS,
  ...PLUGIN_CONTROL_OPS,
  'harness.models.invalidate',
  'config.cliFinishedRetention.preview',
  'term.create',
  'term.close',
  'term.close-summary',
  'term.reply',
  'term.insert',
  'term.submit',
  'agent.send',
  'agent.peer.send',
  'session.status',
  'sched.runNow',
  'sched.setEnabled',
  'sched.reload',
  'sched.update',
  'sched.retry',
  'sched.dismiss',
  'team.launch',
  'team.preview',
  'team.status',
  'team.answer',
  'team.stop'
]);

/**
 * Decide the caller's class. A request that carries a `callerSessionId`
 * matching a live pty is an AGENT (the CLI read it from `ZCC_SESSION_ID`). A
 * forged/stale id that no longer maps to a live session degrades to `agent`
 * too — fail safe (restrict), never grant operator on an unrecognized id.
 * Absence of the field is the operator path (a human shell has no
 * `ZCC_SESSION_ID`).
 *
 * The ORCHESTRATOR tier is layered between: an app-spawned session is promoted
 * from `agent` to `orchestrator` ONLY when `isOrchestratorSession` attests it.
 * That attestation is host-stamped by main at team launch (never self-declared
 * by the caller and never derived from the wire), so a plain agent shelling out
 * to `zcc` cannot reach it — it stays agent-class and read-only. This keeps the
 * promotion app-attested and fail-safe, matching the operator/agent split.
 */
export function classifyCaller(
  callerSessionId: unknown,
  isOrchestratorSession?: (sessionId: string) => boolean,
  callerCredential?: unknown,
  verifySessionCredential?: (sessionId: string, credential: unknown) => boolean,
  verifyProductServerCredential?: (credential: unknown) => boolean
): CallerClass {
  // Any non-empty caller-session marker means "spawned by the app" → agent.
  // Liveness is intentionally NOT checked: a just-exited agent must not get
  // promoted to operator by racing its own teardown, and a forged/stale id only
  // ever moves a caller toward the MORE restrictive class. Only ABSENCE of the
  // field yields operator (a human shell has no ZCC_SESSION_ID) — unless a
  // boot-injected product-server credential verifies.
  if (typeof callerSessionId === 'string' && callerSessionId.length > 0) {
    // App-attested orchestrator sessions get the bounded open/close surface;
    // every other app-spawned session stays a read-only agent.
    if (
      verifySessionCredential?.(callerSessionId, callerCredential) === true &&
      isOrchestratorSession?.(callerSessionId)
    ) return 'orchestrator';
    return 'agent';
  }
  if (verifyProductServerCredential?.(callerCredential) === true) return 'product-server';
  if (typeof callerCredential === 'string' && callerCredential.length > 0) return 'agent';
  return 'operator';
}

/** True when an op is refused for the given non-operator caller class. */
function isOpRefusedFor(caller: CallerClass, op: string): boolean {
  if (op === 'plugin.toolApproval.request') return caller !== 'product-server';
  if (caller === 'operator') return false;
  if (PLUGIN_CONTROL_OPS.has(op)) return false;
  if (caller === 'product-server') return !PRODUCT_SERVER_ALLOWED_OPS.has(op);
  if (caller === 'orchestrator') return !ORCHESTRATOR_ALLOWED_OPS.has(op);
  return !AGENT_ALLOWED_OPS.has(op);
}

/** Validate auth + op shape. Returns the parsed op/args or a refusal reason. */
export function authorizeRequest(
  req: ControlRequest,
  expected: { token: string; nonce: string },
  isOrchestratorSession?: (sessionId: string) => boolean,
  verifySessionCredential?: (sessionId: string, credential: unknown) => boolean,
  verifyProductServerCredential?: (credential: unknown) => boolean
):
  | { ok: true; op: string; args: Record<string, unknown>; caller: CallerClass; callerSessionId?: string }
  | { ok: false; code: string; message: string } {
  if (typeof req.token !== 'string' || !constantTimeEqual(req.token, expected.token)) {
    return { ok: false, code: 'UNAUTHORIZED', message: 'bad or missing token' };
  }
  if (typeof req.nonce !== 'string' || !constantTimeEqual(req.nonce, expected.nonce)) {
    // A token from a previous boot (token file is per-launch, but defend anyway).
    return { ok: false, code: 'STALE', message: 'nonce mismatch — restart your shell/app' };
  }
  if (typeof req.op !== 'string' || !KNOWN_OPS.has(req.op)) {
    return { ok: false, code: 'BAD_OP', message: `unknown op: ${String(req.op)}` };
  }
  const caller = classifyCaller(
    req.callerSessionId,
    isOrchestratorSession,
    req.callerCredential,
    verifySessionCredential,
    verifyProductServerCredential
  );
  if (isOpRefusedFor(caller, req.op)) {
    // An orchestrator that strays past its open/close surface, or a plain agent
    // attempting any mutation, lands here. Both are FORBIDDEN_AGENT — the code
    // names the gate, and the message tells an orchestrator which ops it owns.
    const orchestratorHint =
      caller === 'orchestrator'
        ? ` An orchestrator may open/close agents (term.create, term.close, ` +
          `term.close-summary) but coordinates peers through the MCP mesh, not ` +
          `this op.`
        : ` An agent must use the MCP mesh (agent_send) or ask the user — the CLI ` +
          `does not grant agents control over the app or sibling agents.`;
    return {
      ok: false,
      code: 'FORBIDDEN_AGENT',
      message: `op "${req.op}" is refused for ${caller}-class callers.${orchestratorHint}`
    };
  }
  const args =
    req.args && typeof req.args === 'object' && !Array.isArray(req.args)
      ? (req.args as Record<string, unknown>)
      : {};
  return {
    ok: true,
    op: req.op,
    args,
    caller,
    callerSessionId: caller === 'orchestrator' && typeof req.callerSessionId === 'string'
      ? req.callerSessionId
      : undefined
  };
}

/** Dispatch an authorized op against the injected deps. Pure-ish (deps do the IO). */
let controlPlanePluginService: Awaited<
  ReturnType<typeof import('@zana-ai/zcc-server/plugins/plugin-service')['createPluginService']>
> | null = null;

/** Latest config reader; the cached fallback service reads it at call time. */
let fallbackAppConfig: (() => { pluginFolderInstallEnabled?: boolean }) | undefined;

async function ensureFallbackPluginService(): Promise<NonNullable<typeof controlPlanePluginService>> {
  if (controlPlanePluginService) return controlPlanePluginService;
  const { createPluginService, defaultBundledRoot, defaultPluginDataDir } = await import(
    '@zana-ai/zcc-server/plugins/plugin-service'
  );
  const { applyPluginAgentCapabilities } = await import(
    '@zana-ai/zcc-server/services/extensions/plugin-agent-sync'
  );
  controlPlanePluginService = createPluginService({
    dataDir: defaultPluginDataDir(),
    bundledRoot: defaultBundledRoot(),
    getAppConfig: () => fallbackAppConfig?.() ?? {},
    onAgentCapabilitiesChanged: (contributors) => {
      void applyPluginAgentCapabilities(contributors);
    }
  });
  return controlPlanePluginService;
}

export async function dispatchOp(
  op: string,
  args: Record<string, unknown>,
  deps: ControlPlaneDeps,
  caller: { class: CallerClass; sessionId?: string } = { class: 'operator' },
  ctx: PromptOpContext = {}
): Promise<Result<unknown>> {
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  if (deps.getAppConfig) fallbackAppConfig = deps.getAppConfig;
  // Per-field size caps for the values that flow to a live TTY / argv verbatim.
  // The 256KB line cap bounds memory, but a quarter-MB shoved at a prompt or
  // into a pty write is a nuisance/escape vector; keep these well under it.
  const MAX_PROMPT = 32_000;
  const MAX_REPLY = TEAM_REPLY_MAX_CHARS;
  if (caller.class === 'orchestrator' && caller.sessionId && (
    op === 'term.create' || op === 'term.close' || op === 'term.close-summary'
  )) {
    const scoped = deps.authorizeOrchestratorMutation?.(caller.sessionId, op, args)
      ?? { ok: false as const, reason: 'orchestrator scope unavailable' };
    if (!scoped.ok) return { ok: false, code: 'FORBIDDEN_SCOPE', message: scoped.reason };
  }
  // Clamp a terminal dimension to a sane positive int. `typeof NaN === 'number'`,
  // so a bare typeof check would let NaN/0/negative reach node-pty and wedge it.
  const dim = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), 1000) : fallback;
  switch (op) {
    case 'plugin.toolApproval.request': {
      if (caller.class !== 'product-server') return { ok: false, code: 'FORBIDDEN', message: 'Product server authority required' };
      if (!parsePluginToolApprovalRequest(args).ok || typeof args.pluginId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(args.pluginId)
        || typeof args.projectId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(args.projectId)) return { ok: false, code: 'BAD_ARGS', message: 'Invalid tool approval request' };
      if (!deps.requestPluginToolApproval) return { ok: true, value: { approved: false, reason: 'unavailable' } };
      try { return { ok: true, value: await deps.requestPluginToolApproval(args) }; }
      catch { return { ok: true, value: { approved: false, reason: 'unavailable' } }; }
    }
    case 'interaction.respond': {
      if (!deps.respondInteraction) return { ok: false, code: 'UNAVAILABLE', message: 'Interaction responder unavailable' };
      try {
        // Control socket is reachable by any same-uid process, so it never speaks as a human.
        const actor = caller.class === 'operator' ? 'cli' : 'agent';
        return { ok: true, value: await deps.respondInteraction(args, actor, `control:${caller.class}`) };
      } catch (error) {
        return { ok: false, code: 'INTERACTION_REFUSED', message: error instanceof Error ? error.message : 'Interaction refused' };
      }
    }
    case 'product.invoke': {
      if (caller.class !== 'product-server' || !deps.invokeSharedProduct) return { ok: false, code: 'FORBIDDEN', message: 'Product server authority required' };
      try { return { ok: true, value: await deps.invokeSharedProduct(args) }; }
      catch (error) { return { ok: false, code: 'PRODUCT_OPERATION_FAILED', message: error instanceof Error ? error.message : 'Shared operation failed' }; }
    }
    case 'harness.models.invalidate': {
      const providerId = args.providerId;
      if (typeof providerId !== 'string' || !providerId || providerId.length > 256) {
        return { ok: false, code: 'BAD_ARGS', message: 'providerId required' };
      }
      if (!deps.invalidateModelCatalog) return { ok: false, code: 'UNAVAILABLE', message: 'Model cache is unavailable' };
      deps.invalidateModelCatalog(providerId);
      return { ok: true, value: null };
    }
    case 'config.cliFinishedRetention.preview': {
      if (!deps.previewCliFinishedRetention) return { ok: false, code: 'UNAVAILABLE', message: 'Finished-agent retention is unavailable' };
      return { ok: true, value: deps.previewCliFinishedRetention(args.policy) };
    }
    case 'status': {
      const projects = deps.listProjects();
      const agents = deps.listAgents().map((a) => ({
        handle: a.handle,
        sessionId: a.sessionId,
        projectId: a.projectId,
        role: a.role,
        state: deps.getAgentStatus(a.sessionId)
      }));
      const schedules = deps
        .listSchedules()
        .filter((s) => s.enabled)
        // `every` kept for back-compat (undefined for cron schedules);
        // `cadence` is the human summary that works for both cron and interval.
        .map((s) => ({
          id: s.id,
          name: s.name,
          every: s.schedule.every,
          cadence: scheduleSummary(s.schedule)
        }));
      return {
        ok: true,
        value: { projects: projects.length, agents, enabledSchedules: schedules }
      };
    }
    case 'project.list':
      return { ok: true, value: deps.listProjects() };
    case 'persona.list':
      return { ok: true, value: deps.listPersonas() };
    case 'team.list':
      return { ok: true, value: deps.listTeams() };
    case 'term.list':
      return { ok: true, value: deps.listTerminals(str(args.projectId)) };
    case 'term.get': {
      const id = str(args.sessionId);
      if (!id) return { ok: false, code: 'BAD_ARGS', message: 'sessionId required' };
      const session = deps.getSession?.(id)
        ?? deps.listTerminals().find((row) => row.id === id)
        ?? null;
      if (!session) return { ok: false, code: 'NOT_FOUND', message: `no live session: ${id}` };
      return { ok: true, value: session };
    }
    case 'agent.list':
      return {
        ok: true,
        value: deps.listAgents().map((a) => ({ ...a, state: deps.getAgentStatus(a.sessionId) }))
      };
    case 'sched.list':
      return { ok: true, value: deps.listSchedules() };
    case 'session.status': {
      const id = str(args.sessionId);
      if (!id) return { ok: false, code: 'BAD_ARGS', message: 'sessionId required' };
      return { ok: true, value: { sessionId: id, state: deps.getAgentStatus(id) } };
    }
    case 'term.create': {
      const projectId = str(args.projectId);
      const profile = str(args.profile) as CreateTerminalRequest['profile'] | undefined;
      if (!projectId || !profile) {
        return { ok: false, code: 'BAD_ARGS', message: 'projectId and profile required' };
      }
      if (!parseProfile(profile)) {
        return { ok: false, code: 'BAD_ARGS', message: `unknown profile: ${profile}` };
      }
      const prompt = str(args.prompt);
      if (prompt !== undefined && prompt.length > MAX_PROMPT) {
        return { ok: false, code: 'BAD_ARGS', message: `prompt exceeds ${MAX_PROMPT} chars` };
      }
      // Confinement of `cwd` happens inside createTerminal (the SAME gate the IPC
      // handler uses) — we do not pre-trust the caller's path here.
      const environment = str(args.environment);
      if (args.hostId !== undefined && (typeof args.hostId !== 'string' || !args.hostId)) {
        return { ok: false, code: 'BAD_ARGS', message: 'hostId must identify an execution machine' };
      }
      if (args.resumeSessionId !== undefined && typeof args.resumeSessionId !== 'string') {
        return { ok: false, code: 'BAD_ARGS', message: 'resumeSessionId must be a string' };
      }
      return await deps.createTerminal({
        projectId,
        profile,
        hostId: str(args.hostId),
        // Untrusted: `launchAuthorizedTerminal` validates it for control-plane principals.
        ...(args.resumeSessionId !== undefined ? { resumeSessionId: args.resumeSessionId as string } : {}),
        cwd: str(args.cwd),
        personaId: str(args.personaId),
        prompt,
        extraArgs: Array.isArray(args.extraArgs)
          ? (args.extraArgs as unknown[]).filter((x): x is string => typeof x === 'string')
          : undefined,
        title: str(args.title),
        cols: dim(args.cols, 80),
        rows: dim(args.rows, 24),
        harnessRouting: args.harnessRouting && typeof args.harnessRouting === 'object' && !Array.isArray(args.harnessRouting)
          ? args.harnessRouting as CreateTerminalRequest['harnessRouting']
          : undefined,
        worktree: args.worktree === true || args.worktree === false
          || (args.worktree && typeof args.worktree === 'object' && !Array.isArray(args.worktree))
          ? args.worktree as CreateTerminalRequest['worktree']
          : undefined,
        isolateScratch: typeof args.isolateScratch === 'boolean' || typeof args.isolateScratch === 'string'
          ? args.isolateScratch
          : undefined,
        environment: environment === 'local' || environment === 'sandbox' || environment === 'microvm'
          ? environment
          : undefined
      }, caller);
    }
    case 'term.close': {
      const id = str(args.sessionId);
      if (!id) return { ok: false, code: 'BAD_ARGS', message: 'sessionId required' };
      const closed = deps.closeTerminal(id);
      if (!closed) return { ok: false, code: 'NOT_FOUND', message: `no live session: ${id}` };
      return { ok: true, value: true };
    }
    case 'term.close-summary': {
      const projectId = str(args.projectId);
      const sessionIds = Array.isArray(args.sessionIds)
        ? (args.sessionIds as unknown[]).filter((x): x is string => typeof x === 'string')
        : [];
      if (!projectId || sessionIds.length === 0) {
        return { ok: false, code: 'BAD_ARGS', message: 'projectId and at least one sessionId required' };
      }
      // `summarize` defaults true (the whole point of this op); pass false to
      // close without spending summary calls.
      const summarize = args.summarize !== false;
      const result = await deps.summarizeAndCloseTerminals(projectId, sessionIds, summarize);
      if (result.closed === 0) {
        return {
          ok: false,
          code: 'NOT_FOUND',
          message: `no live sessions in project ${projectId} matched the given ids`
        };
      }
      return { ok: true, value: result };
    }
    case 'term.reply': {
      const id = str(args.sessionId);
      const text = str(args.text);
      if (!id || text === undefined) {
        return { ok: false, code: 'BAD_ARGS', message: 'sessionId and text required' };
      }
      if (text.length > MAX_REPLY) {
        return { ok: false, code: 'BAD_ARGS', message: `text exceeds ${MAX_REPLY} chars` };
      }
      const accepted = await deps.replyTerminal(id, text, caller.class);
      if (typeof accepted === 'object') return { ok: false, ...accepted.refused };
      if (!accepted) return { ok: false, code: 'NOT_FOUND', message: `session not replyable: ${id}` };
      return { ok: true, value: true };
    }
    case 'term.insert':
    case 'term.submit': {
      const input = parsePromptOpInput(args);
      if (!input) return { ok: false, code: 'BAD_ARGS', message: 'sessionId, projectId and text are required' };
      const handler = op === 'term.insert' ? deps.insertTerminalText : deps.submitTerminalText;
      if (!handler) return { ok: false, code: 'UNAVAILABLE', message: 'Prompt text is unavailable' };
      return (handler as (i: PromptOpInput, c: CallerClass, x?: PromptOpContext) => Promise<Result<unknown>>)(input, caller.class, ctx);
    }
    case 'agent.send': {
      const to = str(args.to);
      const message = str(args.message);
      if (!to || message === undefined) {
        return { ok: false, code: 'BAD_ARGS', message: 'to and message required' };
      }
      if (message.length > MAX_REPLY) {
        return { ok: false, code: 'BAD_ARGS', message: `message exceeds ${MAX_REPLY} chars` };
      }
      const r = deps.sendToAgent(to, message);
      return r.ok
        ? { ok: true, value: { delivered: r.delivered, handle: r.handle, id: r.id } }
        : { ok: false, code: 'SEND_FAILED', message: r.error };
    }
    case 'agent.peer.send': {
      if (caller.class !== 'product-server' || !deps.sendPeerMessage) return { ok: false, code: 'FORBIDDEN', message: 'Product server authority required' };
      const to = str(args.to), projectId = str(args.projectId), fromSessionId = str(args.fromSessionId);
      const fromHandle = str(args.fromHandle), message = str(args.message);
      if (!to || !projectId || !fromSessionId || !fromHandle || !message || message.length > MAX_REPLY
        || [to, projectId, fromSessionId, fromHandle].some(value => value.length > 200)) {
        return { ok: false, code: 'BAD_ARGS', message: 'Bounded sender, recipient, project and message required' };
      }
      if (!Number.isSafeInteger(args.generation) || Number(args.generation) < 0) return { ok: false, code: 'BAD_ARGS', message: 'Review generation required' };
      const result = deps.sendPeerMessage({ to, projectId, fromSessionId, fromHandle, message, generation: Number(args.generation) });
      return result.ok ? { ok: true, value: { id: result.id, delivered: result.delivered } }
        : { ok: false, code: 'SEND_FAILED', message: result.error };
    }
    case 'sched.get':
    case 'sched.reload':
    case 'sched.update': {
      const id = str(args.id);
      if (!id) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
      if (op === 'sched.get') return deps.getSchedule?.(id) ?? { ok: false, code: 'UNAVAILABLE', message: 'Schedule get is unavailable' };
      if (op === 'sched.reload') return deps.reloadSchedule?.(id) ?? { ok: false, code: 'UNAVAILABLE', message: 'Schedule reload is unavailable' };
      const patch = scheduleDefinitionPatchSchema.safeParse(args.patch);
      if (!patch.success) return { ok: false, code: 'BAD_ARGS', message: patch.error.message };
      return deps.updateSchedule?.(id, patch.data) ?? { ok: false, code: 'UNAVAILABLE', message: 'Schedule update is unavailable' };
    }
    case 'sched.runs': {
      const query = scheduleRunQuerySchema.safeParse(args.query ?? {});
      if (!query.success) return { ok: false, code: 'BAD_ARGS', message: query.error.message };
      return deps.queryScheduleRuns?.(query.data) ?? { ok: false, code: 'UNAVAILABLE', message: 'Schedule run history is unavailable' };
    }
    case 'sched.retry':
    case 'sched.dismiss': {
      const retry = op === 'sched.retry';
      const refs = scheduleRunRefsSchema(retry ? 50 : 200).safeParse(args.refs);
      if (!refs.success) return { ok: false, code: 'BAD_ARGS', message: refs.error.message };
      const result = retry ? deps.retryScheduleRuns?.(refs.data) : deps.dismissScheduleRuns?.(refs.data);
      return result ?? { ok: false, code: 'UNAVAILABLE', message: retry ? 'Schedule retry is unavailable' : 'Schedule dismiss is unavailable' };
    }
    case 'sched.runNow': {
      const id = str(args.id);
      if (!id) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
      return deps.runScheduleNow(id);
    }
    case 'sched.setEnabled': {
      const id = str(args.id);
      if (!id || typeof args.enabled !== 'boolean') {
        return { ok: false, code: 'BAD_ARGS', message: 'id and enabled required' };
      }
      return deps.setScheduleEnabled(id, args.enabled);
    }
    case 'team.preview':
    case 'team.launch': {
      const teamId = str(args.teamId);
      const projectId = str(args.projectId);
      const goal = str(args.goal);
      const mode = args.mode === 'structured' || args.mode === 'freeform' ? args.mode : undefined;
      const title = str(args.title);
      const summary = str(args.summary);
      if (args.planText !== undefined && typeof args.planText !== 'string') {
        return { ok: false, code: 'BAD_ARGS', message: 'planText must be a string' };
      }
      const planText = str(args.planText);
      if (!teamId || teamId.length > TEAM_ID_MAX_CHARS || !projectId || projectId.length > TEAM_ID_MAX_CHARS || !goal || !mode) {
        return { ok: false, code: 'BAD_ARGS', message: 'teamId, projectId, goal, and mode are required' };
      }
      if (goal.length > TEAM_GOAL_MAX_CHARS || (title?.length ?? 0) > TEAM_TITLE_MAX_CHARS || (summary?.length ?? 0) > TEAM_GOAL_MAX_CHARS || (planText?.length ?? 0) > TEAM_PLAN_TEXT_MAX_CHARS) {
        return { ok: false, code: 'BAD_ARGS', message: 'Team launch input exceeds size limits' };
      }
      if (!deps.teamOps) return { ok: false, code: 'host_disconnected', message: 'Host is not connected' };
      const { launchOptionsSchema } = await import('@zana-ai/zcc-domain/launch-options');
      const options = launchOptionsSchema.safeParse(Object.fromEntries(['worktree', 'onComplete', 'push', 'checks', 'failurePolicyDefault', 'target'].filter(key => key in args).map(key => [key, args[key]])));
      if (!options.success || args.previewToken !== undefined && (typeof args.previewToken !== 'string' || args.previewToken.length > 256)) return { ok: false, code: 'BAD_ARGS', message: 'Invalid launch options or preview token' };
      const input: import('@zana-ai/zcc-domain/product').ProductTeamLaunchInput = { teamId, projectId, goal, ...(planText ? { planText } : {}), mode, ...options.data, ...(typeof args.previewToken === 'string' ? { previewToken: args.previewToken } : {}), ...(title ? { title } : {}), ...(summary ? { summary } : {}) };
      if (op === 'team.preview') return deps.teamOps.preview ? deps.teamOps.preview(input) : { ok: false, code: 'UNAVAILABLE', message: 'Trusted launch preview unavailable' };
      return deps.teamOps.launch(input);
    }
    case 'team.status': {
      const id = str(args.id);
      if (!id || id.length > TEAM_ID_MAX_CHARS) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
      if (!deps.teamOps) return { ok: false, code: 'host_disconnected', message: 'Host is not connected' };
      return deps.teamOps.status(id);
    }
    case 'team.answer': {
      const id = str(args.id);
      const message = str(args.message);
      const blockerId = str(args.blockerId);
      const expectedStateVersion = args.expectedStateVersion;
      if (!id || id.length > TEAM_ID_MAX_CHARS || !message || message.length > MAX_REPLY || (blockerId?.length ?? 0) > TEAM_ID_MAX_CHARS) {
        return { ok: false, code: 'BAD_ARGS', message: 'valid id and message required' };
      }
      if (expectedStateVersion !== undefined && (!Number.isInteger(expectedStateVersion) || (expectedStateVersion as number) < 0)) {
        return { ok: false, code: 'BAD_ARGS', message: 'expectedStateVersion must be a nonnegative integer' };
      }
      if (!deps.teamOps) return { ok: false, code: 'host_disconnected', message: 'Host is not connected' };
      return deps.teamOps.answer({
        id,
        message,
        ...(blockerId ? { blockerId } : {}),
        ...(typeof expectedStateVersion === 'number' ? { expectedStateVersion } : {})
      });
    }
    case 'team.stop': {
      const id = str(args.id);
      const expectedStateVersion = args.expectedStateVersion;
      if (!id || id.length > TEAM_ID_MAX_CHARS) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
      if (expectedStateVersion !== undefined && (!Number.isInteger(expectedStateVersion) || (expectedStateVersion as number) < 0)) {
        return { ok: false, code: 'BAD_ARGS', message: 'expectedStateVersion must be a nonnegative integer' };
      }
      if (args.force !== undefined && typeof args.force !== 'boolean') return { ok: false, code: 'BAD_ARGS', message: 'force must be a boolean' };
      if (!deps.teamOps) return { ok: false, code: 'host_disconnected', message: 'Host is not connected' };
      return args.force === true
        ? deps.teamOps.stop(id, typeof expectedStateVersion === 'number' ? expectedStateVersion : undefined, undefined, { force: true })
        : deps.teamOps.stop(id, typeof expectedStateVersion === 'number' ? expectedStateVersion : undefined);
    }
    case 'plugin.install':
    case 'plugin.enable':
    case 'plugin.disable':
    case 'plugin.remove':
    case 'plugin.reload':
    case 'plugin.logs':
    case 'plugin.search':
    case 'plugin.outdated':
    case 'plugin.update':
    case 'plugin.contributions':
    case 'plugin.cli':
    case 'marketplace.list':
    case 'marketplace.add':
    case 'marketplace.refresh':
    case 'marketplace.remove': {
      const host = deps.pluginHost;
      try {
        if (op === 'plugin.install') {
          const source = str(args.source);
          if (!source) return { ok: false, code: 'BAD_ARGS', message: 'source required' };
          return { ok: true, value: await (host?.install(source) ?? (await ensureFallbackPluginService()).install(source)) };
        }
        if (op === 'plugin.enable') {
          const id = str(args.id);
          if (!id) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
          return { ok: true, value: await (deps.pluginCommands?.enable?.(id) ?? host?.enable(id) ?? (await ensureFallbackPluginService()).enable(id)) };
        }
        if (op === 'plugin.disable') {
          const id = str(args.id);
          if (!id) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
          return { ok: true, value: await (deps.pluginCommands?.disable?.(id) ?? host?.disable(id) ?? (await ensureFallbackPluginService()).disable(id)) };
        }
        if (op === 'plugin.remove') {
          const id = str(args.id);
          if (!id) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
          if (deps.pluginCommands?.remove) await deps.pluginCommands.remove(id);
          else if (host) await host.remove(id);
          else await (await ensureFallbackPluginService()).remove(id);
          return { ok: true, value: { ok: true } };
        }
        if (op === 'plugin.reload') {
          const id = str(args.id);
          if (!id) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
          return { ok: true, value: await (deps.pluginCommands?.reload?.(id) ?? host?.reload(id) ?? (await ensureFallbackPluginService()).reload(id)) };
        }
        if (op === 'plugin.logs') {
          const id = str(args.id);
          if (!id) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
          const n = typeof args.n === 'number' && Number.isFinite(args.n) ? args.n : 100;
          return { ok: true, value: await (host?.logs(id, n) ?? (await ensureFallbackPluginService()).readLogs(id, n)) };
        }
        if (op === 'plugin.search') {
          const query = str(args.query) ?? '';
          return { ok: true, value: await (host?.search(query) ?? (await ensureFallbackPluginService()).searchCatalog(query)) };
        }
        if (op === 'plugin.outdated') {
          return { ok: true, value: await (host?.outdated() ?? (await ensureFallbackPluginService()).checkUpdates()) };
        }
        if (op === 'plugin.update') {
          if (args.all === true) {
            if (args.id !== undefined) return { ok: false, code: 'BAD_ARGS', message: 'Choose id or all' };
            return { ok: true, value: await (deps.pluginCommands?.updateAll?.() ?? (host ? host.updateAll?.() ?? Promise.reject(new Error('Bulk update is unavailable')) : (await ensureFallbackPluginService()).applyAllUpdates())) };
          }
          const id = str(args.id);
          if (!id) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
          return { ok: true, value: await (deps.pluginCommands?.update?.(id) ?? host?.update(id) ?? (await ensureFallbackPluginService()).applyUpdate(id)) };
        }
        if (op === 'marketplace.list') {
          return { ok: true, value: await (host?.listMarketplaces() ?? (await ensureFallbackPluginService()).listMarketplaces()) };
        }
        if (op === 'marketplace.add') {
          const url = str(args.url) ?? str(args.source);
          if (!url) return { ok: false, code: 'BAD_ARGS', message: 'source required' };
          return { ok: true, value: await (host?.addMarketplace(url) ?? (await ensureFallbackPluginService()).addMarketplace(url)) };
        }
        if (op === 'marketplace.refresh') {
          const url = str(args.url) ?? str(args.source);
          if (!url) return { ok: false, code: 'BAD_ARGS', message: 'source required' };
          return { ok: true, value: await (host?.refreshMarketplace(url) ?? (await ensureFallbackPluginService()).refreshMarketplace(url)) };
        }
        if (op === 'marketplace.remove') {
          const url = str(args.url) ?? str(args.source);
          if (!url) return { ok: false, code: 'BAD_ARGS', message: 'source required' };
          return { ok: true, value: await (host?.removeMarketplace(url) ?? (await ensureFallbackPluginService()).removeMarketplace(url)) };
        }
        if (op === 'plugin.contributions') {
          return { ok: true, value: await ((deps.pluginCommands ?? host)?.cliContributions() ?? (await ensureFallbackPluginService()).cliContributions()) };
        }
        if (op === 'plugin.cli') {
          const id = str(args.id);
          if (!id) return { ok: false, code: 'BAD_ARGS', message: 'id required' };
          const argv = Array.isArray(args.argv) ? args.argv.map((item) => String(item)) : [];
          const context = {
            ...(str(args.projectId) ? { projectId: str(args.projectId)! } : {}),
            ...(str(args.threadId) ? { threadId: str(args.threadId)! } : {}),
            ...(str(args.cwd) ? { cwd: str(args.cwd)! } : {})
          };
          return {
            ok: true,
            value: await ((deps.pluginCommands ?? host)?.runCliCommand(id, argv, context) ?? (await ensureFallbackPluginService()).runCliCommand(id, argv, context))
          };
        }
      } catch (error) {
        return {
          ok: false,
          code: 'PLUGIN_ERROR',
          message: error instanceof Error ? error.message : String(error)
        };
      }
      return { ok: false, code: 'BAD_ARGS', message: `unknown plugin op ${op}` };
    }
    default:
      return { ok: false, code: 'BAD_OP', message: `unhandled op: ${op}` };
  }
}

/** Select the OS transport while keeping each data directory isolated. */
export function controlSocketAddress(socketPath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return socketPath;
  // Pipes have no filesystem entry. Hash the isolated data-dir path so two
  // desktop instances never share an endpoint; token + nonce still authorize.
  return `\\\\.\\pipe\\zcc-control-${createHash('sha256').update(socketPath).digest('hex')}`;
}

/**
 * Start the control plane with a private token file and fresh nonce. The file
 * publishes the bound Unix socket or Windows pipe address to local clients.
 */
export async function startControlPlane(opts: ControlPlaneOptions): Promise<ControlPlaneHandle> {
  const log = opts.log ?? (() => {});
  const socketPath = controlSocketAddress(opts.socketPath);
  const socketIsFile = process.platform !== 'win32';
  const token = randomBytes(32).toString('hex');
  const nonce = randomBytes(16).toString('hex');

  // Ensure the data dir exists and is private, then write the token file 0600.
  // The token file carries BOTH secrets the CLI needs (token + nonce) as JSON.
  // Atomic tmp+rename (CLAUDE.md #4): write to a uniquely-suffixed temp with
  // mode 0600 at CREATE time (so there's no window where the secret sits in a
  // looser-permissioned file), then rename into place. A reader never sees a
  // half-written or world-readable token.
  const dir = dirname(opts.tokenPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpToken = `${opts.tokenPath}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  writeFileSync(tmpToken, JSON.stringify({ token, nonce, socket: socketPath }), {
    mode: 0o600
  });
  chmodSync(tmpToken, 0o600);
  renameSync(tmpToken, opts.tokenPath);

  // A stale socket from an unclean shutdown would make listen() EADDRINUSE.
  try {
    if (socketIsFile && existsSync(socketPath)) rmSync(socketPath);
  } catch {
    /* best-effort */
  }

  // Track live sockets so we can (a) cap concurrency and (b) destroy any
  // in-flight slow-loris connection on teardown instead of waiting out its timer.
  const liveSockets = new Set<Socket>();

  // allowHalfOpen: a client that sends a newline-less request and half-closes
  // its write side must still receive our response on the read side (the
  // `end`-path framing). Without this the socket's write side auto-closes on
  // the client's FIN and the response is lost.
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    if (liveSockets.size >= MAX_INFLIGHT_CONNECTIONS) {
      // Over the ceiling — drop immediately, before any buffer/timer is set up.
      try {
        socket.destroy();
      } catch {
        /* already gone */
      }
      return;
    }
    liveSockets.add(socket);
    socket.once('close', () => liveSockets.delete(socket));
    void handleConnection(socket, { token, nonce }, opts, log);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      // Defense in depth: socket file owner-only.
      try {
        if (socketIsFile) chmodSync(socketPath, 0o600);
      } catch {
        /* not all platforms honor socket perms; dir 0700 still gates */
      }
      resolve();
    });
  });

  log(`[control] listening on ${socketPath}`);

  return {
    nonce,
    async close() {
      // Destroy any in-flight connection so server.close() resolves promptly
      // rather than blocking on a dribbling client until its request timer.
      for (const s of liveSockets) {
        try {
          s.destroy();
        } catch {
          /* already gone */
        }
      }
      liveSockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      for (const p of [...(socketIsFile ? [socketPath] : []), opts.tokenPath]) {
        try {
          if (existsSync(p)) rmSync(p);
        } catch {
          /* best-effort */
        }
      }
    }
  };
}

async function handleConnection(
  socket: Socket,
  expected: { token: string; nonce: string },
  deps: ControlPlaneDeps,
  log: (msg: string) => void
): Promise<void> {
  const chunks: Buffer[] = [];
  let total = 0;
  let done = false;
  // Set SYNCHRONOUSLY the moment we slice the first line, before the async
  // dispatch runs. Without this, a second `data` event arriving before
  // dispatchOp resolves would find `done` still false and trigger a SECOND
  // concurrent dispatch on the same connection (one request per connection is
  // the contract). `done` only flips after dispatch, so it can't guard this.
  let lineTaken = false;

  // Ends with the request (deadline, socket error or close) so work that outlives it, such as a
  // queued approval sheet, can tell the caller is gone and must not act (term.submit, #861).
  const requestEnded = new AbortController();
  const finish = (resp: Result<unknown>) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    requestEnded.abort();
    try {
      socket.end(JSON.stringify(resp) + '\n');
    } catch {
      socket.destroy();
    }
  };

  let timer = setTimeout(() => {
    finish({ ok: false, code: 'TIMEOUT', message: 'request timed out' });
  }, REQUEST_TIMEOUT_MS);

  const takeLine = (line: string) => {
    if (lineTaken) return;
    lineTaken = true;
    void processLine(line);
  };

  socket.on('data', (c: Buffer) => {
    if (done || lineTaken) return;
    total += c.length;
    if (total > MAX_REQUEST_BYTES) {
      finish({ ok: false, code: 'TOO_LARGE', message: 'request too large' });
      return;
    }
    chunks.push(c);
    // One request per connection: process the bytes up to the first newline.
    const buf = Buffer.concat(chunks);
    const nl = buf.indexOf(0x0a);
    if (nl === -1) return;
    takeLine(buf.subarray(0, nl).toString('utf8'));
  });
  socket.on('error', () => finish({ ok: false, code: 'SOCKET_ERR', message: 'socket error' }));
  socket.on('close', () => { done = true; clearTimeout(timer); requestEnded.abort(); });
  socket.on('end', () => {
    // No newline arrived but the client half-closed — treat the whole buffer as
    // the request line. Guarded by lineTaken so it never double-dispatches.
    if (!done && !lineTaken && chunks.length) takeLine(Buffer.concat(chunks).toString('utf8'));
  });

  const processLine = async (line: string) => {
    let parsed: ControlRequest;
    try {
      parsed = JSON.parse(line) as ControlRequest;
    } catch {
      finish({ ok: false, code: 'BAD_JSON', message: 'request was not valid JSON' });
      return;
    }
    const authd = authorizeRequest(
      parsed,
      expected,
      deps.isOrchestratorSession,
      deps.verifySessionCredential,
      deps.verifyProductServerCredential
    );
    if (!authd.ok) {
      log(`[control] refused ${String(parsed.op)}: ${authd.code}`);
      finish(authd);
      return;
    }
    if (LAUNCH_OPS.has(authd.op) || authd.op === 'term.submit') {
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, code: 'TIMEOUT', message: authd.op === 'team.launch'
        ? 'Squad launch timed out. Check Agents before retrying because the run may have started.'
        : 'request timed out' }), requestTimeoutMsForOp(authd.op));
    }
    if (['plugin.cli', 'plugin.install', 'plugin.update', 'plugin.outdated'].includes(authd.op)) {
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, code: 'TIMEOUT', message: 'plugin command timed out' }), PLUGIN_CLI_TIMEOUT_MS);
    }
    if (authd.caller === 'product-server' && authd.op === 'product.invoke' && authd.args.method === 'llmPrompts.customizeView') {
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, code: 'TIMEOUT', message: 'View suggestion timed out' }), VIEW_AI_BRIDGE_TIMEOUT_MS);
    }
    if (authd.op === 'plugin.toolApproval.request' && authd.caller === 'product-server') {
      const request = parsePluginToolApprovalRequest(authd.args);
      if (request.ok) {
        clearTimeout(timer);
        timer = setTimeout(() => finish({ ok: true, value: { approved: false, reason: 'timeout' } }), boundedApprovalTimerMs(request.value.timeoutMs));
      }
    }
    try {
      if (
        authd.caller === 'operator' &&
        !AGENT_ALLOWED_OPS.has(authd.op) &&
        !PLUGIN_CONTROL_OPS.has(authd.op) &&
        deps.confirmOperatorMutation != null &&
        !(await deps.confirmOperatorMutation(authd.op, authd.args))
      ) {
        finish({ ok: false, code: 'CANCELLED', message: 'operator confirmation was not granted' });
        return;
      }
      const result = await dispatchOp(authd.op, authd.args, deps, {
        class: authd.caller,
        sessionId: authd.callerSessionId
      }, { signal: requestEnded.signal, deadlineAt: Date.now() + requestTimeoutMsForOp(authd.op) });
      log(`[control] ${authd.caller} ${authd.op} → ${result.ok ? 'ok' : result.code}`);
      finish(result);
    } catch (err) {
      // Surface server-side faults in-app, not only on the wire — otherwise a
      // recurring op-handler failure is invisible in the app's own logs.
      const message = err instanceof Error ? err.message : String(err);
      log(`[control] op ${authd.op} threw: ${message}`);
      finish({ ok: false, code: 'INTERNAL', message });
    }
  };
}
