/**
 * Public plugin SDK types vendored for authors who cannot resolve unpublished
 * workspace packages. `zcc plugin types` copies a host-stamped variant of this
 * contract into a plugin's `types/` dir.
 */

declare module '@zana-ai/zcc-plugin-sdk' {
  export type { PluginProviderUsageResult, ZccPluginApi, PluginSettingValue, PluginProviderDeclaration, PluginProviderHandle, PluginProviderCapabilities, PluginProviderReasoningLevel, PluginProviderStrings } from '@zana-ai/zcc-plugin-sdk/server';
  export type { PluginSshConnections, PluginSshConnectionProvider, PluginSshIdentity } from '@zana-ai/zcc-plugin-sdk/server';

  export type { PluginSdk, PluginSdkInbox, PluginSdkInboxEntry, PluginSdkInboxSearchArgs, PluginSdkInboxSearchResult, PluginSdkInboxReport, PluginSdkAssistant } from '@zana-ai/zcc-plugin-sdk/server';
  export { PluginThreadInteractionError } from '@zana-ai/zcc-plugin-sdk/server';
  export type { PluginRelayedHumanActor, PluginThreadInteraction, PluginThreadInteractionErrorCode, PluginThreadInteractionResolution, PluginThreadInteractions } from '@zana-ai/zcc-plugin-sdk/server';
  export type { PluginViewProfileBinding, PluginWorkModeRegistration, PluginWorkModeSidebarProps, PluginNavPanelRegistration, PluginSettingsSectionRegistration } from '@zana-ai/zcc-plugin-sdk/app';
  export type { PluginNotificationSoundProviderRegistration, PluginCliAgentTerminalProps, PluginCliAgentTerminalRegistration, PluginAgentsViewProps, PluginFleetMember, PluginFleetSchedule, PluginFleetExecution } from '@zana-ai/zcc-plugin-sdk/app';

/** Live context for a conversation starter, e.g. `{ value: '5', label: 'reviews waiting on you' }`. */
export interface PluginStarterSignal {
  /** Short headline, such as a count or a time. Trimmed to 16 characters. */
  value: string;
  /** What the value means. Trimmed to 80 characters. */
  label: string;
  /** Something is waiting on the user. The app marks the card. */
  attention?: boolean;
}

export interface PluginStarterContext {
  projectId: string | null;
  /** Aborted when the host stops waiting (about three seconds). */
  signal: AbortSignal;
}

export interface PluginStarterRegistration {
  /** Unique within this plugin: [a-zA-Z0-9_-]+. */
  id: string;
  title: string;
  description?: string;
  /** Text placed in the composer. The user can edit it before sending. */
  prompt: string;
  /** Lucide icon name, such as `GitPullRequest`. */
  icon?: string;
  /** Source names shown on the card, such as "GitHub". */
  sources?: readonly string[];
  /** Lower values appear first. Default 100. */
  order?: number;
  /** Return false to hide the starter, for example while a source is disconnected. */
  available?(ctx: PluginStarterContext): boolean | Promise<boolean>;
  /** Live context. Return null to show the starter without a signal. */
  signal?(ctx: PluginStarterContext): PluginStarterSignal | null | undefined | Promise<PluginStarterSignal | null | undefined>;
}

/** A JSON-safe path segment reported by a Standard Schema validation issue. */
export type PluginRpcIssuePathSegment = string | number;

/** Validator-neutral validation detail carried by an RPC error envelope. */
export interface PluginRpcValidationIssue {
  message: string;
  path?: PluginRpcIssuePathSegment[];
}

/** Stable wire error categories for plugin RPC. */
export type PluginRpcErrorCode =
  | "invalid_json"
  | "invalid_input"
  | "handler_error"
  | "invalid_output"
  | "non_json_result"
  | "unknown_method";

/** Structured RPC failure returned as `{ ok: false, error }`. */
export interface PluginRpcError {
  code: PluginRpcErrorCode;
  message: string;
  issues?: PluginRpcValidationIssue[];
}

/**
 * The validator-neutral subset of Standard Schema v1 used by plugin contracts.
 * Zod 4 schemas implement this interface directly; other validators can do
 * the same without becoming part of ZCC's public protocol.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) =>
      | StandardSchemaV1Result<Output>
      | Promise<StandardSchemaV1Result<Output>>;
    readonly types?: {
      readonly input: Input;
      readonly output: Output;
    };
  };
}

export type StandardSchemaV1Result<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaV1Issue[] };

export interface StandardSchemaV1Issue {
  readonly message: string;
  readonly path?:
    | PropertyKey
    | readonly (PropertyKey | { readonly key: PropertyKey })[];
}

export type StandardSchemaV1InferInput<Schema extends StandardSchemaV1> =
  NonNullable<Schema["~standard"]["types"]>["input"];

export type StandardSchemaV1InferOutput<Schema extends StandardSchemaV1> =
  NonNullable<Schema["~standard"]["types"]>["output"];

export interface PluginRpcMethodContract<
  InputSchema extends StandardSchemaV1 = StandardSchemaV1,
  OutputSchema extends StandardSchemaV1 = StandardSchemaV1,
> {
  readonly input: InputSchema;
  readonly output: OutputSchema;
}

export type PluginRpcContract = Readonly<
  Record<string, PluginRpcMethodContract>
>;

/** Define a shared RPC contract while preserving exact method/schema types. */
export function defineRpcContract<const Contract extends PluginRpcContract>(
  contract: Contract,
): Contract;


  export const PROJECT_ICONS: readonly ['Circle', 'Cloud', 'Folder', 'Code', 'Database', 'Globe', 'Package', 'Rocket', 'Briefcase', 'Terminal', 'Layers', 'Wrench'];
  export type ProjectIcon = (typeof PROJECT_ICONS)[number];
  export const PLUGIN_SDK_VERSION: string;
  export const PLUGIN_SDK_API_MAJOR: number;
  export function derivePluginId(packageName: string): string;
  export function definePluginApp(
    setup: (app: { slots: Record<string, (registration: Record<string, unknown>) => void> & {
      experimental_cliAgentTerminal(registration: Omit<import('@zana-ai/zcc-plugin-sdk/app').PluginCliAgentTerminalRegistration, 'generation' | 'pluginId'>): void;
    } }) => void
  ): unknown;
  export function callPluginRpc(pluginId: string, method: string, args?: unknown): Promise<unknown>;
}

declare module '@zana-ai/zcc-plugin-sdk/server' {

