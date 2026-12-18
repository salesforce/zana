import type {
  AvailableModel,
  ClientTurnRequestId,
  DynamicTool,
  SessionMcpServer,
  InstructionMode,
  JsonObject,
  PendingInteractionCreate,
  PendingInteractionResolution,
  PermissionMode,
  PermissionPolicy,
  PromptInput,
  ProviderFork,
  ProviderRecoveryKind,
  RuntimeThreadExecutionOptions,
  SettingsUpdateResult,
  ThreadEvent,
  ToolCallRequest,
  ToolCallResponse,
} from "@zana-ai/zcc-domain/thread-runtime";
import type { HostDaemonAcpLaunchSpec } from "@zana-ai/zcc-host-daemon-contract";
import type { NativeToolDecision, NativeToolDecisionRequest, NativeToolSettledParams, ProviderHealthResult } from "@zana-ai/zcc-provider-bridge-protocol";

export type AgentRuntimeNativeToolDecisionRequest = NativeToolDecisionRequest & {
  providerId: string;
  projectId: string;
  environmentId: string;
};

export type AgentRuntimeNativeToolSettled = NativeToolSettledParams & {
  providerId: string;
  projectId: string;
  environmentId: string;
};

export type AgentRuntimeShellEnvironment = Record<string, string>;

export type AgentRuntimeExecutionOptions = RuntimeThreadExecutionOptions;

export interface AgentRuntimeCodexSkillRoot {
  id: string;
  providerId: "codex";
  skillDirectoryRootPath: string;
}

export interface AgentRuntimeClaudeCodeSkillRoot {
  id: string;
  providerId: "claude-code";
  localPluginPath: string;
}

export interface AgentRuntimePiSkillRoot {
  id: string;
  providerId: "pi";
  skillDirectoryRootPath: string;
}

export interface AgentRuntimeAcpSkill {
  description: string;
  name: string;
}

export interface AgentRuntimeAcpSkillRoot {
  id: string;
  providerId: "acp";
  skillDirectoryRootPath: string;
  skills: readonly AgentRuntimeAcpSkill[];
}

export type AgentRuntimeSkillRoot =
  | AgentRuntimeAcpSkillRoot
  | AgentRuntimeClaudeCodeSkillRoot
  | AgentRuntimeCodexSkillRoot
  | AgentRuntimePiSkillRoot;

/**
 * Final per-thread state snapshot taken when a provider process exits,
 * captured before the runtime clears the thread's state. This is the only way
 * consumers can distinguish an idle session from a crashed active turn or a
 * turn request awaiting its first provider lifecycle event.
 */
export interface AgentRuntimeProcessExitThreadState {
  activeTurnId: string | null;
  pendingTurnStart: boolean;
  providerThreadId: string | null;
  threadId: string;
}

export interface AgentRuntimeProcessExitInfo {
  providerId: string;
  threads: AgentRuntimeProcessExitThreadState[];
  code: number | null;
  expected: boolean;
  signal: string | null;
  stderr: string | null;
}

/**
 * A bridge's `provider/recovery` notification, stamped with the provider it
 * came from. `threadId` is the zcc thread for session-scoped hints and absent
 * for provider-wide ones (`authRequired`, account-level `rateLimited`).
 */
export interface AgentRuntimeProviderRecoveryHint {
  providerId: string;
  threadId?: string;
  kind: ProviderRecoveryKind;
  message: string;
  retryable: boolean;
}

// ---------------------------------------------------------------------------
// Runtime options
// ---------------------------------------------------------------------------

export interface AgentRuntimeOptions {
  /** Working directory for provider processes. */
  workspacePath: string;

  /** Extra paths workspace-write providers may mutate in addition to workspacePath. */
  additionalWorkspaceWriteRoots?: readonly string[];

  /** Environment variables passed to ALL provider processes. */
  env?: Record<string, string>;

  /** Environment variables injected into agent shell execution via adapters. */
  shellEnv?: AgentRuntimeShellEnvironment;

  /** Root directory containing per-thread storage directories. */
  threadStorageRootPath?: string;

  /** Optional directory containing bundled provider bridges. */
  bridgeBundleDir?: string;
  /**
   * Bounds for the turn-start watchdog (visible system/error when an
   * accepted turn never starts). Defaults: 120s threshold, 15s sweep.
   */
  turnStartWatchdog?: { thresholdMs?: number; intervalMs?: number };

  /** Optional executable used to run Node-based provider bridges. */
  bridgeNodeExecutablePath?: string;

  /** Optional env values needed by the executable used for Node-based bridges. */
  bridgeNodeEnv?: Record<string, string>;

