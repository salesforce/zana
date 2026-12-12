export { providerUsageResultSchema } from '@zana-ai/zcc-provider-bridge-protocol';
/**
 * `@zana-ai/zcc-plugin-sdk/provider-bridge` — the published authoring surface for a provider
 * bridge.
 *
 * A provider bridge ships inside its plugin's `zcc.host` artifact, and a host
 * artifact may not import private `@bb/*` workspace packages: an external
 * plugin cannot resolve them. Everything a bridge needs therefore has to be
 * reachable through this package, which is why this module exists — it is the
 * bridge half of the same facade the root export already is for
 * `ZccPluginApi`/`@zana-ai/zcc-domain/thread-runtime` types.
 *
 * Curated by hand, never `export *`. The list below is the surface ZCC promises
 * bridge authors; a name that is not here is ZCC-internal and may move. It is
 * grouped the way a bridge consumes it:
 *
 *   1. the bridge entry contract (how a module declares itself a bridge),
 *   2. the protocol — request/notification vocabulary and param schemas,
 *   3. the bridge kit — the authoring helpers (JSON-RPC framing, tool-call and
 *      interaction codecs, id scoping, visibility, translation helpers),
 *   4. the event vocabulary the protocol's payloads are made of.
 *
 * On (4): those shapes live in `@zana-ai/zcc-domain/thread-runtime`, which is ZCC's persisted-thread
 * vocabulary shared by the server, the app and the runtime — moving it into
 * this package would invert the dependency and make the plugin SDK own the
 * product's core domain. So the SDK names them here instead, and the published
 * bundle inlines them, exactly as the root export already does for
 * `PromptInput` and friends. See `docs/api_to_audit.md` for the audit this
 * owes before the surface stabilizes.
 *
 * Runtime, not stubs: unlike `@zana-ai/zcc-plugin-sdk` and `@zana-ai/zcc-plugin-sdk/host`
 * — whose host-artifact members are build-time stubs because their real
 * implementations belong to the server — everything here is pure schema and
 * pure helper code with no daemon-pinned behavior, so a bridge artifact simply
 * bundles it.
 */

export {
  confinedConfigParent as experimental_confinedConfigParent,
  createConfinedConfigLeaf as experimental_createConfinedConfigLeaf,
  linkProjects as experimental_linkProjects,
  removeConfinedConfigLeaf as experimental_removeConfinedConfigLeaf,
  sweepConfinedConfigLeaves as experimental_sweepConfinedConfigLeaves,
  writeAtomic0600 as experimental_writeAtomic0600,
} from './automated-config-lifecycle.js';
export type {
  ConfinedConfigLeafInput,
  SweepConfinedConfigLeavesInput,
} from './automated-config-lifecycle.js';

// ---------------------------------------------------------------------------
// 1. The bridge entry contract
// ---------------------------------------------------------------------------

export {
  PROVIDER_BRIDGE_EXPORT_NAME,
  experimental_defineProviderBridge,
} from "@zana-ai/zcc-provider-bridge-protocol/bridge-kit";
export type {
  ProviderBridgeContext,
  ProviderBridgeDefinition,
  ProviderBridgeEntry,
} from "@zana-ai/zcc-provider-bridge-protocol/bridge-kit";

// ---------------------------------------------------------------------------
// 2. The Provider Bridge Protocol
//
// `threadSettingsParamsSchema` / `threadSettingsResultSchema` (`thread/settings`)
// are an OPTIONAL capability: a bridge opts in with `capabilities.threadSettings`
// (default `false`). A bridge that does not advertise it is never sent the
// request. The SDK ACP kit (`@zana-ai/zcc-plugin-sdk/provider-bridge/acp`)
// reports `threadSettings: false` (unsupported). Available since the SDK
// release that first exported these schemas; older SDKs do not export them.
// ---------------------------------------------------------------------------

