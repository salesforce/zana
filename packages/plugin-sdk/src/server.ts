import type { ProjectIcon } from '@zana-ai/zcc-domain';
import type { ProjectColor } from '@zana-ai/zcc-domain/project-colors';
import type { PluginSshConnections } from './ssh-connections.js';
export { sanitizeForPrompt } from './internal/prompt-text.js';
export type { PluginSshConnections, PluginSshConnectionProvider, PluginSshIdentity } from './ssh-connections.js';
export { PROJECT_ICONS, type ProjectIcon } from '@zana-ai/zcc-domain';
/**
 * Server-side plugin API — the `zcc` object handed to a plugin's server factory:
 * `export default function plugin(zcc: ZccPluginApi)`.
 *
 * Types only. The host implements this in `apps/server` PluginService.
 * Plugins are full-trust in the server process after install; they never
 * receive host-daemon tokens or signing keys.
 */

import {
  parsePluginAgentToolPresentation,
  type PluginAgentToolPresentation
} from './plugin-agent-tool-presentation.js';
import type {
  DispatchAdmissionContract,
  PluginCapabilityIntrospection,
  PluginInteractions,
  PluginThreadInteractions,
  ProjectTabAvailabilityContract,
  ToolSettledContract
} from './contracts.js';
export { PluginThreadInteractionError } from './contracts.js';
export type {
  PluginRelayedHumanActor, PluginThreadInteraction, PluginThreadInteractionErrorCode,
  PluginThreadInteractionResolution, PluginThreadInteractions
} from './contracts.js';

import type { PluginDatabaseBackup, PluginDatabaseBackupOptions } from './database-backup.js';

export {
  PLUGIN_DATABASE_BACKUP_DEFAULT_MAX_BYTES,
  PLUGIN_DATABASE_BACKUP_HARD_MAX_BYTES,
  PLUGIN_DATABASE_BACKUP_MARKER_TABLE,
  PLUGIN_DATABASE_BACKUP_NAME_PATTERN,
  PLUGIN_DATABASE_BACKUP_RETENTION,
  PluginDatabaseBackupError,
  normalizePluginDatabaseBackupOptions,
  type PluginDatabaseBackup,
  type PluginDatabaseBackupOptions
} from './database-backup.js';

export {
  PLUGIN_AGENT_STATUS_LABEL_MAX_CHARS,
  parsePluginAgentToolPresentation,
  type PluginAgentToolPresentation
} from './plugin-agent-tool-presentation.js';

export interface PluginLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export type PluginSettingDescriptor =
  | {
      type: 'string';
      label: string;
      description?: string;
      secret?: true;
      multiline?: true;
      default?: string;
    }
  | { type: 'boolean'; label: string; description?: string; default?: boolean }
  | {
      type: 'number';
      label: string;
      description?: string;
      default?: number;
      min?: number;
      max?: number;
    }
  | {
      type: 'select';
      label: string;
      description?: string;
      options: string[];
      default?: string;
    }
  | { type: 'project'; label: string; description?: string; default?: string };

export type PluginSettingValue = string | number | boolean;
export type PluginSettingDescriptors = Record<string, PluginSettingDescriptor>;

export interface PluginSettingsHandle {
  get(): Promise<Record<string, PluginSettingValue | undefined>>;
  onChange(listener: (next: Record<string, PluginSettingValue | undefined>) => void): void;
}

export interface PluginSettingsSnapshot {
  descriptors: Record<string, PluginSettingDescriptor>;
  values: Record<string, PluginSettingValue | undefined>;
}

export interface PluginSettings {
  define(descriptors: Record<string, PluginSettingDescriptor>): PluginSettingsHandle;
}

export interface PluginKvStorage {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<string[]>;
}

export interface PluginDatabaseStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes: number };
}

export interface PluginDatabase {
  runScript(sql: string): void;
  prepare(sql: string): PluginDatabaseStatement;
  /** Append-only. Already-applied statements are skipped on later plugin loads. */
  migrate(statements: readonly string[]): void;
  transaction<T>(fn: () => T): T;
}

export interface PluginStorage {
  /** Server-only device key, scoped to this installed plugin. Throws if protected storage is unavailable. */
  deviceKey(): Promise<Uint8Array>;
  kv: PluginKvStorage;
  database(): PluginDatabase;
  /**
   * Consistent online copy of this plugin's own database (SQLite backup API),
   * written atomically as a 0600 file under the plugin's data folder. Writes
   * made while it runs are either fully in the copy or not at all. One backup
   * runs at a time per plugin; later calls wait. The copy carries a
   * `_zcc_backup` marker row (see PLUGIN_DATABASE_BACKUP_MARKER_TABLE).
   */
  backupDatabase(options: PluginDatabaseBackupOptions): Promise<PluginDatabaseBackup>;
}

export interface PluginRpc {
  /** Methods prefixed with desktop. require a trusted desktop window. */
  method(name: string, handler: (args: unknown) => unknown | Promise<unknown>): void;
  /** Typed-contract twin of `method`. Handlers are registered by name; schema is advisory. */
  register(
    contract: unknown,
    handlers: Record<string, (args: never) => unknown>
  ): void;
}

export interface PluginRealtime {
  publish(event: string, payload: unknown): void;
}

export type PluginHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface PluginHttpRequest {
  method: PluginHttpMethod;
  path: string;
  query: Record<string, string>;
  body: unknown;
  /** Bounded raw body for binary uploads; JSON routes continue to receive `body`. */
  rawBody?: Uint8Array;
  headers?: Record<string, string>;
}

export interface PluginHttpResponse {
  status?: number;
  json?: unknown;
  body?: string | Uint8Array;
  headers?: Record<string, string>;
}

/** Values from a host file a bundled plugin declared in `zcc.sandbox.hostFiles`: only the declared keys, primitives only. */
export type PluginHostFileValue = string | number | boolean;

export interface PluginSandboxApi {
  /**
   * Read a file the host resolved for this plugin. Resolves `null` when the file does not exist (its writer is not
   * running) and rejects when it exists but is unusable. Bundled plugins only; others always reject.
   */
  hostFile(name: string): Promise<Record<string, PluginHostFileValue> | null>;
  /**
   * Ask the host to make one fixed local call a bundled plugin declared in `zcc.sandbox.hostServices`. The plugin holds
   * no token and needs no `net` grant: it names a service, an action and integer params, and the host builds the
   * request, adds the credential and returns parsed JSON. Rejects when the service, action or params are not declared.
   * Resolves `{ ok: false }` with `unavailable` (the service failed, timed out, was over the size cap or is busy) or
   * `disconnected` (its host file is missing or its credential was refused). Bundled plugins only; others always reject.
   */
  hostService(service: string, action: string, params?: Record<string, number>): Promise<PluginHostServiceResult>;
}

/** Outcome of `zcc.sandbox.hostService`. No status text, port, URL or header ever reaches the plugin. */
export type PluginHostServiceResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; reason: 'unavailable' | 'disconnected' };

export interface PluginHttp {
  /** Loopback URL for a route registered by this plugin, when the product server is listening. */
  localUrl?(path: string): string | null;
  route(
    method: PluginHttpMethod,
    path: string,
    handler: (request: PluginHttpRequest) => PluginHttpResponse | Promise<PluginHttpResponse>
  ): void;
}

export const PLUGIN_CLI_OUTPUT_MAX_BYTES = 1024 * 1024;

export interface PluginCliContext {
  pluginId: string;
  argv: string[];
  projectId?: string;
  threadId?: string;
  cwd?: string;
  signal?: AbortSignal;
}

export interface PluginCliResult {
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

export interface PluginCliCommandInfo {
  /** Also expose this verb as a root command when its name is unambiguous and unreserved. */
  topLevel?: boolean;
  name: string;
  summary: string;
  usage: string;
}

export interface PluginCliOutputLimitError {
  code: 'plugin_cli_output_too_large';
  message: string;
  maxBytes: number;
  stdoutBytes: number;
  stderrBytes: number;
  totalBytes: number;
}

export interface PluginCliExecutionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  error?: PluginCliOutputLimitError;
}

export interface PluginCliRegistration {
  name: string;
  summary: string;
  commands?: PluginCliCommandInfo[];
  run(argv: string[], ctx: PluginCliContext): PluginCliResult | Promise<PluginCliResult>;
}

export interface PluginCli {
  register(registration: PluginCliRegistration): void;
}

export type PluginThreadEventName =
  | 'thread.created'
  | 'thread.active'
  | 'thread.idle'
  | 'thread.failed'
  | 'thread.archived'
  | 'thread.deleted';

/** Bump when a breaking shape change lands on {@link PluginThreadEvent}; additive fields do not require a bump. */
export const PLUGIN_THREAD_EVENT_SCHEMA_VERSION = 1;