  import type { StandardSchemaV1 } from '@zana-ai/zcc-plugin-sdk';
  type ProviderFork = 'none' | 'tip' | 'checkpoint';
  type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
  export type PluginSettingValue = string | number | boolean;
  export type PluginProviderNativeRootEntry = string | { path: string; recursive?: boolean; ancestors?: boolean; namePrefix?: string; skipIfManifest?: string };
  export interface PluginProviderNativeRoots { readonly user?: readonly PluginProviderNativeRootEntry[]; readonly project?: readonly PluginProviderNativeRootEntry[]; }
export type PluginProviderReasoningLevel =
  | "none"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "ultracode"
  | "max"
  | "ultra";
export interface PluginProviderStrings {
  /** How to sign in on the host ("Run `claude` on the machine to sign in."). */
  signInHint: string;
  /** Shown when a session's credentials expired. */
  expiredHint: string;
  /** Where to install the agent. */
  installUrl: string;
  /** Brand prefix stripped from model display names ("Claude "). */
  brandPrefix?: string;
  /** Plan-mode banner copy for providers that declare the `plan` action. */
  planModeCopy?: string;
  /** Per-theme tint for the provider icon. */
  iconTint?: { light: string; dark: string };
}
export interface PluginProviderOptionDescriptor {
  id: string;
  label: string;
  description?: string;
}
export interface PluginProviderExtensionKindDeclaration {
  item?: StandardSchemaV1;
  state?: StandardSchemaV1;
}
export type PluginProviderModelCatalogScope = "host" | "workspace";
/** How often the host refreshes a provider's model catalog. */
export type PluginProviderModelRefresh = "default" | "infrequent";
export interface PluginProviderFallbackModel {
  id: string;
  /** Picker display name ("Opus 5 (1M)"). */
  displayName: string;
  description: string;
  /** Reasoning levels this model supports, lowest to highest. Non-empty. */
  supportedReasoningEfforts: readonly {
    reasoningEffort: PluginProviderReasoningLevel;
    description: string;
  }[];
  /** Must be one of `supportedReasoningEfforts`. */
  defaultReasoningEffort: PluginProviderReasoningLevel;
  /** Exactly one entry in the list is the default. */
  isDefault: boolean;
}
export interface PluginProviderMaintenance {
  /** `provider/health`: host-local readiness, never a network health check. */
  health?: boolean;
  /** `provider/usage`: subscription usage windows. False means usage settings
   * omit the provider. A shared bridge that declares true may still report
   * usage unavailable for one provider id or return no windows. */
  usage?: boolean;
  /** `provider/installation/status` and `provider/installation/run`:
   * host-local installation management. */
  installation?: boolean;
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
  usage?: (hostId: string) => Promise<PluginProviderUsageResult>;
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
  strings?: PluginProviderStrings;
  serviceTiers?: readonly PluginProviderOptionDescriptor[];
  reasoningLevels?: readonly PluginProviderOptionDescriptor[];
  extensionKinds?: Readonly<Record<string, PluginProviderExtensionKindDeclaration>>;
  models?: {
    fallback?: readonly PluginProviderFallbackModel[];
    scope?: PluginProviderModelCatalogScope;
    /** `"infrequent"`: one model probe is expensive (e.g. creates a provider-side session); the host refreshes it about hourly. */
    refresh?: PluginProviderModelRefresh;
    /** One-line hint appended to the "model is not available" error (at most 300 characters). */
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

export type PluginSdk = ZccPluginApi['sdk'];
  export type PluginSdkRecordThreadArgs = Pick<Parameters<ZccPluginApi['sdk']['threads']['spawn']>[0],
    'projectId' | 'hostId' | 'providerId' | 'model' | 'harness' | 'title'> & {
    assistantId: string;
    pluginMetadata?: { [key: string]: JsonValue };
    page: Parameters<NonNullable<import('@zana-ai/zcc-plugin-sdk/app').PluginProfileBotDirectory['recordThread']>>[2];
    send?: { prompt: string; requestId: string };
  };
export type PluginSdkInbox = PluginSdk['inbox'];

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

export interface PluginSdkProjectMachine {
  id: string;
  name: string;
  connected: boolean;
  isDefault: boolean;
}

  export { PROJECT_ICONS, type ProjectIcon } from '@zana-ai/zcc-plugin-sdk';
  export const PLUGIN_CLI_OUTPUT_MAX_BYTES: number;
  export function sanitizeForPrompt(text: string, opts?: { allowNewline?: boolean }): string;
  export function enforcePluginCliOutputLimit(result: {
    exitCode: number;
    stdout?: string;
    stderr?: string;
  }): {
    exitCode: number;
    stdout: string;
    stderr: string;
    error?: { code: 'plugin_cli_output_too_large'; message: string; maxBytes: number };
  };

  export interface PluginSettingsSnapshot {
    descriptors: Record<string, {
      type: string;
      label: string;
      default?: string | number | boolean;
      min?: number;
      max?: number;
    }>;
    values: Record<string, string | number | boolean | undefined>;
  }

  export interface PluginDatabase {
    runScript(sql: string): void;
    prepare(sql: string): {
      all(...params: unknown[]): unknown[];
      get(...params: unknown[]): unknown;
      run(...params: unknown[]): { changes: number };
    };
    /** Append-only. Already-applied statements are skipped on later plugin loads. */
    migrate(statements: readonly string[]): void;
    transaction<T>(fn: () => T): T;
  }

  export interface PluginDatabaseBackupOptions {
    name: string;
    maxBytes?: number;
    signal?: AbortSignal;
  }

  export interface PluginDatabaseBackup {
    backupId: string;
    name: string;
    path: string;
    bytes: number;
    sha256: string;
    createdAt: number;
  }

  export type PluginThreadEventName =
    | 'thread.created'
    | 'thread.active'
    | 'thread.idle'
    | 'thread.failed'
    | 'thread.archived'
    | 'thread.deleted';

  /** Bump when a breaking shape change lands on {@link PluginThreadEvent}; additive fields do not require a bump. */
  export const PLUGIN_THREAD_EVENT_SCHEMA_VERSION: number;

  export interface PluginThreadEvent {
    /** Host-generated event id. Do not derive identity from event content. */
    id: string;
    schemaVersion: number;
    /** Host-assigned, process-local ordering sequence. */
    sequence: number;
    /** Host clock timestamp in epoch milliseconds. */
    timestamp: number;
    name: PluginThreadEventName;
    /** The thread record, or for a PTY session with no thread binding, the session id (see `surface`). */
    threadId: string;
    projectId?: string;
    /** Which execution surface produced the event. Absent on older hosts and on some Modern events. */
    surface?: 'modern' | 'pty';
    /** The PTY session id; present when `surface` is `pty`. Modern events carry no `sessionId`. */
    sessionId?: string;
    thread?: {
      id: string;
      title?: string | null;
      projectId: string;
      hostId: string;
      environmentId: string | null;
      providerId: string;
      status: string;
      [key: string]: unknown;
    };
    lastAssistantText?: string | null;
    error?: string | null;
    providerId?: string;
    model?: string;
    reasoningLevel?: string;
    executionState?: string;
    hadAttachments?: boolean;
  }

  /** Where a dispatch lands: a Modern thread or a PTY Electron main owns. */
  export type DispatchSurface = 'pty' | 'modern';
  /** Which input path produced the dispatch. */
  export type DispatchEntry = 'initial' | 'reply' | 'fork' | 'squad-member-start' | 'job-team-dispatch' | 'insert' | 'submit';
  /** Who produced the text: a person, another agent, Zana itself, or a plugin (`insert`/`submit` only). */
  export type DispatchOrigin = 'user' | 'agent' | 'system' | 'plugin';

  /**
   * Host-owned identity for one dispatch. Prompt content is absent unless the
   * plugin declares `zcc.promptAccess: true`. A PTY
   * dispatch carries no `threadId` (an unbound PTY is not a thread), and an
   * initial dispatch may name neither before the target exists.
   */
  export interface PluginDispatchAdmissionRequest {
    dispatchId: string;
    threadId?: string;
    sessionId?: string;
    projectId: string;
    generation: number;
    surface: DispatchSurface;
    entry: DispatchEntry;
    origin: DispatchOrigin;
    /** `insert`/`submit` only: the plugin that asked. Advisory; Zana cannot authenticate it. */
    requestingPluginId?: string;
    /** Only with `zcc.promptAccess: true`, and only where the dispatch carries text (not a fork). */
    prompt?: DispatchAdmissionPrompt;
  }

  /** Redacted, capped prompt text of a dispatch. Attachment content is never provided. */
  export interface DispatchAdmissionPrompt {
    /** Secret-shaped spans replaced with `[REDACTED]`, then cut to 32 KiB of UTF-8. */
    text: string;
    truncated: boolean;
    attachmentCount: number;
  }

  /** Terminal state of one native tool invocation. */
  export type ToolSettledState = 'succeeded' | 'failed' | 'cancelled';

  /**
   * Best-effort, observational completion of a native tool call, correlated to
   * the policy request by `invocationId`. Subscribing with
   * `events.on('tool.settled', ...)` opts in to metadata-only events;
   * `outputPreview` (secret-shaped spans redacted, capped at 4 KiB of UTF-8) is
   * present only when the manifest declares `zcc.toolResults: 'preview'`.
   */
  export interface ToolSettledEvent {
    invocationId: string;
    /** PTY session id; present on the PTY surface. */
    sessionId?: string;
    /** Thread id; present on the Modern surface. */
    threadId?: string;
    projectId: string;
    providerId: string;
    toolName: string;
    state: ToolSettledState;
    durationMs: number;
    exitCode?: number;
    outputBytes?: number;
    outputPreview?: string;
  }

  export type DispatchAdmissionDecision =
    | { action: 'proceed' }
    | { action: 'wait'; reason: string; overrideable: boolean; pluginId?: string }
    | { action: 'reject'; message: string };

  /** Host-owned native-tool invocation identity exposed to policy handlers. Input is redacted before it reaches a plugin. */
  export interface PluginToolPolicyRequest {
    invocationId: string;
    /**
     * The thread the call belongs to. For `surface: 'pty'` with no thread binding this
     * is the PTY session id, which is not a thread record: `getThread` finds nothing for it.
     */
    threadId: string;
    /** The terminal session id for a `'pty'` call; absent on `'modern'`. */
    sessionId?: string;
    surface?: 'pty' | 'modern';
    projectId: string;
    providerId: string;
    toolName: string;
    input: Record<string, unknown>;
  }

  /**
   * `allow` means "no plugin objects", never approval. `deny` blocks the call
   * before it runs (reason capped at 1024 characters). `ask` holds the call while
   * the host shows `prompt` to the user and a human decides; only an explicit human
   * allow continues. A deny, cancel, timeout, session end, missing UI or any answer
   * that is not from a human blocks the call; the plugin cannot answer its own ask.
   * `timeoutMs` is clamped to 10000-120000 ms and defaults to 60000 ms; `prompt` is
   * plain text capped at 2000 characters.
   */
  export type PluginToolPolicyDecision =
    | { action: 'allow' }
    | { action: 'deny'; reason: string }
    | { action: 'ask'; prompt: string; timeoutMs?: number };
  export type PluginProviderUsageResult = { supported: false } | { supported: true; usage:
    { status: 'ok'; accountEmail: string | null; planLabel: string | null; windows: Array<{label: string; usedPercent: number; resetsAt: string | null}> } |
    {status: 'not_installed' | 'unauthenticated' | 'expired'} | {status: 'error'; message: string} };


  export interface PluginHooks {
    /** One message-dispatch admission handler per plugin. */
    on(handler: (request: PluginDispatchAdmissionRequest) => DispatchAdmissionDecision | Promise<DispatchAdmissionDecision>): void;
    /** Needs `zcc.toolPolicy: true` in the manifest; register during activation. Single handler per plugin. */
    onToolPolicy(handler: (request: PluginToolPolicyRequest) => PluginToolPolicyDecision | Promise<PluginToolPolicyDecision>): void;
  }

  export type PluginInteractionActor = 'human' | 'cli' | 'agent' | 'unknown';
  export type PluginInteractionCancelReason =
    | 'user' | 'request-aborted' | 'thread-stopped' | 'thread-deleted' | 'plugin-disposed' | 'server-restarted' | 'timeout';
  export type PluginInteractionResult =
    | { outcome: 'submitted'; value: unknown; actor: PluginInteractionActor }
    | { outcome: 'cancelled'; reason: PluginInteractionCancelReason };
  /**
   * `threadId` may be a PTY session id for a session shown in the Agents monitor
   * (see the `interactions` capability). Headless sessions cannot present it.
   */
  export interface PluginInteractionRequest {
    threadId: string;
    rendererId: string;
    title: string;
    payload: unknown;
    timeoutMs?: number;
    /**
     * Default false. `true` requires a single-use response proof from a human in
     * the Zana window or on a native sheet. `'native-sheet'` requires a sheet
     * drawn by the desktop main process itself.
     */
    requireHuman?: boolean | 'native-sheet';
  }

  export interface PluginApprovalBinding {
    threadId?: string;
    invocationId?: string;
    action: string;
    target: string;
    targetLabel: string;
    subject: string;
    revision?: string;
    confirmText?: string;
  }
  export interface PluginApprovalRequest {
    binding: PluginApprovalBinding;
    title: string;
    summary?: string;
    details?: string[];
    confirmLabel?: string;
    tone?: 'default' | 'danger';
  }
  export interface PluginToolApprovalRequest extends PluginApprovalRequest {
    threadId?: string;
    invocationId?: string;
    detail?: string;
    timeoutMs?: number;
  }
  export type PluginApprovalResult =
    | { approved: true; token: string; expiresAt: number }
    | { approved: false; reason: 'cancelled' | 'denied' | 'timeout' | 'unavailable' | 'busy' | 'invalid' };

  export interface PluginInteractionContract {
    id: string;
    pluginId: string;
    projectId: string;
    correlationId: string;
    kind: string;
    payload: unknown;
    status: string;
    generation: number;
    createdAt: number;
    updatedAt: number;
    acknowledgedAt: number | null;
    terminalAt: number | null;
    expiresAt: number | null;
  }
  export interface PluginInteractions {
    get(interactionId: string): Promise<PluginInteractionContract | null>;
    upsert(input: { projectId: string; correlationId: string; kind: string; payload: unknown }): Promise<PluginInteractionContract>;
    acknowledge(request: { interactionId: string; generation: number }): Promise<PluginInteractionContract>;
    cancel(request: { interactionId: string; generation: number }): Promise<PluginInteractionContract>;
  }

  /** Plugin-authenticated external human action; never native human proof. */
  export interface PluginRelayedHumanActor {
    kind: 'plugin-relayed-human';
    pluginId: string;
    externalUser: string;
  }
  export type PluginThreadInteractionErrorCode =
    | 'invalid_request' | 'not_found' | 'forbidden' | 'conflict'
    | 'native_confirmation_required' | 'unsupported_interaction' | 'unavailable';
  /** Match name/code across workers, where Error prototypes are not preserved. */
  export class PluginThreadInteractionError extends Error {
    readonly name: 'PluginThreadInteractionError';
    readonly code: PluginThreadInteractionErrorCode;
    readonly status: number;
    constructor(code: PluginThreadInteractionErrorCode, message: string, status: number);
  }
  export type PluginThreadInteractionResolution =
    | { decision: 'deny' }
    | { decision: 'allow_once' | 'allow_for_session'; grantedPermissions: {
        network: { enabled: boolean | null } | null;
        fileSystem: { read: string[]; write: string[] } | null;
      } | null };
  export interface PluginThreadInteraction {
    id: string;
    threadId: string;
    kind: string;
    subjectKind: string | null;
    summary: string;
    summaryTruncated: boolean;
    tool: string | null;
    allowedDecisions: Array<'allow_once' | 'allow_for_session' | 'deny'>;
    grantPermissions: {
      network: { enabled: boolean | null } | null;
      fileSystem: { read: string[]; write: string[] } | null;
    } | null;
    status: 'pending' | 'resolving' | 'resolved' | 'interrupted';
    createdAt: number;
    resolvedAt: number | null;
    resolution: PluginThreadInteractionResolution | null;
    refusalReason: 'native_confirmation_required' | 'unsupported_interaction' | null;
  }
  export interface PluginThreadInteractions {
    list(args: { threadId: string }): Promise<PluginThreadInteraction[]>;
    resolve(args: {
      threadId: string; interactionId: string;
      resolution: PluginThreadInteractionResolution;
      actor: PluginRelayedHumanActor;
    }): Promise<PluginThreadInteraction>;
  }

  /** Live descriptor from main's registered wiring; an unwired surface reports `available: false` with a reason. */
  export interface PluginCapabilityDescriptor { id: string; available: boolean; reason?: string }
  export interface PluginCapabilityIntrospection {
    forThread(args: { threadId: string }): Promise<{ capabilities: readonly PluginCapabilityDescriptor[] }>;
    forExecution(args: { executionId: string }): Promise<{ capabilities: readonly PluginCapabilityDescriptor[] }>;
  }

  /** Loosely typed persona/team contribution; the host validates and namespaces the id as `ext:<pluginId>:<slug>`. */
  export type PluginPersonaInput = { id?: string; [key: string]: unknown };
  export type PluginTeamInput = { id?: string; [key: string]: unknown };

  export interface PluginSshIdentity {
    readonly host: string;
    readonly user?: string;
    readonly proxyJump?: string;
  }
  export interface PluginSshConnectionProvider {
    owns(remote: PluginSshIdentity, signal: AbortSignal): boolean | Promise<boolean>;
    prepare(remote: PluginSshIdentity, signal: AbortSignal): Promise<{ status: 'ready' } | { status: 'blocked'; message: string }>;
  }
  export interface PluginSshConnections {
    register(provider: PluginSshConnectionProvider): void;
  }
  export interface ZccPluginApi {
    readonly sshConnections: PluginSshConnections;
    readonly pluginId: string;
    readonly log: { debug(m: string): void; info(m: string): void; warn(m: string): void; error(m: string): void };
    readonly settings: {
      define(descriptors: Record<string, {
        type: string;
        label: string;
        description?: string;
        secret?: true;
        multiline?: true;
        options?: string[];
        default?: string | number | boolean;
        min?: number;
        max?: number;
      }>): {
        get(): Promise<Record<string, string | number | boolean | undefined>>;
        onChange(listener: (next: Record<string, string | number | boolean | undefined>) => void): void;
      };
    };
    readonly sandbox: {
      /** Declared keys of a host file (`zcc.sandbox.hostFiles`), `null` when missing; rejects when unusable. Bundled plugins only. */
      hostFile(name: string): Promise<Record<string, string | number | boolean> | null>;
      /** Ask the host for one fixed local call declared in `zcc.sandbox.hostServices`; no token, no `net` grant. Rejects when undeclared; resolves `{ ok: false }` when unavailable or disconnected. Bundled plugins only. */
      hostService(service: string, action: string, params?: Record<string, number>): Promise<{ ok: true; status: number; body: unknown } | { ok: false; reason: 'unavailable' | 'disconnected' }>;
    };
    readonly http: {
      /** Loopback URL for a route registered by this plugin, when the product server is listening. */
      localUrl?(path: string): string | null;
      route(
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
        path: string,
        handler: (request: {
          method: string;
          path: string;
          query: Record<string, string>;
          body: unknown;
          rawBody?: Uint8Array;
          headers?: Record<string, string>;
        }) => { status?: number; json?: unknown; body?: string | Uint8Array; headers?: Record<string, string> } | Promise<{
          status?: number;
          json?: unknown;
          body?: string | Uint8Array;
          headers?: Record<string, string>;
        }>
      ): void;
    };
    readonly storage: {
      /** Server-only, scoped to this plugin and protected by this device. */
      deviceKey(): Promise<Uint8Array>;
      kv: {
        get<T>(key: string): Promise<T | undefined>;
        set(key: string, value: unknown): Promise<void>;
        delete(key: string): Promise<void>;
        list(prefix?: string): Promise<string[]>;
      };
      database(): PluginDatabase;
      /** Consistent online 0600 copy of this plugin's database under its own data folder. */
      backupDatabase(options: PluginDatabaseBackupOptions): Promise<PluginDatabaseBackup>;
    };
    readonly rpc: { method(name: string, handler: (args: unknown) => unknown | Promise<unknown>): void };
    readonly realtime: { publish(event: string, payload: unknown): void };
    readonly background: {
      service(name: string, start: () => void | (() => void) | Promise<void | (() => void)>): void;
      schedule(cron: string, job: () => void | Promise<void>): void;
    };
    /**
     * Host-tracked child processes. Each child runs in its own process group with output discarded and no shell.
     * The host stops every live child (SIGTERM, a short wait, then SIGKILL of the group) when the plugin is disposed,
     * deactivated, or its worker crashes. At most 8 children per plugin may be live. On Windows there are no process
     * groups, so only the direct child is stopped. A raw `node:child_process` spawn is NOT tracked and is never reaped.
     */
    readonly process: {
      spawn(
        command: string,
        args: string[],
        options?: { cwd?: string; env?: Record<string, string> }
      ): Promise<{ readonly pid: number; readonly exited: Promise<number | null> }>;
    };
    /** Environment for sessions on non-primary machines. Needs `zcc.extra.remoteEnvironment` in the manifest. */
    readonly remoteEnvironment: {
      provide(
        resolve: () =>
          | ReadonlyArray<{ name: string; value: string; group?: string; requires?: readonly string[] }>
          | Promise<ReadonlyArray<{ name: string; value: string; group?: string; requires?: readonly string[] }>>
      ): void;
      refresh(): void;
    };
    readonly cli: {
      register(registration: {
        name: string;
        summary: string;
        commands?: Array<{ name: string; summary: string; usage: string; topLevel?: boolean }>;
        run(
          argv: string[],
          ctx: { pluginId: string; argv: string[]; projectId?: string; threadId?: string; cwd?: string }
        ): { exitCode: number; stdout?: string; stderr?: string } | Promise<{
          exitCode: number;
          stdout?: string;
          stderr?: string;
        }>;
      }): void;
    };
    readonly agents: {
      contributeInstructions(text: string | ((ctx: { threadId: string; projectId: string }) => string | null)): void;
      contributeSkills(rootPaths: string[]): void;
      registerPersonas(personas: readonly PluginPersonaInput[]): void;
      registerTeams(teams: readonly PluginTeamInput[]): void;
      registerTool(registration: {
        desktopOnly?: boolean | readonly string[];
        alwaysListed?: true;
        programNamespace?: string;
        name: string;
        description: string;
        parameters?: unknown;
        inputSchema?: unknown;
        instructions?: string;
        execute(input: unknown, ctx: { desktopPresentation?: boolean; threadId: string; projectId: string; signal: AbortSignal }): unknown | Promise<unknown>;
      }): void;
      experimental_registerProvider(declaration: PluginProviderDeclaration): PluginProviderHandle;
      experimental_registerPtyHarness(declaration: {
        id: string;
        displayName: string;
        icon?: string;
        profiles: Array<{ id: string; label: string }>;
        alwaysEnabled?: boolean;
        enableConfigKey?: string;
      }): { id: string; unregister(): void };
      configure(
        provider: (ctx: {
          desktopPresentation?: boolean;
          /** `'pty'` for a PTY launch (Claude, Codex, OpenCode); absent on Modern threads. */
          surface?: 'pty';
          /** The PTY session id when `surface` is `pty`; then `threadId` equals it and is not a thread record. */
          sessionId?: string;
          threadId?: string;
          projectId?: string;
          pluginMetadata?: Record<string, unknown>;
          origin?: { kind?: 'fork' | null; pluginId?: string | null };
          thread?: {
            id: string;
            projectId: string;
            hostId: string;
            environmentId: string | null;
            providerId: string;
            status: string;
            originPluginId?: string | null;
            visibility?: string;
            title?: string | null;
            parentThreadId?: string | null;
          };
          project?: { id: string; kind?: 'standard' | 'personal'; name?: string; gitRemoteUrl?: string | null };
          environment?: {
            id: string;
            name?: string | null;
            path?: string | null;
            workspaceProvisionType?: 'unmanaged' | 'managed-worktree' | 'personal';
            branchName?: string | null;
          };
          host?: { id: string; name: string };
          provider?: { id: string; model?: string; capabilities?: { supportsNativeUserQuestion?: boolean } };
        }) =>
          | { tools?: Array<string | { name: string; parameters?: unknown }>; skills?: string[]; instructions?: string }
          | void
          | Promise<{ tools?: Array<string | { name: string; parameters?: unknown }>; skills?: string[]; instructions?: string } | void>
      ): void;
    };
    readonly events: {
      /** Observational completion of native tool calls; `outputPreview` only with `zcc.toolResults: 'preview'`. */
      on(name: 'tool.settled', handler: (event: ToolSettledEvent) => void | Promise<void>): void;
      on(name: PluginThreadEventName, handler: (event: PluginThreadEvent) => void | Promise<void>): void;
    };
    /** Server-owned dispatch admission and native tool policy handlers. */
    readonly hooks: PluginHooks;
    readonly ui: {
      /** Await main's human approval sheet during an active registered server tool. Fails closed (`unavailable`) without a desktop. */
      requestToolApproval(request: PluginToolApprovalRequest): Promise<PluginApprovalResult>;
      requestApproval(request: PluginToolApprovalRequest): Promise<PluginApprovalResult>;
      /** @deprecated Use requestToolApproval. */
      experimental_requestApproval(request: PluginToolApprovalRequest): Promise<PluginApprovalResult>;
      /** Consume a token once, for this plugin, within five minutes, when the rebuilt binding matches what the user approved. */
      consumeApproval(request: { token: string; binding: PluginApprovalBinding }): Promise<boolean>;
      /** @deprecated Use consumeApproval. */
      experimental_consumeApproval(request: { token: string; binding: PluginApprovalBinding }): Promise<boolean>;
      requestInput(request: PluginInteractionRequest, options?: { signal?: AbortSignal }): Promise<PluginInteractionResult>;
      registerProjectTabAvailability(registration: {
        tabId: string;
        evaluate(ctx: { projectId: string }): { available: boolean; reason?: string } | Promise<{ available: boolean; reason?: string }>;
      }): void;
      readonly interactions: PluginInteractions;
      registerMentionProvider(registration: {
        id: string;
        label: string;
        trigger?: string;
        triggers?: Array<'@' | '#' | '$' | '!' | '~'>;
        search(ctx: { query: string; trigger?: string; projectId?: string; threadId?: string } | string):
          | Array<{ id: string; label: string; insertText?: string }>
          | Promise<Array<{ id: string; label: string; insertText?: string }>>;
        resolve(itemId: string): { context: string } | Promise<{ context: string }>;
      }): void;
      /**
       * Suggest a way to start a conversation, shown under the composer of an empty conversation.
       * Picking it fills the composer with `prompt`; it never sends. `signal` adds live context such as
       * a count; it must answer within about three seconds and is cached for a minute.
       */
      registerStarter(registration: PluginStarterRegistration): void;
    };
    readonly status: { needsConfiguration(message: string): void; configured(): void };
    readonly sdk: {
      system: { defaultHost(): Promise<{ id: string } | null> };
      /** Lists and subscribes to CLI Agent records and, with the `zcc.cliAgents` manifest declaration, can insert or submit prompt text (gated by grant, kill switch and rate limits). Global read across projects. */
      cliAgents: PluginSdkCliAgents;
      threads: {
        /** Detect support using sdk.capabilities.forThread and the thread-interactions descriptor. */
        readonly interactions: PluginThreadInteractions;
        recordConversation?(args: PluginSdkRecordThreadArgs): Promise<string | null>;
        search(args: { query: string; archived?: boolean; limit?: number }): Promise<Array<NonNullable<Awaited<ReturnType<ZccPluginApi['sdk']['threads']['get']>>>>>;
        spawn(args: {
          projectId: string;
          /** Required unless deferFirstTurn creates an empty conversation. */
          prompt?: string;
          deferFirstTurn?: boolean;
          /** Exact thread provider id; wins over `harness`. With neither, the host's first provider is used (legacy). */
          providerId?: string;
          /**
           * `'project-default'`: the project's effective AI harness and its AI-harness overrides (Settings → AI Harness).
           * Rejects when none is usable or an override cannot apply to a thread.
           */
          harness?: 'project-default';
          parentThreadId?: string;
          title?: string;
          model?: string;
          reasoningLevel?: string;
          serviceTier?: 'default' | 'fast';
          hostId?: string;
          permissionMode?: string;
          visibility?: 'visible' | 'hidden';
          environment?: { kind: 'reuse'; environmentId: string } | { kind: 'unmanaged' | 'personal' } | { kind: 'worktree'; branchSlug?: string; baseBranch?: string };
        }): Promise<{ id: string }>;
        get(args: { threadId: string }): Promise<{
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
          originPluginId?: string | null;
          visibility?: string;
        } | null>;
        events: {
          list(args: {
            threadId: string;
            limit?: number;
            types?: readonly string[];
            order?: 'asc' | 'desc';
          }): Promise<Array<{ seq: number; type: string; payload: unknown }>>;
        };
        postMessage?(args: { threadId: string; text: string }): Promise<void>;
        postMessageOnce?(args: { threadId: string; text: string; requestId: string }): Promise<void>;
        storageFiles?: {
          list(args: { threadId: string }): Promise<{ files: Array<{ path: string; name: string }>; truncated: boolean }>;
          open(args: { threadId: string; path: string }): Promise<void>;
        };
        send(args: {
          threadId: string;
          prompt: string;
          visibility?: 'visible' | 'agent-only';
          mode?: string;
        }): Promise<{ id: string }>;
        stop(args: { threadId: string }): Promise<{ ok: true }>;
        output(args: { threadId: string }): Promise<{ output: string }>;
        defaultExecutionOptions(args: { threadId: string }): Promise<{
          model: string;
          reasoningLevel: string;
          permissionMode: string;
        }>;
        archive(args: { threadId: string }): Promise<{ id: string }>;
        fork(args: { threadId: string; visibility?: 'visible' | 'hidden' }): Promise<{ id: string }>;
        unarchive(args: { threadId: string }): Promise<{ id: string }>;
      };
      environments: {
        pullRequest(args: { environmentId: string }): Promise<{
          pullRequest: { number: number; title: string; url: string; state: string; isDraft: boolean; updatedAt: string | null; baseRefName: string; headRefName: string; reviewDecision: string | null; mergeStateStatus: string | null; mergeable: string | null } | null;
          unavailableReason?: string;
        }>;
        get(args: { environmentId: string }): Promise<{
          id: string;
          projectId: string;
          hostId: string;
          path: string | null;
        }>;
      };
      files: {
        read(args: { hostId?: string; path: string; rootPath?: string }): Promise<{
          content: string;
          contentEncoding: 'utf8' | 'base64';
          sizeBytes: number;
        }>;
        write(args: { hostId?: string; path: string; rootPath?: string; content: string; contentEncoding?: 'utf8' | 'base64'; createParents?: boolean }): Promise<void>;
      };
      providers: {
        usage(args: {providerId: string; hostId: string}): Promise<PluginProviderUsageResult>;
        list(args?: { environmentId?: string }): Promise<Array<{
          id: string;
          available: boolean;
          displayName?: string;
          logoUrl?: string | null;
          icon?: string | null;
          strings?: { iconTint?: string | null };
          capabilities?: { permissionModes?: string[]; supportsServiceTier?: boolean };
        }>>;
        models(args: { providerId: string; environmentId?: string; hostId?: string }): Promise<{
          models: Array<{ id: string; model: string; supportedReasoningEfforts: Array<{ reasoningEffort: string }> }>;
          selectedOnlyModels: Array<{ id: string; model: string; supportedReasoningEfforts: Array<{ reasoningEffort: string }> }>;
          modelLoadError: { providerId: string; code: string; detail?: string | null } | null;
        }>;
      };
      assistant: PluginSdkAssistant;
      inbox: {
        search(args: PluginSdkInboxSearchArgs): Promise<PluginSdkInboxSearchResult>;
        read(args: { projectIds: string[]; entryId: string; documentIndex?: number }): Promise<PluginSdkInboxReport>;
        push(args: { projectId: string; comments: string; offerAgentFix?: true; notify?: 'loud'; requestId?: string }): Promise<{ id: string }>;
      };
      capabilities: PluginCapabilityIntrospection;
      projects: {
        list(): Promise<Array<{ id: string; name: string; path?: string; icon?: import('@zana-ai/zcc-plugin-sdk').ProjectIcon; color?: '#2f81f7' | '#3fb950' | '#d4a017' | '#bc8cff' | '#39c5cf' | '#f85149' | '#ff7b72' | '#8b949e'; executionMachines?: PluginSdkProjectMachine[] }>>;
        setIcon(args: { projectId: string; icon: import('@zana-ai/zcc-plugin-sdk').ProjectIcon }): Promise<void>;
      };
    };
    readonly host: {
      experimental_call(method: string, input?: unknown): Promise<unknown>;
      /**
       * Project-bound host call. Main resolves `projectId` to a machine and root: the machine is
       * `hostId ?? the project's machine ?? the primary machine`. A project registered only on another
       * machine runs there, confined on that machine's own project catalogue.
       */
      projectCall(request: { projectId: string; hostId?: string; method: string; input?: unknown }): Promise<{ result: unknown }>;
    };
    readonly services: {
      provide(implementation: object): void;
      /** Plugins run in separate processes: every member is an asynchronous call, so `await` it. */
      use<T extends object>(pluginId: string): {
        readonly [K in keyof T]: NonNullable<T[K]> extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : () => Promise<T[K]>;
      };
      has(pluginId: string): Promise<boolean>;
    };
    onDispose(hook: () => void | Promise<void>): void;
  }
}

declare module '@zana-ai/zcc-plugin-sdk/app' {
  export interface MarkdownProps {
    content: string;
    className?: string;
    editor?: { label: string; onChange(markdown: string): void; disabled?: boolean; placeholder?: string };
  }
  export function Markdown(props: MarkdownProps): import('react').ReactElement | null;
  export interface PluginOwnedThreadIconProps {
    threadId: string;
    size: number;
    fallback: import('react').ReactNode;
  }
  export interface PluginOwnedThreadTitleProps {
    threadId: string;
    title: string;
    openPanel(): void;
  }