  /** Optional caller-provided skill roots to expose to provider sessions. */
  skillRoots?: readonly AgentRuntimeSkillRoot[];

  /** Called when a provider emits a translated event.
   *  Every event has `threadId` (zcc ID) and `providerThreadId` (provider's internal ID). */
  onEvent: (event: ThreadEvent) => void;

  /** Called when a provider needs to execute a tool.
   *  `threadId` is always the ZCC thread id and `providerThreadId` is always present. */
  onToolCall: (request: ToolCallRequest) => Promise<ToolCallResponse>;

  /** Native-tool veto, scoped from the live provider process and thread records. */
  onNativeToolDecision?: (
    request: AgentRuntimeNativeToolDecisionRequest,
    signal: AbortSignal,
  ) => Promise<NativeToolDecision>;

  /** Observational completion of a native tool call (OBL-011), scoped like the veto. Fire-and-forget: never awaited. */
  onNativeToolSettled?: (event: AgentRuntimeNativeToolSettled) => void;

  /** Called when a provider pauses for user permission or approval.
   *  The runtime converts provider-native requests into zcc's shared pending-interaction contract. */
  onInteractiveRequest?: (
    request: PendingInteractionCreate,
  ) => Promise<PendingInteractionResolution>;

  /** Called on provider stderr lines. */
  onStderr?: (line: string, threadId?: string) => void;

  /** Called when a provider process exits unexpectedly. */
  onProcessExit?: (info: AgentRuntimeProcessExitInfo) => void;
  /**
   * The retry ladder for a request a bridge rejected with a retryable
   * `rateLimited` recovery hint: one re-send per entry, after that delay.
   * Default: [2s, 8s]. Tests shorten it.
   */
  rateLimitRetry?: { delaysMs?: readonly number[] };
  /**
   * Called when a bridge raises a typed `provider/recovery` hint, after the
   * runtime has recorded it for the action it drives. A runtime signal, never
   * a timeline event.
   */
  onProviderRecovery?: (hint: AgentRuntimeProviderRecoveryHint) => void;
}

// ---------------------------------------------------------------------------
// Runtime interface
// ---------------------------------------------------------------------------

/**
 * A plugin-delivered provider bridge, resolved by the host daemon: the bridge
 * artifact has been downloaded, hash-verified, and cached at `artifactPath`.
 * Rides per-call like the ACP launch spec; `sha256` keys process identity so
 * a plugin update (new artifact hash) gets a fresh bridge process.
 */
export interface AgentRuntimeBridgeLaunch {
  /** Host-owned opaque generation; separates new launches without interrupting existing threads. */
  environmentRevision?: string;
  /** The plugin that ships this bridge. Scopes the process's directories. */
  pluginId: string;
  /**
   * This plugin's persistent bridge directory on this host, already created by
   * the daemon. The bootstrap hands it to the bridge; the matching temp dir is
   * this process's own and is created and removed by the bootstrap.
   */
  dataDir: string;
  /**
   * Which bridge binary to run, as the server decided it: a hash-verified
   * plugin artifact already cached on this host, or a bridge inside the
   * daemon's own bundle (Pi).
   */
  source:
    | { kind: "artifact"; digest: string; artifactPath: string }
    | { kind: "daemon-bundled"; id: string };
  /** Server-validated capabilities from the provider declaration. */
  capabilities: {
    providerInstallation?: boolean;
    supportsServiceTier: boolean;
    permissionModes: PermissionMode[];
    supportsThreadArchive: boolean;
    supportsThreadRename: boolean;
    fork: ProviderFork;
  };
  /** Opaque provider-owned launch statics included in the process key. */
  providerOptions?: JsonObject;
  envPassthrough?: readonly string[];
  /**
   * Host-configured values for names in `envPassthrough` that the host
   * process env leaves unset (an explicit host env value wins). Names outside
   * `envPassthrough` are ignored. Part of the process key.
   */
  envPassthroughDefaults?: Readonly<Record<string, string>>;
}

export interface EnsureProviderArgs {
  /** Immutable skill catalog selected for this session. */
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  acpLaunchSpec?: HostDaemonAcpLaunchSpec;
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  /**
   * Providers with thread-scoped processes use this to start the process for a
   * specific zcc thread. Omit it for provider-scoped maintenance work such as
   * model listing.
   */
  forThreadId?: string;
  providerId: string;
}

/** Whether a session is human-driven or an unattended worker. */
export type AgentSessionKind = "interactive" | "automated";