export interface PluginThreadEvent {
  /** Host-generated event id. Do not derive identity from event content. */
  id: string;
  /** {@link PLUGIN_THREAD_EVENT_SCHEMA_VERSION} at emission time, so a consumer can detect a future breaking shape change. */
  schemaVersion: number;
  /** Host-assigned, process-local ordering sequence. */
  sequence: number;
  /** Host clock timestamp in epoch milliseconds. */
  timestamp: number;
  name: PluginThreadEventName;
  /**
   * The thread record, or for a PTY session main has no thread binding for, the session id
   * (see `surface`); the same convention as native tool policy requests.
   */
  threadId: string;
  projectId?: string;
  /** Which execution surface produced the event: a Modern thread or a PTY terminal session. */
  surface?: 'modern' | 'pty';
  /** The PTY session id; present when `surface` is `pty`. */
  sessionId?: string;
  thread?: PluginSdkThreadSummary;
  lastAssistantText?: string | null;
  error?: string | null;
  /** The thread's harness/provider id (e.g. claude-code/codex/shell), when known. */
  providerId?: string;
  /** The model used for this turn/thread, when known. */
  model?: string;
  /** The reasoning-effort level for this turn/thread (e.g. medium/high), when known. */
  reasoningLevel?: string;
  /** Coarse execution mode — plan vs an actual agent run (see PORTABLE_EXECUTION_STATES). */
  executionState?: string;
  /** Whether the triggering turn/create input included an attachment. Presence only, never content. */
  hadAttachments?: boolean;
}

/** Input accepted by core before it adds trusted lifecycle metadata. */
export type PluginThreadEventInput = Omit<PluginThreadEvent, 'id' | 'schemaVersion' | 'sequence' | 'timestamp'>;

/**
 * Best-effort, observational completion of a native tool call (Claude/Codex,
 * PTY and Modern), correlated to {@link PluginToolPolicyRequest} by
 * `invocationId`. Subscribing with `events.on('tool.settled', ...)` is the opt-in
 * for metadata-only events. `outputPreview` (redacted, capped at 4 KiB) is
 * present only when the manifest declares `zcc.toolResults: 'preview'`, read at
 * activation. Delivery is fire-and-forget: no replay, and a missed event is not
 * retried.
 */
export type ToolSettledEvent = ToolSettledContract;

export interface PluginEvents {
  on(name: 'tool.settled', handler: (event: ToolSettledEvent) => void | Promise<void>): void;
  on(name: PluginThreadEventName, handler: (event: PluginThreadEvent) => void | Promise<void>): void;
}

/**
 * Host-owned dispatch identity exposed to admission handlers. Prompt content is
 * absent unless the plugin declares `zcc.promptAccess: true`; then `prompt`
 * carries redacted text capped at 32 KiB, a truncation flag, and the attachment
 * count (attachment content is never provided).
 */
export type PluginDispatchAdmissionRequest = DispatchAdmissionContract;

export interface PluginHooks {
  on(handler: (
    request: PluginDispatchAdmissionRequest
  ) => import('@zana-ai/zcc-domain').DispatchAdmissionDecision | Promise<import('@zana-ai/zcc-domain').DispatchAdmissionDecision>): void;
  /**
   * Register this plugin's native-tool-policy decision handler. Plugins must
   * declare `zcc.toolPolicy: true` beside `zcc.server`, and register during
   * activation before the host seals the active generation. Fires
   * for every native-provider (Claude/Codex) tool invocation on a thread this
   * plugin can see, before the tool's side effect starts. Only one handler per
   * plugin — same single-handler contract as {@link on}.
   */
  onToolPolicy(handler: (
    request: PluginToolPolicyRequest
  ) => PluginToolPolicyDecision | Promise<PluginToolPolicyDecision>): void;
}

/** Host-owned native-tool invocation identity exposed to policy handlers. Input is redacted (secrets stripped) before it ever reaches a plugin. */
export interface PluginToolPolicyRequest {
  invocationId: string;
  /**
   * The thread the call belongs to. For `surface: 'pty'` with no thread binding
   * this is the PTY session id, which is not a thread record: `getThread` finds
   * nothing for it. Use `sessionId` and `surface` to tell the cases apart.
   */
  threadId: string;
  /** The terminal session id for a `'pty'` call; absent on `'modern'`. */
  sessionId?: string;
  /** Which kind of agent session made the call. */
  surface?: 'pty' | 'modern';
  projectId: string;
  providerId: string;
  toolName: string;
  input: Record<string, unknown>;
}

/**
 * A tool policy's answer for one native tool call. `allow` means "no plugin
 * objects", never approval: the provider's own permission flow still decides.
 * `deny` blocks the call before it runs and its `reason` is shown to the
 * agent; a blank or ill-formed reason is replaced and reasons are capped at
 * 1024 characters.
 *
 * `ask` holds the call while the host shows `prompt` to the user and a human
 * decides. Only an explicit human allow lets the call continue (the provider's
 * own permission flow still decides after it); a deny, cancel, timeout, session
 * end, missing UI or any answer that is not from a human blocks it. The plugin
 * cannot answer its own ask. `timeoutMs` is clamped to 10000-120000 ms and
 * defaults to 60000 ms; `prompt` is plain text, capped at 2000 characters. An
 * agent may be held for that long, so use `ask` sparingly.
 */
export type PluginToolPolicyDecision =
  | { action: 'allow' }
  | { action: 'deny'; reason: string }
  | { action: 'ask'; prompt: string; timeoutMs?: number };

export interface PluginSdkThreadSummary {
  id: string;
  title?: string | null;
  titleFallback?: string | null;
  updatedAt?: number;
  deletedAt?: number | null;
  projectId: string;
  hostId: string;
  environmentId: string | null;
  providerId: string;
  status: string;
  originKind?: string | null;
  originPluginId?: string | null;
  visibility?: string;
  archivedAt?: number | null;
  /** Epoch ms the user pinned the thread, or null when it is not pinned. */
  pinnedAt?: number | null;
  createdAt?: number;
  parentThreadId?: string | null;
}

export interface PluginSdkThreadEventRow {
  createdAt?: number;
  seq: number;
  type: string;
  payload: unknown;
}

export interface PluginSdkThreadEventListArgs {
  threadId: string;
  /** Read events strictly before this sequence. */
  beforeSeq?: number;
  limit?: number;
  types?: readonly string[];
  order?: 'asc' | 'desc';
}

/**
 * Who a plugin-delivered message shows as in the thread (for example a bot
 * reply). The host stamps the calling plugin's id; this is display only.
 */
export interface PluginSdkMessageSource {
  kind: 'bot' | 'thread' | 'user' | 'routine' | 'job';
  /** Up to 80 characters. */
  label: string;
  /** `#rrggbb` accent. */
  color?: string;
  /** Thread the label links to. */
  threadId?: string;
  /** Short verb shown after the label, such as `replied`. Up to 80 characters. */
  detail?: string;
}

/** Sender attribution shared by `threads.send` and `threads.spawn`. */
export interface PluginSdkMessageAttribution {
  /** Renders the message as coming from this source instead of the user. */
  source?: PluginSdkMessageSource;
  /** Header the agent reads before the prompt; hidden from the thread view. Up to 500 characters. */
  agentContext?: string;
}

export interface PluginSdkThreadSendArgs extends PluginSdkMessageAttribution {
  threadId: string;
  prompt: string;
  visibility?: 'visible' | 'agent-only';
  mode?: 'start' | 'auto' | 'steer' | 'queue-if-active' | 'steer-if-active';
}

/** How `threads.spawn` picks a harness when no `providerId` is given. */
export type PluginSdkThreadSpawnHarness = 'project-default';

export interface PluginSdkThreadSpawnArgs extends PluginSdkMessageAttribution {
  projectId: string;
  /** Required unless deferFirstTurn creates an empty conversation. */
  prompt?: string;
  deferFirstTurn?: boolean;
  /**
   * Exact thread provider id. Wins over `harness`; an unknown id rejects.
   * With neither `providerId` nor `harness`, the host uses its first
   * registered provider (legacy behaviour, kept for older plugins).
   */
  providerId?: string;
  /**
   * `'project-default'`: run the project's effective AI harness, exactly as a
   * new agent launch would (Settings → AI Harness global default, then the
   * project's override), with the same AI-harness overrides (model, execution
   * state, native role, Codex sandbox/approval) mapped onto the thread. An
   * override the thread cannot honor rejects; explicit `model` /
   * `permissionMode` still win. A yolo/unrestricted default also implies
   * `permissionMode: 'full'` unless one is passed. Rejects with an actionable
   * message when no usable harness resolves; never falls back silently.
   */
  harness?: PluginSdkThreadSpawnHarness;
  parentThreadId?: string;
  title?: string;
  model?: string;
  reasoningLevel?: string;
  serviceTier?: string;
  hostId?: string;
  permissionMode?: 'accept-edits' | 'auto' | 'full';
  visibility?: 'visible' | 'hidden';
  environment?: import('@zana-ai/zcc-domain').SpawnEnvironmentChoice;
  pluginMetadata?: JsonObject;
}

export interface PluginSdkThreadOutput {
  output: string;
}

export interface PluginSdkExecutionOptions {
  model: string;
  reasoningLevel: string;
  permissionMode: string;
}

export interface PluginSdkEnvironment {
  id: string;
  projectId: string;
  hostId: string;
  path: string | null;
}