  export interface PluginProfileBot {
    /** Home and reply threads already represented in this bot’s conversation. */
    conversationThreadIds?: readonly string[];
    id: string;
    name: string;
    projectId: string;
    color?: string;
    /** Offer this bot as the primary assistant at the top of the main sidebar in Basic and Advanced. */
    primaryInBasic?: boolean;
    mainThreadId?: string;
    /** Stable template identity within this contributor's namespace. */
    templateKey?: string;
    suggestedProfiles?: readonly string[];
    recordKinds?: readonly string[];
  }

  export interface PluginProfileBotDirectory {
    list(pluginId: string): Promise<readonly PluginProfileBot[]>;
    open(pluginId: string, botId: string): Promise<string>;
    changeChannel?: string;
    /** Resolve an existing record thread, or send an explicit first message to it. */
    recordThread?(pluginId: string, botId: string, page: { pluginId: string; panel: string; projectId?: string; view?: string; page?: ZccPageContext },
      send?: { prompt: string; requestId: string }): Promise<string | null>;
  }

  export interface PluginViewProfileBinding {
    /** Installed pins currently available for this profile. The host verifies record access on use. */
    pinnedBots?: readonly { contributorId: string; botId: string; name: string; projectId: string; recordKinds?: readonly string[] }[];
    id: string;
    connectionId?: string;
    showContext: boolean;
    setConnection(id: string | undefined): void;
  }
  export interface PluginNavPanelProps {
    pluginId: string;
    subPath: string;
    viewProfile?: PluginViewProfileBinding;
  }
  export interface PluginWorkModeSidebarProps extends PluginNavPanelProps {
    active?: boolean;
    openPage(subPath?: string): void;
  }
  export interface PluginWorkModeRegistration {
    sidebar: import('react').ComponentType<PluginWorkModeSidebarProps>;
    sidebarLabel?: string;
    supportsRecordContext?: boolean;
    destinations?: readonly { id: string; label: string; icon?: string; visible?: boolean }[];
    destinationPath?(id: string, connectionId?: string): string;
    destinationForPath?(subPath: string): string | readonly string[] | undefined;
    /** Destination to open in Basic by default. A saved View can override it. */
    basicHome?: string;
    listConnections?(pluginId: string): Promise<readonly { id: string; label: string }[]>;
  }
  export interface PluginNavPanelRegistration {
    id: string;
    pluginId: string;
    generation: number;
    title: string;
    icon: string;
    path?: string;
    placement?: 'sidebar' | 'extensions' | 'unlisted';
    component: import('react').ComponentType<PluginNavPanelProps>;
    headerContent?: import('react').ComponentType<PluginNavPanelProps>;
    experimental_sidebarAccessory?: import('react').ComponentType;
    experimental_basicSidebarSection?: import('react').ComponentType<BasicSidebarSectionProps>;
    experimental_sidebarSection?: import('react').ComponentType<PluginSidebarSectionProps>;
    experimental_activityPanel?: import('react').ComponentType<PluginActivityPanelProps>;
    experimental_workMode?: PluginWorkModeRegistration;
    /** Offers this page as the Basic home for an existing View ID with no saved home. */
    experimental_basicHomeFor?: string;
    experimental_profileBots?: PluginProfileBotDirectory;
  }
  export interface BasicSidebarSectionProps extends Pick<PluginSidebarSectionProps, 'dragHandle' | 'onNavigate' | 'viewPins'> {
    /** Recent visible replies from this contributor, keyed by thread. */
    conversationPreviews?: ReadonlyMap<string, { text: string; at: number }>;
    searchQuery: string;
    compact?: boolean;
    activeThreadId: string | null;
    projectIds: readonly string[];
    openThread(threadId: string): void;
    registerThreads(threadIds: readonly string[]): () => void;
  }
  export interface PluginSidebarSectionProps {
    /** Active view pins use the ids returned by the contributor’s profile directory. */
    viewPins?: { ids: readonly string[]; canAdd: boolean; set(id: string, pinned: boolean): void; edit(): void };
    activeThreadId: string | null;
    openThread(threadId: string): void;
    panelLink: import('react').ReactNode;
    dragHandle?: import('react').HTMLAttributes<HTMLElement>;
    onNavigate?: (event: { preventDefault(): void }) => void;
  }
  export interface PluginActivityPanelProps {
    projectId: string | null;
    onNavigate(): void;
    onWorkingCountChange(count: number): void;
  }

