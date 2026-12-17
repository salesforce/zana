#!/usr/bin/env node

import { claudeChildEnvReport, warnWithheldOnce, withheldNoticeDeltas } from "./child-env.js";
import { resolveSessionIdentityEnv } from "../identity-env.js";
import {
  type PendingInteractionGrantedPermissionProfile,
  type PendingInteractionPayload,
  type PermissionEscalation,
  type ReasoningLevel,
  type ThreadDelta,
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  threadStartParamsSchema as canonicalThreadStartParamsSchema,
  turnStartParamsSchema as canonicalTurnStartParamsSchema,
  turnSteerParamsSchema as canonicalTurnSteerParamsSchema,
  type InitializeResult,
  createBridgeIo,
  createBridgeLineHandler,
  createNativeToolDecisionTracker,
  createNativeToolSettledReporter,
  createPendingToolCallTracker,
  decodeBridgeJsonRpcResponse,
  runBridgeRequest,
  shouldAutoDenyInteractiveRequest,
  withoutBridgeRuntimeEnv,
  type BridgeToolCallRequest,
  type BridgeNativeToolDecisionRequest,
  type BridgeNativeToolSettledNotification,
  type NativeToolDecision,
  experimental_defineProviderBridge,
} from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join as joinPath, resolve as resolvePath } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { renameClaudeSession } from "./claude-cli-query.js";
import { findClaudeTranscript } from "./session-name.js";
import type {
  ClaudeCanUseTool,
  ClaudeHookCallback,
  ClaudePermissionResult,
  ClaudeStreamMessage,
} from "./claude-wire-types.js";
import { z } from "zod";
import { threadSettingsResultSchema } from "@zana-ai/zcc-plugin-sdk/provider-bridge";

// Host entries cannot import private ZCC workspace packages (zcc-domain), so
// derive the result type from the SDK-exported bridge schema.
type SettingsUpdateResult = z.infer<typeof threadSettingsResultSchema>;
import {
  createClaudeDeltaTranslator,
  type ClaudeDeltaTranslator,
} from "../delta-translation.js";
import {
  buildClaudeApprovalInteractionPayload,
  buildClaudeInteractiveResponse,
  claudeInteractionOutcomeSchema,
  buildClaudeUserQuestionPayload,
} from "../interactions.js";
import {
  buildClaudeSessionParams,
  buildClaudeTurnParams,
  type ClaudeCodeSkillRoot,
} from "../session-params.js";
import { ClaudeCliSession, type ClaudeCliSessionOptions } from "./claude-cli-session.js";
import { createClaudeCodeBridgeModelListMemo } from "./model-list.js";
import { MissingClaudeCliError } from "./missing-cli-error.js";
import {
  claudeThreadForkParamsSchema,
  claudeThreadResumeParamsSchema,
  claudeThreadStartParamsSchema,
  claudeTurnStartParamsSchema,
  claudeTurnSteerParamsSchema,
  decodeClaudeCodeJsonRpcRequest,
  type ClaudeCodeJsonRpcRequest,
  type ThreadForkParams,
  type ThreadResumeParams,
  type ThreadStartParams,
  type ThreadStopParams,
  type ThreadBackgroundTaskStopParams,
  type ThreadNameSetParams,
  type ThreadSettingsParams,
  type TurnStartParams,
  type TurnSteerParams,
} from "./commands.js";
import {
  getClaudeProviderHealth,
  getClaudeProviderInstallationRun,
  getClaudeProviderInstallationStatus,
  getClaudeProviderUsage,
} from "./provider-maintenance.js";
import {
  buildChromeExtraArgs,
  buildReadonlyDenialMessage,
  buildMutableFlagSettings,
  buildSessionOptions,
  buildWorkspaceWriteDenialMessage,
  CLAUDE_TODO_TOOLS_ENV_VAR,
  mergeClaudePlanChecklistAllowedTools,
  toSdkEffort,
  withClaudeTodoToolsEnv,
  type BuildSessionOptionsArgs,
  type PermissionEscalationWorkContext,
} from "./session-options.js";
import {
  createClaudeSkillPluginsRoot,
  createSkillCopyBudget,
  ensureClaudeSkillPlugin,
} from "./skill-plugins.js";
import { buildReadonlyBashUpdatedInput } from "./readonly-bash-policy.js";
import {
  buildBridgeMcpServer,
  getAllowedToolNames,
  BRIDGE_MCP_SERVER_NAME,
  addPluginMcpServers,
  type ToolCallForwarder,
} from "./tool-proxy-mcp.js";
import {
  type ClaudeInteractiveResponse,
  type ClaudePermissionMode,
  type ClaudePermissionRequestApprovalParams,
  type ClaudePermissionRule,
  type ClaudeSuggestedPermissionUpdate,
  type ClaudeUserQuestionInput,
  type ClaudeUserQuestionRequestParams,
  CLAUDE_BASH_TOOL_NAME,
  CLAUDE_EXIT_PLAN_MODE_TOOL_NAME,
  CLAUDE_USER_QUESTION_TOOL_NAME,
  claudeExitPlanModeInputSchema,
  claudeSuggestedPermissionUpdateSchema,
  claudeUserQuestionInputSchema,
  getSuggestedRules,
  toClaudePermissionMode,
  toPendingInteractionPermissionProfile,
} from "../interactive-contract.js";
import {
  createAutomatedConfigDirWithWarnings,
  mcpLaunchWarningDeltas,
  type McpLaunchWarning,
  AutomatedConfigAdmissionError,
  removeAutomatedConfigDir,
  sweepAutomatedConfigDirs,
} from "./automated-config-dir.js";
import {
  type ClaudeSessionAdmission,
  type ClaudeSessionKind,
  normalizeClaudeSessionKind,
  resolveBridgeDataDir,
} from "./session-kind.js";
import { writeSessionKindTelemetry } from "./session-kind-telemetry.js";

const promptInputItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("image"),
    url: z.string(),
  }),
  z.object({
    type: z.literal("localImage"),
    path: z.string(),
  }),
  z.object({
    type: z.literal("localFile"),
    path: z.string(),
    name: z.string().optional(),
    sizeBytes: z.number().optional(),
    mimeType: z.string().optional(),
  }),
]);

const CLAUDE_PROVIDER_SUBAGENT_TOOL_NAMES = new Set(["Agent", "Task"]);
const CLAUDE_WORKFLOW_TOOL_NAME = "Workflow";

interface SdkMessageNotification {
  jsonrpc: "2.0";
  method: "sdk/message";
  params: { threadId: string; message: ClaudeStreamMessage };
}

interface BridgeEventNotification {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
}

interface ThreadIdRef {
  current: string;
}

interface CurrentThreadSessionArgs {
  sessionSerial: number;
  threadId: string;
}

interface CreateSdkCallbackArgs {
  sessionSerial: number;
  threadIdRef: ThreadIdRef;
}

interface PendingInteractiveRequestBase {
  itemId: string;
  resolve: (value: ClaudePermissionResult) => void;
  payload: PendingInteractionPayload;
}

interface PendingPermissionRequest extends PendingInteractiveRequestBase {
  kind: "permission_request";
  originalInput: Record<string, unknown>;
  permissions: PendingInteractionGrantedPermissionProfile;
  suggestedRules: ClaudePermissionRule[];
  toolName: string;
}

interface PendingUserQuestionRequest extends PendingInteractiveRequestBase {
  kind: "user_question";
}

type PendingInteractiveRequest =
  | PendingPermissionRequest
  | PendingUserQuestionRequest;

interface ClaudeSessionPermissionGrant {
  permissions: PendingInteractionGrantedPermissionProfile;
  toolName: string | null;
}

interface ClaudeSessionPermissionCoverageArgs {
  grants: ClaudeSessionPermissionGrant[];
  permissions: PendingInteractionGrantedPermissionProfile;
  toolName: string;
}

interface ClaudeSessionPermissionGrantCoverageArgs {
  grant: ClaudeSessionPermissionGrant;
  permissions: PendingInteractionGrantedPermissionProfile;
  toolName: string;
}

/** `system` / `session_state_changed` states the CLI reports. */
type ClaudeSdkSessionState = "idle" | "running" | "requires_action";

interface ClaudeSessionRestart {
  reason: string;
  showRuntimeNote: boolean;
}

interface ThreadSession {
  session: ClaudeCliSession;
  attachment: ThreadAttachment;
  sessionSerial: number;
  closing: boolean;
  pendingForwardedToolCalls: number;
  pendingNativeToolDecisions: number;
  pendingSessionCronIds: Set<string>;
  restartBeforeNextTurn: ClaudeSessionRestart | null;
  launchedWithBypassPermissions: boolean;
  recoveryHintRaisedThisTurn: "authRequired" | "rateLimited" | null;
  sdkSessionState: ClaudeSdkSessionState | undefined;
  streamEnded: boolean;
  translator: ClaudeDeltaTranslator;
  pendingInteractiveRequests: Map<string | number, PendingInteractiveRequest>;
  permissionEscalationByAgentId: Map<string, PermissionEscalation | null>;
  permissionEscalationByPromptId: Map<string, PermissionEscalation | null>;
  permissionEscalationBySubagentParentToolUseId: Map<
    string,
    PermissionEscalation | null
  >;
  permissionEscalationByToolUseId: Map<string, PermissionEscalation | null>;
}

interface SessionIsolation {
  /** What the caller asked for; reused when a resume omits `sessionKind`. */
  requestedKind: ClaudeSessionKind;
  kind: ClaudeSessionKind;
  admission: ClaudeSessionAdmission;
  dataDir: string;
  configDir: string | null;
  /** Persona MCP allowlist launch warnings from seeding the isolated config; empty otherwise. */
  mcpWarnings: McpLaunchWarning[];
  /** The generated per-run `settings.json` exists, so it is the one setting source. */
  seeded: boolean;
  startedAt: number;
  firstTurnInputTokens: number | null;
  firstTurnCachedInputTokens: number | null;
  errored: boolean;
  endRecorded: boolean;
}

interface ThreadAttachment {
  isolation: SessionIsolation;
  envSignature: string;
  sessionConstructionConfig: SessionConstructionConfig;
  sessionOptions: ClaudeCliSessionOptions;
  baseHooks: ClaudeCliSessionOptions["hooks"];
  closing: boolean;
  residentSession: ThreadSession | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  residencyGeneration: number;
  wakePromise: Promise<ThreadSession | undefined> | null;
  idleQueryReleaseEnabled: boolean;
  permissionEscalation: PermissionEscalation | null;
  permissionMode: ClaudePermissionMode;
  liveSettings: ClaudeLiveSessionSettings;
  approvedPlanPermissionMode: ClaudePermissionMode;
  providerThreadId?: string;
  announcedProviderThreadId?: string;
  sessionPermissionGrants: ClaudeSessionPermissionGrant[];
  threadIdRef: ThreadIdRef;
  /** `thread/settings` serialization and `(threadId, revision)` idempotency; released with the attachment. */
  settingsState?: {
    chain: Promise<unknown>;
    last?: { revision: number; result: SettingsUpdateResult };
  };
}

interface CreateThreadAttachmentArgs {
  isolation: SessionIsolation;
  permissionEscalation: PermissionEscalation | null;
  permissionMode: ClaudePermissionMode;
  liveSettings: ClaudeLiveSessionSettings;
  idleQueryReleaseEnabled: boolean;
  approvedPlanPermissionMode: ClaudePermissionMode;
  providerThreadId?: string;
  sessionConstructionConfig: SessionConstructionConfig;
  sessionOptions: ClaudeCliSessionOptions;
  sessionPermissionGrants?: ClaudeSessionPermissionGrant[];
  threadIdRef: ThreadIdRef;
}

type CanonicalTurnStartParams = z.infer<typeof canonicalTurnStartParamsSchema>;
type CanonicalTurnSteerParams = z.infer<typeof canonicalTurnSteerParamsSchema>;

interface CanonicalTurnAcceptance {
  clientRequestId: CanonicalTurnStartParams["clientRequestId"];
  providerThreadId: string;
}

interface SessionConstructionConfig {
  config: ThreadResumeParams["config"];
  dynamicTools: ThreadResumeParams["dynamicTools"];
  sessionOptions: Omit<
    BuildSessionOptionsArgs,
    | "getPermissionEscalation"
    | "memoryEnabled"
    | "model"
    | "reasoningLevel"
    | "workflowsEnabled"
  >;
}

interface ClaudeLiveSessionSettings {
  memoryEnabled: boolean;
  model?: string;
  providerSubagentsEnabled: boolean;
  reasoningLevel?: ReasoningLevel;
  workflowsEnabled: boolean;
}

type SessionConstructionParams =
  | ThreadStartParams
  | ThreadResumeParams
  | ThreadForkParams;

interface ReplaceThreadSessionArgs {
  attachment: ThreadAttachment;
  providerThreadId: string;
  restart: ClaudeSessionRestart;
  threadId: string;
  threadSession: ThreadSession;
}

interface ReplaceThreadSessionBeforeNextTurnArgs {
  attachment: ThreadAttachment;
  restart: ClaudeSessionRestart;
  threadId: string;
  threadSession: ThreadSession;
}

interface ClaudeCodeThreadStopResult {
  ok: true;
}

interface BuildInteractiveRequestParamsArgs {
  providerThreadId: string;
  threadId: string;
  toolName: string;
  toolUseId: string;
  input: Record<string, unknown>;
  decisionReason: string | undefined;
  promptText: string | undefined;
  blockedPath: string | undefined;
  suggestions: ClaudeSuggestedPermissionUpdate[] | undefined;
}

interface ForwardInteractiveRequestArgs extends BuildInteractiveRequestParamsArgs {
  signal: AbortSignal;
}

interface BuildUserQuestionRequestParamsArgs {
  input: ClaudeUserQuestionInput;
  providerThreadId: string;
  threadId: string;
  toolUseId: string;
}

interface ForwardUserQuestionRequestArgs extends BuildUserQuestionRequestParamsArgs {
  signal: AbortSignal;
}

let sessionSerialCounter = 0;
let interactiveRequestIdCounter = 0;

function nextInteractiveRequestId(): string {
  interactiveRequestIdCounter += 1;
  return `interaction-${interactiveRequestIdCounter}`;
}
let configuredSkillRoots: ClaudeCodeSkillRoot[] | null = null;
// The roots from the last skills/configure, kept so each thread start can
// refresh the copies of user folders (configure is sent once per bridge).
let configuredSkillRootInputs: readonly { id: string; path: string }[] | null =
  null;
let skillPluginsRoot: string | null = null;
let bridgeTempDir: string | null = null;