export interface PluginSdkFileReadArgs {
  hostId?: string;
  path: string;
  rootPath?: string;
  signal?: AbortSignal;
}

export interface PluginSdkFileReadResult {
  content: string;
  contentEncoding: 'utf8' | 'base64';
  sizeBytes: number;
}

export interface PluginSdkProviderInfo {
  id: string;
  /** Set on server-run providers. These do not require a connected machine. */
  placement?: 'server';
  displayName?: string;
  logoUrl?: string | null;
  icon?: string | null;
  strings?: { iconTint?: string | null };
  available: boolean;
  capabilities?: {
    permissionModes: string[];
    supportsServiceTier?: boolean;
  };
}

export interface PluginSdkProviderModel {
  id: string;
  model: string;
  supportedReasoningEfforts: Array<{ reasoningEffort: string }>;
}

export interface PluginSdkModelCatalog {
  models: PluginSdkProviderModel[];
  selectedOnlyModels: PluginSdkProviderModel[];
  modelLoadError: { providerId: string; code: string; detail?: string | null } | null;
}

export interface PluginSdkThreadIdArgs {
  threadId: string;
}

export interface PluginSdkAgentContextSeed {
  type: 'text';
  text: string;
  mentions: unknown[];
  visibility: 'agent-only';
}

export interface PluginSdkThreadForkArgs {
  threadId?: string;
  sourceThreadId?: string;
  sourceSeqEnd?: number;
  visibility?: 'visible' | 'hidden';
  workspace?: 'reuse' | 'isolated';
  agentContextSeed?: readonly PluginSdkAgentContextSeed[];
  title?: string;
}

export interface PluginSdkThreadListArgs {
  /** Ascending creation time and id by default. Use descending for the newest conversations first. */
  order?: 'asc' | 'desc';
  /** Exclusive key of the last returned row. Requires descending order and no nonzero offset. */
  before?: { createdAt: number; id: string };
  includeHidden?: boolean;
  originKind?: 'fork';
  originPluginId?: string;
  archived?: boolean;
  limit?: number;
  offset?: number;
}

export interface PluginSdkQueuedMessage {
  id: string;
}

/** A contributor requests its own local assistant, scoped to a registered record provider's reference. */
export interface PluginSdkRecordThreadArgs extends Pick<PluginSdkThreadSpawnArgs, 'projectId'|'hostId'|'providerId'|'model'|'harness'|'pluginMetadata'|'title'> {
  assistantId: string;
  page: import('@zana-ai/zcc-domain/thread-runtime').PluginPageContext;
  send?: { prompt: string; requestId: string };
}

export interface PluginSdkThreads {
  /** Files saved in the calling plugin's own conversations. Paths are relative to that thread's storage. */
  storageFiles?: {
    list(args: { threadId: string }): Promise<{ files: Array<{ path: string; name: string }>; truncated: boolean }>;
    open(args: { threadId: string; path: string }): Promise<void>;
  };
  /** Check sdk.capabilities.forThread for `thread-interactions` before using on older hosts. */
  readonly interactions: PluginThreadInteractions;
  recordConversation?(args: PluginSdkRecordThreadArgs): Promise<string | null>;
  spawn(args: PluginSdkThreadSpawnArgs): Promise<{ id: string }>;
  get(args: { threadId: string }): Promise<PluginSdkThreadSummary | null>;
  /** Defaults to 100 visible threads, including archives. At most 500 rows per page. */
  list(args?: PluginSdkThreadListArgs): Promise<PluginSdkThreadSummary[]>;
  /** Search visible saved threads by title/message, newest first, including archives unless filtered. */
  search(args: { query: string; archived?: boolean; limit?: number }): Promise<PluginSdkThreadSummary[]>;
  events: {
    list(args: PluginSdkThreadEventListArgs): Promise<PluginSdkThreadEventRow[]>;
  };
  /** Append a display-only message to a thread created by this plugin. Starts no model turn. */
  postMessage?(args: { threadId: string; text: string }): Promise<void>;
  /** Retry a display-only delivery with the same key and text in this thread. */
  postMessageOnce?(args: { threadId: string; text: string; requestId: string }): Promise<void>;
  /** True when `send` / `spawn` honor `source` and `agentContext`. Older hosts drop them. */
  readonly messageSources?: true;
  send(args: PluginSdkThreadSendArgs): Promise<{ id: string }>;
  stop(args: PluginSdkThreadIdArgs): Promise<{ ok: true }>;
  output(args: PluginSdkThreadIdArgs): Promise<PluginSdkThreadOutput>;
  defaultExecutionOptions(args: PluginSdkThreadIdArgs): Promise<PluginSdkExecutionOptions>;
  archive(args: PluginSdkThreadIdArgs): Promise<{ id: string }>;
  fork(args: PluginSdkThreadForkArgs | PluginSdkThreadIdArgs): Promise<{ id: string }>;
  unarchive(args: PluginSdkThreadIdArgs): Promise<{ id: string }>;
  getPluginMetadata(args: { threadId: string; pluginId?: string }): Promise<JsonObject>;
  updatePluginMetadata(args: {
    threadId: string;
    pluginId?: string;
    set?: JsonObject;
    remove?: readonly string[];
  }): Promise<JsonObject>;
  queuedMessages: {
    list(args: PluginSdkThreadIdArgs): Promise<PluginSdkQueuedMessage[]>;
    create(args: {
      threadId: string;
      input: unknown[];
      senderThreadId?: string;
    }): Promise<PluginSdkQueuedMessage>;
  };
}

export interface PluginSdkEnvironments {
  get(args: { environmentId: string }): Promise<PluginSdkEnvironment>;
  pullRequest(args: { environmentId: string }): Promise<{
    pullRequest: import('@zana-ai/zcc-domain').GitHostPullRequest | null;
    unavailableReason?: string;
  }>;
}

export interface PluginSdkFiles {
  /** Resolve a file opener's saved project/source/environment on its owner host. */
  readProject(args: { path: string; source: import('./app-contract.js').PluginFileOpenerSource }): Promise<PluginSdkFileReadResult & { sha256: string }>;
  writeProject(args: { path: string; source: import('./app-contract.js').PluginFileOpenerSource; content: string; expectedSha256: string | null }): Promise<
    { outcome: 'written'; sha256: string } | { outcome: 'conflict'; currentSha256: string | null }
  >;
  read(args: PluginSdkFileReadArgs): Promise<PluginSdkFileReadResult>;
  write(args: {
    hostId?: string; path: string; rootPath?: string; content: string;
    contentEncoding?: 'utf8' | 'base64'; createParents?: boolean;
  }): Promise<void>;
}

export type PluginSdkLibraryScope = 'project' | 'global';

export interface PluginSdkLibraryDoc {
  id: string;
  relPath: string;
  title: string;
  summary?: string;
  tags?: string[];
  scope: PluginSdkLibraryScope;
  projectId?: string;
}

export interface PluginSdkLibraryListArgs {
  projectId?: string;
  hostId?: string;
}

export interface PluginSdkLibraryReadArgs {
  scope: PluginSdkLibraryScope;
  relPath: string;
  projectId?: string;
  hostId?: string;
}

export interface PluginSdkLibraryWriteArgs {
  scope: PluginSdkLibraryScope;
  relPath: string;
  content: string;
  expectedSha256?: string;
  projectId?: string;
  hostId?: string;
}

export interface PluginSdkLibrary {
  list(args?: PluginSdkLibraryListArgs): Promise<PluginSdkLibraryDoc[]>;
  read(
    args: PluginSdkLibraryReadArgs
  ): Promise<{ ok: true; content: string; sha256?: string } | { ok: false; message: string }>;
  write(args: PluginSdkLibraryWriteArgs): Promise<{ ok: true; sha256?: string } | { ok: false; message: string }>;
}

export type PluginProviderUsageResult = { supported: false } | { supported: true; usage:
  { status: 'ok'; accountEmail: string | null; planLabel: string | null; windows: Array<{label: string; usedPercent: number; resetsAt: string | null}> } |
  {status: 'not_installed' | 'unauthenticated' | 'expired'} | {status: 'error'; message: string} };

export interface PluginSdkProviders {
  usage(args: { providerId: string; hostId: string }): Promise<PluginProviderUsageResult>;
  list(args?: { environmentId?: string }): Promise<PluginSdkProviderInfo[]>;
  models(args: { environmentId?: string; hostId?: string; providerId: string }): Promise<PluginSdkModelCatalog>;
}

export interface PluginSdkInboxPushArgs {
  projectId: string;
  comments: string;
  /** Offer an editable agent draft seeded with the Inbox message. */
  offerAgentFix?: true;
  /** Priority Inbox item. The user's desktop notification settings still apply. */
  notify?: 'loud';
  /** Retry the same delivery once per plugin and Project while its entry exists. */
  requestId?: string;
}

export interface PluginSdkInbox {
  push(args: PluginSdkInboxPushArgs): Promise<{ id: string }>;
  /** Read-only, explicitly scoped to registered Projects; never marks entries read. */
  search(args: PluginSdkInboxSearchArgs): Promise<PluginSdkInboxSearchResult>;
  /** Read only a document attached to the named inbox entry. */
  read(args: { projectIds: string[]; entryId: string; documentIndex?: number }): Promise<PluginSdkInboxReport>;
}