  export function useRpc(): { call<T = unknown>(method: string, input?: unknown): Promise<T> };
  export function useRealtime(channel: string, handler: (payload: unknown) => void): void;
  export interface PluginAgentActivity {
    id: string;
    kind: 'thread' | 'cli';
    state: 'working' | 'idle' | 'needs-you' | 'unknown';
  }
  export interface PluginAgentActivitySnapshot {
    ready: boolean;
    agents: readonly PluginAgentActivity[];
  }
  export interface PluginContentScriptContext {
    readonly pluginId: string;
    readonly generation: number;
    readonly signal: AbortSignal;
    /** Main-shell initial snapshot and changes; scoped windows remain unready. */
    readonly experimental_observeAgents?: (listener: (snapshot: PluginAgentActivitySnapshot) => void) => () => void;
    readonly experimental_onSignal?: (channel: string, listener: (payload: unknown) => void) => () => void;
  }
  export interface ContextReference {
  version: 1;
  comment?: string;
  label: string;
  text: string;
  source?:
    | { kind: 'thread'; threadId: string; messageId: string; sourceSeqEnd: number }
    | { kind: 'file'; path: string; startLine?: number; endLine?: number; projectId?: string; hostId?: string }
    | { kind: 'plugin'; pluginId: string; resourceId: string; path?: string; revision?: string; heading?: string };
}