export {
  BRIDGE_INBOUND_REQUEST_METHODS,
  nativeToolDecisionRequestSchema,
  nativeToolDecisionSchema,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  BRIDGE_REQUEST_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V2,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  initializeParamsSchema,
  modelListParamsSchema,
  skillsConfigureParamsSchema,
  threadArchiveParamsSchema,
  threadDiscardParamsSchema,
  threadForkParamsSchema,
  threadGoalClearParamsSchema,
  threadBackgroundTaskStopParamsSchema,
  threadNameSetParamsSchema,
  threadResumeParamsSchema,
  threadSettingsParamsSchema,
  threadSettingsResultSchema,
  threadStartParamsSchema,
  threadStopParamsSchema,
  threadUnarchiveParamsSchema,
  turnStartParamsSchema,
  turnSteerParamsSchema,
  threadDeltaNotificationParamsSchema,
  threadDeltaSchema,
  providerRecoveryHintSchema,
  providerRecoveryNotificationSchema,
  providerMaintenanceParamsSchema,
  providerInstallationRunParamsSchema,
  providerInstallationStatusParamsSchema,
} from "@zana-ai/zcc-provider-bridge-protocol";
export type {
  NativeToolDecisionRequest,
  NativeToolDecision,
  BridgeExecutionOptions,
  DeltaBackgroundTaskShape,
  DeltaFileChange,
  DeltaItemShape,
  DeltaNoTurnFallback,
  DeltaPresentation,
  InitializeResult,
  ProviderHealth,
  ProviderHealthResult,
  ProviderInstallationCommand,
  ProviderInstallationRunParams,
  ProviderInstallationRunResult,
  ProviderInstallationStatus,
  ProviderInstallationStatusParams,
  ProviderMaintenanceParams,
  ProviderRecoveryHint,
  ProviderRecoveryNotification,
  ProviderUsage,
  ProviderUsageResult,
  ProviderUsageWindow,
  ThreadDelta,
} from "@zana-ai/zcc-provider-bridge-protocol";

// ---------------------------------------------------------------------------
// 3. The bridge kit
// ---------------------------------------------------------------------------

export {
  UNSTAMPED_THREAD_ID,
  ZERO_TOKEN_USAGE,
  addTokenUsage,
  bashArgsSchema,
  bridgeRequestEnvelopeSchema,
  buildAcceptedUserMessageEvent,
  buildEditDiff,
  buildShellEnvOverrides,
  buildFileChangeItem,
  buildGenericToolCallItem,
  buildToolResultItem,
  buildUnhandledProviderEvents,
  clampPercent as experimental_clampPercent,
  commandOutput as experimental_commandOutput,
  compareVersions as experimental_compareVersions,
  completeStartedToolItem,
  createBridgeIo,
  createBridgeLineHandler,
  createNativeToolDecisionTracker,
  createNativeToolSettledReporter,
  createPendingToolCallTracker,
  createProviderTurnStateRegistry,
  createProviderVisibilityMetadata,
  createScopedItemIdFactory,
  createUnhandledProviderEvent,
  decodeBridgeJsonRpcResponse,
  decodeToolCallResponsePayload,
  buildBridgeToolCallContent as experimental_buildBridgeToolCallContent,
  downloadedInstallerCommand as experimental_downloadedInstallerCommand,
  errorEnvelopeSchema,
  extractResultText,
  COMPACTION_PRESENTATION as experimental_COMPACTION_PRESENTATION,
  REASONING_PRESENTATION as experimental_REASONING_PRESENTATION,
  fileReadPresentation as experimental_fileReadPresentation,
  formatCommand as experimental_formatCommand,
  planStepsPresentation,
  planStepsPresentation as experimental_planStepsPresentation,
  presentationDetail as experimental_presentationDetail,
  presentationFileName as experimental_presentationFileName,
  presentationTitle as experimental_presentationTitle,
  searchPresentation as experimental_searchPresentation,
  toolPresentation as experimental_toolPresentation,
  webFetchPresentation as experimental_webFetchPresentation,
  webSearchPresentation as experimental_webSearchPresentation,
  withTitle as experimental_withTitle,
  getRawSdkMessage,
  getRecordProperty,
  getStringProperty,
  installationVerification as experimental_installationVerification,
  isRecord,
  jsonRpcEnvelopeSchema,
  mimeTypeFromExtension,
  normalizeProviderCommandOutput,
  npmCommand as experimental_npmCommand,
  npmGlobalInstallCommand as experimental_npmGlobalInstallCommand,
  npmGlobalInstallSource as experimental_npmGlobalInstallSource,
  npmLatestVersion as experimental_npmLatestVersion,
  probeNpmGlobalPackage as experimental_probeNpmGlobalPackage,
  queueAcceptedUserMessage,
  readBoundedLines as experimental_readBoundedLines,
  readCliVersion as experimental_readCliVersion,
  resolveExecutablePath as experimental_resolveExecutablePath,
  resolveProviderTerminalTurn,
  runBridgeRequest,
  sdkMessageEnvelopeSchema,
  shouldAutoDenyInteractiveRequest,
  textBlockSchema,
  threadContextWindowUsageEnvelopeSchema,
  threadIdentityEnvelopeSchema,
  toNonNegativeNumber,
  toOptionalRecord,
  toOptionalString,
  versionFrom as experimental_versionFrom,
  withParentToolCallId,
  withoutBridgeRuntimeEnv,
  experimental_isProviderBridgeRecording,
  experimental_recordProviderChildIo,
  ProviderRequestDecodeError,
  ProviderResponseEncodeError,
} from "@zana-ai/zcc-provider-bridge-protocol/bridge-kit";
export type {
  AcceptedUserMessageState,
  BridgeJsonRpcResponse,
  BridgeNativeToolDecisionRequest,
  BridgeNativeToolSettledNotification,
  BridgeToolCallRequest,
  BuildInteractiveResponseArgs,
  DecodedInteractiveRequest,
  EnsureProviderTurnStartedArgs,
  JsonRpcMessage,
  PreparedProviderCommandDispatch,
  ProviderInboundRequest,
  ProviderPostInitializeRequest,
  ProviderRawEventCoverage,
  ProviderRawEventDescription,
  ProviderRuntimeEvent,
  ProviderTurnStateRegistry,
  ProviderVisibilityMetadata,
} from "@zana-ai/zcc-provider-bridge-protocol/bridge-kit";