export interface PluginSdkInboxSearchArgs {
  projectIds: string[];
  query?: string;
  before?: string;
  limit?: number;
  unreadOnly?: boolean;
  reportsOnly?: boolean;
}
export interface PluginSdkInboxEntry {
  id: string;
  ts: number;
  projectId: string;
  projectName: string;
  subject: string;
  comments: string;
  documents: number;
  unread: boolean;
}
export interface PluginSdkInboxSearchResult {
  entries: PluginSdkInboxEntry[];
  hasMore: boolean;
  nextBefore?: string;
}
export interface PluginSdkInboxReport extends PluginSdkInboxEntry {
  documentIndex?: number;
  content: string;
  truncated: boolean;
}
export interface PluginSdkAssistant {
  readonly models?: readonly ('haiku' | 'gpt-5.4-mini')[];
  /** Bounded text-only inference, without agent tools or Project access. */
  complete(args: { instructions: string; prompt: string; model?: 'haiku' | 'gpt-5.4-mini'; signal?: AbortSignal }): Promise<{ text: string }>;
}

export interface PluginSdkProject {
  /** Host attestation that this path belongs to the local execution host. Absence means unknown. */
  local?: boolean;
  icon?: ProjectIcon;
  /** Palette color only (see `PROJECT_COLORS`); absent when unset or not a palette value. */
  color?: ProjectColor;
  /** Host-owned marker for the built-in Default Project; independent of its name. */
  quickAgent?: boolean;
  id: string;
  name: string;
  path?: string;
  /** Enrolled machines with a registered checkout. The Project default is marked explicitly. */
  executionMachines?: PluginSdkProjectMachine[];
}

export interface PluginSdkProjectMachine {
  id: string;
  name: string;
  connected: boolean;
  isDefault: boolean;
}

export interface PluginSdkProjects {
  list(): Promise<PluginSdkProject[]>;
  /** Persist a project glyph from PROJECT_ICONS. Circle restores the ordinary dot. */
  setIcon(args: { projectId: string; icon: ProjectIcon }): Promise<void>;
}

export interface PluginPeerRequest {
  peerId: string;
  body: unknown;
  scope: string;
  grantEpoch: number;
  signal: AbortSignal;
  /** Fence a synchronous transaction against revocation; callback must not await. */
  commitSync<T>(commit: () => T extends PromiseLike<unknown> ? never : T): Promise<T>;
}

/** Pair-authorized app identities. Enrollment alone never grants plugin access. */
export interface PluginPeerGrant {
  id: string;
  pairId: string;
  proposalId: string;
  scope: string;
  grantEpoch: number;
}

export interface PluginEnrolledPeer {
  id: string;
  hostId: string;
  name: string;
  connected: boolean;
}


export type PluginInvitationState = 'open' | 'redeeming' | 'reserved' | 'consented' | 'connecting' | 'ready' | 'denied' | 'cancelled' | 'expired' | 'failed';
export type PluginInvitationDecision = 'pending' | 'approved' | 'denied';
/**
 * Stable, secret-free failure codes. The `ssh_*` codes mean the secure shell (SSH) link between the two computers
 * cannot be set up: Zana's connection service could not start on the inviting computer, it is unreachable, it refused the key or the
 * forwarding, or its host key changed.
 */
export type PluginInvitationReason =
  | 'invalid_invitation' | 'own_invitation' | 'wrong_plugin' | 'expired' | 'denied' | 'cancelled'
  | 'already_redeemed' | 'already_connected' | 'attempt_limit' | 'identity_mismatch' | 'unreachable' | 'not_found' | 'capacity' | 'replay'
  | 'stale_generation' | 'owner_proof_required' | 'not_ready' | 'fenced' | 'unavailable' | 'unknown_connection' | 'use_unavailable'
  | 'ssh_remote_login_off' | 'ssh_unreachable' | 'ssh_auth_refused' | 'ssh_forwarding_refused' | 'ssh_host_key_mismatch';

/** Redacted projection of one of this plugin's invitations. Never carries a token, key, locator or credential. */
export interface PluginInvitationStatus {
  invitationId: string;
  role: 'inviter' | 'redeemer';
  scope: string;
  state: PluginInvitationState;
  reason?: PluginInvitationReason;
  localFingerprint: string;
  /** The other computer once discovered; `fingerprint` is for out-of-band confirmation. */
  peer?: { instanceId: string; name: string; fingerprint: string };
  inviterDecision: PluginInvitationDecision;
  redeemerDecision: PluginInvitationDecision;
  pairingId?: string;
  generation: number;
  expiresAt: number;
  consentExpiresAt?: number;
}

/** Transport state of one invitation-founded peer link. Secret-free. */
export interface PluginPeerLink {
  pairingId: string;
  peerInstanceId: string;
  /** The peer's display name from pairing. Absent on links made before names were kept: fall back to another label, never show the id. */
  peerName?: string;
  scope: string;
  role: 'inviter' | 'redeemer';
  phase: 'pending' | 'exchanged' | 'enrolled' | 'linked' | 'failed' | 'removed';
  state: 'connected' | 'reconnecting' | 'disconnected';
  reason?: 'ssh-down' | 'credential-expired' | 'peer-offline' | 'paused' | 'revoked';
  failure?: 'expired' | 'fenced' | 'conflict' | 'unreachable';
  retryInMs?: number;
  /** @deprecated Never set: a link rides an SSH tunnel with a per-link key that has no expiry; it is rotated by `reconnectPeer`. */
  credentialExpiresAt?: number;
}

/** `label` is 1-40 characters, `detail` at most 200; no control characters. `attention` renders amber. */
export interface PluginPeerLinkNote {
  state: 'ok' | 'attention';
  label: string;
  detail?: string;
}

/** Opaque id of a connected computer; stable for the life of the connection. */
export type PeerComputerId = string;

/** One computer connected to this one. Carries nothing about other plugins' uses, keys or addresses. */
export interface PeerConnection {
  computerId: PeerComputerId;
  /** Display label only; two computers can share it. */
  hostname: string;
  state: 'connected' | 'reconnecting' | 'disconnected';
  /** True once the owner approved this plugin's use of the connection. */
  usedByThisPlugin: boolean;
}

/**
 * Core-owned computer connections. A plugin sees every connected computer, asks to use one, and cleans up when one
 * is being removed. Optional on older hosts. Failures use the fixed `PluginInvitationReason` codes.
 */
export interface PluginSdkPeerConnections {
  /** Every connected computer, including ones no plugin uses yet. */
  list(args?: { signal?: AbortSignal }): Promise<PeerConnection[]>;
  /** Ask the owner to let this plugin use the connection. `pending` until both computers' owners have decided. */
  requestUse(computerId: PeerComputerId, args?: { signal?: AbortSignal }): Promise<{ status: 'pending' | 'approved' | 'denied' }>;
  /** Stop this plugin's use. A recent successful transfer gets a core-owned Stop anyway confirmation. The connection always stays; only the owner removes it in Settings. */
  stopUsing(computerId: PeerComputerId, args?: { signal?: AbortSignal }): Promise<void>;
  /** Called after any connection changes, with the current list. Returns the unsubscribe; released when the plugin stops. */
  onChange(callback: (connections: PeerConnection[]) => void): () => void;
  /**
   * One handler per plugin. Runs when the owner removes a connection, in parallel with other plugins' handlers, and
   * is given 5 seconds. A throw or timeout never blocks the removal: the owner is offered Retry or Remove anyway.
   * Make the handler idempotent. Returns the unsubscribe.
   */
  onConnectionRemoving(handler: (computerId: PeerComputerId) => Promise<void>): () => void;
  /** Short status (at most 200 characters) shown beside this plugin's use. `null` clears. In memory only. */
  setStatus(computerId: PeerComputerId, note: string | null): void;
}