  export interface PluginBrowserPage {
    evaluate(expression: string, options?: { world?: 'main' | 'isolated' }): Promise<unknown>;
    onMessage(listener: (data: unknown) => void): () => void;
  }
  export interface PluginBrowserComposer {
    insert(reference: ContextReference): boolean;
    update(resourceId: string, reference: ContextReference | null): boolean;
    onSubmitted(listener: () => void): () => void;
    focus(): void;
  }
  export interface PluginBrowserToolbarActionProps {
    pluginId: string; threadId: string; tabId: string; url: string;
    page: PluginBrowserPage | null; composer: PluginBrowserComposer;
  }
  export const CONTEXT_REFERENCE_MIME: 'application/x-zcc-context-reference';
  export const MAX_CONTEXT_REFERENCE_TEXT: 100000;
  export const MAX_CONTEXT_REFERENCES: 24;
  export const MAX_CONTEXT_REFERENCES_TEXT: 400000;
  export function parseContextReference(value: unknown): ContextReference | null;
  export function parseContextReferences(value: unknown): ContextReference[] | null;
  export function contextReferenceLocation(reference: ContextReference): string;
  export function contextReferencePrompt(reference: ContextReference): string;
  export function contextReferenceFromClipboard(data: Pick<DataTransfer, 'getData'> | null): ContextReference | null;
  export function writeContextReference(event: Pick<ClipboardEvent, 'clipboardData' | 'preventDefault'>, reference: ContextReference): boolean;
  export function copyContextSelection(event: Pick<ClipboardEvent, 'clipboardData' | 'preventDefault'>, root: HTMLElement, metadata: Omit<ContextReference, 'text'>): boolean;