function assembleSkillPlugins(
  roots: readonly { id: string; path: string }[],
  previous: readonly ClaudeCodeSkillRoot[] = [],
): ClaudeCodeSkillRoot[] {
  const takenNames = new Map<string, string>();
  const assembled: ClaudeCodeSkillRoot[] = [];
  const budget = createSkillCopyBudget();
  for (const root of roots) {
    try {
      assembled.push({
        id: root.id,
        localPluginPath: ensureClaudeSkillPlugin({
          pluginsRoot: requireSkillPluginsRoot(),
          root: {
            id: root.id,
            path: root.path,
            // native-* roots are the user's own folders: copied, never linked.
            owned: root.id.startsWith("native-") ? "user" : "zana",
          },
          takenNames,
          budget,
        }),
      });
    } catch (error) {
      process.stderr.write(
        `claude bridge: skipping injected skill root "${root.id}": could not assemble its plugin: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      // Keep the root's last good copy when a refresh fails (an edit in
      // progress, a busy file), so a thread still gets its skills.
      const kept = previous.find((entry) => entry.id === root.id);
      if (kept !== undefined) assembled.push(kept);
    }
  }
  return assembled;
}

// Thread starts refresh user skill copies at most this often; configure always
// refreshes. The refresh is synchronous (so two thread starts never write one
// copy at once) and blocks the shared event loop, so it is bounded by the
// shared budget deadline inside every walk and copy, and an unchanged root
// costs one scan and no copy. Known limit: "owned" is inferred from the id
// prefix below, not from the real source, so a user folder that arrives under
// another id is still junction-linked (a follow-up issue is needed).
const SKILL_REFRESH_MIN_INTERVAL_MS = 5_000;
let lastSkillRefreshMs = 0;

function refreshSkillRootsForThreadStart(): void {
  if (configuredSkillRootInputs === null) return;
  const now = Date.now();
  if (now - lastSkillRefreshMs < SKILL_REFRESH_MIN_INTERVAL_MS) return;
  lastSkillRefreshMs = now;
  configuredSkillRoots = assembleSkillPlugins(
    configuredSkillRootInputs,
    configuredSkillRoots ?? [],
  );
}

function requireSkillPluginsRoot(): string {
  if (skillPluginsRoot === null) {
    skillPluginsRoot = createClaudeSkillPluginsRoot(
      bridgeTempDir === null ? undefined : joinPath(bridgeTempDir, "skills"),
    );
  }
  return skillPluginsRoot;
}

const THREAD_STOP_CLOSE_TIMEOUT_MS = 4_000;
// The runtime tags provider-facing names `[zcc] <title>` (`[bb] ` on older
// builds). Host entries cannot import zcc-domain's helper, so strip one tag here.
const PROVIDER_THREAD_NAME_TAG = /^\[(?:zcc|bb)\] /;
export const CLAUDE_IDLE_QUERY_GRACE_MS = 30_000;
const CLAUDE_CHROME_SETTING_RESTART_REASON = "Claude in Chrome setting changed";

const { send, sendResult, sendError } = createBridgeIo<
  | SdkMessageNotification
  | BridgeEventNotification
  | BridgeNativeToolDecisionRequest
  | BridgeNativeToolSettledNotification
  | BridgeToolCallRequest
>();

const threadAttachments = new Map<string, ThreadAttachment>();
const closingSessions = new Map<string, Promise<void>>();
const toolCallTracker = createPendingToolCallTracker({ sendToolCall: send });
const { forwardToolCall, handleToolCallResponse } = toolCallTracker;
const nativeToolDecisionTracker = createNativeToolDecisionTracker(send);
// OBL-011: observational tool.settled reports, correlated by the SDK tool_use_id.
const nativeToolSettledReporter = createNativeToolSettledReporter(send);

function resolvePendingSessionWork(
  threadSession: ThreadSession,
  message: string,
): void {
  toolCallTracker.resolvePendingToolCalls(threadSession, message);
  nativeToolDecisionTracker.cancel(threadSession);
  resolvePendingInteractiveRequests(threadSession, message);
}

function cancelIdleQueryRelease(attachment: ThreadAttachment): void {
  attachment.residencyGeneration += 1;
  if (attachment.idleTimer !== null) {
    clearTimeout(attachment.idleTimer);
    attachment.idleTimer = null;
  }
}

function isThreadSessionQuiescent(
  threadSession: ThreadSession,
  threadId: string,
): boolean {
  return (
    !threadSession.translator.hasOpenSessionWork(threadId) &&
    threadSession.pendingForwardedToolCalls === 0 &&
    threadSession.pendingNativeToolDecisions === 0 &&
    threadSession.pendingInteractiveRequests.size === 0 &&
    threadSession.pendingSessionCronIds.size === 0 &&
    (threadSession.sdkSessionState === undefined ||
      threadSession.sdkSessionState === "idle")
  );
}

function scheduleIdleQueryRelease(
  threadSession: ThreadSession,
  threadId: string,
): void {
  const attachment = threadSession.attachment;
  if (
    attachment.closing ||
    threadSession.closing ||
    attachment.residentSession !== threadSession
  ) {
    return;
  }
  if (!attachment.idleQueryReleaseEnabled) {
    cancelIdleQueryRelease(attachment);
    return;
  }
  cancelIdleQueryRelease(attachment);
  const generation = attachment.residencyGeneration;
  attachment.idleTimer = setTimeout(() => {
    attachment.idleTimer = null;
    if (
      attachment.closing ||
      attachment.residencyGeneration !== generation ||
      threadAttachments.get(threadId) !== attachment ||
      attachment.residentSession !== threadSession ||
      threadSession.closing
    ) {
      return;
    }
    if (!isThreadSessionQuiescent(threadSession, threadId)) {
      scheduleIdleQueryRelease(threadSession, threadId);
      return;
    }
    threadSession.closing = true;
    resolvePendingSessionWork(threadSession, "Claude query released after idle");
    attachment.residentSession = null;
    attachment.residencyGeneration += 1;
    threadSession.session.stop();
  }, CLAUDE_IDLE_QUERY_GRACE_MS);
}

function refreshIdleQueryRelease(
  threadSession: ThreadSession,
  threadId: string,
): void {
  if (threadSession.attachment.idleTimer !== null) {
    scheduleIdleQueryRelease(threadSession, threadId);
  }
}

function applyIdleQueryReleaseSetting(
  attachment: ThreadAttachment,
  enabled: boolean | undefined,
): void {
  if (enabled === undefined || attachment.idleQueryReleaseEnabled === enabled) {
    return;
  }
  attachment.idleQueryReleaseEnabled = enabled;
  if (!enabled) {
    cancelIdleQueryRelease(attachment);
  }
}

function applyChromeSetting(
  attachment: ThreadAttachment,
  enabled: boolean | undefined,
): void {
  const sessionOptions = attachment.sessionConstructionConfig.sessionOptions;
  if (enabled === undefined || sessionOptions.chromeEnabled === enabled) {
    return;
  }
  sessionOptions.chromeEnabled = enabled;
  const extraArgs = buildChromeExtraArgs(enabled);
  if (extraArgs) {
    attachment.sessionOptions.extraArgs = extraArgs;
  } else {
    delete attachment.sessionOptions.extraArgs;
  }
  if (attachment.residentSession) {
    attachment.residentSession.restartBeforeNextTurn = {
      reason: CLAUDE_CHROME_SETTING_RESTART_REASON,
      showRuntimeNote: false,
    };
  }
}

function createForwardToolCall(getThreadId: () => string): ToolCallForwarder {
  return (toolName, args) => {
    const threadId = getThreadId();
    const attachment = threadAttachments.get(threadId);
    const threadSession = attachment?.residentSession;
    if (
      !attachment ||
      attachment.closing ||
      !threadSession ||
      threadSession.closing
    ) {
      return Promise.resolve({
        content: "Thread session not found",
        isError: true,
      });
    }
    threadSession.pendingForwardedToolCalls += 1;
    return forwardToolCall({
      arguments: args,
      providerThreadId: attachment.providerThreadId ?? threadId,
      scope: threadSession,
      threadId,
      toolName,
    }).finally(() => {
      threadSession.pendingForwardedToolCalls -= 1;
      refreshIdleQueryRelease(threadSession, threadId);
    });
  };
}

async function closeThreadSession(args: {
  graceful?: boolean;
  message: string;
  threadId: string;
}): Promise<void> {
  const existingClose = closingSessions.get(args.threadId);
  if (existingClose) {
    return existingClose;
  }

  const attachment = threadAttachments.get(args.threadId);
  if (!attachment) {
    return;
  }

  attachment.closing = true;
  cancelIdleQueryRelease(attachment);
  const threadSession = attachment.residentSession;
  if (threadSession) {
    threadSession.closing = true;
    resolvePendingSessionWork(threadSession, args.message);
  }
  const closePromise = Promise.resolve()
    .then(async () => {
      await attachment.wakePromise;
      const residentSession = attachment.residentSession;
      if (residentSession) {
        residentSession.closing = true;
        resolvePendingSessionWork(residentSession, args.message);
        await closeClaudeThreadSession(
          residentSession,
          args.graceful !== false,
        );
      }
    })
    .finally(() => {
      if (!attachment.isolation.endRecorded) {
        attachment.isolation.endRecorded = true;
        recordSessionKindTelemetry(
          "end",
          attachment.isolation,
          attachment.sessionOptions,
          attachment.sessionConstructionConfig.dynamicTools?.length ?? 0,
        );
      }
      if (threadAttachments.get(args.threadId) === attachment) {
        threadAttachments.delete(args.threadId);
      }
      closingSessions.delete(args.threadId);
    });
  closingSessions.set(args.threadId, closePromise);
  return closePromise;
}

async function closeThreadSessionsGracefully(message: string): Promise<void> {
  await Promise.all(
    Array.from(threadAttachments.keys()).map((threadId) =>
      closeThreadSession({ graceful: true, message, threadId }),
    ),
  );
}

function permissionPathCovers(
  grantPath: string,
  requestedPath: string,
): boolean {
  const normalizedGrantPath = resolvePath(grantPath);
  const normalizedRequestedPath = resolvePath(requestedPath);
  if (normalizedGrantPath === normalizedRequestedPath) {
    return true;
  }
  const grantPrefix = normalizedGrantPath.endsWith("/")
    ? normalizedGrantPath
    : `${normalizedGrantPath}/`;
  return normalizedRequestedPath.startsWith(grantPrefix);
}

function permissionPathListCovers(
  grantedPaths: string[],
  requestedPaths: string[],
): boolean {
  return requestedPaths.every((requestedPath) =>
    grantedPaths.some((grantedPath) =>
      permissionPathCovers(grantedPath, requestedPath),
    ),
  );
}

function fileSystemPermissionsCover(
  granted: PendingInteractionGrantedPermissionProfile["fileSystem"],
  requested: PendingInteractionGrantedPermissionProfile["fileSystem"],
): boolean {
  if (requested === null) {
    return true;
  }
  if (granted === null) {
    return false;
  }
  const grantedReadPaths = [...granted.read, ...granted.write];
  return (
    permissionPathListCovers(grantedReadPaths, requested.read) &&
    permissionPathListCovers(granted.write, requested.write)
  );
}

function networkPermissionsCover(
  granted: PendingInteractionGrantedPermissionProfile["network"],
  requested: PendingInteractionGrantedPermissionProfile["network"],
): boolean {
  return requested?.enabled === true ? granted?.enabled === true : true;
}

function sessionPermissionGrantCovers(
  args: ClaudeSessionPermissionGrantCoverageArgs,
): boolean {
  if (args.grant.toolName !== null && args.grant.toolName !== args.toolName) {
    return false;
  }
  return (
    networkPermissionsCover(
      args.grant.permissions.network,
      args.permissions.network,
    ) &&
    fileSystemPermissionsCover(
      args.grant.permissions.fileSystem,
      args.permissions.fileSystem,
    )
  );
}

function hasClaudeSessionPermissionGrant(
  args: ClaudeSessionPermissionCoverageArgs,
): boolean {
  if (
    args.permissions.network === null &&
    args.permissions.fileSystem === null
  ) {
    return false;
  }
  return args.grants.some((grant) =>
    sessionPermissionGrantCovers({
      grant,
      permissions: args.permissions,
      toolName: args.toolName,
    }),
  );
}

function shouldCacheClaudeSessionPermission(
  response: ClaudeInteractiveResponse,
): boolean {
  return (
    response.kind === "permission_request" &&
    response.behavior === "allow" &&
    (response.decisionClassification === "user_permanent" ||
      response.updatedPermissions !== undefined)
  );
}

function logBridgeError(message: string): void {
  process.stderr.write(`claude-code bridge: ${message}\n`);
}

async function pushPromptInput(
  threadSession: ThreadSession,
  input: string,
  permissionEscalation: PermissionEscalation | null,
): Promise<string> {
  const promptId = randomUUID();
  threadSession.permissionEscalationByPromptId.set(
    promptId,
    permissionEscalation,
  );
  try {
    await threadSession.session.pushInput(input, promptId);
  } catch (error) {
    threadSession.permissionEscalationByPromptId.delete(promptId);
    throw error;
  }
  return promptId;
}

type PermissionSettingsInput = Pick<
  TurnStartParams,
  "permissionMode" | "permissionScope" | "additionalWorkspaceWriteRoots" | "sandboxEnabled"
>;

interface PermissionPlan {
  writeRoots: string[];
  sandboxEnabled: boolean;
  sandboxSettingChanged: boolean;
  unchanged: boolean;
  needsRestart: boolean;
}

function planPermissionChange(
  attachment: ThreadAttachment,
  params: PermissionSettingsInput,
): PermissionPlan {
  const construction = attachment.sessionConstructionConfig.sessionOptions;
  const writeRoots = params.permissionScope === "workspace" ? params.additionalWorkspaceWriteRoots ?? [] : [];
  const sandboxEnabled = params.sandboxEnabled ?? construction.sandboxEnabled ?? true;
  const sandboxSettingChanged = sandboxEnabled !== (construction.sandboxEnabled ?? true);
  const unchanged = attachment.approvedPlanPermissionMode === params.permissionMode &&
    construction.permissionScope === params.permissionScope &&
    !sandboxSettingChanged &&
    isDeepStrictEqual(construction.additionalWorkspaceWriteRoots ?? [], writeRoots);
  const resident = attachment.residentSession;
  const readonlyMode = (mode: ClaudePermissionMode) => mode === "default" || mode === "dontAsk";
  const needsRestart = resident !== null && (
    sandboxSettingChanged ||
    (params.permissionMode === "bypassPermissions" && !resident.launchedWithBypassPermissions) ||
    readonlyMode(attachment.approvedPlanPermissionMode) !== readonlyMode(params.permissionMode));
  return { writeRoots, sandboxEnabled, sandboxSettingChanged, unchanged, needsRestart };
}

interface ApplyPermissionSettingsOptions {
  /** Restart the resident process even when the change could be applied live. */
  forceRestart?: boolean;
  /** `none` leaves pending interactive requests for the caller to settle selectively. */
  pending?: "all" | "none";
  /** Record the new policy as the effective one even when applying it live failed (fail closed). */
  commitOnFailure?: boolean;
}

async function applyPermissionSettings(
  attachment: ThreadAttachment,
  params: PermissionSettingsInput,
  options: ApplyPermissionSettingsOptions = {},
): Promise<boolean> {
  const construction = attachment.sessionConstructionConfig.sessionOptions;
  const plan = planPermissionChange(attachment, params);
  const { writeRoots, sandboxEnabled } = plan;
  if (plan.unchanged && options.forceRestart !== true) return false;
  const permissionMode = attachment.permissionMode === "plan" ? "plan" : params.permissionMode;
  const nextConstruction = { ...construction, permissionMode, permissionScope: params.permissionScope, additionalWorkspaceWriteRoots: writeRoots, sandboxEnabled };
  const rebuilt = buildSessionOptions({ ...nextConstruction, ...attachment.liveSettings, permissionMode: params.permissionMode,
    getPermissionEscalation: (context) => attachment.residentSession ? resolvePermissionEscalationForWork(attachment.residentSession, context) : null,
  }, attachment.sessionOptions.env ?? {});
  // With the provider toggle off, omit the override so Claude's own settings apply.
  const permissionSettings = {
    ...(sandboxEnabled ? { sandbox: rebuilt.sandbox ?? { enabled: false } } : {}),
    permissions: { additionalDirectories: [...(rebuilt.additionalDirectories ?? [])] },
  };
  const resident = attachment.residentSession;
  const needsRestart = resident !== null && (plan.needsRestart || options.forceRestart === true);
  attachment.sessionPermissionGrants = [];
  if (resident && options.pending !== "none") resolvePendingInteractiveRequests(resident, "Permissions changed while awaiting approval");
  let liveFailure: { error: unknown } | null = null;
  if (resident && !needsRestart) {
    try {
      await resident.session.applyPermissionSettings(permissionSettings);
      if (attachment.permissionMode !== permissionMode) await resident.session.setPermissionMode(permissionMode);
    } catch (error) {
      // A partly applied policy must never continue accepting work.
      resident.restartBeforeNextTurn = { reason: "Claude Code permission update failed", showRuntimeNote: false };
      resident.session.stop();
      if (options.commitOnFailure !== true) throw error;
      liveFailure = { error };
    }
  }
  resident?.translator.configureSandbox(rebuilt.sandbox?.enabled === true);
  attachment.sessionConstructionConfig.sessionOptions = nextConstruction;
  attachment.permissionMode = permissionMode;
  attachment.approvedPlanPermissionMode = params.permissionMode;
  const currentSettings = typeof attachment.sessionOptions.settings === "object" ? { ...attachment.sessionOptions.settings } : {};
  // Restarting also drops overrides previously applied to the resident process.
  if (!sandboxEnabled) delete currentSettings.sandbox;
  attachment.sessionOptions.settings = { ...currentSettings, ...permissionSettings };
  attachment.sessionOptions.permissionMode = permissionMode;
  attachment.sessionOptions.allowBypassPermissions = rebuilt.allowBypassPermissions;
  if (rebuilt.sandbox) attachment.sessionOptions.sandbox = rebuilt.sandbox;
  else delete attachment.sessionOptions.sandbox;
  if (rebuilt.additionalDirectories) attachment.sessionOptions.additionalDirectories = rebuilt.additionalDirectories;
  else delete attachment.sessionOptions.additionalDirectories;
  if (needsRestart && resident) {
    attachment.baseHooks = rebuilt.hooks;
    resident.restartBeforeNextTurn = { reason: "Claude Code permissions changed", showRuntimeNote: false };
  }
  if (liveFailure) throw liveFailure.error;
  return needsRestart;
}

const CLAUDE_PERMISSION_RANK: Record<ClaudePermissionMode, number> = {
  default: 0,
  plan: 0,
  dontAsk: 0,
  acceptEdits: 1,
  auto: 2,
  bypassPermissions: 3,
};

/** True when anything the old policy allowed could be denied by the new one. Unknown old modes count as widest. */
function isPermissionNarrowing(
  attachment: ThreadAttachment,
  params: PermissionSettingsInput,
  plan: PermissionPlan,
): boolean {
  const construction = attachment.sessionConstructionConfig.sessionOptions;
  const oldRank = CLAUDE_PERMISSION_RANK[attachment.approvedPlanPermissionMode] ?? 3;
  const newRank = CLAUDE_PERMISSION_RANK[params.permissionMode] ?? 0;
  if (newRank !== oldRank) return newRank < oldRank;
  if (construction.sandboxEnabled === false && plan.sandboxEnabled) return true;
  const oldRoots = construction.additionalWorkspaceWriteRoots ?? [];
  if (oldRoots.some((root) => !plan.writeRoots.includes(root))) return true;
  return construction.permissionScope === "full" && params.permissionScope === "workspace";
}

function isThreadTurnActive(threadSession: ThreadSession, threadId: string): boolean {
  return (
    threadSession.translator.hasOpenSessionWork(threadId) ||
    threadSession.pendingForwardedToolCalls > 0 ||
    threadSession.pendingNativeToolDecisions > 0 ||
    threadSession.pendingInteractiveRequests.size > 0 ||
    (threadSession.sdkSessionState !== undefined && threadSession.sdkSessionState !== "idle")
  );
}

/** Permission-class pending requests only: never user questions or ExitPlanMode plan approvals. */
function pendingPermissionRequestIds(threadSession: ThreadSession): Array<string | number> {
  const ids: Array<string | number> = [];
  for (const [requestId, pending] of threadSession.pendingInteractiveRequests) {
    if (pending.kind === "permission_request" && pending.toolName !== CLAUDE_EXIT_PLAN_MODE_TOOL_NAME) {
      ids.push(requestId);
    }
  }
  return ids;
}

/** Deny (never allow) the listed requests; a stale accept then finds no pending entry and cannot execute. */
function cancelPermissionRequests(
  threadSession: ThreadSession,
  ids: Array<string | number>,
  options: { interrupt: boolean; message: string },
): void {
  for (const requestId of ids) {
    const pending = threadSession.pendingInteractiveRequests.get(requestId);
    if (!pending) continue;
    threadSession.pendingInteractiveRequests.delete(requestId);
    pending.resolve({
      behavior: "deny",
      interrupt: options.interrupt,
      message: options.message,
      toolUseID: pending.itemId,
    });
  }
}

function settingsFailure(revision: number, error: unknown): SettingsUpdateResult {
  const raw = typeof error === "string" ? error : error instanceof Error ? error.message : "unknown error";
  return { status: "failed", revision, reason: raw.slice(0, 200) };
}

async function applyThreadSettings(
  attachment: ThreadAttachment,
  params: ThreadSettingsParams,
): Promise<SettingsUpdateResult> {
  const { revision } = params;
  const threadId = params.threadId;
  const last = attachment.settingsState?.last;
  if (last && last.revision === revision) return last.result;
  if (last && revision < last.revision) return settingsFailure(revision, "stale-revision");
  await attachment.wakePromise;
  if (attachment.closing || threadAttachments.get(threadId) !== attachment) {
    return settingsFailure(revision, "stopped");
  }
  const options = params.options;
  const settings: PermissionSettingsInput = {
    permissionMode: toClaudePermissionMode(options),
    permissionScope: options.permissionScope,
    additionalWorkspaceWriteRoots: options.additionalWorkspaceWriteRoots,
    ...(options.sandboxEnabled !== undefined ? { sandboxEnabled: options.sandboxEnabled } : {}),
  };
  const plan = planPermissionChange(attachment, settings);
  const effective = { ...options, sandboxEnabled: plan.sandboxEnabled };
  const resident = attachment.residentSession;
  const record = (result: SettingsUpdateResult): SettingsUpdateResult => {
    if (!attachment.settingsState) attachment.settingsState = { chain: Promise.resolve() };
    attachment.settingsState.last = { revision, result };
    return result;
  };
  const applied = (interrupted: boolean, cancelled: Array<string | number>): SettingsUpdateResult =>
    record({
      status: "applied",
      revision,
      effective,
      interrupted,
      cancelledRequestIds: cancelled.map(String),
    });

  if (plan.unchanged) {
    attachment.permissionEscalation = options.permissionEscalation;
    return applied(false, []);
  }

  const narrowing = isPermissionNarrowing(attachment, settings, plan);
  const active = resident !== null && isThreadTurnActive(resident, threadId);
  // Narrowing an active turn, and any change the live process cannot take, replace the process.
  const restartPath = resident !== null && (plan.needsRestart || (narrowing && active));
  if (restartPath) {
    const resumable = attachment.providerThreadId ?? resident.session.getSessionId();
    // Pre-flight before any teardown: nothing is changed when the session cannot be resumed.
    if (!resumable) {
      return { status: "restart-required", revision, reason: "no-resumable-session" };
    }
    // A widening restart would discard the active turn's output; the user confirms that first.
    if (!narrowing && active) {
      return { status: "restart-required", revision, reason: "restart-discards-active-turn" };
    }
  }

  const cancellable = resident ? pendingPermissionRequestIds(resident) : [];
  try {
    await applyPermissionSettings(attachment, settings, {
      forceRestart: restartPath,
      pending: "none",
      commitOnFailure: narrowing,
    });
  } catch (error) {
    // Failed narrowing fails closed: the process was stopped and the narrower policy is recorded.
    if (resident) {
      cancelPermissionRequests(resident, cancellable, {
        interrupt: true,
        message: "Permissions changed while awaiting approval",
      });
    }
    return record(settingsFailure(revision, error));
  }
  attachment.permissionEscalation = options.permissionEscalation;

  if (restartPath && resident) {
    // Resume replaces the process; settling also denies the pending requests it held.
    replaceThreadSessionBeforeNextTurn({
      attachment,
      restart: { reason: "Claude Code permissions changed", showRuntimeNote: false },
      threadId,
      threadSession: resident,
    });
    return applied(active, cancellable);
  }
  if (resident) {
    // Widening: the agent keeps its turn and retries under the new policy.
    cancelPermissionRequests(resident, cancellable, {
      interrupt: false,
      message: "Permissions changed; retry the action.",
    });
  }
  return applied(false, cancellable);
}

async function handleThreadSettings(
  id: string | number,
  params: ThreadSettingsParams,
): Promise<void> {
  const attachment = threadAttachments.get(params.threadId);
  if (!attachment) {
    sendResult(id, settingsFailure(params.revision, "thread-not-resident"));
    return;
  }
  const state = (attachment.settingsState ??= { chain: Promise.resolve() });
  const run = state.chain.then(() => applyThreadSettings(attachment, params));
  state.chain = run.catch(() => undefined);
  try {
    sendResult(id, await run);
  } catch (error) {
    sendResult(id, settingsFailure(params.revision, error));
  }
}

async function applyLiveSessionSettings(
  threadSession: ThreadSession,
  threadId: string,
  next: ClaudeLiveSessionSettings,
): Promise<void> {
  const current = threadSession.attachment.liveSettings;
  if (current.model !== next.model) {
    await threadSession.session.setModel(next.model);
    seedModelContextWindowHint(threadSession, threadId, next.model);
  }

  if (
    current.memoryEnabled !== next.memoryEnabled ||
    current.reasoningLevel !== next.reasoningLevel ||
    current.workflowsEnabled !== next.workflowsEnabled
  ) {
    await threadSession.session.applyMutableSettings({
      effort:
        next.reasoningLevel === undefined
          ? undefined
          : toSdkEffort(next.reasoningLevel),
      settings: buildMutableFlagSettings({
        memoryEnabled: next.memoryEnabled,
        reasoningLevel: next.reasoningLevel,
        workflowsEnabled: next.workflowsEnabled,
      }),
    });
  }

  threadSession.attachment.liveSettings = next;
}

function applyDormantLiveSessionSettings(
  attachment: ThreadAttachment,
  next: ClaudeLiveSessionSettings,
): void {
  attachment.sessionOptions.model = next.model;
  attachment.sessionOptions.effort =
    next.reasoningLevel === undefined
      ? undefined
      : toSdkEffort(next.reasoningLevel);
  const mutableSettings = buildMutableFlagSettings({
    memoryEnabled: next.memoryEnabled,
    reasoningLevel: next.reasoningLevel,
    workflowsEnabled: next.workflowsEnabled,
  });
  const { effortLevel: _effortLevel, ...sessionSettings } = mutableSettings;
  const currentSettings =
    typeof attachment.sessionOptions.settings === "object"
      ? attachment.sessionOptions.settings
      : {};
  attachment.sessionOptions.settings = {
    ...currentSettings,
    ...sessionSettings,
  };
  attachment.liveSettings = next;
}

const MODEL_LIST_MEMO_TTL_MS = 2 * 60_000;
const listModelsMemoized = createClaudeCodeBridgeModelListMemo({
  ttlMs: MODEL_LIST_MEMO_TTL_MS,
});

function sendThreadDeltas(
  threadId: string,
  deltas: readonly ThreadDelta[],
): void {
  if (deltas.length === 0) {
    return;
  }
  send({
    jsonrpc: "2.0",
    method: THREAD_DELTA_NOTIFICATION_METHOD,
    params: { threadId, deltas: [...deltas] },
  });
}

function sendMcpLaunchWarnings(
  threadId: string,
  isolation: SessionIsolation,
): void {
  sendThreadDeltas(threadId, [
    ...mcpLaunchWarningDeltas(isolation.mcpWarnings),
    ...withheldNoticeDeltas(threadId, bridgeWithheldNames()),
  ]);
}

function sendSessionReset(threadId: string): void {
  sendThreadDeltas(threadId, [{ kind: "session.reset" }]);
}

function emitForSession(
  threadSession: ThreadSession,
  threadId: string,
  method: string,
  params: Record<string, unknown>,
): void {
  const deltas = threadSession.translator.translate(
    { jsonrpc: "2.0", method, params },
    { threadId },
  );
  sendThreadDeltas(threadId, deltas);
  trackSessionUsage(threadSession.attachment.isolation, deltas);
  for (const delta of deltas) {
    if (delta.kind === "provider.error" && delta.willRetry !== true) {
      const category = delta.errorInfo?.category;
      const kind =
        category === "unauthorized"
          ? "authRequired"
          : category === "rate-limit"
            ? "rateLimited"
            : null;
      if (kind !== null) {
        emitTerminalAccountErrorHint(
          threadSession,
          threadId,
          kind,
          delta.detail ?? delta.message,
        );
      }
    }
    if (delta.kind === "turn.boundary" || delta.kind === "session.reset") {
      threadSession.recoveryHintRaisedThisTurn = null;
    }
    if (delta.kind === "turn.boundary") {
      scheduleIdleQueryRelease(threadSession, threadId);
    }
  }
}

function emitTerminalAccountErrorHint(
  threadSession: ThreadSession,
  threadId: string,
  kind: "authRequired" | "rateLimited",
  message: string,
): void {
  if (threadSession.recoveryHintRaisedThisTurn === kind) {
    return;
  }
  threadSession.recoveryHintRaisedThisTurn = kind;
  send({
    jsonrpc: "2.0",
    method: BRIDGE_NOTIFICATION_METHODS.providerRecovery,
    params: {
      threadId,
      kind,
      message,
      retryable: false,
    },
  });
}

function getAssistantMessageErrorText(message: ClaudeStreamMessage): string {
  if (message.type === "assistant") {
    const text = message.message.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n")
      .trim();
    if (text.length > 0) {
      return text;
    }
    return `Claude reported ${message.error ?? "an account error"}`;
  }
  return "Claude reported an account error";
}

function getAssistantMessageRecoveryKind(
  message: ClaudeStreamMessage,
): "authRequired" | "rateLimited" | null {
  if (message.type !== "assistant") {
    return null;
  }
  switch (message.error) {
    case "authentication_failed":
    case "oauth_org_not_allowed":
      return "authRequired";
    case "rate_limit":
      return "rateLimited";
    default:
      return null;
  }
}

function emitSessionError(
  threadSession: ThreadSession,
  threadId: string,
  message: string,
): void {
  if (threadSession.translator.hasOpenTurn(threadId)) {
    emitForSession(threadSession, threadId, "error", { threadId, message });
  }
  send({
    jsonrpc: "2.0",
    method: BRIDGE_NOTIFICATION_METHODS.error,
    params: {
      threadId,
      providerThreadId: threadSession.attachment.providerThreadId ?? threadId,
      message,
    },
  });
}

function emitSessionReplacement(args: {
  contextLost: boolean;
  providerThreadId: string | null;
  reason: string;
  showRuntimeNote?: boolean;
  threadId: string;
  threadSession: ThreadSession;
}): void {
  sendThreadDeltas(
    args.threadId,
    args.threadSession.translator.buildSessionSettlementDeltas(args.threadId),
  );
  send({
    jsonrpc: "2.0",
    method: BRIDGE_NOTIFICATION_METHODS.sessionReplaced,
    params: {
      threadId: args.threadId,
      providerThreadId: args.providerThreadId,
      reason: args.reason,
      contextLost: args.contextLost,
      showRuntimeNote: args.showRuntimeNote ?? false,
    },
  });
}

function emitCanonicalTurnInputAccepted(
  threadSession: ThreadSession,
  acceptance: CanonicalTurnAcceptance,
  threadId: string,
  promptId: string,
): void {
  threadSession.translator.trackPushedPrompt(threadId, promptId);
  sendThreadDeltas(
    threadId,
    threadSession.translator.acceptInput(threadId, acceptance.clientRequestId),
  );
}

function sendThreadIdentity(threadId: string, providerThreadId: string): void {
  send({
    jsonrpc: "2.0",
    method: "thread/identity",
    params: {
      threadId,
      providerThreadId,
      sessionRestorable: true,
    },
  });
  const attachment = threadAttachments.get(threadId);
  if (attachment) attachment.announcedProviderThreadId = providerThreadId;
}

function nextSessionSerial(): number {
  sessionSerialCounter += 1;
  return sessionSerialCounter;
}

function toSessionConstructionConfig(
  params: SessionConstructionParams,
): SessionConstructionConfig {
  return {
    config: params.config,
    dynamicTools: params.dynamicTools,
    sessionOptions: {
      additionalWorkspaceWriteRoots: params.additionalWorkspaceWriteRoots,
      baseInstructions: params.baseInstructions,
      chromeEnabled: params.chromeEnabled,
      sandboxEnabled: params.sandboxEnabled ?? true,
      cwd: params.cwd,
      disallowedTools: params.disallowedTools,
      instructionMode: params.instructionMode,
      permissionMode: params.permissionMode,
      permissionScope: params.permissionScope,
      plugins: params.plugins,
      skills: params.skills,
    },
  };
}

function toInitialLiveSessionSettings(
  params: SessionConstructionParams,
): ClaudeLiveSessionSettings {
  return {
    memoryEnabled: params.memoryEnabled ?? true,
    ...(params.model !== undefined ? { model: params.model } : {}),
    providerSubagentsEnabled: params.providerSubagentsEnabled ?? true,
    ...(params.reasoningLevel !== undefined
      ? { reasoningLevel: params.reasoningLevel }
      : {}),
    workflowsEnabled: params.workflowsEnabled,
  };
}

function withTurnLiveSessionSettings(
  current: ClaudeLiveSessionSettings,
  params: TurnStartParams | TurnSteerParams,
): ClaudeLiveSessionSettings {
  const model = params.model ?? current.model;
  const reasoningLevel = params.reasoningLevel ?? current.reasoningLevel;
  return {
    memoryEnabled: params.memoryEnabled ?? current.memoryEnabled,
    ...(model !== undefined ? { model } : {}),
    providerSubagentsEnabled:
      params.providerSubagentsEnabled ?? current.providerSubagentsEnabled,
    ...(reasoningLevel !== undefined ? { reasoningLevel } : {}),
    workflowsEnabled: params.workflowsEnabled ?? current.workflowsEnabled,
  };
}

function withTrackedPermissionEscalation(
  params: SessionConstructionParams,
  threadIdRef: ThreadIdRef,
): BuildSessionOptionsArgs {
  return {
    ...toSessionConstructionConfig(params).sessionOptions,
    ...toInitialLiveSessionSettings(params),
    getPermissionEscalation: (context) => {
      const threadSession = threadAttachments.get(
        threadIdRef.current,
      )?.residentSession;
      return threadSession
        ? resolvePermissionEscalationForWork(threadSession, context)
        : null;
    },
  };
}

function seedModelContextWindowHint(
  threadSession: ThreadSession,
  threadId: string,
  model: string | undefined,
): void {
  if (model === undefined) {
    return;
  }
  threadSession.translator.setClaudeModelContextWindowHint(threadId, model);
}

function createThreadAttachment(
  args: CreateThreadAttachmentArgs,
): ThreadAttachment {
  const attachment: ThreadAttachment = {
    isolation: args.isolation,
    envSignature: environmentSignature(
      readConfigEnvOverrides(args.sessionConstructionConfig.config),
    ),
    sessionConstructionConfig: args.sessionConstructionConfig,
    sessionOptions: args.sessionOptions,
    baseHooks: args.sessionOptions.hooks,
    closing: false,
    residentSession: null,
    idleTimer: null,
    residencyGeneration: 0,
    wakePromise: null,
    idleQueryReleaseEnabled: args.idleQueryReleaseEnabled,
    permissionEscalation: args.permissionEscalation,
    permissionMode: args.permissionMode,
    liveSettings: args.liveSettings,
    approvedPlanPermissionMode: args.approvedPlanPermissionMode,
    ...(args.providerThreadId
      ? { providerThreadId: args.providerThreadId }
      : {}),
    sessionPermissionGrants: [...(args.sessionPermissionGrants ?? [])],
    threadIdRef: args.threadIdRef,
  };
  attachment.residentSession = createThreadSession(attachment);
  return attachment;
}

function createThreadSession(attachment: ThreadAttachment): ThreadSession {
  const sessionSerial = nextSessionSerial();
  // Rebind from base hooks, never from a previous resident's policy callback.
  attachment.sessionOptions.hooks = attachment.baseHooks;
  addSessionTrackingHooks(attachment.sessionOptions, {
    sessionSerial,
    threadIdRef: attachment.threadIdRef,
  });
  const session = new ClaudeCliSession(
    attachment.sessionOptions,
    createOnSdkMessage({
      sessionSerial,
      threadIdRef: attachment.threadIdRef,
    }),
    createOnSdkDone({
      sessionSerial,
      threadIdRef: attachment.threadIdRef,
    }),
  );

  const translator = createClaudeDeltaTranslator({
    cwd: attachment.sessionConstructionConfig.sessionOptions.cwd,
    sandboxEnabled: attachment.sessionOptions.sandbox?.enabled === true,
  });
  translator.configureInjectedTools(
    (attachment.sessionConstructionConfig.dynamicTools ?? []).map((tool) => ({
      name: tool.name,
      ...(tool.presentation === undefined
        ? {}
        : { presentation: tool.presentation }),
    })),
  );
  const threadSession: ThreadSession = {
    session,
    attachment,
    sessionSerial,
    closing: false,
    pendingForwardedToolCalls: 0,
    pendingNativeToolDecisions: 0,
    pendingSessionCronIds: new Set(),
    restartBeforeNextTurn: null,
    launchedWithBypassPermissions: attachment.sessionOptions.allowBypassPermissions && process.getuid?.() !== 0,
    recoveryHintRaisedThisTurn: null,
    sdkSessionState: undefined,
    streamEnded: false,
    translator,
    pendingInteractiveRequests: new Map(),
    permissionEscalationByAgentId: new Map(),
    permissionEscalationByPromptId: new Map(),
    permissionEscalationBySubagentParentToolUseId: new Map(),
    permissionEscalationByToolUseId: new Map(),
  };
  seedModelContextWindowHint(
    threadSession,
    attachment.threadIdRef.current,
    attachment.liveSettings.model,
  );
  return threadSession;
}

function startResidentThreadSession(
  attachment: ThreadAttachment,
  resumeProviderThreadId?: string,
): ThreadSession {
  const threadSession = attachment.residentSession;
  if (!threadSession) {
    throw new Error("Claude thread attachment has no resident session");
  }
  try {
    threadSession.session.start(resumeProviderThreadId);
  } catch (error) {
    threadSession.closing = true;
    attachment.residentSession = null;
    throw error;
  }
  return threadSession;
}

function startAttachedResidentThreadSession(
  attachment: ThreadAttachment,
  resumeProviderThreadId?: string,
): ThreadSession {
  const threadSession = startResidentThreadSession(
    attachment,
    resumeProviderThreadId,
  );
  scheduleIdleQueryRelease(threadSession, attachment.threadIdRef.current);
  return threadSession;
}

function getTrackedPermissionEscalation(
  values: Map<string, PermissionEscalation | null>,
  key: string | undefined,
): PermissionEscalation | null | undefined {
  if (key === undefined || !values.has(key)) {
    return undefined;
  }
  return values.get(key) ?? null;
}

function resolvePermissionEscalationForWork(
  threadSession: ThreadSession,
  context: PermissionEscalationWorkContext,
): PermissionEscalation | null {
  const toolPermissionEscalation = getTrackedPermissionEscalation(
    threadSession.permissionEscalationByToolUseId,
    context.toolUseId,
  );
  if (toolPermissionEscalation !== undefined) {
    return toolPermissionEscalation;
  }

  const agentPermissionEscalation = getTrackedPermissionEscalation(
    threadSession.permissionEscalationByAgentId,
    context.agentId,
  );
  if (agentPermissionEscalation !== undefined) {
    return agentPermissionEscalation;
  }

  const promptPermissionEscalation = getTrackedPermissionEscalation(
    threadSession.permissionEscalationByPromptId,
    context.promptId,
  );
  return promptPermissionEscalation === undefined
    ? threadSession.attachment.permissionEscalation
    : promptPermissionEscalation;
}

function trackSdkAssistantPermissionEscalation(
  threadSession: ThreadSession,
  message: ClaudeStreamMessage,
): void {
  if (message.type !== "assistant") {
    return;
  }

  const parentToolUseId = message.parent_tool_use_id ?? undefined;
  const parentPermissionEscalation = getTrackedPermissionEscalation(
    threadSession.permissionEscalationBySubagentParentToolUseId,
    parentToolUseId,
  );
  const permissionEscalation =
    parentPermissionEscalation === undefined
      ? threadSession.attachment.permissionEscalation
      : parentPermissionEscalation;

  for (const content of message.message.content) {
    if (content.type !== "tool_use") {
      continue;
    }
    threadSession.permissionEscalationByToolUseId.set(
      content.id,
      permissionEscalation,
    );
    if (CLAUDE_PROVIDER_SUBAGENT_TOOL_NAMES.has(content.name)) {
      threadSession.permissionEscalationBySubagentParentToolUseId.set(
        content.id,
        permissionEscalation,
      );
    }
  }
}

interface ClaudePostToolInput {
  hook_event_name: string;
  tool_use_id: string;
  tool_name: string;
  tool_response?: unknown;
  error?: unknown;
  is_interrupt?: boolean;
}

function claudeToolResponseText(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (depth > 4 || typeof value !== "object" || value === null) return "";
  if (Array.isArray(value)) {
    return value.slice(0, 64).map((entry) => claudeToolResponseText(entry, depth + 1)).filter(Boolean).join("\n");
  }
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["stdout", "stderr", "output", "content", "text", "result", "error"]) {
    if (key in record) parts.push(claudeToolResponseText(record[key], depth + 1));
  }
  const joined = parts.filter(Boolean).join("\n");
  if (joined) return joined;
  try {
    return JSON.stringify(value).slice(0, 32768);
  } catch {
    return "";
  }
}

// Reports a finished native tool call; observational, never throws, never logs the output.
function reportClaudeToolSettled(
  threadId: string,
  input: ClaudePostToolInput,
): void {
  try {
    const attachment = threadAttachments.get(threadId);
    const providerThreadId = attachment?.providerThreadId;
    if (!attachment || !providerThreadId || !input.tool_use_id || !input.tool_name) return;
    const failed = input.hook_event_name === "PostToolUseFailure";
    const response = failed ? undefined : input.tool_response;
    const record = typeof response === "object" && response !== null ? (response as Record<string, unknown>) : {};
    const exitCode = typeof record.exit_code === "number" && Number.isInteger(record.exit_code)
      ? record.exit_code
      : typeof record.exitCode === "number" && Number.isInteger(record.exitCode) ? record.exitCode : undefined;
    const cancelled = (failed && input.is_interrupt === true) || record.interrupted === true;
    const isError = failed || record.is_error === true || (exitCode !== undefined && exitCode !== 0);
    const output = claudeToolResponseText(failed ? input.error : response).slice(0, 32768);
    nativeToolSettledReporter.settled({
      threadId,
      providerThreadId,
      callId: input.tool_use_id,
      toolName: input.tool_name,
      state: cancelled ? "cancelled" : isError ? "failed" : "succeeded",
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(output ? { output } : {}),
    });
  } catch {
    // Observational only.
  }
}

function buildSessionTrackingHooks(
  { sessionSerial, threadIdRef }: CreateSdkCallbackArgs,
  readonlyPreToolUse: ClaudeHookCallback | undefined,
): NonNullable<ClaudeCliSessionOptions["hooks"]> {
  const trackPermissionRequest: ClaudeHookCallback = async (input, toolUseId) => {
    if (
      input.hook_event_name !== "PermissionRequest" ||
      toolUseId === undefined
    ) {
      return { continue: true };
    }
    const threadSession = threadAttachments.get(
      threadIdRef.current,
    )?.residentSession;
    if (threadSession) {
      threadSession.permissionEscalationByToolUseId.set(
        toolUseId,
        resolvePermissionEscalationForWork(threadSession, {
          ...(input.agent_id !== undefined ? { agentId: input.agent_id } : {}),
          ...(input.prompt_id !== undefined
            ? { promptId: input.prompt_id }
            : {}),
        }),
      );
    }
    return { continue: true };
  };

  const trackPreToolUse: ClaudeHookCallback = async (input, _toolUseId, context) => {
    if (input.hook_event_name !== "PreToolUse") {
      return { continue: true };
    }
    const threadId = threadIdRef.current;
    const deny = (reason: string) => ({
      continue: true,
      hookSpecificOutput: {
        hookEventName: "PreToolUse" as const,
        permissionDecision: "deny" as const,
        permissionDecisionReason: reason,
      },
    });
    const threadSession = getCurrentThreadSession({ sessionSerial, threadId });
    if (
      !threadSession ||
      threadSession.attachment.closing ||
      threadSession.streamEnded
    ) {
      return deny("Native tool policy session unavailable");
    }
    if (
      typeof input.tool_input !== "object" ||
      input.tool_input === null ||
      Array.isArray(input.tool_input)
    ) {
      return deny("Invalid native tool input");
    }
    const providerThreadId =
      threadSession.attachment.providerThreadId ??
      threadSession.session.getSessionId() ??
      input.session_id;
    if (!providerThreadId?.trim()) {
      return deny("Native tool policy identity unavailable");
    }
    if (threadSession.attachment.providerThreadId === undefined) {
      threadSession.attachment.providerThreadId = providerThreadId;
    }

    const permissionEscalation = resolvePermissionEscalationForWork(
      threadSession,
      {
        ...(input.agent_id !== undefined ? { agentId: input.agent_id } : {}),
        ...(input.prompt_id !== undefined ? { promptId: input.prompt_id } : {}),
      },
    );
    threadSession.permissionEscalationByToolUseId.set(
      input.tool_use_id,
      permissionEscalation,
    );
    if (CLAUDE_PROVIDER_SUBAGENT_TOOL_NAMES.has(input.tool_name)) {
      threadSession.permissionEscalationBySubagentParentToolUseId.set(
        input.tool_use_id,
        permissionEscalation,
      );
    }

    // PreToolUse also runs for bypass, auto, and cached native approvals.
    threadSession.pendingNativeToolDecisions += 1;
    let decision: NativeToolDecision;
    try {
      if (threadSession.attachment.announcedProviderThreadId !== providerThreadId) {
        sendThreadIdentity(threadId, providerThreadId);
      }
      decision = await nativeToolDecisionTracker.decide(
        {
          threadId,
          providerThreadId,
          callId: input.tool_use_id,
          toolName: input.tool_name,
          input: input.tool_input as Record<string, unknown>,
        },
        threadSession,
        context.signal,
      );
    } catch {
      return deny("native policy transport failed");
    } finally {
      threadSession.pendingNativeToolDecisions -= 1;
      refreshIdleQueryRelease(threadSession, threadId);
    }
    if (
      getCurrentThreadSession({ sessionSerial, threadId }) !== threadSession ||
      threadSession.attachment.closing ||
      threadSession.streamEnded ||
      threadSession.attachment.providerThreadId !== providerThreadId
    ) {
      return deny("Native tool policy session unavailable");
    }
    if (context.signal.aborted) {
      return deny("native policy cancelled");
    }
    if (decision.action !== "allow") {
      return deny(decision.reason);
    }
    nativeToolSettledReporter.started(threadId, input.tool_use_id);
    if (
      !threadSession.attachment.liveSettings.providerSubagentsEnabled &&
      CLAUDE_PROVIDER_SUBAGENT_TOOL_NAMES.has(input.tool_name)
    ) {
      return {
        continue: true,
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "ZCC has disabled Claude Code native subagents; use ZCC delegation instead.",
        },
      };
    }
    if (
      !threadSession.attachment.liveSettings.workflowsEnabled &&
      input.tool_name === CLAUDE_WORKFLOW_TOOL_NAME
    ) {
      return {
        continue: true,
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "ZCC has disabled the Claude Code Workflow tool.",
        },
      };
    }

    // Policy allow is only a veto pass, never a provider permission grant.
    // Run the existing readonly gate sequentially so its allow cannot mask deny.
    if (readonlyPreToolUse) {
      return readonlyPreToolUse(input, _toolUseId, context);
    }
    return { continue: true };
  };

  const trackSubagentStart: ClaudeHookCallback = async (input) => {
    if (input.hook_event_name !== "SubagentStart") {
      return { continue: true };
    }
    const threadSession = threadAttachments.get(
      threadIdRef.current,
    )?.residentSession;
    if (threadSession) {
      threadSession.permissionEscalationByAgentId.set(
        input.agent_id,
        resolvePermissionEscalationForWork(threadSession, {
          ...(input.prompt_id !== undefined
            ? { promptId: input.prompt_id }
            : {}),
        }),
      );
    }
    return { continue: true };
  };

  const clearSubagent: ClaudeHookCallback = async (input) => {
    if (input.hook_event_name === "SubagentStop") {
      threadAttachments
        .get(threadIdRef.current)
        ?.residentSession?.permissionEscalationByAgentId.delete(input.agent_id);
    }
    return { continue: true };
  };

  const clearToolUse: ClaudeHookCallback = async (input) => {
    if (
      input.hook_event_name === "PostToolUse" ||
      input.hook_event_name === "PostToolUseFailure" ||
      input.hook_event_name === "PermissionDenied"
    ) {
      threadAttachments
        .get(threadIdRef.current)
        ?.residentSession?.permissionEscalationByToolUseId.delete(
          input.tool_use_id,
        );
    }
    if (
      input.hook_event_name === "PostToolUse" ||
      input.hook_event_name === "PostToolUseFailure"
    ) {
      reportClaudeToolSettled(threadIdRef.current, input);
    }
    return { continue: true };
  };

  const trackSessionCrons: ClaudeHookCallback = async (input) => {
    if (input.hook_event_name !== "Stop" || input.session_crons === undefined) {
      return { continue: true };
    }
    const threadSession = threadAttachments.get(
      threadIdRef.current,
    )?.residentSession;
    if (threadSession) {
      threadSession.pendingSessionCronIds = new Set(
        input.session_crons.map((cron) => cron.id),
      );
      refreshIdleQueryRelease(threadSession, threadIdRef.current);
    }
    return { continue: true };
  };

  return {
    PermissionDenied: [{ hooks: [clearToolUse] }],
    PermissionRequest: [{ hooks: [trackPermissionRequest] }],
    PostToolUse: [{ hooks: [clearToolUse] }],
    PostToolUseFailure: [{ hooks: [clearToolUse] }],
    PreToolUse: [{ hooks: [trackPreToolUse] }],
    Stop: [{ hooks: [trackSessionCrons] }],
    SubagentStart: [{ hooks: [trackSubagentStart] }],
    SubagentStop: [{ hooks: [clearSubagent] }],
  };
}

function addSessionTrackingHooks(
  sessionOptions: ClaudeCliSessionOptions,
  args: CreateSdkCallbackArgs,
): void {
  const existingHooks = sessionOptions.hooks;
  const trackingHooks = buildSessionTrackingHooks(
    args,
    existingHooks?.PreToolUse?.[0]?.hooks[0],
  );
  sessionOptions.hooks = {
    ...existingHooks,
    PermissionDenied: [
      ...(trackingHooks.PermissionDenied ?? []),
      ...(existingHooks?.PermissionDenied ?? []),
    ],
    PermissionRequest: [
      ...(trackingHooks.PermissionRequest ?? []),
      ...(existingHooks?.PermissionRequest ?? []),
    ],
    PostToolUse: [
      ...(trackingHooks.PostToolUse ?? []),
      ...(existingHooks?.PostToolUse ?? []),
    ],
    PostToolUseFailure: [
      ...(trackingHooks.PostToolUseFailure ?? []),
      ...(existingHooks?.PostToolUseFailure ?? []),
    ],
    PreToolUse: trackingHooks.PreToolUse,
    Stop: [...(trackingHooks.Stop ?? []), ...(existingHooks?.Stop ?? [])],
    SubagentStart: [
      ...(trackingHooks.SubagentStart ?? []),
      ...(existingHooks?.SubagentStart ?? []),
    ],
    SubagentStop: [
      ...(trackingHooks.SubagentStop ?? []),
      ...(existingHooks?.SubagentStop ?? []),
    ],
  };
}

function buildTrackedSessionOptions(
  params: SessionConstructionParams,
  env: NodeJS.ProcessEnv,
  threadIdRef: ThreadIdRef,
): ClaudeCliSessionOptions {
  const sessionOptions = buildSessionOptions(
    { ...withTrackedPermissionEscalation(params, threadIdRef), permissionMode: params.approvedPlanPermissionMode },
    env,
  );
  sessionOptions.permissionMode = params.permissionMode;
  sessionOptions.recordThreadId = () => threadIdRef.current;
  return sessionOptions;
}

function replaceThreadSession(args: ReplaceThreadSessionArgs): ThreadSession {
  args.threadSession.closing = true;
  resolvePendingSessionWork(args.threadSession, args.restart.reason);
  emitSessionReplacement({
    contextLost: false,
    providerThreadId: args.providerThreadId,
    reason: args.restart.reason,
    showRuntimeNote: args.restart.showRuntimeNote,
    threadId: args.threadId,
    threadSession: args.threadSession,
  });
  args.threadSession.session.stop();

  const replacementSession = createThreadSession(args.attachment);
  args.attachment.residentSession = replacementSession;
  startResidentThreadSession(args.attachment, args.providerThreadId);
  sendThreadIdentity(args.threadId, args.providerThreadId);
  sendSessionReset(args.threadId);
  return replacementSession;
}

function replaceThreadSessionBeforeNextTurn(
  args: ReplaceThreadSessionBeforeNextTurnArgs,
): ThreadSession | undefined {
  const providerThreadId =
    args.attachment.providerThreadId ??
    args.threadSession.session.getSessionId();
  if (!providerThreadId) {
    return undefined;
  }

  args.attachment.providerThreadId = providerThreadId;
  return replaceThreadSession({
    attachment: args.attachment,
    providerThreadId,
    restart: args.restart,
    threadId: args.threadId,
    threadSession: args.threadSession,
  });
}

async function getWritableThreadSession(
  threadId: string,
  intent: "new-turn" | "steer",
): Promise<ThreadSession | undefined> {
  const attachment = threadAttachments.get(threadId);
  if (!attachment || attachment.closing) {
    return undefined;
  }
  cancelIdleQueryRelease(attachment);

  const existingWake = attachment.wakePromise;
  if (existingWake) {
    return existingWake;
  }

  const threadSession = attachment.residentSession;
  const replacement: ClaudeSessionRestart | null = !threadSession
    ? {
        reason: "Claude query resumed after idle release",
        showRuntimeNote: false,
      }
    : threadSession.streamEnded
      ? {
          reason: "Thread session replaced after Claude SDK stream ended",
          showRuntimeNote: false,
        }
      : intent === "new-turn"
        ? threadSession.restartBeforeNextTurn
        : null;
  if (threadSession && replacement === null) {
    return threadSession;
  }

  if (!threadSession && intent === "steer") {
    return undefined;
  }

  const wakePromise = Promise.resolve().then(() => {
    if (attachment.closing || threadAttachments.get(threadId) !== attachment) {
      return undefined;
    }

    const currentSession = attachment.residentSession;
    if (currentSession) {
      const currentRestart: ClaudeSessionRestart | null =
        currentSession.streamEnded
          ? {
              reason: "Thread session replaced after Claude SDK stream ended",
              showRuntimeNote: false,
            }
          : intent === "new-turn"
            ? currentSession.restartBeforeNextTurn
            : null;
      return currentRestart === null
        ? currentSession
        : replaceThreadSessionBeforeNextTurn({
            attachment,
            restart: currentRestart,
            threadId,
            threadSession: currentSession,
          });
    }

    const providerThreadId = attachment.providerThreadId;
    if (!providerThreadId) {
      return undefined;
    }
    const replacementSession = createThreadSession(attachment);
    attachment.residentSession = replacementSession;
    startResidentThreadSession(attachment, providerThreadId);
    send({
      jsonrpc: "2.0",
      method: BRIDGE_NOTIFICATION_METHODS.sessionReplaced,
      params: {
        threadId,
        providerThreadId,
        reason: "Claude query resumed after idle release",
        contextLost: false,
      },
    });
    sendThreadIdentity(threadId, providerThreadId);
    sendSessionReset(threadId);
    return replacementSession;
  });
  attachment.wakePromise = wakePromise;
  try {
    return await wakePromise;
  } finally {
    if (attachment.wakePromise === wakePromise) {
      attachment.wakePromise = null;
    }
  }
}

function getAuthenticationFailureRestartReason(
  message: ClaudeStreamMessage,
): string | null {
  if (message.type !== "assistant") {
    return null;
  }
  switch (message.error) {
    case "authentication_failed":
      return "Claude session restarted after authentication failed";
    case "oauth_org_not_allowed":
      return "Claude session restarted after OAuth organization authorization failed";
    default:
      return null;
  }
}

function getCurrentThreadSession(
  args: CurrentThreadSessionArgs,
): ThreadSession | undefined {
  const threadSession = threadAttachments.get(args.threadId)?.residentSession;
  if (
    !threadSession ||
    threadSession.closing ||
    threadSession.sessionSerial !== args.sessionSerial
  ) {
    return undefined;
  }
  return threadSession;
}

function createOnSdkMessage(
  args: CreateSdkCallbackArgs,
): (message: ClaudeStreamMessage) => void {
  return (message: ClaudeStreamMessage) => {
    const threadSession = getCurrentThreadSession({
      sessionSerial: args.sessionSerial,
      threadId: args.threadIdRef.current,
    });
    if (!threadSession) return;
    const providerThreadId = message.session_id?.trim() ?? "";
    if (
      providerThreadId.length > 0 &&
      threadSession.attachment.providerThreadId !== providerThreadId
    ) {
      threadSession.attachment.providerThreadId = providerThreadId;
      sendThreadIdentity(args.threadIdRef.current, providerThreadId);
    }
    const authenticationFailureRestartReason =
      getAuthenticationFailureRestartReason(message);
    if (authenticationFailureRestartReason !== null) {
      threadSession.restartBeforeNextTurn = {
        reason: authenticationFailureRestartReason,
        showRuntimeNote: false,
      };
    }
    trackSdkAssistantPermissionEscalation(threadSession, message);
    if (
      message.type === "system" &&
      message.subtype === "session_state_changed"
    ) {
      const state = message.state;
      threadSession.sdkSessionState =
        state === "idle" || state === "running" || state === "requires_action"
          ? state
          : undefined;
    }
    emitForSession(threadSession, args.threadIdRef.current, "sdk/message", {
      threadId: args.threadIdRef.current,
      message,
    });
    const recoveryKind = getAssistantMessageRecoveryKind(message);
    if (recoveryKind !== null) {
      emitTerminalAccountErrorHint(
        threadSession,
        args.threadIdRef.current,
        recoveryKind,
        getAssistantMessageErrorText(message),
      );
    }
    refreshIdleQueryRelease(threadSession, args.threadIdRef.current);
  };
}

function createOnSdkDone(
  args: CreateSdkCallbackArgs,
): (error?: unknown) => void {
  return (error?: unknown) => {
    const threadSession = getCurrentThreadSession({
      sessionSerial: args.sessionSerial,
      threadId: args.threadIdRef.current,
    });
    if (!threadSession) return;

    threadSession.streamEnded = true;
    resolvePendingSessionWork(
      threadSession,
      "Claude SDK stream ended before pending work completed",
    );

    if (!error) return;

    const message = error instanceof Error ? error.message : String(error);

    emitSessionError(threadSession, args.threadIdRef.current, message);
  };
}

function findSessionByPendingInteractiveRequest(
  id: string | number,
): ThreadSession | undefined {
  for (const attachment of threadAttachments.values()) {
    const threadSession = attachment.residentSession;
    if (threadSession?.pendingInteractiveRequests.has(id)) {
      return threadSession;
    }
  }

  return undefined;
}

function resolvePendingInteractiveRequests(
  threadSession: ThreadSession,
  message: string,
): void {
  for (const [requestId, pending] of threadSession.pendingInteractiveRequests) {
    threadSession.pendingInteractiveRequests.delete(requestId);
    pending.resolve({
      behavior: "deny",
      interrupt: true,
      message,
      toolUseID: pending.itemId,
    });
  }
}

async function closeClaudeThreadSession(
  threadSession: ThreadSession,
  graceful: boolean,
): Promise<void> {
  if (graceful) {
    await threadSession.session.closeGracefully(THREAD_STOP_CLOSE_TIMEOUT_MS);
  } else {
    threadSession.session.stop();
  }
}

/** Leaves untouched this long and not owned by a live thread are swept. */
const AUTOMATED_CONFIG_TTL_MS = 7 * 24 * 60 * 60 * 1000;
let automatedConfigSwept = false;

/** Once per process: remove config dirs left by crashed bridges. */
function sweepStaleAutomatedConfigDirsOnce(dataDir: string): void {
  if (automatedConfigSwept) return;
  automatedConfigSwept = true;
  try {
    sweepAutomatedConfigDirs({
      dataDir,
      liveOwnerIds: new Set(threadAttachments.keys()),
      ttlMs: AUTOMATED_CONFIG_TTL_MS,
    });
  } catch {
    // best effort: retried on the next process
  }
}

function beginSessionIsolation(args: {
  params: SessionConstructionParams;
  threadId: string;
  previous?: SessionIsolation | undefined;
}): SessionIsolation {
  const requested: unknown =
    args.params.sessionKind ?? args.previous?.requestedKind;
  const dataDir = resolveBridgeDataDir();
  const normalized = normalizeClaudeSessionKind({
    requested,
  });
  let { kind, admission } = normalized;
  let configDir: string | null = null;
  let mcpWarnings: McpLaunchWarning[] = [];
  if (kind === "automated") {
    sweepStaleAutomatedConfigDirsOnce(dataDir);
    const created = createAutomatedConfigDirWithWarnings(dataDir, args.threadId, {
      ...(args.params.mcpAllowlist !== undefined
        ? { mcpAllowlist: args.params.mcpAllowlist }
        : {}),
      ...(args.params.mcpExternallyProvided !== undefined
        ? { externallyProvidedMcps: args.params.mcpExternallyProvided }
        : {}),
    });
    configDir = created.configDir;
    mcpWarnings = created.warnings;
  }
  return {
    requestedKind: requested === "automated" ? "automated" : "interactive",
    kind,
    admission,
    dataDir,
    configDir,
    mcpWarnings,
    seeded:
      configDir !== null && existsSync(joinPath(configDir, "settings.json")),
    startedAt: Date.now(),
    firstTurnInputTokens: null,
    firstTurnCachedInputTokens: null,
    errored: false,
    endRecorded: false,
  };
}

function admitOrReject(
  id: string | number,
  admit: () => SessionIsolation,
): SessionIsolation | null {
  try {
    return admit();
  } catch (error) {
    if (!(error instanceof AutomatedConfigAdmissionError)) throw error;
    sendError(id, -32000, error.message);
    return null;
  }
}

function recordSessionKindTelemetry(
  event: "start" | "end",
  isolation: SessionIsolation,
  sessionOptions: ClaudeCliSessionOptions,
  dynamicToolCount: number,
): void {
  void writeSessionKindTelemetry(isolation.dataDir, {
    event,
    sessionKind: isolation.kind,
    admission: isolation.admission,
    inputTokens: isolation.firstTurnInputTokens,
    cachedInputTokens: isolation.firstTurnCachedInputTokens,
    durationMs: event === "end" ? Date.now() - isolation.startedAt : null,
    outcome:
      event === "start"
        ? "unknown"
        : isolation.errored
          ? "error"
          : isolation.firstTurnInputTokens !== null
            ? "completed"
            : "unknown",
    retry: null,
    settingSources: sessionOptions.settingSources ?? [
      "user",
      "project",
      "local",
    ],
    isolatedConfig: isolation.configDir !== null,
    pluginRootCount: sessionOptions.plugins?.length ?? 0,
    dynamicToolCount,
    skillCatalogBytes: null,
  });
}

function finishSessionIsolation(
  isolation: SessionIsolation,
  sessionOptions: ClaudeCliSessionOptions,
  dynamicToolCount: number,
): void {
  if (isolation.kind === "automated") {
    // With CLAUDE_CONFIG_DIR pointed at the per-run dir, the "user" source is
    // the Zana-generated settings.json; project/local sources stay excluded.
    sessionOptions.settingSources = isolation.seeded ? ["user"] : [];
  }
  recordSessionKindTelemetry(
    "start",
    isolation,
    sessionOptions,
    dynamicToolCount,
  );
}

function trackSessionUsage(
  isolation: SessionIsolation,
  deltas: readonly ThreadDelta[],
): void {
  for (const delta of deltas) {
    if (delta.kind === "usage" && isolation.firstTurnInputTokens === null) {
      isolation.firstTurnInputTokens = delta.last.inputTokens;
      isolation.firstTurnCachedInputTokens = delta.last.cachedInputTokens;
    } else if (delta.kind === "provider.error" && delta.willRetry !== true) {
      isolation.errored = true;
    }
  }
}

/**
 * Names the filter withholds from the bridge environment. Derived from `process.env` each time, not stashed by the env
 * build, so a concurrent rename or another thread's launch can never consume or replace what this thread is told.
 */
function bridgeWithheldNames(): string[] {
  return claudeChildEnvReport(withoutBridgeRuntimeEnv(process.env)).withheld;
}

function filteredBridgeEnv(): NodeJS.ProcessEnv {
  const { env, withheld } = claudeChildEnvReport(withoutBridgeRuntimeEnv(process.env));
  warnWithheldOnce(withheld);
  return env;
}

function buildSessionEnv(
  envOverrides: Record<string, string>,
  configDir: string | null = null,
  identityEnv: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const sessionEnv: NodeJS.ProcessEnv = {
    ...filteredBridgeEnv(),
    ...envOverrides,
    // Identity is applied after every override so a turn cannot replace it.
    ...identityEnv,
    CLAUDE_CODE_ENTRYPOINT: "cli",
    // Automated sessions always use their own per-run config dir; a caller
    // supplied CLAUDE_CONFIG_DIR must not re-import the user's cascade.
    ...(configDir !== null ? { CLAUDE_CONFIG_DIR: configDir } : {}),
  };
  delete sessionEnv.CLAUDE_AGENT_SDK_CLIENT_APP;
  return withClaudeTodoToolsEnv(
    sessionEnv,
    envOverrides[CLAUDE_TODO_TOOLS_ENV_VAR],
  );
}

function enableClaudePlanChecklistTools(
  sessionOptions: ClaudeCliSessionOptions,
): void {
  sessionOptions.allowedTools = mergeClaudePlanChecklistAllowedTools(
    sessionOptions.allowedTools,
  );
}

const sessionConfigEnvVarsSchema = z.record(z.string(), z.string());

function readConfigEnvOverrides(
  config: Record<string, unknown> | undefined,
): Record<string, string> {
  const parsed = sessionConfigEnvVarsSchema.safeParse(config?.["envVars"]);
  return parsed.success ? parsed.data : {};
}

function environmentSignature(env: Readonly<Record<string, string>>): string {
  return JSON.stringify(
    Object.entries(env).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function applyTurnEnvironment(
  attachment: ThreadAttachment,
  config: TurnStartParams["config"],
): void {
  if (config === undefined) {
    return;
  }
  const envOverrides = readConfigEnvOverrides(config);
  const signature = environmentSignature(envOverrides);
  if (attachment.envSignature === signature) {
    return;
  }
  attachment.envSignature = signature;
  attachment.sessionConstructionConfig = {
    ...attachment.sessionConstructionConfig,
    config,
  };
  attachment.sessionOptions.env = buildSessionEnv(
    envOverrides,
    attachment.isolation.configDir,
    resolveSessionIdentityEnv(attachment.sessionOptions.env, envOverrides),
  );
  if (attachment.residentSession) {
    attachment.residentSession.restartBeforeNextTurn = {
      reason:
        "Execution settings changed; the Claude session was rebuilt to apply them.",
      showRuntimeNote: true,
    };
  }
}

function parseClaudeSuggestedPermissionUpdates(
  value: unknown,
): ClaudeSuggestedPermissionUpdate[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const parsedUpdates = value.flatMap((entry) => {
    const parsed = claudeSuggestedPermissionUpdateSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });

  return parsedUpdates.length > 0 ? parsedUpdates : undefined;
}

function buildInteractiveRequestParams(
  args: BuildInteractiveRequestParamsArgs,
): ClaudePermissionRequestApprovalParams {
  return {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId,
    turnId: null,
    itemId: args.toolUseId,
    toolName: args.toolName,
    input: args.input,
    reason: args.decisionReason ?? args.promptText ?? null,
    permissions: toPendingInteractionPermissionProfile({
      toolName: args.toolName,
      blockedPath: args.blockedPath,
      suggestions: args.suggestions,
    }),
    suggestedRules: getSuggestedRules(args.suggestions),
  };
}

function buildUserQuestionRequestParams(
  args: BuildUserQuestionRequestParamsArgs,
): ClaudeUserQuestionRequestParams {
  return {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId,
    turnId: null,
    itemId: args.toolUseId,
    questions: args.input.questions,
  };
}

function decodePendingInteractiveResponse(
  pending: PendingInteractiveRequest,
  result: unknown,
): ClaudeInteractiveResponse | null {
  const outcome = claudeInteractionOutcomeSchema.safeParse({
    payload: pending.payload,
    resolution: result,
  });
  if (!outcome.success) {
    return null;
  }
  try {
    return buildClaudeInteractiveResponse(
      outcome.data,
      pending.kind === "permission_request" ? pending.suggestedRules : [],
    );
  } catch {
    return null;
  }
}

function buildInteractivePermissionResult(
  pending: PendingInteractiveRequest,
  response: ClaudeInteractiveResponse,
): ClaudePermissionResult {
  switch (pending.kind) {
    case "permission_request":
      if (response.kind !== "permission_request") {
        return {
          behavior: "deny",
          message: "Interactive response kind mismatch",
          toolUseID: pending.itemId,
        };
      }
      if (response.behavior === "deny") {
        return {
          behavior: "deny",
          message: response.message,
          ...(response.interrupt === undefined
            ? {}
            : { interrupt: response.interrupt }),
          ...(response.decisionClassification === undefined
            ? {}
            : { decisionClassification: response.decisionClassification }),
          toolUseID: pending.itemId,
        };
      }
      return {
        behavior: "allow",
        updatedInput: pending.originalInput,
        ...(response.updatedPermissions === undefined
          ? {}
          : { updatedPermissions: response.updatedPermissions }),
        ...(response.decisionClassification === undefined
          ? {}
          : { decisionClassification: response.decisionClassification }),
        toolUseID: pending.itemId,
      };
    case "user_question":
      if (response.kind !== "user_question") {
        return {
          behavior: "deny",
          message: "Interactive response kind mismatch",
          toolUseID: pending.itemId,
        };
      }
      return {
        behavior: "allow",
        updatedInput: response.updatedInput,
        toolUseID: pending.itemId,
      };
  }
}

function createForwardInteractiveRequest(
  threadIdRef: ThreadIdRef,
): (args: ForwardInteractiveRequestArgs) => Promise<ClaudePermissionResult> {
  return (args) =>
    new Promise<ClaudePermissionResult>((resolve) => {
      const threadSession = threadAttachments.get(
        threadIdRef.current,
      )?.residentSession;
      if (!threadSession) {
        resolve({
          behavior: "deny",
          message: "Thread session not found",
          toolUseID: args.toolUseId,
        });
        return;
      }

      let params: ClaudePermissionRequestApprovalParams;
      try {
        params = buildInteractiveRequestParams(args);
      } catch (error) {
        resolve({
          behavior: "deny",
          message: error instanceof Error ? error.message : String(error),
          toolUseID: args.toolUseId,
        });
        return;
      }

      const requestId = nextInteractiveRequestId();

      const finish = (result: ClaudePermissionResult): void => {
        args.signal.removeEventListener("abort", onAbort);
        resolve(result);
        refreshIdleQueryRelease(threadSession, threadIdRef.current);
      };

      const onAbort = (): void => {
        if (!threadSession.pendingInteractiveRequests.delete(requestId)) {
          return;
        }
        finish({
          behavior: "deny",
          message: "Interactive request cancelled",
          toolUseID: args.toolUseId,
        });
      };

      const payload = buildClaudeApprovalInteractionPayload(params);

      args.signal.addEventListener("abort", onAbort, { once: true });
      threadSession.pendingInteractiveRequests.set(requestId, {
        itemId: args.toolUseId,
        kind: "permission_request",
        payload,
        originalInput: args.input,
        permissions: params.permissions,
        suggestedRules: params.suggestedRules,
        resolve: finish,
        toolName: args.toolName,
      });

      send({
        jsonrpc: "2.0",
        id: requestId,
        method: BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
        params: {
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
          turnId: null,
          providerNativeIds: true,
          payload,
        },
      });
    });
}

function createForwardUserQuestionRequest(
  threadIdRef: ThreadIdRef,
): (args: ForwardUserQuestionRequestArgs) => Promise<ClaudePermissionResult> {
  return (args) =>
    new Promise<ClaudePermissionResult>((resolve) => {
      const threadSession = threadAttachments.get(
        threadIdRef.current,
      )?.residentSession;
      if (!threadSession) {
        resolve({
          behavior: "deny",
          message: "Thread session not found",
          toolUseID: args.toolUseId,
        });
        return;
      }

      const params = buildUserQuestionRequestParams(args);
      const requestId = nextInteractiveRequestId();

      const finish = (result: ClaudePermissionResult): void => {
        args.signal.removeEventListener("abort", onAbort);
        resolve(result);
        refreshIdleQueryRelease(threadSession, threadIdRef.current);
      };

      const onAbort = (): void => {
        if (!threadSession.pendingInteractiveRequests.delete(requestId)) {
          return;
        }
        finish({
          behavior: "deny",
          message: "User question request cancelled",
          toolUseID: args.toolUseId,
        });
      };

      const payload = buildClaudeUserQuestionPayload(params);

      args.signal.addEventListener("abort", onAbort, { once: true });
      threadSession.pendingInteractiveRequests.set(requestId, {
        itemId: args.toolUseId,
        kind: "user_question",
        payload,
        resolve: finish,
      });

      send({
        jsonrpc: "2.0",
        id: requestId,
        method: BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
        params: {
          threadId: args.threadId,
          providerThreadId: args.providerThreadId,
          turnId: null,
          providerNativeIds: true,
          payload,
        },
      });
    });
}

async function enterPlanModeIfRequested(
  threadSession: ThreadSession,
  params: TurnStartParams | TurnSteerParams,
): Promise<void> {
  if (
    params.claudeCodePermissionMode !== "plan" ||
    threadSession.attachment.permissionMode === "plan"
  ) {
    return;
  }
  await threadSession.session.setPermissionMode("plan");
  threadSession.attachment.permissionMode = "plan";
}

async function restoreApprovedPlanPermissionMode(threadSession: ThreadSession): Promise<void> {
  const attachment = threadSession.attachment;
  if (attachment.permissionMode === attachment.approvedPlanPermissionMode) return;
  await threadSession.session.setPermissionMode(attachment.approvedPlanPermissionMode);
  attachment.permissionMode = attachment.approvedPlanPermissionMode;
}

function createCanUseTool(threadIdRef: ThreadIdRef): ClaudeCanUseTool {
  const forwardInteractiveRequest =
    createForwardInteractiveRequest(threadIdRef);
  const forwardUserQuestionRequest =
    createForwardUserQuestionRequest(threadIdRef);

  return async (toolName, input, options) => {
    await new Promise<void>((resolve) => setImmediate(resolve));

    const threadSession = threadAttachments.get(
      threadIdRef.current,
    )?.residentSession;
    if (!threadSession) {
      return {
        behavior: "deny",
        message: "Thread session not found",
        toolUseID: options.toolUseID,
      };
    }

    if (toolName === CLAUDE_USER_QUESTION_TOOL_NAME) {
      const parsedInput = claudeUserQuestionInputSchema.safeParse(input);
      if (!parsedInput.success) {
        return {
          behavior: "deny",
          message: "Invalid AskUserQuestion input",
          toolUseID: options.toolUseID,
        };
      }
      return forwardUserQuestionRequest({
        threadId: threadIdRef.current,
        providerThreadId:
          threadSession.attachment.providerThreadId ?? threadIdRef.current,
        toolUseId: options.toolUseID,
        input: parsedInput.data,
        signal: options.signal,
      });
    }

    if (toolName === CLAUDE_EXIT_PLAN_MODE_TOOL_NAME) {
      if (!claudeExitPlanModeInputSchema.safeParse(input).success) {
        return {
          behavior: "deny",
          message: "Invalid ExitPlanMode input",
          toolUseID: options.toolUseID,
        };
      }
      return forwardInteractiveRequest({
        threadId: threadIdRef.current,
        providerThreadId:
          threadSession.attachment.providerThreadId ?? threadIdRef.current,
        toolName,
        toolUseId: options.toolUseID,
        input,
        decisionReason: undefined,
        promptText: undefined,
        blockedPath: undefined,
        suggestions: undefined,
        signal: options.signal,
      });
    }

    const interactiveRequestPolicy = {
      permissionEscalation: resolvePermissionEscalationForWork(threadSession, {
        ...(options.agentID !== undefined ? { agentId: options.agentID } : {}),
        toolUseId: options.toolUseID,
      }),
    };
    const suggestions = parseClaudeSuggestedPermissionUpdates(
      options.suggestions,
    );

    const requestedPermissions = toPendingInteractionPermissionProfile({
      toolName,
      blockedPath: options.blockedPath,
      suggestions,
    });
    if (
      toolName === CLAUDE_BASH_TOOL_NAME &&
      shouldAutoDenyInteractiveRequest(interactiveRequestPolicy) &&
      typeof input === "object" &&
      input !== null &&
      (input as { dangerouslyDisableSandbox?: unknown })
        .dangerouslyDisableSandbox === true
    ) {
      return {
        behavior: "deny",
        message: buildWorkspaceWriteDenialMessage(),
        toolUseID: options.toolUseID,
      };
    }
    if (
      hasClaudeSessionPermissionGrant({
        grants: threadSession.attachment.sessionPermissionGrants,
        permissions: requestedPermissions,
        toolName,
      })
    ) {
      return {
        behavior: "allow",
        updatedInput: input,
        toolUseID: options.toolUseID,
        decisionClassification: "user_permanent",
      };
    }

    if (
      toolName === "Bash" &&
      (threadSession.attachment.permissionMode === "default" ||
        threadSession.attachment.permissionMode === "dontAsk")
    ) {
      const updatedInput = buildReadonlyBashUpdatedInput(input);
      if (updatedInput) {
        return {
          behavior: "allow",
          updatedInput,
          toolUseID: options.toolUseID,
        };
      }
    }

    if (threadSession.attachment.permissionMode === "bypassPermissions") {
      return {
        behavior: "allow",
        updatedInput: input,
        toolUseID: options.toolUseID,
      };
    }

    if (
      shouldAutoDenyInteractiveRequest(interactiveRequestPolicy) ||
      threadSession.attachment.permissionMode === "dontAsk"
    ) {
      const policyMessage =
        threadSession.attachment.permissionMode === "acceptEdits" ||
        threadSession.attachment.permissionMode === "auto"
          ? buildWorkspaceWriteDenialMessage()
          : buildReadonlyDenialMessage();
      return {
        behavior: "deny",
        message: options.decisionReason ?? policyMessage,
        toolUseID: options.toolUseID,
      };
    }

    return forwardInteractiveRequest({
      threadId: threadIdRef.current,
      providerThreadId:
        threadSession.attachment.providerThreadId ?? threadIdRef.current,
      toolName,
      toolUseId: options.toolUseID,
      input,
      decisionReason: options.decisionReason,
      promptText: options.title ?? options.description,
      blockedPath: options.blockedPath,
      suggestions,
      signal: options.signal,
    });
  };
}

async function handleRequest(request: ClaudeCodeJsonRpcRequest): Promise<void> {
  switch (request.method) {
    case "initialize":
      const result: InitializeResult = {
        protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
        capabilities: {
          sessionRestore: true,
          threadArchive: false,
          threadRename: true,
          threadGoalClear: false,
          backgroundTaskStop: true,
          threadSettings: true,
          fork: "checkpoint",
          approvalEnforcedBy: "provider",
          grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
          steerMode: "inject",
          skills: { configure: true },
        },
      };
      sendResult(request.id, result);
      break;
    case "model/list":
      try {
        sendResult(request.id, await listModelsMemoized());
      } catch (error) {
        if (error instanceof MissingClaudeCliError) {
          sendError(
            request.id,
            BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE,
            error.message,
          );
          break;
        }
        throw error;
      }
      break;
    case "provider/health":
      sendResult(request.id, await getClaudeProviderHealth());
      break;
    case "provider/usage":
      sendResult(request.id, await getClaudeProviderUsage());
      break;
    case "provider/installation/status":
      sendResult(request.id, await getClaudeProviderInstallationStatus());
      break;
    case "provider/installation/run":
      sendResult(
        request.id,
        await getClaudeProviderInstallationRun(request.params.action),
      );
      break;
    case "thread/start":
      // Explicit, not hidden in the params builder: this writes skill copies.
      refreshSkillRootsForThreadStart();
      await handleThreadStart(
        request.id,
        claudeThreadStartParamsSchema.parse(
          toClaudeSessionParams(request.params),
        ),
      );
      break;
    case "thread/resume":
      // Explicit, not hidden in the params builder: this writes skill copies.
      refreshSkillRootsForThreadStart();
      await handleThreadResume(
        request.id,
        claudeThreadResumeParamsSchema.parse({
          ...toClaudeSessionParams(request.params),
          providerThreadId: request.params.providerThreadId,
        }),
      );
      break;
    case "thread/fork":
      // Explicit, not hidden in the params builder: this writes skill copies.
      refreshSkillRootsForThreadStart();
      await handleThreadFork(
        request.id,
        claudeThreadForkParamsSchema.parse({
          ...toClaudeSessionParams(request.params),
          sourceProviderThreadId: request.params.sourceProviderThreadId,
          ...(request.params.sourceProviderCheckpointId !== undefined
            ? {
                sourceProviderCheckpointId:
                  request.params.sourceProviderCheckpointId,
              }
            : {}),
        }),
      );
      break;
    case "turn/start":
      await handleTurnStart(request.id, request.params);
      break;
    case "turn/steer":
      await handleTurnSteer(request.id, request.params);
      break;
    case "thread/stop":
      await handleThreadStop(request.id, request.params);
      break;
    case "thread/discard": {
      const discarded = threadAttachments.get(request.params.threadId)?.isolation;
      sendResult(request.id, await closeThreadForStop(request.params.threadId));
      discardAutomatedConfigDir(discarded);
      break;
    }
    case "thread/backgroundTask/stop":
      await handleBackgroundTaskStop(request.id, request.params);
      break;
    case "thread/settings":
      await handleThreadSettings(request.id, request.params);
      break;
    case "thread/name/set":
      await handleThreadNameSet(request.id, request.params);
      break;
    case "skills/configure":
      configuredSkillRootInputs = request.params.roots;
      configuredSkillRoots = assembleSkillPlugins(request.params.roots);
      lastSkillRefreshMs = Date.now();
      sendResult(request.id, { ok: true });
      break;
  }
}

async function handleThreadStart(
  id: string | number,
  params: ThreadStartParams,
): Promise<void> {
  const threadIdRef = { current: params.threadId };

  const existing = threadAttachments.get(threadIdRef.current);
  if (existing) {
    await closeThreadSession({
      graceful: false,
      message: "Thread session replaced while awaiting permission approval",
      threadId: threadIdRef.current,
    });
  }

  const isolation = admitOrReject(id, () =>
    beginSessionIsolation({ params, threadId: threadIdRef.current }),
  );
  if (!isolation) return;
  const env = buildSessionEnv(
    readConfigEnvOverrides(params.config),
    isolation.configDir,
  );
  const sessionOptions = buildTrackedSessionOptions(params, env, threadIdRef);
  const providerThreadId = randomUUID();
  sessionOptions.sessionId = providerThreadId;
  sessionOptions.canUseTool = createCanUseTool(threadIdRef);
  if (params.dynamicTools && params.dynamicTools.length > 0) {
    const mcpServer = buildBridgeMcpServer(
      params.dynamicTools,
      createForwardToolCall(() => threadIdRef.current),
    );
    sessionOptions.mcpServers = { [BRIDGE_MCP_SERVER_NAME]: mcpServer };
    sessionOptions.allowedTools = getAllowedToolNames(params.dynamicTools);
  }
  addPluginMcpServers(sessionOptions, params.mcpServers);
  enableClaudePlanChecklistTools(sessionOptions);
  finishSessionIsolation(
    isolation,
    sessionOptions,
    params.dynamicTools?.length ?? 0,
  );
  sendMcpLaunchWarnings(threadIdRef.current, isolation);

  const attachment = createThreadAttachment({
    isolation,
    liveSettings: toInitialLiveSessionSettings(params),
    idleQueryReleaseEnabled: params.idleQueryReleaseEnabled,
    permissionEscalation: params.permissionEscalation,
    permissionMode: params.permissionMode,
    approvedPlanPermissionMode: params.approvedPlanPermissionMode,
    providerThreadId,
    sessionConstructionConfig: toSessionConstructionConfig(params),
    sessionOptions,
    sessionPermissionGrants: [],
    threadIdRef,
  });
  threadAttachments.set(threadIdRef.current, attachment);
  startAttachedResidentThreadSession(attachment);

  sendThreadIdentity(threadIdRef.current, providerThreadId);
  sendSessionReset(threadIdRef.current);
  sendResult(id, { providerThreadId, sessionRestorable: true });
}

async function handleThreadResume(
  id: string | number,
  params: ThreadResumeParams,
): Promise<void> {
  const threadId = params.threadId;
  const requestedProviderThreadId = params.providerThreadId ?? undefined;
  if (requestedProviderThreadId === undefined) {
    sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
      "thread/resume requires a providerThreadId",
    );
    return;
  }
  const sessionConstructionConfig = toSessionConstructionConfig(params);

  const existing = threadAttachments.get(threadId);
  const existingSession = existing?.residentSession;
  if (
    existing &&
    requestedProviderThreadId &&
    !existing.closing &&
    !existingSession?.streamEnded &&
    existing.providerThreadId === requestedProviderThreadId &&
    isDeepStrictEqual(
      existing.sessionConstructionConfig,
      sessionConstructionConfig,
    )
  ) {
    const liveSettings = toInitialLiveSessionSettings(params);
    applyIdleQueryReleaseSetting(existing, params.idleQueryReleaseEnabled);
    if (existingSession) {
      await applyLiveSessionSettings(
        existingSession,
        params.threadId,
        liveSettings,
      );
      scheduleIdleQueryRelease(existingSession, threadId);
    } else {
      applyDormantLiveSessionSettings(existing, liveSettings);
    }
    existing.permissionEscalation = params.permissionEscalation;
    sendResult(id, {
      providerThreadId: requestedProviderThreadId,
      sessionRestorable: true,
    });
    return;
  }

  if (existing) {
    if (!existing.closing && existingSession) {
      emitSessionReplacement({
        contextLost: false,
        providerThreadId: requestedProviderThreadId ?? null,
        reason:
          "Claude session restarted: construction-scoped settings changed",
        threadId,
        threadSession: existingSession,
      });
    }
    await closeThreadSession({
      graceful: false,
      message: "Thread session replaced while awaiting permission approval",
      threadId,
    });
  }

  const isolation = admitOrReject(id, () =>
    beginSessionIsolation({ params, threadId, previous: existing?.isolation }),
  );
  if (!isolation) return;
  const env = buildSessionEnv(
    readConfigEnvOverrides(params.config),
    isolation.configDir,
  );
  const threadIdRef = { current: threadId };
  const sessionOptions = buildTrackedSessionOptions(params, env, threadIdRef);
  sessionOptions.canUseTool = createCanUseTool(threadIdRef);
  if (params.dynamicTools && params.dynamicTools.length > 0) {
    const mcpServer = buildBridgeMcpServer(
      params.dynamicTools,
      createForwardToolCall(() => threadIdRef.current),
    );
    sessionOptions.mcpServers = { [BRIDGE_MCP_SERVER_NAME]: mcpServer };
    sessionOptions.allowedTools = getAllowedToolNames(params.dynamicTools);
  }
  addPluginMcpServers(sessionOptions, params.mcpServers);
  enableClaudePlanChecklistTools(sessionOptions);
  finishSessionIsolation(
    isolation,
    sessionOptions,
    params.dynamicTools?.length ?? 0,
  );
  sendMcpLaunchWarnings(threadId, isolation);
  const attachment = createThreadAttachment({
    isolation,
    liveSettings: toInitialLiveSessionSettings(params),
    idleQueryReleaseEnabled: params.idleQueryReleaseEnabled,
    permissionEscalation: params.permissionEscalation,
    permissionMode: params.permissionMode,
    approvedPlanPermissionMode: params.approvedPlanPermissionMode,
    ...(requestedProviderThreadId
      ? { providerThreadId: requestedProviderThreadId }
      : {}),
    sessionConstructionConfig,
    sessionOptions,
    sessionPermissionGrants: [],
    threadIdRef,
  });
  threadAttachments.set(threadId, attachment);
  startAttachedResidentThreadSession(attachment, requestedProviderThreadId);

  sendThreadIdentity(threadId, requestedProviderThreadId);
  sendSessionReset(threadId);
  sendResult(id, {
    providerThreadId: requestedProviderThreadId,
    sessionRestorable: true,
  });
}

async function handleThreadFork(
  id: string | number,
  params: ThreadForkParams,
): Promise<void> {
  const threadId = params.threadId;

  const existing = threadAttachments.get(threadId);

  if (existing) {
    await closeThreadSession({
      graceful: false,
      message: "Thread session replaced while awaiting permission approval",
      threadId,
    });
  }

  const isolation = admitOrReject(id, () => beginSessionIsolation({ params, threadId }));
  if (!isolation) return;

  const env = buildSessionEnv(
    readConfigEnvOverrides(params.config),
    isolation.configDir,
  );
  // The CLI forks at session start (`--resume <source> --fork-session
  // --session-id <new>`), so the new id is chosen here and the source must
  // exist now rather than fail on the first turn.
  if (
    findClaudeTranscript({
      sessionId: params.sourceProviderThreadId,
      env,
    }) === undefined
  ) {
    discardAutomatedConfigDir(isolation);
    sendError(
      id,
      -32000,
      `Claude session ${params.sourceProviderThreadId} was not found`,
    );
    return;
  }
  const forkedProviderThreadId = randomUUID();
  const threadIdRef = { current: threadId };
  const sessionOptions = buildTrackedSessionOptions(params, env, threadIdRef);
  sessionOptions.sessionId = forkedProviderThreadId;
  sessionOptions.pendingFork = {
    sourceSessionId: params.sourceProviderThreadId,
    ...(params.sourceProviderCheckpointId !== undefined
      ? { resumeSessionAt: params.sourceProviderCheckpointId }
      : {}),
  };
  sessionOptions.canUseTool = createCanUseTool(threadIdRef);
  if (params.dynamicTools && params.dynamicTools.length > 0) {
    const mcpServer = buildBridgeMcpServer(
      params.dynamicTools,
      createForwardToolCall(() => threadIdRef.current),
    );
    sessionOptions.mcpServers = { [BRIDGE_MCP_SERVER_NAME]: mcpServer };
    sessionOptions.allowedTools = getAllowedToolNames(params.dynamicTools);
  }
  addPluginMcpServers(sessionOptions, params.mcpServers);
  enableClaudePlanChecklistTools(sessionOptions);
  finishSessionIsolation(
    isolation,
    sessionOptions,
    params.dynamicTools?.length ?? 0,
  );
  sendMcpLaunchWarnings(threadId, isolation);
  const attachment = createThreadAttachment({
    isolation,
    liveSettings: toInitialLiveSessionSettings(params),
    idleQueryReleaseEnabled: params.idleQueryReleaseEnabled,
    permissionEscalation: params.permissionEscalation,
    permissionMode: params.permissionMode,
    approvedPlanPermissionMode: params.approvedPlanPermissionMode,
    providerThreadId: forkedProviderThreadId,
    sessionConstructionConfig: toSessionConstructionConfig(params),
    sessionOptions,
    sessionPermissionGrants: [],
    threadIdRef,
  });
  threadAttachments.set(threadId, attachment);
  startAttachedResidentThreadSession(attachment, forkedProviderThreadId);

  sendThreadIdentity(threadId, forkedProviderThreadId);
  sendSessionReset(threadId);
  sendResult(id, {
    providerThreadId: forkedProviderThreadId,
    sessionRestorable: true,
  });
}

function toClaudeSessionParams(
  params: z.infer<typeof canonicalThreadStartParamsSchema>,
): Record<string, unknown> {
  return buildClaudeSessionParams({
    threadId: params.threadId,
    cwd: params.cwd,
    options: params.options,
    instructionMode: params.instructionMode,
    dynamicTools: params.dynamicTools,
    mcpServers: params.mcpServers,
    disallowedTools: params.disallowedTools,
    skillRoots: configuredSkillRoots ?? undefined,
    sessionKind: params.sessionKind,
  });
}

async function runTurnStart(
  id: string | number,
  params: TurnStartParams,
  acceptance: CanonicalTurnAcceptance,
): Promise<void> {
  const promptText = buildPromptText(params.input);
  if (promptText === undefined) {
    sendError(id, BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS, "Missing input text");
    return;
  }

  const attachment = threadAttachments.get(params.threadId);
  if (attachment) {
    applyTurnEnvironment(attachment, params.config);
    applyIdleQueryReleaseSetting(attachment, params.idleQueryReleaseEnabled);
    applyChromeSetting(attachment, params.chromeEnabled);
  }

  try { if (attachment) await applyPermissionSettings(attachment, params); }
  catch (error) { sendError(id, -32000, error instanceof Error ? error.message : String(error)); return; }
  const threadSession = await getWritableThreadSession(params.threadId, "new-turn");
  if (!threadSession) {
    sendError(id, -32000, "No active session");
    return;
  }

  if (!threadSession.session.canPushInput()) {
    scheduleIdleQueryRelease(threadSession, params.threadId);
    sendError(id, -32000, "Claude SDK input stream is closed");
    return;
  }
  try {
    await applyLiveSessionSettings(
      threadSession,
      params.threadId,
      withTurnLiveSessionSettings(
        threadSession.attachment.liveSettings,
        params,
      ),
    );
    await enterPlanModeIfRequested(threadSession, params);
  } catch (error) {
    scheduleIdleQueryRelease(threadSession, params.threadId);
    const message = error instanceof Error ? error.message : String(error);
    sendError(id, -32000, message);
    return;
  }

  try {
    const promptId = await pushPromptInput(
      threadSession,
      promptText,
      params.permissionEscalation,
    );
    emitCanonicalTurnInputAccepted(threadSession, acceptance, params.threadId, promptId);
    threadSession.attachment.permissionEscalation = params.permissionEscalation;
    sendResult(id, { threadId: params.threadId });
  } catch (error) {
    scheduleIdleQueryRelease(threadSession, params.threadId);
    const message = error instanceof Error ? error.message : String(error);
    sendError(id, -32000, message);
  }
}

async function handleTurnStart(
  id: string | number,
  params: CanonicalTurnStartParams,
): Promise<void> {
  await runTurnStart(
    id,
    claudeTurnStartParamsSchema.parse(
      buildClaudeTurnParams({
        threadId: params.threadId,
        providerThreadId: params.providerThreadId,
        input: params.input,
        options: params.options,
      }),
    ),
    {
      clientRequestId: params.clientRequestId,
      providerThreadId: params.providerThreadId,
    },
  );
}

async function runTurnSteer(
  id: string | number,
  params: TurnSteerParams,
  acceptance: CanonicalTurnAcceptance,
): Promise<void> {
  const promptText = buildPromptText(params.input);
  if (promptText === undefined) {
    sendError(id, BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS, "Missing input text");
    return;
  }

  const attachment = threadAttachments.get(params.threadId);
  if (attachment) {
    applyIdleQueryReleaseSetting(attachment, params.idleQueryReleaseEnabled);
    applyChromeSetting(attachment, params.chromeEnabled);
  }

  let permissionRestartRequired = false;
  try { permissionRestartRequired = attachment ? await applyPermissionSettings(attachment, params) : false; }
  catch (error) { sendError(id, -32000, error instanceof Error ? error.message : String(error)); return; }
  const threadSession = await getWritableThreadSession(params.threadId, permissionRestartRequired ? "new-turn" : "steer");
  if (!threadSession) {
    sendError(id, -32000, "No active session");
    return;
  }

  if (!threadSession.session.canPushInput()) {
    scheduleIdleQueryRelease(threadSession, params.threadId);
    sendError(id, -32000, "Claude SDK input stream is closed");
    return;
  }
  try {
    await applyLiveSessionSettings(
      threadSession,
      params.threadId,
      withTurnLiveSessionSettings(
        threadSession.attachment.liveSettings,
        params,
      ),
    );
    await enterPlanModeIfRequested(threadSession, params);
  } catch (error) {
    scheduleIdleQueryRelease(threadSession, params.threadId);
    const message = error instanceof Error ? error.message : String(error);
    sendError(id, -32000, message);
    return;
  }

  try {
    const promptId = await pushPromptInput(
      threadSession,
      promptText,
      params.permissionEscalation,
    );
    emitCanonicalTurnInputAccepted(threadSession, acceptance, params.threadId, promptId);
    threadSession.attachment.permissionEscalation = params.permissionEscalation;
    sendResult(id, { threadId: params.threadId });
  } catch (error) {
    scheduleIdleQueryRelease(threadSession, params.threadId);
    const message = error instanceof Error ? error.message : String(error);
    sendError(id, -32000, message);
  }
}

async function handleTurnSteer(
  id: string | number,
  params: CanonicalTurnSteerParams,
): Promise<void> {
  await runTurnSteer(
    id,
    claudeTurnSteerParamsSchema.parse(
      buildClaudeTurnParams({
        threadId: params.threadId,
        providerThreadId: params.providerThreadId,
        expectedTurnId: params.expectedTurnId,
        input: params.input,
        options: params.options,
      }),
    ),
    {
      clientRequestId: params.clientRequestId,
      providerThreadId: params.providerThreadId,
    },
  );
}

function discardAutomatedConfigDir(isolation: SessionIsolation | undefined): void {
  if (isolation?.configDir == null) return;
  try {
    removeAutomatedConfigDir(isolation.dataDir, isolation.configDir);
  } catch {
    // best effort: a leftover leaf is swept later
  }
}

async function closeThreadForStop(
  threadId: string,
): Promise<ClaudeCodeThreadStopResult> {
  await closeThreadSession({
    graceful: true,
    message: "Thread stopped while awaiting permission approval",
    threadId,
  });
  return { ok: true };
}

async function handleBackgroundTaskStop(
  id: string | number,
  params: ThreadBackgroundTaskStopParams,
): Promise<void> {
  const threadSession = threadAttachments.get(params.threadId)?.residentSession;
  const taskId = threadSession != null && !threadSession.closing
    ? threadSession.translator.runningTaskIdForItem(params.threadId, params.providerItemId)
    : undefined;
  if (threadSession == null || taskId === undefined) {
    sendResult(id, { stopped: false });
    return;
  }
  try {
    // The SDK answers with task_notification{status:"stopped"}, which the
    // translator turns into the item's completion delta.
    sendResult(id, { stopped: await threadSession.session.stopTask(taskId) });
  } catch (error) {
    sendError(id, -32000, error instanceof Error ? error.message : String(error));
  }
}

async function handleThreadNameSet(
  id: string | number,
  params: ThreadNameSetParams,
): Promise<void> {
  // Claude sessions address each other by name (SendMessage), so the session
  // gets the plain thread title without the runtime's provider-facing tag.
  const title = params.title.replace(PROVIDER_THREAD_NAME_TAG, "").trim();
  if (!title) {
    sendError(id, BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS, "thread/name/set requires a title");
    return;
  }
  const attachment = threadAttachments.get(params.threadId);
  const threadSession = attachment?.residentSession;
  // Without an attached session the offline rename builds its own env; filter it and tell the thread what was left out.
  const offlineEnv = attachment?.sessionOptions.env ?? filteredBridgeEnv();
  if (!attachment?.sessionOptions.env) sendThreadDeltas(params.threadId, withheldNoticeDeltas(params.threadId, bridgeWithheldNames()));
  try {
    const renamedLive = threadSession != null && !threadSession.closing
      && await threadSession.session.rename(title);
    if (!renamedLive) {
      // No running query: the next resume picks the name up from the transcript.
      await renameClaudeSession({
        sessionId: params.providerThreadId,
        title,
        ...(attachment
          ? { cwd: attachment.sessionOptions.cwd }
          : {}),
        env: offlineEnv,
      });
    }
    sendResult(id, { ok: true });
  } catch (error) {
    sendError(id, -32000, error instanceof Error ? error.message : String(error));
  }
}

async function handleThreadStop(
  id: string | number,
  params: ThreadStopParams,
): Promise<void> {
  const threadSession = threadAttachments.get(params.threadId)?.residentSession;
  if (
    params.intent === "interrupt" &&
    threadSession != null &&
    !threadSession.closing
  ) {
    sendThreadDeltas(
      params.threadId,
      threadSession.translator.buildSessionSettlementDeltas(params.threadId),
    );
  }
  sendResult(id, await closeThreadForStop(params.threadId));
}

function localAttachmentMarker(args: {
  kind: "image" | "file";
  path: string;
  name?: string | undefined;
  mimeType?: string | undefined;
  sizeBytes?: number | undefined;
}): string {
  const namePart = args.name && args.name.length > 0 ? ` "${args.name}"` : "";
  const details: string[] = [];
  if (args.mimeType) details.push(args.mimeType);
  if (args.sizeBytes !== undefined) details.push(`${args.sizeBytes} bytes`);
  const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
  return `[Attached ${args.kind}${namePart}${suffix}. It is on disk at ${args.path} — use the Read tool to view it.]`;
}

function buildPromptText(input: unknown): string | undefined {
  if (typeof input === "string") {
    return input.length > 0 ? input : undefined;
  }
  if (!Array.isArray(input)) return undefined;

  const chunks: string[] = [];
  for (const item of input) {
    const parsed = promptInputItemSchema.safeParse(item);
    if (!parsed.success) continue;
    const entry = parsed.data;
    switch (entry.type) {
      case "text":
        if (entry.text.length > 0) chunks.push(entry.text);
        break;
      case "image":
        chunks.push(`[Attached image: ${entry.url}]`);
        break;
      case "localImage":
        chunks.push(localAttachmentMarker({ kind: "image", path: entry.path }));
        break;
      case "localFile":
        chunks.push(
          localAttachmentMarker({
            kind: "file",
            path: entry.path,
            name: entry.name,
            mimeType: entry.mimeType,
            sizeBytes: entry.sizeBytes,
          }),
        );
        break;
    }
  }

  return chunks.length > 0 ? chunks.join("\n") : undefined;
}

function handleParsedMessage(parsed: unknown): void {
  const response = decodeBridgeJsonRpcResponse(parsed);
  if (response && nativeToolDecisionTracker.handle(response)) {
    return;
  }
  if (response && handleToolCallResponse(response)) {
    return;
  }

  if (response && findSessionByPendingInteractiveRequest(response.id)) {
    const threadSession = findSessionByPendingInteractiveRequest(response.id)!;
    const pending = threadSession.pendingInteractiveRequests.get(response.id)!;
    threadSession.pendingInteractiveRequests.delete(response.id);
    if ("error" in response) {
      pending.resolve({
        behavior: "deny",
        message: response.error.message ?? "Interactive request failed",
        toolUseID: pending.itemId,
      });
      return;
    }

    const interactiveResponse = decodePendingInteractiveResponse(
      pending,
      response.result,
    );
    if (interactiveResponse === null) {
      pending.resolve({
        behavior: "deny",
        message: "Invalid interactive response payload",
        toolUseID: pending.itemId,
      });
      return;
    }
    if (
      pending.kind === "permission_request" &&
      pending.toolName !== CLAUDE_BASH_TOOL_NAME &&
      shouldCacheClaudeSessionPermission(interactiveResponse)
    ) {
      threadSession.attachment.sessionPermissionGrants.push({
        permissions: pending.permissions,
        toolName: pending.toolName,
      });
    }

    if (
      pending.kind === "permission_request" &&
      pending.toolName === CLAUDE_EXIT_PLAN_MODE_TOOL_NAME &&
      interactiveResponse.behavior === "allow"
    ) {
      void restoreApprovedPlanPermissionMode(threadSession).then(() => {
        pending.resolve(buildInteractivePermissionResult(pending, interactiveResponse));
      }).catch((error: unknown) => {
        const message = `Failed to leave Plan mode: ${error instanceof Error ? error.message : String(error)}`;
        logBridgeError(message);
        pending.resolve({ behavior: "deny", message, toolUseID: pending.itemId });
      });
      return;
    }

    pending.resolve(
      buildInteractivePermissionResult(pending, interactiveResponse),
    );
    return;
  }

  const decoded = decodeClaudeCodeJsonRpcRequest(parsed);
  switch (decoded.kind) {
    case "not_a_request":
      return;
    case "unknown_method":
      logBridgeError(`Unknown method: ${decoded.method}`);
      sendError(
        decoded.id,
        BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
        `Unknown method: ${decoded.method}`,
      );
      return;
    case "invalid_params": {
      const message = `Invalid params for ${decoded.method}: ${decoded.issues}`;
      logBridgeError(message);
      sendError(decoded.id, BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS, message);
      return;
    }
    case "request": {
      runBridgeRequest({
        request: decoded.request,
        handleRequest,
        sendError,
      });
      return;
    }
  }
}

export const handleLine = createBridgeLineHandler({ handleParsedMessage });

let shuttingDown = false;

function shutdownGracefully(message: string): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  void closeThreadSessionsGracefully(message).finally(() => {
    process.exit(0);
  });
}

export const experimental_providerBridge = experimental_defineProviderBridge({
  handleLine,
  start: (context) => {
    bridgeTempDir = context.tempDir;
  },
  onSigterm: () => {
    shutdownGracefully(
      "Bridge shutting down while awaiting permission approval",
    );
  },
  onSigint: () => {
    shutdownGracefully("Bridge interrupted while awaiting permission approval");
  },
  onClose: () => {
    shutdownGracefully("Bridge closed while awaiting permission approval");
  },
});