export interface PluginSdkPeers {
  /** Core-owned connections. Absent on older hosts. */
  connections?: PluginSdkPeerConnections;
  localIdentity(): Promise<{ id: string }>;
  /**
   * This plugin's app-level storage epoch, held by core outside the plugin's data folder so restoring or copying
   * that folder cannot roll it back. `null` when this host cannot provide the fence. Optional on older hosts.
   */
  storageEpoch?(): Promise<number | null>;
  /** Compare-and-advance the storage epoch by one; rejects when `expected` is not current. Optional on older hosts. */
  advanceStorageEpoch?(expected: number): Promise<number>;
  /** Verified reachable app/host mappings, not plugin grants or credentials. */
  enrolled(args?: { signal?: AbortSignal }): Promise<PluginEnrolledPeer[]>;
  features(): Promise<{ lifecycle: boolean; introductions: boolean; installer: boolean; /** Absent on older hosts. */ invitations?: boolean }>;
  /** Core verifies mutual execution enrollment. Domain consent remains the plugin's responsibility. */
  enable(peerId: string, args: { scope: string; signal?: AbortSignal }): Promise<PluginPeerGrant>;
  /** Releases this plugin scope's use of the peer's link. The link itself stays (zero uses is normal); the owner removes it in Settings. */
  revoke(peerId: string, args: { scope: string }): Promise<void>;
  /*
   * Invitations: optional because older hosts lack them (test `typeof peers.createInvitation === 'function'`).
   * Every call is bound to the calling plugin; a plugin only sees its own invitations and links. Errors carry fixed,
   * secret-free messages. The token is returned once, by `createInvitation`, and never again.
   */
  /**
   * Open a one-time invitation for `scope`, valid for 10 minutes. Refuses with an `ssh_*` reason when this computer
   * cannot accept the SSH link (for example its connection service could not start). A second invitation between the same two apps is refused with `already_connected` while a link exists.
   */
  createInvitation?(args: { scope: string; signal?: AbortSignal }): Promise<{ invitationId: string; token: string; expiresAt: number; code: string }>;
  /**
   * Redeem a pasted token. `code` is the approval code the inviter's owner reads aloud; it unseals the invitation's
   * bootstrap seed, so a token on its own cannot connect. Re-pasting the same token (with the same code) resumes the same attempt.
   */
  redeemInvitation?(args: { token: string; code: string; signal?: AbortSignal }): Promise<PluginInvitationStatus>;
  /** `refresh` makes a redeemer poll the inviter now instead of waiting for backoff, at most once per 10 s per invitation (else the stored status). */
  invitationStatus?(args: { invitationId: string; refresh?: boolean; signal?: AbortSignal }): Promise<PluginInvitationStatus>;
  /** Newest first, bounded. */
  listInvitations?(args?: { limit?: number; signal?: AbortSignal }): Promise<PluginInvitationStatus[]>;
  /** The core-rendered approval sheet for a reserved invitation; pass it to `experimental_requestApproval`. */
  invitationApproval?(args: { invitationId: string; signal?: AbortSignal }): Promise<PluginApprovalRequest>;
  /** `approved` needs `ownerProof` (the single-use token from that sheet); `denied` needs none. */
  decideInvitation?(args: { invitationId: string; decision: 'approved' | 'denied'; ownerProof?: string; signal?: AbortSignal }): Promise<PluginInvitationStatus>;
  /** Owner cancel; no proof needed. Idempotent. */
  cancelInvitation?(args: { invitationId: string; signal?: AbortSignal }): Promise<void>;
  /** Transport state of this plugin's invitation-founded links, optionally for one peer. */
  peerLinks?(args?: { peerId?: string; signal?: AbortSignal }): Promise<PluginPeerLink[]>;
  /**
   * Attach a short status to one of this plugin's peer links; core shows it beside this plugin's row in Settings → Peers.
   * `note: null` clears it. Refused (`not_found`) unless this plugin owns a link to `peerId` in `scope`. In memory only:
   * dropped when the plugin stops or the link/use goes, so re-report on every poll. Optional on older hosts.
   */
  setPeerLinkNote?(peerId: string, args: { scope: string; note: PluginPeerLinkNote | null; signal?: AbortSignal }): Promise<void>;
  /** Rotate the link credential (a fresh forward-only join code over the live link) and reopen the link. Linked peers only. */
  reconnectPeer?(peerId: string, args?: { signal?: AbortSignal }): Promise<PluginPeerLink[]>;
  /** Queue a scoped introduction; does not install or enroll a daemon. Both peers need current grants. */
  introduce(peerId: string, args: { sponsorPeerId: string; scope: string; signal?: AbortSignal }): Promise<{ introductionId: string; status: 'pending' | 'complete' | 'blocked' }>;
  list(args?: { signal?: AbortSignal }): Promise<Array<{ id: string; name: string; scope: string; grantEpoch: number; connected: boolean }>>;
  call(peerId: string, method: string, body: unknown, args?: { signal?: AbortSignal; timeoutMs?: number; scope?: string }): Promise<unknown>;
  /** Register a private, pair-authenticated peer protocol method. */
  handle(method: string, handler: (request: PluginPeerRequest) => unknown | Promise<unknown>): void;
}

export interface PluginSdk {
  experimental_promptHistory: {
    list(args: { scope: 'thread' | 'project' | 'all'; threadId?: string; projectId?: string; cursor?: string; query?: string }): Promise<{
      entries: Array<{id:string; createdAt:number; input: import('@zana-ai/zcc-domain/thread-runtime').PromptInput[]; threadId:string; projectId:string; hostId:string; sequence:number}>;
      nextCursor: string | null;
    }>;
  };
  system: { defaultHost(): Promise<{ id: string } | null> };
  /** Enrolled machine identity only; no host credentials or connection metadata. */
  hosts: {
    /** Execution machines only (Settings → Machines). Forward-only peer links never appear here. */
    list(args?: { signal?: AbortSignal }): Promise<Array<{ id: string; name: string }>>;
  };
  peers: PluginSdkPeers;
  threads: PluginSdkThreads;
  inbox: PluginSdkInbox;
  assistant: PluginSdkAssistant;
  projects: PluginSdkProjects;
  environments: PluginSdkEnvironments;
  files: PluginSdkFiles;
  library: PluginSdkLibrary;
  providers: PluginSdkProviders;
  /** This plugin's own AI-harness overrides; the host binds the plugin id. */
  harnessRouting: PluginHarnessRoutingApi;
  experimental_desktopBrowsers: PluginSdkDesktopBrowsers;
  /** Lists and subscribes to CLI Agent records and, with the `zcc.cliAgents` manifest declaration, can insert or submit prompt text (gated by grant, kill switch and rate limits). Global read; see {@link PluginSdkCliAgents}. */
  cliAgents: PluginSdkCliAgents;
  capabilities: PluginCapabilityIntrospection;
}

/** Renderer-safe per-family harness metadata (targets, profiles, availability). */
export type HarnessRoutingDescriptor = import('@zana-ai/zcc-domain/harness-adapter').HarnessAdapterDescriptor;

/**
 * Where a plugin harness override lives. `default-project` is the built-in
 * Default Project (where project-less work runs); the host resolves it.
 */
export type HarnessOverrideScope =
  | { kind: 'global' }
  | { kind: 'default-project' }
  | { kind: 'project'; projectId: string };

export type HarnessRoutingCheckResult = { ok: true } | { ok: false; reason: string };

/**
 * A plugin's AI-harness overrides, stored per scope under the plugin's own id
 * and kept apart from Core's `harnessRouting`. `write` re-runs `check` and
 * rejects an invalid value; `null` clears the scope.
 */
export interface PluginHarnessRoutingApi {
  descriptors(input?: { projectId?: string; hostId?: string }): Promise<HarnessRoutingDescriptor[]>;
  read(scope: HarnessOverrideScope): Promise<PluginHarnessOverride | null>;
  write(scope: HarnessOverrideScope, value: PluginHarnessOverride | null): Promise<void>;
  check(scope: HarnessOverrideScope, value: PluginHarnessOverride): Promise<HarnessRoutingCheckResult>;
}

/**
 * One scope's override: per-harness rows (Core's routing shape) plus an
 * optional `defaultHarness` that runs the plugin's agents on that harness
 * instead of the project's default. Narrower scopes win per field: the
 * harness choice and each harness row resolve independently.
 */
export type PluginHarnessOverride = import('@zana-ai/zcc-domain/product').PluginHarnessOverrideV1;

export interface PluginSdkDesktopBrowserScope {
  hostId: string;
  instanceId: string;
  generation: string;
  threadId: string;
}

export interface PluginSdkDesktopBrowserTab {
  tabId: string;
  threadId?: string;
  url?: string;
  title?: string;
  profile: { kind: 'personal' } | { kind: 'automation'; id: string };
  control?: { leaseId: string } | null;
}

/** Agent state as tracked by the desktop. `done` is part of the union but no provider produces it today. */
export type CliAgentState = 'working' | 'blocked' | 'done' | 'idle' | 'waiting' | 'unknown';

/**
 * One CLI Agent session. `status` is the process lifecycle; `state` is the tracked turn state
 * (see the state table in the SDK reference). Remote and standalone hosts report
 * `stateSource: 'unavailable'` and no `state`.
 */
export interface CliAgentRecord {
  id: string;
  projectId: string;
  hostId?: string;
  profile: string;
  title?: string;
  status: 'starting' | 'running' | 'exited';
  pid?: number;
  /** Provider-owned conversation id. Absent while `providerSessionIdState` is `pending` or `unsupported`. */
  providerSessionId?: string;
  /** Informational open set (`claude`, `codex`, `opencode`, `native`). To resume, pass `profile` and the id. */
  providerSessionIdKind?: string;
  providerSessionIdState?: 'pending' | 'detected' | 'unsupported';
  /** Model named on the launch command line (at most 128 chars). Absent = profile default or unknown; never the live model. */
  launchModel?: string;
  /** Epoch ms the session was created. */
  createdAt?: number;
  state?: CliAgentState;
  stateSource?: 'tracked' | 'unavailable';
  /** HEURISTIC: the user probably left a half-typed line in the prompt. Live sessions only. */
  draftPending?: boolean;
  /** Epoch ms of the last real key input; absent when nobody has typed. Live sessions only. */
  lastKeyInputAt?: number;
  /** STICKY: text may sit in the prompt and no Return/Ctrl-C has cleared it. Submitting is refused while true. */
  inputDirty?: boolean;
  exitCode?: number;
}