  export function contextReferenceFromEditorSelection(selection: { version: 1; path: string; text: string; startLine?: number; endLine?: number }): ContextReference;
  export interface PluginComposerApi {
    readonly text: string;
    setText(next: string): void;
    updateText(updater: (current: string) => string): void;
    clear(): void;
    focus(): void;
    insertContextReference?(reference: ContextReference): boolean;
  }
  export type ZccPanelAgentOptions =
    | { threadId: string; title?: string }
    | { draft: { prompt: string; bot?: { contributorId: string; botId: string; recordKind: string; connectionLabel: string }; projectId?: string; view?: string; references?: readonly ContextReference[]; selection?: { version: 1; path: string; text: string; startLine?: number; endLine?: number } }; title?: string };
  export interface ZccPanelToolOptions {
    actionId: string;
    /** Tab label. Defaults to the action's title. */
    title?: string;
    params?: JsonValue;
  }
  export interface ZccPanelScope {
    /** Stable page resource identity. Does not grant access to that resource. */
    id: string;
    /** Optional view identity, e.g. a tool group within the resource. */
    view?: string;
    /** Project the resource belongs to, for a global page with a project picker. Main authorizes it. */
    projectId?: string;
  }
  export interface ZccPinnedItem {
    /** Opaque to the host, at most 256 characters, no control characters. Also the route `subPath` and the `setPanelScope` id. Names the item; never grants access. */
    itemKey: string;
    /** Tab label, at most 120 characters, no control characters. */
    title: string;
    /** Short host-known icon token (letters, digits, `_`, `-`; at most 32), never a URL. */
    icon?: string;
    /** Project the item belongs to. Used when registered; otherwise the host uses the current project. */
    projectId?: string;
  }
  export interface ZccPinnedItemUpdate {
    /** New tab label, validated like `ZccPinnedItem.title`. */
    title?: string;
    /** `false` marks the item gone, so its tab shows as unavailable. */
    available?: boolean;
  }
  /** Lightweight identity beside an assistant; IDs and paths grant no access. */
  export interface ZccPageContext {
    title: string;
    resourceId?: string;
    path?: string;
    view?: string;
    /** Reference for a live server read with page_context_read when needed. */
    mention?: { providerId: string; itemId: string };
  }
  export interface MachineSetupContext {
    active: boolean;
    lookup(hostId: string): { connected: boolean; addProject(): void } | undefined;
  }
  export function experimental_MachineSetup(props: { onClose(): void }): import('react').ReactElement | null;
  export interface ZccNavigate {
    toThread(threadId: string): void;
    toProject(projectId: string, options?: { tabId?: string; inMainWindow?: boolean }): void;
    toPluginPanel(path: string, options?: { subPath?: string; replace?: boolean }): void;
    toCompose(options?: { initialPrompt?: string; focusPrompt?: boolean }): void;
    supportsContextReferences?: true;
    addThreadContext?(reference: ContextReference): boolean;
  /** Conversations linked to the record currently published by this mounted plugin page. */
  recordConversations?(view: string): Promise<readonly { id: string; title: string | null; projectId: string }[]>;
  onRecordConversationsChanged?(listener: () => void): () => void;
    openPanelAgent(options: ZccPanelAgentOptions): boolean;
    /** Open one of this plugin's `threadPanelAction` tabs in this page's side panel. False when there is no side panel or the action does not match. */
    openPanelTool?(options: ZccPanelToolOptions): boolean;
    /** Open an HTTP(S) URL in the owning page's desktop browser panel. False when no browser can handle it. */
    openPanelBrowser?(url: string): boolean;
    /** Select the resource whose independent host side panel this page displays. Null restores the page default. */
    setPanelScope?(scope: ZccPanelScope | null): void;
    /** Pin an item of this page as a top-bar tab. Call only from a click or key handler (needs user activation). `itemKey` is also the route `subPath` and the `setPanelScope` id. False without a gesture, for invalid input, an unknown project, over the caps (20 total, 10 per plugin) or in a plugin view window. */
    pinTab?(item: ZccPinnedItem): boolean;
    /** Remove this plugin's tab for `itemKey`. */
    unpinTab?(itemKey: string): void;
    /** Whether this plugin has a tab pinned for `itemKey`, in any project. */
    isPinned?(itemKey: string): boolean;
    /** Called when this plugin's pinned tabs change. Returns an unsubscribe. */
    onPinnedChange?(callback: () => void): () => void;
    /** Tell the host a pinned item's title changed or the item is gone (`available: false`). Only this plugin's tabs; in memory only. */
    updatePinnedItem?(itemKey: string, update: ZccPinnedItemUpdate): void;
    /** Update on navigation; clear with null on unmount. Each message retains
     * identity/reference for queueing and retries; the agent fetches live content
     * on demand with page_context_read through the owning plugin. */
    setPageContext?(context: ZccPageContext | null): void;
  }
  export function useComposer(): PluginComposerApi;
  export function useZccNavigate(): ZccNavigate;