/**
 * A bridge that supervises child processes builds their environment with this
 * one allowlist function rather than handing them the daemon's own env
 * (incident rule: ambient env leaks).
 */
export {
  sanitizeInheritedChildProcessEnv,
  spawnPortableProcess as experimental_spawnPortableProcess,
  spawnPortablePipedProcess as experimental_spawnPortablePipedProcess,
  runPortableCommand as experimental_runPortableCommand,
  waitForProcessTreeKills as experimental_waitForProcessTreeKills,
} from "@zana-ai/zcc-agent-process-utils";

/**
 * A bridge that links folders it does not own (a user's skills folder, say)
 * removes those links with this, never a recursive `rmSync`: on Windows,
 * Electron's `rmSync` walks a directory junction and empties its target.
 */
export { removeUnlessRealDirectory as experimental_removeUnlessRealDirectory } from "@zana-ai/zcc-agent-process-utils";

/**
 * The ACP launch spec: the one core wire shape a bridge parses directly. It
 * arrives as provider-scoped static options (opaque to the runtime, meaningful
 * only to the bridge that declares the ACP tier), so its schema has to be
 * reachable from bridge code.
 */
export {
  hostDaemonAcpLaunchSpecSchema,
  normalizeHostDaemonAcpLaunchSpec,
} from "@zana-ai/zcc-host-daemon-contract";
export type { HostDaemonAcpLaunchSpec } from "@zana-ai/zcc-host-daemon-contract";

// ---------------------------------------------------------------------------
// 4. The event vocabulary
// ---------------------------------------------------------------------------