/**
 * `snapshot` events come first on every subscription (one per existing agent); the rest are deltas.
 * `seq` is a per-process delivery counter: it orders delivery, it is not a resume cursor.
 * `exited` is terminal for an id; later `state` events for it are dropped.
 */
export interface CliAgentEvent {
  type: 'snapshot' | 'created' | 'state' | 'providerSessionId' | 'updated' | 'exited';
  agent: CliAgentRecord;
  previousState?: CliAgentState;
  seq: number;
}

/** Handle returned by `sdk.cliAgents.subscribe`. */
export interface CliAgentSubscription {
  dispose(): void | Promise<void>;
}

/**
 * Failure codes of `sdk.cliAgents.insertText/submitText`. The thrown `Error` carries `code` plus, where relevant,
 * `index`/`codepoint`/`reason` (INVALID_TEXT, never the character), `retryAfterMs` (RATE_LIMITED, RECONNECTING,
 * APPROVAL_BUSY) and `reason` (AGENT_BUSY). The message never contains the text.
 */
export type CliAgentWriteErrorCode =
  | 'PERMISSION_DENIED' | 'BAD_ARGS' | 'NOT_FOUND' | 'INVALID_TEXT' | 'TEXT_TOO_LONG' | 'DRAFT_PENDING'
  | 'SESSION_BUSY' | 'RECONNECTING' | 'RATE_LIMITED' | 'AGENT_BUSY' | 'WRITE_FAILED' | 'PARTIAL'
  | 'HOST_UNSUPPORTED' | 'ADMISSION_REFUSED' | 'APPROVAL_DENIED' | 'APPROVAL_TIMEOUT' | 'APPROVAL_BUSY'
  | 'APPROVAL_UNAVAILABLE' | 'UNAVAILABLE';

/** The `Error` shape `insertText`/`submitText` reject with. */
export interface CliAgentWriteError extends Error {
  code: CliAgentWriteErrorCode;
  index?: number;
  codepoint?: number;
  reason?: string;
  retryAfterMs?: number;
  max?: number;
  length?: number;
}

export interface PluginSdkCliAgents {
  /**
   * Insert text into an agent's prompt without sending it (no replace or clear). The text goes in at the prompt's
   * current cursor position: the end of an empty prompt, but if the user's cursor is mid-text it can split their
   * existing draft. The user presses Enter. Text must be a single line (multi-line is refused for now). Only Claude
   * Code sessions are supported; other harnesses reject with AGENT_BUSY (reason `harness_unsupported`). Needs
   * `"cliAgents": ["insert"]` under `zcc` in package.json. `projectId` must be the agent's
   * Project (`get(id)` returns it); a wrong Project and an unknown session both reject with NOT_FOUND. Up to 16,000
   * characters, 30 calls a minute per session. Rejects with a {@link CliAgentWriteError}.
   */
  insertText(id: string, text: string, args: { projectId: string }): Promise<{ inserted: true; draftWasPending: boolean }>;
  /**
   * Send one line to an agent after the user approves it in a sheet Zana draws from this exact text (once per
   * call, never remembered). Resolves after the user answers and Zana writes, which can take up to two minutes.
   * Needs `"cliAgents": ["submit"]`. Single line, up to 2,000 characters, 5 calls a minute, one open sheet at a
   * time. Refused while the user has typed or inserted text and not pressed Enter (DRAFT_PENDING).
   */
  submitText(id: string, text: string, args: { projectId: string }): Promise<{ submitted: true }>;
  /** False when `submitText` cannot work now: not declared, switched off, or no desktop connected (web, mobile, headless). In an isolated plugin worker the result arrives as a promise. */
  canSubmit(): boolean | Promise<boolean>;
  /** Newest first, default 200, max 1000. Includes exited agents while the desktop retains them. Global read: `projectId` is a filter, not confinement. */
  list(args?: { projectId?: string; limit?: number; signal?: AbortSignal }): Promise<CliAgentRecord[]>;
  get(id: string, args?: { signal?: AbortSignal }): Promise<CliAgentRecord | null>;
  /**
   * Snapshot-then-deltas, best effort. At most 32 live subscriptions per plugin. A burst past 200
   * queued events drops the oldest and reports `events dropped (n)` through `onError`.
   * Always `await` the result: in an isolated plugin worker every host call crosses a process boundary, so the
   * handle arrives as a promise and its `dispose()` may return one.
   */
  subscribe(args: {
    projectId?: string;
    onEvent(event: CliAgentEvent): void | Promise<void>;
    onError(error: Error): void;
  }): CliAgentSubscription | Promise<CliAgentSubscription>;
}

export interface PluginSdkDesktopBrowsers {
  listInstances(input: { hostId: string }): Promise<{
    instances: Array<{ instanceId: string; generation: string; label: string; hostId: string }>;
  }>;
  listTabs(input: PluginSdkDesktopBrowserScope): Promise<{ tabs: PluginSdkDesktopBrowserTab[] }>;
  createTab(
    input: PluginSdkDesktopBrowserScope & { url?: string; presentation?: 'hidden' | 'reveal' }
  ): Promise<{ tab: PluginSdkDesktopBrowserTab }>;
  acquireControl(
    input: PluginSdkDesktopBrowserScope & {
      tabIds: string[];
      controllerLabel: string;
      ttlMs?: number;
      allowPersonal?: boolean;
    }
  ): Promise<{
    hostId: string;
    instanceId: string;
    generation: string;
    threadId: string;
    leaseId: string;
    tabIds: string[];
    controllerLabel: string;
    expiresAt: number;
  }>;
  openConnection(
    input: PluginSdkDesktopBrowserScope & { leaseId: string }
  ): Promise<{ hostId: string; wsEndpoint: string; expiresAt: number }>;
  releaseControl(input: PluginSdkDesktopBrowserScope & { leaseId: string }): Promise<{ ok: true }>;
  revealTab(input: PluginSdkDesktopBrowserScope & { tabId: string }): Promise<{ ok: true }>;
  closeTab(input: PluginSdkDesktopBrowserScope & { tabId: string }): Promise<{ ok: true }>;
  captureTab(input: PluginSdkDesktopBrowserScope & { tabId: string }): Promise<{ base64: string; mimeType: string }>;
  listImportSources(input: {
    hostId: string;
    instanceId: string;
    generation: string;
  }): Promise<{ sources: unknown[] }>;
  importCookies(input: {
    hostId: string;
    instanceId: string;
    generation: string;
    sourceId: string;
    sourceProfileDirectory: string;
    profile?: { kind: 'personal' } | { kind: 'automation'; id: string };
  }): Promise<unknown>;
  subscribe(
    input: PluginSdkDesktopBrowserScope & {
      onChange: (result: { tabs: PluginSdkDesktopBrowserTab[] }) => void;
      onError: (error: Error) => void;
    }
  ): { dispose(): void };
}

export interface PluginHostClient {
  experimental_onSignal(signal: string, handler: (event: { readonly hostId: string; readonly payload: unknown }) => void | Promise<void>): () => void;
  call(
    method: string,
    input?: unknown,
    options?: { hostId?: string; signal?: AbortSignal; timeoutMs?: number }
  ): Promise<unknown>;
  experimental_onWorkerExit(
    handler: (event: { readonly hostId: string }) => void | Promise<void>
  ): () => void;
}

export interface PluginHostApi {
  experimental_call(method: string, input?: unknown): Promise<unknown>;
  projectCall(request: import('@zana-ai/zcc-domain').HostRpcContract): Promise<import('@zana-ai/zcc-domain').HostRpcResultContract>;
  experimental_client(args?: { contract?: unknown }): PluginHostClient;
}

export interface PluginAgentToolContext {
  /** Host-resolved; false when the controlling user cannot see desktop UI. */
  desktopPresentation?: boolean;
  threadId: string;
  projectId: string;
  signal: AbortSignal;
}

export interface PluginAgentToolRegistration {
  /** Hide/gate desktop-only tools, or gate the listed top-level action values. */
  desktopOnly?: boolean | readonly string[];
  /** Keep this tool directly available on providers that can defer tool loading. */
  alwaysListed?: true;
  /** Explicitly opt this read-only tool into programs under a short, stable namespace. */
  programNamespace?: string;
  name: string;
  description: string;
  /**
   * Zod schema (validated per call) or a JSON-schema object. Preferred over
   * `inputSchema`.
   */
  parameters?: unknown;
  /** @deprecated Alias for `parameters`. */
  inputSchema?: unknown;
  /** Optional usage snippet appended to the session when this tool is selected. */
  instructions?: string;
  presentation?: PluginAgentToolPresentation;
  execute(input: unknown, ctx: PluginAgentToolContext): unknown | Promise<unknown>;
}