export interface StartThreadArgs {
  /** Immutable skill catalog selected for this session. */
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  acpLaunchSpec?: HostDaemonAcpLaunchSpec;
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  environmentId: string;
  threadId: string;
  projectId: string;
  providerId: string;
  clientRequestId?: ClientTurnRequestId;
  input?: PromptInput[];
  inputGroups?: PromptInput[][];
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  mcpServers?: SessionMcpServer[];
  disallowedTools?: readonly string[];
  instructionMode?: InstructionMode;
  /** Absent means interactive. Bridges enforce automated isolation themselves. */
  sessionKind?: AgentSessionKind;
  /** JSON Schema constraining the session's structured output. Session-level
   *  structured output is claude-code only (SDK `outputFormat` is fixed at
   *  query creation); other adapters reject it. Absent means no structured
   *  output. */
  outputSchema?: JsonObject;
  /**
   * Present means fork the new thread from this source provider session
   * instead of starting fresh; absent means a normal start.
   */
  fork?: { sourceProviderThreadId: string; sourceProviderCheckpointId?: string };
}

export interface StartThreadResult {
  providerThreadId: string;
  /** Set only when the provider explicitly reported per-session restore support at start. */
  sessionRestorable?: boolean;
}

export interface PrepareThreadRewindArgs {
  /** Immutable skill catalog selected for this session. */
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  acpLaunchSpec?: HostDaemonAcpLaunchSpec;
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  environmentId: string;
  threadId: string;
  leaseId: string;
  projectId: string;
  providerId: string;
  sourceProviderThreadId: string;
  retainThroughProviderCheckpoint: string;
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  mcpServers?: SessionMcpServer[];
  disallowedTools?: readonly string[];
  instructionMode?: InstructionMode;
}

export interface PrepareThreadRewindResult {
  providerThreadId: string;
}

export interface DiscardThreadRewindArgs {
  leaseId: string;
}

export interface ResumeThreadArgs {
  /** Immutable skill catalog selected for this session. */
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  acpLaunchSpec?: HostDaemonAcpLaunchSpec;
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  environmentId: string;
  threadId: string;
  projectId?: string;
  providerThreadId?: string;
  providerId: string;
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  mcpServers?: SessionMcpServer[];
  disallowedTools?: readonly string[];
  instructionMode?: InstructionMode;
  /** Absent means interactive. Bridges enforce automated isolation themselves. */
  sessionKind?: AgentSessionKind;
  /**
   * Strict resume: the provider must natively reload the session or the call
   * fails. A provider that cannot confirm a native load fails closed.
   */
  requireNativeLoad?: true;
}

export interface ResumeThreadResult {
  providerThreadId: string;
  /** Present only for requireNativeLoad resumes. True only when the provider confirmed a native load. */
  nativeLoaded?: boolean;
}

export interface RunTurnArgs {
  threadId: string;
  input: PromptInput[];
  inputGroups?: PromptInput[][];
  clientRequestId: ClientTurnRequestId;
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
}

export interface SteerTurnArgs {
  strict?: true;
  threadId: string;
  expectedTurnId: string;
  input: PromptInput[];
  inputGroups?: PromptInput[][];
  clientRequestId: ClientTurnRequestId;
  options: AgentRuntimeExecutionOptions;
  instructions?: string;
}

export interface SteerTurnAppliedResult {
  status: "steered";
}

export interface SteerTurnStaleResult {
  status: "stale";
  activeTurnId: string | null;
}

export type SteerTurnResult = SteerTurnAppliedResult | SteerTurnStaleResult;

export interface StopThreadArgs {
  threadId: string;
}

export interface StopThreadResult {
  providerCheckpointId: string | null;
}

export interface AgentRuntimeProviderSession {
  providerId: string;
  providerThreadId: string;
}

export interface WaitForActiveTurnArgs {
  timeoutMs: number;
}

export interface ReapIdleProviderSessionsArgs {
  idleForMs: number;
  nowMs: number;
  providerSessionReapingEnabled: boolean;
  /**
   * Generic hold predicate: a thread for which this returns true is skipped by
   * the sweep and keeps its live provider session. The runtime attaches no
   * meaning to why a caller holds a thread.
   */
  isThreadHeld?: (threadId: string, nowMs: number) => boolean;
  runThreadExclusive?: (
    threadId: string,
    work: () => Promise<ReapedIdleProviderSession | null>,
  ) => Promise<ReapedIdleProviderSession | null>;
}