export {
  DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_CONFIG,
  DEFAULT_CLAUDE_CODE_MOCK_CLI_TRAFFIC_ENDPOINT,
  HIGH_REASONING_EFFORT,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  LOW_REASONING_EFFORT,
  MAX_REASONING_EFFORT,
  MEDIUM_REASONING_EFFORT,
  NONE_REASONING_EFFORT,
  ULTRACODE_REASONING_EFFORT,
  USER_QUESTION_MAX_OPTIONS,
  USER_QUESTION_MAX_QUESTIONS,
  XHIGH_REASONING_EFFORT,
  acpNativeReasoningSchema,
  acpPermissionCliSchema,
  acpReasoningCliSchema,
  backgroundTaskItemStatus,
  claudeCodeMockCliTrafficConfigSchema,
  claudeTaskToolNameSchema,
  claudeTaskToolOutputSchema,
  createStandaloneBuiltinCompactCommandInput,
  dynamicToolSchema,
  SESSION_MCP_SERVERS_MAX,
  sanitizeSessionMcpServers,
  sessionMcpServerSchema,
  getThreadEventScopeTurnId,
  instructionModeValues,
  isApprovalInteractionOutcome,
  isApprovalPendingInteractionPayload,
  isApprovalPendingInteractionResolution,
  isBackgroundAgentTaskType,
  isClaudeCodeMockCliTrafficEndpoint,
  isSettledBackgroundTaskStatus,
  isStandaloneBuiltinCompactCommand,
  isUserQuestionPendingInteractionPayload,
  isUserQuestionPendingInteractionResolution,
  jsonValueSchema,
  providerRawEventSchema,
  providerRecoveryKindSchema,
  pendingInteractionCommandActionSchema,
  pendingInteractionFileSystemPermissionsSchema,
  pendingInteractionMacOsPermissionsSchema,
  pendingInteractionNetworkPermissionsSchema,
  pendingInteractionRequestedPermissionProfileSchema,
  pendingInteractionResolutionSchema,
  approvalInteractionOutcomeSchema,
  userQuestionInteractionOutcomeSchema,
  providerInteractionOutcomeSchema,
  interactionRequestPayloadSchema,
  PLUGIN_INTERACTION_MAX_TITLE_LENGTH,
  permissionEscalationValues,
  reasoningEffortsForLevels,
  reasoningLevelSchema,
  reasoningLevelValues,
  removeCommandMentionsFromPromptInput,
  requireThreadEventScopeTurnId,
  runtimePermissionScopeValues,
  threadScope,
  toPositiveNumber,
  turnScope,
} from "@zana-ai/zcc-domain/thread-runtime";
export type {
  ApprovalInteractionOutcome,
  ApprovalPendingInteractionPayload,
  AvailableModel,
  BackgroundTaskStatus,
  BackgroundTaskUsage,
  ClaudeCodeMockCliTrafficConfig,
  ClaudeTaskToolOutput,
  ClientTurnRequestId,
  DynamicTool,
  SessionMcpServer,
  InstructionMode,
  JsonObject,
  JsonValue,
  ModelReasoningEffort,
  PendingInteractionApprovalDecision,
  PendingInteractionApprovalSubject,
  PendingInteractionCommandAction,
  PendingInteractionGrantablePermissionProfile,
  PendingInteractionGrantedPermissionProfile,
  PendingInteractionPayload,
  PendingInteractionRequestedPermissionProfile,
  PendingInteractionResolution,
  PendingInteractionUserQuestionQuestion,
  PermissionEscalation,
  PermissionMode,
  PromptInput,
  ProviderErrorCategory,
  ProviderErrorInfo,
  ProviderInteractionOutcome,
  ProviderRawEvent,
  ProviderRateLimitState,
  ProviderRateLimitStatus,
  ProviderRateLimitWindow,
  ReasoningLevel,
  RuntimePermissionPolicy,
  RuntimePermissionScope,
  ServiceTier,
  ThreadEvent,
  ThreadEventBackgroundTaskItem,
  ThreadEventContextWindowUsage,
  ThreadEventItem,
  ThreadEventItemApprovalStatus,
  ThreadEventItemStatus,
  ThreadEventPlanStep,
  ThreadEventScope,
  ThreadEventTokenUsage,
  ThreadEventTokenUsageBreakdown,
  ThreadEventTurnStatus,
  ThreadEventUserContent,
  ThreadEventWebFetchItem,
  ThreadEventWebSearchItem,
  UserQuestionInteractionOutcome,
  UserQuestionPendingInteractionPayload,
  UserQuestionPendingInteractionResolution,
  WorkflowAgentSnapshot,
  WorkflowAgentState,
  WorkflowPhaseSnapshot,
  WorkflowProgressSnapshot,
} from "@zana-ai/zcc-domain/thread-runtime";