/** Stored record after `registerTool` — JSON schema plus parse/execute. */
export interface PluginAgentToolRecord {
  /** Hide/gate desktop-only tools, or gate the listed top-level action values. */
  desktopOnly?: boolean | readonly string[];
  /** Keep this tool directly available on providers that can defer tool loading. */
  alwaysListed?: true;
  /** Explicitly opt this read-only tool into programs under a short, stable namespace. */
  programNamespace?: string;
  name: string;
  description: string;
  presentation: PluginAgentToolPresentation | null;
  instructions: string | null;
  inputSchema: unknown;
  parse(input: unknown): { ok: true; value: unknown } | { ok: false; error: string };
  execute(input: unknown, ctx: PluginAgentToolContext): unknown | Promise<unknown>;
}

export function enforcePluginCliOutputLimit(result: PluginCliResult): PluginCliExecutionResult {
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const stdoutBytes = utf8ByteLength(stdout);
  const stderrBytes = utf8ByteLength(stderr);
  const totalBytes = stdoutBytes + stderrBytes;
  if (totalBytes <= PLUGIN_CLI_OUTPUT_MAX_BYTES) {
    return { exitCode: result.exitCode, stdout, stderr };
  }
  return {
    exitCode: 1,
    stdout: '',
    stderr: '',
    error: {
      code: 'plugin_cli_output_too_large',
      message: `plugin CLI output is ${totalBytes} bytes, exceeding the ${PLUGIN_CLI_OUTPUT_MAX_BYTES}-byte limit. Narrow the query, request a smaller page, or use a file/streaming command.`,
      maxBytes: PLUGIN_CLI_OUTPUT_MAX_BYTES,
      stdoutBytes,
      stderrBytes,
      totalBytes
    }
  };
}