export interface ReapedIdleProviderSession {
  idleForMs: number;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

export interface ReapIdleProviderSessionsResult {
  reapedSessions: ReapedIdleProviderSession[];
}

export interface RenameThreadArgs {
  threadId: string;
  title: string;
}

export interface ClearThreadGoalArgs {
  threadId: string;
}

export interface UpdateThreadSettingsArgs {
  threadId: string;
  revision: number;
  fromMode?: PermissionMode;
  /** The FULL permission option set; bridges diff every field. */
  options: PermissionPolicy;
}

export interface StopBackgroundTaskArgs {
  threadId: string;
  /** zcc item id of the running background task. */
  itemId: string;
}

export interface ArchiveThreadArgs {
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

export interface UnarchiveThreadArgs {
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  providerId: string;
  providerThreadId: string;
  threadId: string;
}

export interface ListModelsArgs {
  providerId: string;
  acpLaunchSpec?: HostDaemonAcpLaunchSpec;
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  cwd?: string;
  /** Background refresh: the bridge must not start a provider session. */
  lazy?: boolean;
}

export interface ProviderHealthArgs {
  providerId: string;
  acpLaunchSpec?: HostDaemonAcpLaunchSpec;
  bridgeLaunch?: AgentRuntimeBridgeLaunch;
  cwd?: string;
}

export interface AgentRuntime {
  ensureProvider(args: EnsureProviderArgs): Promise<void>;

  startThread(args: StartThreadArgs): Promise<StartThreadResult>;

  prepareThreadRewind(
    args: PrepareThreadRewindArgs,
  ): Promise<PrepareThreadRewindResult>;

  discardThreadRewind(args: DiscardThreadRewindArgs): Promise<void>;

  resumeThread(args: ResumeThreadArgs): Promise<ResumeThreadResult>;

  runTurn(args: RunTurnArgs): Promise<void>;

  steerTurn(args: SteerTurnArgs): Promise<SteerTurnResult>;

  /**
   * Stops the thread's active turn and removes the thread from the runtime:
   * identity, execution config, and turn state are cleared, so `hasThread`
   * reports `false` afterwards and the next turn must go through
   * `resumeThread`. The provider process keeps running for other threads.
   */
  stopThread(args: StopThreadArgs): Promise<StopThreadResult>;

  clearThreadGoal(args: ClearThreadGoalArgs): Promise<{ cleared: boolean }>;

  /**
   * Changes the permission policy of a live thread without a prompt. Returns
   * the bridge's result verbatim; a bridge that lacks the `threadSettings`
   * capability yields `{ status: "unsupported" }`, never a success.
   */
  updateThreadSettings(
    args: UpdateThreadSettingsArgs,
  ): Promise<SettingsUpdateResult>;

  /**
   * Asks the provider to stop one background task. `stopped: false` means
   * the provider cannot stop it (capability absent, item unknown, or the
   * session is gone); the turn and the thread are left untouched.
   */
  stopBackgroundTask(args: StopBackgroundTaskArgs): Promise<{ stopped: boolean }>;

  renameThread(args: RenameThreadArgs): Promise<void>;

  archiveThread(args: ArchiveThreadArgs): Promise<void>;

  unarchiveThread(args: UnarchiveThreadArgs): Promise<void>;

  listModels(args: ListModelsArgs): Promise<{
    models: AvailableModel[];
    selectedOnlyModels: AvailableModel[];
    detail?: "basic";
    acpMode?: { currentValue?: string; options: Array<{ value: string; name?: string }> };
  }>;

  providerHealth(args: ProviderHealthArgs): Promise<ProviderHealthResult>;

  listRunningProviders(): string[];

  /** Active turn id for the thread, or `null` when no turn is running. */
  getActiveTurnId(threadId: string): string | null;

  /**
   * Resolves with the active turn id as soon as one is known: immediately if
   * a turn is already active, on the next `turn/started` observation
   * otherwise. Resolves `null` on timeout or when the thread goes idle
   * (stopped, cleared, or its provider process exits) before a turn starts.
   */
  waitForActiveTurn(
    threadId: string,
    args: WaitForActiveTurnArgs,
  ): Promise<string | null>;

  /** Provider identity for a hosted thread, or `null` when not hosted. */
  getProviderSession(threadId: string): AgentRuntimeProviderSession | null;

  /**
   * Stops idle live provider sessions without deleting zcc thread state or
   * provider history. The next turn must resume from the persisted provider
   * thread id.
   */
  reapIdleProviderSessions(
    args: ReapIdleProviderSessionsArgs,
  ): Promise<ReapIdleProviderSessionsResult>;

  /** Whether the runtime currently hosts the thread (turns can run on it). */
  hasThread(threadId: string): boolean;

  /** Thread ids with an active turn or an accepted turn awaiting its first event. */
  getLiveThreadIds(): string[];

  /**
   * Whether any hosted thread still has an open background task (a workflow or
   * backgrounded command). These outlive their spawning turn, so a runtime with
   * no active turn can still be doing real work that a shutdown would destroy.
   */
  hasOpenBackgroundWork(): boolean;

  shutdown(): Promise<void>;
}