  /** Read-only fleet projection shared with the built-in Agents views. */
  export interface PluginFleetMember {
    /** Opaque, kind-qualified key. Pass this to onInspect. */
    key: string;
    kind: 'agent' | 'thread';
    title: string;
    projectId: string;
    status: 'working' | 'needs-you' | 'idle' | 'done' | 'error' | 'unknown';
    /** Done means the process exited, not that its task succeeded. */
    detail: string;
    live: boolean;
    scheduled: boolean;
    /** Display name of the session harness. */
    harness?: string;
    teamId?: string;
  }
  export interface PluginFleetSchedule {
    key: string;
    title: string;
    projectId: string;
    enabled: boolean;
    nextRunAt: string | null;
    running: boolean;
    /** Configured launch harness; a plan is not a live session. */
    harness?: string;
  }
  export interface PluginFleetExecution {
    key: string;
    projectId: string;
    title: string;
    state: string;
    needsAttention: boolean;
  }
  export interface PluginCliAgentTerminalProps {
    pluginId: string;
    projectId: string;
    sessionId: string;
    attachmentId: string;
    profile: string;
    title: string;
    active: boolean;
    onUnavailable(): void;
  }
  export interface PluginCliAgentTerminalRegistration {
    pluginId: string;
    generation: number;
    id: string;
    component: import('react').ComponentType<PluginCliAgentTerminalProps>;
  }
  export interface PluginAgentsViewProps {
    projectId: string | null;
    projects: readonly { id: string; name: string; color?: string }[];
    members: readonly PluginFleetMember[];
    schedules: readonly PluginFleetSchedule[];
    executions: readonly PluginFleetExecution[];
    /** Full scoped population, before search. Use for stable spatial layouts; older hosts omit it. */
    population?: {
      members: readonly PluginFleetMember[];
      schedules: readonly PluginFleetSchedule[];
      executions: readonly PluginFleetExecution[];
    };
    includeScheduled: boolean;
    searchQuery: string;
    /** Host resolves only keys in the current scoped population, including search-hidden items. */
    onInspect(key: string): void;
  }