function utf8ByteLength(value: string): number {
  const encoder = new TextEncoder();
  const chunkChars = 16 * 1024;
  let bytes = 0;
  for (let start = 0; start < value.length;) {
    let end = Math.min(start + chunkChars, value.length);
    if (end < value.length && isHighSurrogate(value.charCodeAt(end - 1))) end -= 1;
    bytes += encoder.encode(value.slice(start, end)).byteLength;
    start = end;
  }
  return bytes;
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

export interface PluginProcessSpawnOptions {
  /** Absolute working directory. */
  cwd?: string;
  /** Extra environment, merged over the server's. */
  env?: Record<string, string>;
}

export interface PluginProcessHandle {
  readonly pid: number;
  /** Exit code, or `null` when the child was killed by a signal, failed after start, or the plugin stopped. */
  readonly exited: Promise<number | null>;
}

/**
 * Host-tracked child processes. Each child runs in its own process group with output discarded and no shell.
 * The host stops every live child (SIGTERM, a short wait, then SIGKILL of the group) when the plugin is disposed,
 * deactivated, or its worker crashes. At most 8 children per plugin may be live. On Windows there are no process
 * groups, so only the direct child is stopped. A raw `node:child_process` spawn is NOT tracked and is never reaped.
 */
export interface PluginProcess {
  spawn(command: string, args: string[], options?: PluginProcessSpawnOptions): Promise<PluginProcessHandle>;
}

export interface PluginBackground {
  service(name: string, start: () => void | (() => void) | Promise<void | (() => void)>): void;
  schedule(cron: string, job: () => void | Promise<void>): void;
  schedule(name: string, cron: string, job: () => void | Promise<void>): void;
}

/** One variable a plugin asks the host to set for sessions that run on non-primary machines. */
export interface PluginRemoteEnvironmentEntry {
  name: string;
  value: string;
  /** Entries that share a group are applied together or not at all. */
  group?: string;
  /** Apply only when every named variable is non-empty on the machine (after this push is applied). */
  requires?: readonly string[];
}

/**
 * Contribute environment for sessions on non-primary (remote) machines.
 *
 * The manifest must list the variable names it may set in
 * `zcc.extra.remoteEnvironment` (exact names or a `PREFIX_*` pattern); anything
 * else, and names that redirect execution (`PATH`, `LD_*`, ...), is dropped.
 * Values are held in memory by the host and the target daemon and are never
 * persisted. A value the machine user already set always wins. Spawning never
 * waits on `resolve`: the host calls it in the background.
 */
export interface PluginRemoteEnvironment {
  /** Register the single provider for this plugin. Throws when called twice. */
  provide(
    resolve: () => readonly PluginRemoteEnvironmentEntry[] | Promise<readonly PluginRemoteEnvironmentEntry[]>
  ): void;
  /** Ask the host to call the provider again soon (for example after a setting changed). Fire-and-forget. */
  refresh(): void;
}

export interface PluginProviderCapabilities {
  supportsServiceTier: boolean;
  supportsNativeUserQuestion?: boolean;
  fork: ProviderFork;
  supportsManualCompaction?: boolean;
  supportsThreadArchive: boolean;
  supportsThreadRename: boolean;
  supportsWorkflows?: boolean;
  permissionModes: string[];
  reasoningLevels?: string[];
}

export type PluginProviderVisibility = 'always' | 'installed';

export interface PluginProviderOptionsContext {
  threadId: string;
  projectId: string;
  model?: string;
  permissionMode: string;
  promptMode?: 'plan';
  settings: Readonly<Record<string, PluginSettingValue | undefined>>;
}

export interface PluginProviderDeclaration {
  id: string;
  displayName: string;
  family?: string;
  icon?: string;
  capabilities: PluginProviderCapabilities;
  composerActions?: string[];
  /** Hide from the picker until CLI health reports the binary is installed. */
  visibility?: PluginProviderVisibility;
  experimental_visibility?: PluginProviderVisibility;
  experimental_bridgeOptions?: Readonly<Record<string, JsonValue>>;
  maintenance?: PluginProviderMaintenance;
  /** Provider-owned, host-scoped subscription usage. No credentials leave the host. */
  usage?: (hostId: string) => Promise<PluginProviderUsageResult>;
  strings?: PluginProviderStrings;
  serviceTiers?: readonly PluginProviderOptionDescriptor[];
  reasoningLevels?: readonly PluginProviderOptionDescriptor[];
  extensionKinds?: Readonly<Record<string, PluginProviderExtensionKindDeclaration>>;
  models?: {
    fallback?: readonly PluginProviderFallbackModel[];
    scope?: PluginProviderModelCatalogScope;
    refresh?: PluginProviderModelRefresh;
    unavailableHint?: string;
  };
  env?: { passthrough: readonly string[] };
  experimental_nativeSkillRoots?: PluginProviderNativeRoots;
  experimental_nativeCommandRoots?: PluginProviderNativeRoots;
  experimental_resolvesNativeRoots?: boolean;
  /** Called privately only for server providers with a reviewed built-in environment grant. Never include credentials in provider options. */
  serverEnvironment?: (context?: {kind:'quota';threadId:string;projectId:string;requestId:string;model:string;retryAt:number|null} | { kind: 'catalog' } | { kind: 'thread'; threadId: string; projectId: string; model?: string }) => Promise<Record<string, string>>;
  deriveProviderOptions?: (
    context: PluginProviderOptionsContext
  ) => Record<string, unknown> | void;
}

export interface PluginProviderHandle {
  /** Retire cached model metadata and credential-bearing children after an account change. */
  refreshServerEnvironment?(): Promise<void>;
  id: string;
  unregister(): void;
}

export interface PluginPtyHarnessProfile {
  id: string;
  label: string;
}

export interface PluginPtyHarnessDeclaration {
  id: string;
  displayName: string;
  icon?: string;
  profiles: PluginPtyHarnessProfile[];
  alwaysEnabled?: boolean;
  enableConfigKey?: string;
}

export interface PluginAgentConfigureContext {
  desktopPresentation?: boolean;
  /** Which surface the session runs on; absent on Modern threads. */
  surface?: 'pty';
  /** The PTY session id when `surface` is `pty`; then `threadId` equals it and is not a thread record. */
  sessionId?: string;
  threadId?: string;
  projectId?: string;
  origin?: { kind?: 'fork' | null; pluginId?: string | null };
  /**
   * This plugin's thread namespace, or `{}` when absent. Deep-frozen for the
   * configure call. Treat values as untrusted.
   */
  pluginMetadata?: JsonObject;
  thread?: PluginSdkThreadSummary & {
    title?: string | null;
    parentThreadId?: string | null;
    sourceThreadId?: string | null;
  };
  project?: {
    id: string;
    kind?: 'standard' | 'personal';
    name?: string;
    gitRemoteUrl?: string | null;
  };
  environment?: {
    id: string;
    name?: string | null;
    path?: string | null;
    workspaceProvisionType?: 'unmanaged' | 'managed-worktree' | 'personal';
    branchName?: string | null;
  };
  host?: { id: string; name: string };
  provider?: {
    id: string;
    model?: string;
    capabilities?: { supportsNativeUserQuestion?: boolean };
  };
}

export type PluginAgentConfiguredTool =
  | string
  | { name: string; parameters?: unknown };

export interface PluginAgentConfigureResult {
  tools?: PluginAgentConfiguredTool[];
  skills?: string[];
  instructions?: string;
}

export interface PluginAgents {
  contributeInstructions(
    textOrProvider: string | ((ctx: { threadId: string; projectId: string }) => string | null)
  ): void;
  contributeSkills(rootPaths: string[]): void;
  registerTool(registration: PluginAgentToolRegistration): void;
  registerPersonas(personas: readonly import('@zana-ai/zcc-domain/product').PersonaInput[]): void;
  registerTeams(teams: readonly import('@zana-ai/zcc-domain/product').TeamInput[]): void;
  experimental_registerProvider(declaration: PluginProviderDeclaration): PluginProviderHandle;
  experimental_registerPtyHarness(declaration: PluginPtyHarnessDeclaration): PluginProviderHandle;
  configure(
    provider: (
      ctx: PluginAgentConfigureContext
    ) => PluginAgentConfigureResult | void | Promise<PluginAgentConfigureResult | void>
  ): void;
}

import type { JsonObject, JsonValue, ProviderFork } from '@zana-ai/zcc-domain/thread-runtime';
import type { PluginApprovalBinding, PluginApprovalRequest, PluginToolApprovalRequest, PluginApprovalResult } from './approval-contract.js';
export type { PluginApprovalBinding, PluginApprovalRequest, PluginToolApprovalRequest, PluginApprovalResult } from './approval-contract.js';
import type { PluginServices } from './plugin-services.js';
import type { PluginStarterRegistration } from './starter-contract.js';
export type { PluginStarterContext, PluginStarterRegistration, PluginStarterSignal } from './starter-contract.js';
import type {
  PluginProviderExtensionKindDeclaration,
  PluginProviderFallbackModel,
  PluginProviderMaintenance,
  PluginProviderModelCatalogScope,
  PluginProviderModelRefresh,
  PluginProviderNativeRoots,
  PluginProviderOptionDescriptor,
  PluginProviderStrings
} from './backend-contract.js';

export {
  PLUGIN_SERVICE_UNAVAILABLE,
  PluginServiceUnavailableError,
  bindPluginServices,
  createLiveServiceProxy,
  createPluginServicesRegistry,
  type PluginServices,
  type PluginServicesRegistry
} from './plugin-services.js';

export type PluginInteractionCancelReason =
  | 'user'
  | 'request-aborted'
  | 'thread-stopped'
  | 'thread-deleted'
  | 'plugin-disposed'
  | 'server-restarted'
  | 'timeout';

export type PluginInteractionResult =
  | { outcome: 'submitted'; value: JsonValue; actor: import('@zana-ai/zcc-domain').InteractionActor }
  | { outcome: 'cancelled'; reason: PluginInteractionCancelReason };

export interface PluginInteractionRequest {
  threadId: string;
  rendererId: string;
  title: string;
  payload: JsonValue;
  timeoutMs?: number;
  /**
   * Default false. `true` requires a single-use response proof from a human
   * acting in the Zana window or on a native sheet. `'native-sheet'` is
   * stricter: the answer must come from a confirmation sheet the desktop main
   * process draws itself, so renderer code (and any process that can call
   * `zcc interaction respond`) cannot satisfy it. The workflow decides when to ask.
   */
  requireHuman?: boolean | 'native-sheet';
}

export interface PluginMentionSuggestion {
  id: string;
  label: string;
  insertText?: string;
}

export const PLUGIN_MENTION_TRIGGERS = ['@', '#', '$', '!', '~'] as const;
export type PluginMentionTrigger = (typeof PLUGIN_MENTION_TRIGGERS)[number];

export interface PluginMentionSearchContext {
  query: string;
  trigger?: string;
  projectId?: string;
  threadId?: string;
}

export interface PluginMentionResolveResult {
  context: string;
}

export interface PluginMentionProviderRegistration {
  id: string;
  label: string;
  /** @deprecated Prefer `triggers`. A single character still treated as `triggers: [trigger]`. */
  trigger?: string;
  triggers?: readonly PluginMentionTrigger[];
  search(
    ctx: PluginMentionSearchContext | string
  ): PluginMentionSuggestion[] | Promise<PluginMentionSuggestion[]>;
  resolve(itemId: string): PluginMentionResolveResult | Promise<PluginMentionResolveResult>;
}

/** Main supplies `projectId`; the plugin's own `tabId` is never ambiguous across plugins. */
export interface PluginProjectTabAvailabilityContext {
  projectId: string;
}

export interface PluginProjectTabAvailabilityRegistration {
  /** Must match the `id` of a tab registered via a project-tab slot. */
  tabId: string;
  evaluate(
    ctx: PluginProjectTabAvailabilityContext
  ): ProjectTabAvailabilityContract | Promise<ProjectTabAvailabilityContract>;
}

export interface PluginUi {
  /** Await main's human approval sheet during an active registered server tool.
   * Missing desktop, remote, archived or stale thread scope fails closed.
   * Keep the returned token in plugin code, never in tool results, transcripts or agent env.
   */
  requestToolApproval(request: PluginToolApprovalRequest): Promise<PluginApprovalResult>;
  /** Alias for requestToolApproval. Requires an active server-tool invocation. */
  requestApproval(request: PluginToolApprovalRequest): Promise<PluginApprovalResult>;
  /** @deprecated Use requestToolApproval. */
  experimental_requestApproval(request: PluginToolApprovalRequest): Promise<PluginApprovalResult>;
  requestInput(
    request: PluginInteractionRequest,
    options?: { signal?: AbortSignal }
  ): Promise<PluginInteractionResult>;
  /**
   * Consume a token obtained with `requestToolApproval` or an app button approval.
   * Pass the binding rebuilt from your own sources: it resolves true once,
   * for this plugin, within five minutes, when every field matches what the
   * user approved. Anything else, including a host without a desktop signer,
   * resolves false. Tool approvals must be consumed within the same active
   * invocation; rebuild target and revision after the approval wait.
   */
  consumeApproval(request: { token: string; binding: PluginApprovalBinding }): Promise<boolean>;
  /** @deprecated Use consumeApproval. */
  experimental_consumeApproval(request: { token: string; binding: PluginApprovalBinding }): Promise<boolean>;
  registerMentionProvider(registration: PluginMentionProviderRegistration): void;
  registerProjectTabAvailability(registration: PluginProjectTabAvailabilityRegistration): void;
  /**
   * Suggest a way to start a conversation, shown under the composer of an empty
   * conversation. Picking it fills the composer with `prompt`; it never sends.
   * `signal` adds live context such as a count; it runs when the conversation
   * opens, must answer within about three seconds, and is cached for a minute.
   */
  registerStarter(registration: PluginStarterRegistration): void;
  readonly interactions: PluginInteractions;
}

export interface PluginStatusApi {
  needsConfiguration(message: string): void;
  configured(): void;
}

export interface ZccPluginApi {
  /** Prepare provider authentication before explicit SSH Connect/Repair. Background retries never invoke it. */
  readonly sshConnections: PluginSshConnections;
  readonly pluginId: string;
  readonly log: PluginLogger;
  readonly settings: PluginSettings;
  readonly http: PluginHttp;
  readonly sandbox: PluginSandboxApi;
  readonly rpc: PluginRpc;
  readonly realtime: PluginRealtime;
  readonly storage: PluginStorage;
  readonly background: PluginBackground;
  /** Host-tracked child processes that are reaped when the plugin stops. */
  readonly process: PluginProcess;
  /** Environment for sessions on non-primary machines. Needs `zcc.extra.remoteEnvironment` in the manifest. */
  readonly remoteEnvironment: PluginRemoteEnvironment;
  readonly cli: PluginCli;
  readonly agents: PluginAgents;
  readonly events: PluginEvents;
  /** Server-owned dispatch checkpoint. Only an explicit human Send-now bypasses a wait. */
  readonly hooks: PluginHooks;
  readonly ui: PluginUi;
  readonly status: PluginStatusApi;
  readonly sdk: PluginSdk;
  readonly host: PluginHostApi;
  /**
   * Experimental plugin-to-plugin SDK registry. `provide` is keyed by this
   * plugin's id; `use(id)` returns a live proxy that throws
   * `service_unavailable` until that plugin is running and has provided.
   * `has(id)` is true after that plugin has called `provide`.
   */
  readonly services: PluginServices;
  onDispose(hook: () => void | Promise<void>): void;
}

export type ZccPluginFactory = (zcc: ZccPluginApi) => void | Promise<void>;

export interface PluginHostMethodApi {
  methods: {
    register(name: string, handler: (input: unknown) => unknown | Promise<unknown>): void;
  };
}

export interface PluginHostEntryDefinition {
  readonly __zccPluginHost: true;
  readonly setup: (api: PluginHostMethodApi) => void | Promise<void>;
}

export function experimental_defineHostEntry(
  setup: (api: PluginHostMethodApi) => void | Promise<void>
): PluginHostEntryDefinition {
  return { __zccPluginHost: true, setup };
}

export function isPluginHostEntryDefinition(value: unknown): value is PluginHostEntryDefinition {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as PluginHostEntryDefinition).__zccPluginHost === true &&
    typeof (value as PluginHostEntryDefinition).setup === 'function'
  );
}