  export interface PluginSettingsSectionRegistration {
    id: string;
    pluginId: string;
    generation: number;
    title?: string;
    description?: string;
    /** Also render this section under Settings → Machines. */
    experimental_showInMachines?: boolean;
    /** A titled section opens inline from Connect a machine. Untitled shortcuts keep their original placement. */
    experimental_machineSetup?: boolean | 'configure';
    /** Contribute remote workspace rows to the unscoped desktop Machines tree. No host authority. */
    experimental_machineRows?: import('react').ComponentType<{ filter: string; refreshKey: number }>;
    component: import('react').ComponentType<{
      pluginId: string;
      /** Only present inside a titled connection provider. Opens the native folder picker without granting host access. */
      machineSetup?: MachineSetupContext;
    }>;
  }

  /** Settings → Notifications contribution; mounted only while selected and enabled. */
  export interface PluginNotificationSoundProviderRegistration {
    id: string;
    title: string;
    description?: string;
    component: import('react').ComponentType<{ pluginId: string }>;
    mount(context: PluginContentScriptContext): void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
  }
  export function definePluginApp(
    setup: (app: {
      slots: Record<string, (registration: Record<string, unknown>) => void> & {
        navPanel(registration: Omit<PluginNavPanelRegistration, 'generation' | 'pluginId'>): void;
        experimental_cliAgentTerminal(registration: Omit<PluginCliAgentTerminalRegistration, 'generation' | 'pluginId'>): void;
        settingsSection(registration: Omit<PluginSettingsSectionRegistration, 'generation' | 'pluginId'>): void;
        notificationSoundProvider(registration: PluginNotificationSoundProviderRegistration): void;
      };
      contentScripts: { register(registration: { id: string; mount(context: PluginContentScriptContext): void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)> }): void };
    }) => void
  ): unknown;
  export function isPluginAppDefinition(value: unknown): boolean;
  export type { PluginApprovalBinding, PluginApprovalRequest, PluginApprovalResult } from '@zana-ai/zcc-plugin-sdk/server';
  /** Ask the host to draw an approval sheet for an action started from this plugin's UI. Resolves `unavailable` without a desktop host; fail closed. */
  export function requestApproval(pluginId: string, request: import('@zana-ai/zcc-plugin-sdk/server').PluginApprovalRequest): Promise<import('@zana-ai/zcc-plugin-sdk/server').PluginApprovalResult>;
  /** @deprecated Use requestApproval. */
  export const experimental_requestApproval: typeof requestApproval;
  export function callPluginRpc(pluginId: string, method: string, args?: unknown): Promise<unknown>;
  export function getPluginSettings(pluginId: string): Promise<{
    descriptors: Record<string, { type: string; label: string }>;
    values: Record<string, string | boolean | undefined>;
  }>;
  export function setPluginSettings(
    pluginId: string,
    values: Record<string, string | boolean | undefined>
  ): Promise<void>;
}

declare module '@zana-ai/zcc-plugin-sdk/testing' {
  export function createFakePluginHost(options?: { pluginId?: string; setProjectIcon?: import('@zana-ai/zcc-plugin-sdk/server').ZccPluginApi['sdk']['projects']['setIcon'] }): {
    zcc: import('@zana-ai/zcc-plugin-sdk/server').ZccPluginApi;
    harness: {
      callRpc(name: string, args?: unknown): Promise<unknown>;
      callAgentTool(name: string, input: unknown, ctx?: { threadId?: string; projectId?: string }): Promise<unknown>;
      httpRoutes: Array<{
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
        path: string;
        handler: Parameters<import('@zana-ai/zcc-plugin-sdk/server').ZccPluginApi['http']['route']>[2];
      }>;
      runCli(argv: string[], context?: { projectId?: string; threadId?: string; cwd?: string }): Promise<{
        exitCode: number;
        stdout: string;
        stderr: string;
      }>;
      setSettings(values: Record<string, string | boolean | undefined>): void;
      providers: import('@zana-ai/zcc-plugin-sdk/server').PluginProviderDeclaration[];
      settings: Record<string, { type: string; label: string; description?: string; default?: string | number | boolean }>;
      extraInstructions: string[];
      cli: { name: string; run: (...args: never[]) => unknown } | null;
      agentTools: Array<{ name: string }>;
      dispose(): Promise<void>;
    };
  };
}

declare module '@zana-ai/zcc-plugin-sdk/testing/app' {
  export function collectTestPluginApp(
    definition: unknown,
    pluginId?: string,
    generation?: number
  ): {
    pluginId: string;
    generation: number;
    providerIcons: Array<{ pluginId: string; generation: number; providerId: string; icon: unknown }>;
    navPanels: Array<{ id: string; title: string; component: unknown }>;
    browserToolbarActions: Array<{ id: string; title: string; component: unknown }>;
    settingsSections: Array<{ id: string; title?: string; experimental_showInMachines?: boolean }>;
    notificationSoundProviders: Array<import('@zana-ai/zcc-plugin-sdk/app').PluginNotificationSoundProviderRegistration>;
    pendingInteractions: Array<{ id: string }>;
  };
  export function installTestPluginRuntime(options?: {
    rpc?: Record<string, (input: unknown) => unknown | Promise<unknown>>;
  }): {
    rpcCalls: Array<{ method: string; input: unknown }>;
    navigateCalls: Array<{ method: string }>;
    emitRealtime(channel: string, payload?: unknown): void;
  };
  export function loadPluginApp(
    source: unknown | (() => Promise<unknown>),
    pluginId?: string,
    generation?: number
  ): Promise<{
    pluginId: string;
    settingsSections: Array<{ id: string; title?: string; experimental_showInMachines?: boolean; component: unknown }>;
    navPanels: Array<{ id: string; title: string; component: unknown }>;
    browserToolbarActions: Array<{ id: string; title: string; component: unknown }>;
  }>;
  export function renderSlot(
    registration: { component: unknown },
    props: object,
    options?: {
      rpc?: Record<string, (input: unknown) => unknown | Promise<unknown>>;
    }
  ): import('@testing-library/react').RenderResult & {
    findByText: (text: string | RegExp) => Promise<unknown>;
    inspection: {
      rpcCalls: Array<{ method: string; input: unknown }>;
      navigateCalls: Array<{ method: string }>;
    };
    lifecycle: { unmount(): void };
  };
}
