#!/usr/bin/env node

/**
 * Generic ACP bridge.
 *
 * Speaks zcc's runtime JSON-RPC on stdio and acts as the ACP *client* for the
 * configured agent (Cursor): one agent subprocess and
 * one ACP session per zcc thread. The bridge owns the cooperative permission
 * policy — it answers `session/request_permission` per zcc's permission mode
 * (forwarding to the runtime when escalation is "ask") and enforces the
 * workspace write policy on client `fs/write_text_file` requests.
 */

import {
  isStandaloneBuiltinCompactCommand,
  pendingInteractionResolutionSchema,
  reasoningEffortsForLevels,
  type AvailableModel,
  type DynamicTool,
  type PromptInput,
  type ReasoningLevel,
  hostDaemonAcpLaunchSpecSchema,
  bridgeRequestEnvelopeSchema,
  buildEditDiff,
  createBridgeIo,
  createBridgeLineHandler,
  createNativeToolDecisionTracker,
  decodeBridgeJsonRpcResponse,
  decodeToolCallResponsePayload,
  mimeTypeFromExtension,
  runBridgeRequest,
  withoutBridgeRuntimeEnv,
  type BridgeJsonRpcResponse,
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  type BridgeExecutionOptions,
  type NativeToolDecision,
  type InitializeResult,
  type ThreadDelta,
  experimental_defineProviderBridge,
  experimental_waitForProcessTreeKills,
} from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import { isDeepStrictEqual } from "node:util";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, isAbsolute, basename, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  ACP_BRIDGE_NO_ACTIVE_TURN_ERROR_CODE,
  ACP_COMPACTION_COMPLETED_METHOD,
  ACP_COMPACTION_STARTED_METHOD,
  ACP_DEFAULT_MODEL_ID,
  ACP_FS_WRITE_METHOD,
  ACP_TURN_COMPLETED_METHOD,
  ACP_TURN_STARTED_METHOD,
  ACP_UPDATE_METHOD,
  ACP_WARNING_METHOD,
  type AcpThreadSettingsParams,
  type AcpThreadSettingsResult,
  acpBridgeCommandSchema,
  type AcpBridgeAgentCommand,
  type AcpBridgeCommand,
  type AcpBridgeNativeReasoning,
  type AcpBridgePermissionCli,
  type AcpBridgeReasoningCli,
  acpBridgeCommandMethodValues,
} from "../bridge-protocol.js";
import {
  createAcpDeltaTranslator,
  type AcpDeltaTranslator,
} from "../delta-translation.js";
import {
  concatenatedAcpPromptText,
  wrapSystemInstructions,
} from "../system-instruction-echo.js";
import { resolveAcpDialect } from "../dialect.js";
import { parseBearerToken } from "./bearer-token.js";
import {
  buildAcpPermissionInteractionPayload,
  extractAcpWritePaths,
  isAcpFileChangePermission,
  resolveAcpPermissionDecision,
  type AcpPermissionToolCall,
} from "../interactions.js";
import { isPlanAcpMode, isPlanArtifactWritePath } from "../plan-write-policy.js";
import {
  scheduleDiscoverySessionCleanup,
  stopDiscoverySessionCleanups,
} from "./discovery-session-cleanup.js";
import { loadLazyModels } from "./lazy-model-list.js";
import { acpProfileFromLaunchSpec, type AcpAgentProfile } from "../profiles.js";
import {
  cursorAgentCommand,
  approveCursorSessionMcpServer,
  revokeCursorSessionMcpServer,
  type CursorMcpApproval,
} from "./cursor-mcp-approval.js";
import {
  getCursorProviderHealth,
  getCursorProviderInstallationRun,
  getCursorProviderInstallationStatus,
  getCursorProviderUsage,
  isCursorLaunchCommand,
} from "./cursor-maintenance.js";
import { getGenericAcpProviderHealth } from "./acp-health.js";
import {
  agentAdvertisesSessionFork,
  narrowAcpForkCapability,
} from "./fork-capability.js";
import {
  buildAcpModelListParams,
  buildAcpModelSelectionParam,
  buildAcpSessionParams,
  type AcpModelListParams,
  type AcpSessionParams,
  type AcpSkillRoot,
} from "../session-params.js";
import {
  ACP_PROTOCOL_VERSION,
  type AcpConfigOption,
  acpConfigStateResultSchema,
  acpInitializeResultSchema,
  acpPromptResultSchema,
  acpReadTextFileParamsSchema,
  acpRequestPermissionParamsSchema,
  acpSessionForkResultSchema,
  acpSessionNewResultSchema,
  acpSessionNotificationParamsSchema,
  acpUsageUpdateSchema,
  type AcpConfigStateResult,
  type AcpSessionModels,
  type AcpUsageUpdate,
  acpStopReasonSchema,
  acpWriteTextFileParamsSchema,
  type AcpContentBlock,
  type AcpPermissionOption,
} from "../wire.js";
import {
  createAcpAgentConnection,
  type AcpAgentConnection,
  type AcpAgentRequestResponder,
} from "./agent-connection.js";
import {
  buildAgentModelCatalog,
  buildAcpNativeReasoningSupport,
  buildModelCatalogFromConfigOptions,
  buildModelCatalogFromSessionModels,
  acpNativeReasoningLevelToValue,
  findAcpModelConfigOption,
  findAcpThoughtLevelConfigOption,
  parseAgentModelLines,
  splitPrimaryModels,
  type AcpNativeReasoningSupport,
  type AgentModelCatalog,
  findAcpModeConfigOption,
} from "./model-catalog.js";
import {
  ACP_BRIDGE_MCP_SERVER_NAME,
  buildAcpMcpServerConfig,
  buildAcpHttpMcpServerConfig,
  buildPluginAcpMcpServers,
  runAcpDynamicToolMcpServer,
  type AcpMcpServerConfig,
  type AcpStdioMcpServerConfig,
} from "./tool-proxy-mcp.js";

// ---------------------------------------------------------------------------
// Session state
// ---------------------------------------------------------------------------

interface AcpSessionPolicy {
  permissionMode: "accept-edits" | "full";
  permissionEscalation: "ask" | "deny" | null;
  workspaceWriteRoots: string[];
}

interface PendingAcpPermission {
  responder: AcpAgentRequestResponder;
  options: AcpPermissionOption[];
  /**
   * JSON-RPC id of the runtime `interaction/request` raised for this approval,
   * as the host stores it (`provider_request_id`). Unset while the native
   * policy decides, before any interaction exists.
   */
  interactionRequestId?: string;
}

interface AcpThreadSession {
  construction: AcpSessionParams;
  dialect: ReturnType<typeof resolveAcpDialect>;
  bbThreadId: string;
  providerThreadId: string;
  /** Every session-scoped notification is translated through this. */
  translator: AcpDeltaTranslator;
  connection: AcpAgentConnection;
  agentLabel: string;
  supportsImageInput: boolean;
  supportsLoadSession: boolean;
  /** True once session/load restored the requested session natively. */
  nativeLoaded?: boolean;
  supportsAdditionalDirectories: boolean;
  policy: AcpSessionPolicy;
  cwd: string;
  pendingInstructions: string | undefined;
  /**
   * Which agent prompt is in flight for this zcc turn: an ordinary `"turn"`,
   * the provider-local `"compaction"` maintenance prompt, or none.
   */
  activePromptKind: "turn" | "compaction" | null;
  /** Steers waiting for the cancelled prompt to settle; accepted once re-prompted. */
  queuedInputs: Array<{
    input: PromptInput[];
    options: BridgeExecutionOptions;
    clientRequestId: Extract<ThreadDelta, { kind: "input.accepted" }>["clientRequestId"];
  }>;
  /** True while a session/prompt request is outstanding. */
  promptRequestPending: boolean;
  /** True after a steer sent session/cancel for the current prompt. */
  cancelRequested: boolean;
  /** Resolved when the outstanding session/prompt request settles. */
  promptSettledWaiters: Array<() => void>;
  loading: boolean;
  loadingSessionId: string | undefined;
  pendingLoadUsageUpdate: AcpUsageUpdate | undefined;
  stopping: boolean;
  /** Resolves when the in-flight turn or maintenance prompt fully settles. */
  turnSettled: Promise<void> | undefined;
  pendingPermissions: Set<PendingAcpPermission>;
  configOptions: readonly AcpConfigOption[] | undefined;
  /** The agent's legacy `models` state, kept current as models are switched. */
  models: AcpSessionModels | undefined;
  /**
   * The ACP-native model, effort, and service tier last handed to the agent,
   * so a follow-up turn re-applies only what its options changed. Undefined
   * when the session carries no ACP-native selection (no model preference, or
   * a model chosen by launch flag).
   */
  appliedSelection: AcpNativeModelSelection | undefined;
  acpMode: string | undefined;
  cursorMcpApproval: CursorMcpApproval | undefined;
}

type AcpNativeModelSelection = Extract<
  NonNullable<AcpSessionParams["modelSelection"]>,
  { modelId: string }
>;

/** Which parts of a native selection a follow-up turn changed. */
interface AcpNativeSelectionChange {
  model: boolean;
  reasoning: boolean;
  serviceTier: boolean;
}

const sessionsByBbThreadId = new Map<string, AcpThreadSession>();
const bbThreadIdByProviderThreadId = new Map<string, string>();
const pendingRuntimeRequests = new Map<
  number,
  (response: BridgeJsonRpcResponse) => void
>();
let runtimeRequestIdCounter = 0;
let dynamicToolBridgePromise: Promise<AcpDynamicToolBridge> | null = null;
const dynamicToolsByThreadId = new Map<string, readonly DynamicTool[]>();

// Runtime waits on thread/stop until the agent settles the cancelled prompt or
// this timeout forces disposal. Stop remains a best-effort success boundary.
const THREAD_STOP_CANCEL_TIMEOUT_MS = 4_000;

// ---------------------------------------------------------------------------
// stdout helpers (bridge → runtime)
// ---------------------------------------------------------------------------

interface BridgeNotification {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
}

interface BridgeRuntimeRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params: Record<string, unknown>;
}

const { send, sendResult, sendError } = createBridgeIo<
  BridgeNotification | BridgeRuntimeRequest
>();

function sendNotification(
  method: string,
  params: Record<string, unknown>,
): void {
  send({ jsonrpc: "2.0", method, params });
}

function sendRuntimeRequest(
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  return startRuntimeRequest(method, params).response;
}

/**
 * Like {@link sendRuntimeRequest} but also exposes the JSON-RPC id. The host
 * persists that id as the interaction's provider request id, so a bridge that
 * cancels an approval reports it by this id.
 */
function startRuntimeRequest(
  method: string,
  params: Record<string, unknown>,
): { requestId: number; response: Promise<unknown> } {
  runtimeRequestIdCounter += 1;
  const requestId = runtimeRequestIdCounter;
  const responsePromise = new Promise<unknown>(
    (resolveResponse, rejectResponse) => {
      pendingRuntimeRequests.set(requestId, (response) => {
        if ("error" in response) {
          rejectResponse(
            new Error(response.error.message ?? "Runtime request failed"),
          );
          return;
        }
        resolveResponse(response.result);
      });
    },
  );
  send({
    jsonrpc: "2.0",
    id: requestId,
    method,
    params,
  });
  return { requestId, response: responsePromise };
}

// ---------------------------------------------------------------------------
// Thread-event emission
// ---------------------------------------------------------------------------

/**
 * Per-process entropy for canonical turn/item id prefixes (#1224): combined
 * with a per-session serial below, ids never collide across process restarts
 * or session resumes.
 */
const canonicalIdEntropyPrefix = `bt${randomUUID().slice(0, 8)}-`;
let canonicalSessionSerial = 0;
/**
 * Skill roots latched by the canonical `skills/configure` request. ACP agents
 * have no skill-directory concept, so the roots are listed in the session
 * instructions — which are fixed at session construction, hence the latch.
 * `null` means the runtime never configured skills for this process.
 */
let configuredSkillRoots: AcpSkillRoot[] | null = null;
const ACP_CANONICAL_PROVIDER_ID = "acp";
const OPENCODE_PROVIDER_ID = "acp-opencode";

function createSessionTranslator(
  cwd: string,
  command: string,
): AcpDeltaTranslator {
  return createAcpDeltaTranslator({
    cwd,
    dialect: resolveAcpDialect({ command }),
  });
}

function sendThreadDeltas(
  threadId: string,
  deltas: readonly ThreadDelta[],
): void {
  if (deltas.length === 0) {
    return;
  }
  sendNotification(THREAD_DELTA_NOTIFICATION_METHOD, {
    threadId,
    deltas,
  });
}

/**
 * The one session-scoped emitter: it runs the ACP-flavored notification
 * through the session translator and emits the parsed semantic deltas as one
 * batched `thread/delta` notification. The `acp/*` envelope never reaches
 * the wire — it is only the translator's input vocabulary.
 */
function emitForSession(
  session: AcpThreadSession,
  method: string,
  params: Record<string, unknown>,
): void {
  sendThreadDeltas(
    session.bbThreadId,
    session.translator.translateAcpEvent(
      { jsonrpc: "2.0", method, params },
      { threadId: session.bbThreadId },
    ),
  );
}

function emitSessionError(session: AcpThreadSession, message: string): void {
  emitForSession(session, "error", {
    threadId: session.bbThreadId,
    message,
  });
  sendNotification(BRIDGE_NOTIFICATION_METHODS.error, {
    threadId: session.bbThreadId,
    ...(session.providerThreadId !== ""
      ? { providerThreadId: session.providerThreadId }
      : {}),
    message,
  });
}

function resolveBridgeProcessArgsForMcpServer(): string[] {
  return [...process.execArgv, fileURLToPath(import.meta.url), "--mcp-stdio"];
}

function resolveBridgeProcessEnvForMcpServer(): AcpStdioMcpServerConfig["env"] {
  const electronRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
  if (electronRunAsNode === undefined) {
    return [];
  }

  // The ACP agent must not inherit Electron's Node mode, but this MCP process
  // re-executes the packaged bridge and therefore needs it restored.
  return [{ name: "ELECTRON_RUN_AS_NODE", value: electronRunAsNode }];
}

async function forwardDynamicToolCall(args: {
  arguments: Record<string, unknown>;
  callId: string;
  threadId: string;
  tool: string;
}): Promise<
  | { ok: true; content: string; isError?: boolean }
  | { ok: false; error: string }
> {
  const session = sessionsByBbThreadId.get(args.threadId);
  if (!session || !session.providerThreadId || session.stopping) {
    return { ok: false, error: "No active ACP session for dynamic tool call." };
  }

  try {
    session.translator.noteInjectedToolCall(session.bbThreadId, args.tool);
    const result = await sendRuntimeRequest("item/tool/call", {
      providerThreadId: session.providerThreadId,
      threadId: session.bbThreadId,
      turnId: null,
      callId: args.callId,
      tool: args.tool,
      arguments: args.arguments,
    });
    return { ok: true, ...decodeToolCallResponsePayload(result) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function handleDynamicToolBridgeSocket(
  bridge: AcpDynamicToolBridge,
  socket: Socket,
): void {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    const newlineIndex = buffer.indexOf("\n");
    if (newlineIndex === -1) {
      return;
    }
    const line = buffer.slice(0, newlineIndex);
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      socket.end(`${JSON.stringify({ ok: false, error: "Invalid JSON" })}\n`);
      return;
    }
    const request = dynamicToolBridgeRequestSchema.safeParse(parsed);
    if (!request.success || request.data.token !== bridge.token) {
      socket.end(
        `${JSON.stringify({ ok: false, error: "Invalid dynamic tool request" })}\n`,
      );
      return;
    }
    void forwardDynamicToolCall(request.data).then((response) => {
      socket.end(`${JSON.stringify(response)}\n`);
    });
  });
}

const MAX_PAYLOAD_SIZE_BYTES = 1_000_000;

// The HTTP MCP transport must be as authenticated as the socket path: a thread
// id in the URL is a routing key, not a secret, so a request that reaches the
// loopback port with only a thread id could otherwise drive dynamic tools. We
// require the same per-bridge token the socket path already checks, compared in
// constant time so a bad token can't be discovered by timing.
function isAuthorizedMcpHttpRequest(request: IncomingMessage, token: string): boolean {
  const header = request.headers.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  const provided = parseBearerToken(value);
  if (!provided) return false;
  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(token);
  return providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf);
}

function writeMcpHttpJson(response: ServerResponse, status: number, body?: unknown): void {
  response.statusCode = status;
  if (body === undefined) {
    response.end();
    return;
  }
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
}

async function readMcpHttpBody(request: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of request) {
    body += chunk.toString();
    if (body.length > MAX_PAYLOAD_SIZE_BYTES) throw new Error("MCP request body too large");
  }
  return JSON.parse(body);
}

function dynamicToolMcpThreadId(request: IncomingMessage): string | undefined {
  if (!request.url) return;
  const match = /^\/mcp\/([^/?]+)$/.exec(new URL(request.url, "http://127.0.0.1").pathname);
  if (!match?.[1]) return;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return;
  }
}

async function handleDynamicToolMcpHttp(
  request: IncomingMessage,
  response: ServerResponse,
  bridge: AcpDynamicToolBridge,
): Promise<void> {
  if (request.method !== "POST") {
    writeMcpHttpJson(response, 405);
    return;
  }
  if (!isAuthorizedMcpHttpRequest(request, bridge.token)) {
    writeMcpHttpJson(response, 401, { error: "Unauthorized" });
    return;
  }
  const threadId = dynamicToolMcpThreadId(request);
  const tools = threadId ? dynamicToolsByThreadId.get(threadId) : undefined;
  if (!threadId || !tools) {
    writeMcpHttpJson(response, 404);
    return;
  }

  let message: { id?: string | number; method?: string; params?: unknown };
  try {
    message = (await readMcpHttpBody(request)) as typeof message;
  } catch {
    writeMcpHttpJson(response, 400);
    return;
  }
  if (message.id === undefined) {
    writeMcpHttpJson(response, 202);
    return;
  }
  const result = (value: unknown) =>
    writeMcpHttpJson(response, 200, { jsonrpc: "2.0", id: message.id, result: value });
  if (message.method === "initialize") {
    result({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: ACP_BRIDGE_MCP_SERVER_NAME, version: "1.0.0" },
    });
    return;
  }
  if (message.method === "tools/list") {
    result({ tools });
    return;
  }
  if (message.method === "tools/call") {
    const params = message.params && typeof message.params === "object"
      ? (message.params as { name?: unknown; arguments?: unknown })
      : {};
    const name = typeof params.name === "string" ? params.name : "";
    if (!tools.some((tool) => tool.name === name)) {
      result({ content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true });
      return;
    }
    const toolArguments = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
      ? (params.arguments as Record<string, unknown>)
      : {};
    const forwarded = await forwardDynamicToolCall({
      arguments: toolArguments,
      callId: `acp-mcp-${name}-${randomUUID()}`,
      threadId,
      tool: name,
    });
    result(forwarded.ok
      ? { content: [{ type: "text", text: forwarded.content }], ...(forwarded.isError ? { isError: true } : {}) }
      : { content: [{ type: "text", text: forwarded.error }], isError: true });
    return;
  }
  writeMcpHttpJson(response, 200, {
    jsonrpc: "2.0",
    id: message.id,
    error: { code: -32601, message: `Unsupported MCP method: ${message.method ?? ""}` },
  });
}

async function ensureDynamicToolBridge(): Promise<AcpDynamicToolBridge> {
  if (dynamicToolBridgePromise) {
    return dynamicToolBridgePromise;
  }

  dynamicToolBridgePromise = new Promise((resolveBridge, rejectBridge) => {
    const host = "127.0.0.1";
    const server = createServer((socket) => {
      void dynamicToolBridgePromise?.then((bridge) => {
        handleDynamicToolBridgeSocket(bridge, socket);
      });
    });
    const httpServer = createHttpServer((request, response) => {
      void dynamicToolBridgePromise
        ?.then((bridge) => handleDynamicToolMcpHttp(request, response, bridge))
        .catch((error) => {
        if (!response.headersSent) {
          writeMcpHttpJson(response, 500, {
            error: error instanceof Error ? error.message : String(error),
          });
        } else {
          response.end();
        }
      });
    });
    const fail = (error: Error) => {
      server.close();
      httpServer.close();
      rejectBridge(error);
    };
    server.once("error", fail);
    httpServer.once("error", fail);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        fail(new Error("ACP dynamic tool bridge did not bind a TCP port"));
        return;
      }
      httpServer.listen(0, host, () => {
        const httpAddress = httpServer.address();
        if (!httpAddress || typeof httpAddress === "string") {
          fail(new Error("ACP dynamic tool MCP server did not bind an HTTP port"));
          return;
        }
        resolveBridge({
          host,
          httpPort: httpAddress.port,
          httpServer,
          port: address.port,
          server,
          token: randomBytes(32).toString("hex"),
        });
      });
    });
  });

  return dynamicToolBridgePromise;
}

async function buildSessionMcpServers(
  params: AcpSessionParams,
  supportsHttpMcp = false,
): Promise<AcpMcpServerConfig[]> {
  const dynamicTools = params.dynamicTools ?? [];
  // Cursor only runs MCP servers the user approved, and Zana pre-approves just
  // its own zcc bridge, so plugin servers are not offered to it.
  const pluginServers = cursorAgentCommand(params.agent.command)
    ? []
    : buildPluginAcpMcpServers(params.mcpServers, supportsHttpMcp);
  if (dynamicTools.length === 0) {
    return pluginServers;
  }
  const bridge = await ensureDynamicToolBridge();
  dynamicToolsByThreadId.set(params.threadId, dynamicTools);
  if (!supportsHttpMcp) {
    return [
      buildAcpMcpServerConfig({
        bridgeArgs: resolveBridgeProcessArgsForMcpServer(),
        command: process.execPath,
        dynamicTools,
        host: bridge.host,
        port: bridge.port,
        runtimeEnv: resolveBridgeProcessEnvForMcpServer(),
        threadId: params.threadId,
        token: bridge.token,
      }),
      ...pluginServers,
    ];
  }
  return [
    buildAcpHttpMcpServerConfig(
      `http://${bridge.host}:${bridge.httpPort}/mcp/${encodeURIComponent(params.threadId)}`,
      bridge.token,
    ),
    ...pluginServers,
  ];
}

// ---------------------------------------------------------------------------
// Model catalog — parsed from the agent CLI's list command, with the
// synthetic "Agent default" entry as the resilience fallback
// ---------------------------------------------------------------------------

const ACP_DEFAULT_MODEL: AvailableModel = {
  id: ACP_DEFAULT_MODEL_ID,
  model: ACP_DEFAULT_MODEL_ID,
  displayName: "Agent default",
  description: "Model selection is managed by the connected ACP agent.",
  supportedReasoningEfforts: [
    {
      reasoningEffort: "medium",
      description: "Reasoning effort is managed by the connected ACP agent.",
    },
  ],
  defaultReasoningEffort: "medium",
  isDefault: true,
};

const MODEL_LIST_TIMEOUT_MS = 30_000;
// Keep this well under the product-server list_models RPC budget. Cursor's
// session/new already takes a few seconds; a 15s probe made the picker miss
// the 20s RPC deadline and cache an empty catalog.
const ACP_NATIVE_REASONING_DISCOVERY_TIMEOUT_MS = 4_000;
const AUTH_REQUIRED_MODEL_LIST_ERROR_MESSAGE =
  "ACP agent is not authenticated.";

function reasoningSupportFromCli(
  reasoningCli: AcpBridgeReasoningCli | undefined,
):
  | Pick<AvailableModel, "supportedReasoningEfforts" | "defaultReasoningEffort">
  | undefined {
  if (reasoningCli === undefined) {
    return undefined;
  }
  const supportedLevels = reasoningCli.supportedLevels;
  const defaultReasoningEffort =
    reasoningCli.defaultLevel !== undefined &&
    supportedLevels.includes(reasoningCli.defaultLevel)
      ? reasoningCli.defaultLevel
      : supportedLevels.includes("medium")
        ? "medium"
        : supportedLevels[0];
  return {
    supportedReasoningEfforts: reasoningEffortsForLevels(supportedLevels),
    defaultReasoningEffort,
  };
}

function reasoningSupportFromNativeHint(
  nativeReasoning: AcpBridgeNativeReasoning | undefined,
):
  | Pick<AvailableModel, "supportedReasoningEfforts" | "defaultReasoningEffort">
  | undefined {
  if (nativeReasoning === undefined) {
    return undefined;
  }
  const supportedLevels = nativeReasoning.supportedLevels;
  const defaultReasoningEffort =
    nativeReasoning.defaultLevel !== undefined &&
    supportedLevels.includes(nativeReasoning.defaultLevel)
      ? nativeReasoning.defaultLevel
      : supportedLevels.includes("medium")
        ? "medium"
        : supportedLevels[0];
  return {
    supportedReasoningEfforts: reasoningEffortsForLevels(supportedLevels),
    defaultReasoningEffort,
  };
}

function applyReasoningCliToModel(
  model: AvailableModel,
  reasoningCli: AcpBridgeReasoningCli | undefined,
): AvailableModel {
  const reasoningSupport = reasoningSupportFromCli(reasoningCli);
  return reasoningSupport === undefined
    ? model
    : {
        ...model,
        ...reasoningSupport,
      };
}

function modelHasOnlyAgentManagedReasoning(model: AvailableModel): boolean {
  return (
    model.supportedReasoningEfforts.length === 1 &&
    model.supportedReasoningEfforts[0]?.reasoningEffort === "medium" &&
    model.defaultReasoningEffort === "medium"
  );
}

function applyNativeReasoningHintToModel(
  model: AvailableModel,
  nativeReasoning: AcpBridgeNativeReasoning | undefined,
): AvailableModel {
  const reasoningSupport = reasoningSupportFromNativeHint(nativeReasoning);
  return reasoningSupport === undefined ||
    !modelHasOnlyAgentManagedReasoning(model)
    ? model
    : {
        ...model,
        ...reasoningSupport,
      };
}

function applyConfiguredReasoningToModel(
  model: AvailableModel,
  args: {
    reasoningCli: AcpBridgeReasoningCli | undefined;
    nativeReasoning: AcpBridgeNativeReasoning | undefined;
  },
): AvailableModel {
  return args.reasoningCli !== undefined
    ? applyReasoningCliToModel(model, args.reasoningCli)
    : applyNativeReasoningHintToModel(model, args.nativeReasoning);
}

function applyConfiguredReasoningToModels(
  models: readonly AvailableModel[],
  args: {
    reasoningCli: AcpBridgeReasoningCli | undefined;
    nativeReasoning: AcpBridgeNativeReasoning | undefined;
  },
): AvailableModel[] {
  return models.map((model) => applyConfiguredReasoningToModel(model, args));
}

function resolveReasoningCliValue(args: {
  reasoningCli: AcpBridgeReasoningCli;
  reasoningLevel: ReasoningLevel;
}): string | undefined {
  const override = args.reasoningCli.levelValues?.[args.reasoningLevel];
  if (override !== undefined) {
    return override;
  }
  return args.reasoningCli.supportedLevels.includes(args.reasoningLevel)
    ? args.reasoningLevel
    : undefined;
}

function nativeReasoningLevelToValue(args: {
  nativeReasoning: AcpBridgeNativeReasoning;
  reasoningLevel: ReasoningLevel;
}): string | undefined {
  const override = args.nativeReasoning.levelValues?.[args.reasoningLevel];
  if (override !== undefined) {
    return override;
  }
  return args.nativeReasoning.supportedLevels.includes(args.reasoningLevel)
    ? args.reasoningLevel
    : undefined;
}

function nativeReasoningToThoughtLevelOption(
  nativeReasoning: AcpBridgeNativeReasoning | undefined,
): AcpConfigOption | undefined {
  if (nativeReasoning === undefined) {
    return undefined;
  }
  const options = nativeReasoning.supportedLevels.flatMap((level) => {
    const value = nativeReasoningLevelToValue({
      nativeReasoning,
      reasoningLevel: level,
    });
    return value === undefined
      ? []
      : [
          {
            value,
            name: value,
          },
        ];
  });
  const currentValue =
    nativeReasoning.defaultLevel === undefined
      ? undefined
      : nativeReasoningLevelToValue({
          nativeReasoning,
          reasoningLevel: nativeReasoning.defaultLevel,
        });
  return {
    id: nativeReasoning.configId,
    category: "thought_level",
    type: "select",
    ...(currentValue !== undefined ? { currentValue } : {}),
    options,
  };
}

function permissionCliArgsForMode(
  permissionCli: AcpBridgePermissionCli | undefined,
  permissionMode: AcpSessionPolicy["permissionMode"],
): string[] {
  if (permissionCli === undefined) {
    return [];
  }
  switch (permissionMode) {
    case "full":
      return permissionCli.full ?? [];
    case "accept-edits":
      return permissionCli.workspaceWrite ?? [];
  }
}

function applyPermissionCliArgs(
  agentArgs: readonly string[],
  permissionCli: AcpBridgePermissionCli | undefined,
  permissionMode: AcpSessionPolicy["permissionMode"],
): string[] {
  const permissionArgs = permissionCliArgsForMode(
    permissionCli,
    permissionMode,
  );
  if (permissionArgs.length === 0) {
    return [...agentArgs];
  }
  const insertAfterArgs = Math.min(
    permissionCli?.insertAfterArgs ?? 0,
    agentArgs.length,
  );
  return [
    ...agentArgs.slice(0, insertAfterArgs),
    ...permissionArgs,
    ...agentArgs.slice(insertAfterArgs),
  ];
}

interface AcpDynamicToolBridge {
  host: string;
  port: number;
  httpPort: number;
  httpServer: HttpServer;
  server: Server;
  token: string;
}

const dynamicToolBridgeRequestSchema = z.object({
  arguments: z.record(z.string(), z.unknown()).default({}),
  callId: z.string().min(1),
  threadId: z.string().min(1),
  token: z.string().min(1),
  tool: z.string().min(1),
});

let cachedModelCatalog: { key: string; catalog: AgentModelCatalog } | null =
  null;
// ACP-native model discovery spawns a throwaway session, so its result is
// cached. Unlike the CLI list (which re-runs every call), discovery is too
// expensive to repeat per picker open — but a short TTL lets external changes
// to the agent (auth, added model providers) surface on the next open.
const SESSION_MODEL_DISCOVERY_TTL_MS = 60_000;
let cachedSessionDiscoveredModels: {
  key: string;
  models: AvailableModel[];
  acpMode?: { currentValue?: string; options: Array<{ value: string; name?: string }> };
  fetchedAt: number;
} | null = null;

function resolveAcpAuthMethodId(
  authMethods: readonly { id: string }[] | undefined,
  env: Record<string, string | undefined>,
): string | undefined {
  const methodIds = new Set((authMethods ?? []).map((method) => method.id));
  if (methodIds.size === 0) {
    return undefined;
  }
  if (env.XAI_API_KEY && methodIds.has("xai.api_key")) {
    return "xai.api_key";
  }
  // Codex ACP (`codex-acp`) advertises a generic `api-key` method and reads
  // CODEX_API_KEY / OPENAI_API_KEY from the process environment.
  if (
    (env.CODEX_API_KEY || env.OPENAI_API_KEY) &&
    methodIds.has("api-key")
  ) {
    return "api-key";
  }
  if (methodIds.has("cached_token")) {
    return "cached_token";
  }
  // Cursor still requires an ACP authenticate call after `cursor-agent login`;
  // this method loads that existing CLI login before session/new.
  if (methodIds.has("cursor_login")) {
    return "cursor_login";
  }
  return undefined;
}

async function authenticateAcpAgent(args: {
  connection: AcpAgentConnection;
  env: Record<string, string | undefined>;
  initializeResult: { authMethods?: readonly { id: string }[] };
}): Promise<void> {
  const methodId = resolveAcpAuthMethodId(
    args.initializeResult.authMethods,
    args.env,
  );
  if (methodId === undefined) {
    return;
  }
  try {
    await args.connection.request({
      method: "authenticate",
      params: { methodId, _meta: { headless: true } },
      resultSchema: z.unknown(),
    });
  } catch (error) {
    if (methodId === "cursor_login" && error instanceof Error && error.message.includes("Failed to open browser for login")) {
      throw new AcpModelListAuthRequiredError();
    }
    throw error;
  }
}

/**
 * Run the agent's model list command and build the variant catalog, cached
 * per list command for the bridge's lifetime (model/list refreshes it on the
 * next picker open; session starts reuse it for variant resolution). Returns
 * null when the command fails or lists nothing so callers can fall back —
 * the picker to the synthetic entry, session starts to the unresolved id.
 */
async function loadAgentModelCatalog(
  listCommand: AcpBridgeAgentCommand,
): Promise<AgentModelCatalog | null> {
  const stdout = await new Promise<string | null>((resolveExec, rejectExec) => {
    execFile(
      listCommand.command,
      listCommand.args,
      {
        ...(listCommand.cwd !== undefined ? { cwd: listCommand.cwd } : {}),
        env: {
          ...withoutBridgeRuntimeEnv(process.env),
          ...(listCommand.envVars ?? {}),
        },
        timeout: MODEL_LIST_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, out, stderr) => {
        if (!error) {
          resolveExec(out);
          return;
        }
        if (isMissingExecutableError(error)) {
          rejectExec(error);
          return;
        }
        if (isAuthRequiredModelListError(error, out, stderr)) {
          rejectExec(new AcpModelListAuthRequiredError());
          return;
        }
        resolveExec(null);
      },
    );
  });
  const key = JSON.stringify(listCommand);
  if (stdout === null) {
    process.stderr.write(
      `acp bridge: model list command "${listCommand.command}" failed\n`,
    );
    return cachedModelCatalog?.key === key ? cachedModelCatalog.catalog : null;
  }
  const catalog = buildAgentModelCatalog(parseAgentModelLines(stdout));
  if (!catalog) {
    process.stderr.write(
      `acp bridge: model list command "${listCommand.command}" printed no models\n`,
    );
    return cachedModelCatalog?.key === key ? cachedModelCatalog.catalog : null;
  }
  cachedModelCatalog = { key, catalog };
  return catalog;
}

function acpClientCapabilities(
  parameterizedModelPicker: boolean,
  fsAccess = false,
) {
  return {
    fs: { readTextFile: fsAccess, writeTextFile: fsAccess },
    terminal: false,
    ...(parameterizedModelPicker === true
      ? { _meta: { parameterizedModelPicker: true } }
      : {}),
  };
}

async function loadSessionDiscoveredModels(
  agent: AcpBridgeAgentCommand,
  reasoningProbePriorityModelIds: readonly string[],
  parameterizedModelPicker: boolean,
): Promise<{ models: AvailableModel[]; acpMode?: { currentValue?: string; options: Array<{ value: string; name?: string }> } } | null> {
  const key = JSON.stringify({
    agent,
    reasoningProbePriorityModelIds,
    parameterizedModelPicker,
  });
  if (
    cachedSessionDiscoveredModels?.key === key &&
    Date.now() - cachedSessionDiscoveredModels.fetchedAt <
      SESSION_MODEL_DISCOVERY_TTL_MS
  ) {
    return {
      models: cachedSessionDiscoveredModels.models,
      ...(cachedSessionDiscoveredModels.acpMode
        ? { acpMode: cachedSessionDiscoveredModels.acpMode }
        : {}),
    };
  }

  const childEnv = {
    ...withoutBridgeRuntimeEnv(process.env),
    ...(agent.envVars ?? {}),
    // Cursor ignores authenticate's _meta.headless but honors this setting.
    // Model refreshes must never open a browser when saved credentials expire.
    NO_OPEN_BROWSER: "1",
  };
  const connection = createAcpAgentConnection({
    command: agent.command,
    args: agent.args,
    cwd: agent.cwd ?? process.cwd(),
    env: childEnv,
    recordThreadId: null,
    onNotification: () => {},
    onRequest: (_method, _params, responder) => {
      responder.error(-32601, "ACP model discovery does not support requests");
    },
    onExit: () => {
      liveDiscoveryConnections.delete(connection);
    },
  });
  liveDiscoveryConnections.add(connection);

  let timeout: ReturnType<typeof setTimeout> | undefined;
  let discoverySessionId: string | undefined;
  const timeoutReached = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      connection.kill();
      reject(
        new Error(
          `ACP-native model discovery timed out after ${MODEL_LIST_TIMEOUT_MS}ms`,
        ),
      );
    }, MODEL_LIST_TIMEOUT_MS);
  });

  try {
    const newSession = await Promise.race([
      (async () => {
        const initializeResult = await connection.request({
          method: "initialize",
          params: {
            protocolVersion: ACP_PROTOCOL_VERSION,
            clientInfo: { name: "zcc", version: "1.0.0" },
            clientCapabilities: acpClientCapabilities(parameterizedModelPicker),
          },
          resultSchema: acpInitializeResultSchema,
        });
        await authenticateAcpAgent({
          connection,
          env: childEnv,
          initializeResult,
        });
        const created = await connection.request({
          method: "session/new",
          params: { cwd: agent.cwd ?? process.cwd(), mcpServers: [] },
          resultSchema: acpSessionNewResultSchema,
        });
        discoverySessionId = created.sessionId;
        return created;
      })(),
      timeoutReached,
    ]);
    if (timeout !== undefined) {
      clearTimeout(timeout);
      timeout = undefined;
    }

    const modelOption = findAcpModelConfigOption(newSession.configOptions);
    const configOptionModels = buildModelCatalogFromConfigOptions(modelOption);
    const sessionModelCatalog = buildModelCatalogFromSessionModels(
      newSession.models,
    );
    if (configOptionModels.length === 0 && sessionModelCatalog.length === 0) {
      return null;
    }

    const useConfigOptions = configOptionModels.length > 0;
    const modelIds = useConfigOptions
      ? (modelOption?.options ?? []).map((option) => option.value)
      : (newSession.models?.availableModels ?? []).map(
          (model) => model.modelId,
        );
    const currentModelId = useConfigOptions
      ? modelOption?.currentValue
      : newSession.models?.currentModelId;
    const reasoningByModel = await discoverAcpNativeReasoningByModel({
      connection,
      sessionId: newSession.sessionId,
      modelIds,
      modelOption,
      initialConfigOptions: newSession.configOptions,
      currentModelId,
      reasoningProbePriorityModelIds,
    });
    const models =
      reasoningByModel === null
        ? useConfigOptions
          ? configOptionModels
          : sessionModelCatalog
        : useConfigOptions
          ? buildModelCatalogFromConfigOptions(modelOption, reasoningByModel)
          : buildModelCatalogFromSessionModels(
              newSession.models,
              reasoningByModel,
            );
    const modeOption = findAcpModeConfigOption(newSession.configOptions);
    const acpMode = modeOption?.options
      ? {
          ...(modeOption.currentValue !== undefined
            ? { currentValue: modeOption.currentValue }
            : {}),
          options: modeOption.options.map((option) => ({
            value: option.value,
            ...(option.name !== undefined ? { name: option.name } : {}),
          })),
        }
      : undefined;
    cachedSessionDiscoveredModels = {
      key,
      models,
      ...(acpMode ? { acpMode } : {}),
      fetchedAt: Date.now(),
    };
    return {
      models,
      ...(acpMode ? { acpMode } : {}),
    };
  } catch (error) {
    if (error instanceof AcpModelListAuthRequiredError) throw error;
    process.stderr.write(
      `acp bridge: ACP-native model discovery for "${agent.command}" failed: ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
    return null;
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    if (discoverySessionId !== undefined) {
      // Detached: the catalog must not wait on session cleanup.
      void closeAndCleanUpDiscoverySession({
        connection,
        sessionId: discoverySessionId,
        agent,
        cwd: agent.cwd ?? process.cwd(),
        env: childEnv,
      });
    } else {
      void connection.kill();
    }
  }
}

const DISCOVERY_SESSION_CLOSE_TIMEOUT_MS = 2_000;

/** Discovery agents that are still running; shutdown kills any left over. */
const liveDiscoveryConnections = new Set<AcpAgentConnection>();

/** Test seam: register a connection as a running discovery agent. */
export function trackDiscoveryConnectionForTest(connection: AcpAgentConnection): void {
  liveDiscoveryConnections.add(connection);
}

/**
 * Release the throwaway discovery session: ask the agent to `session/close`
 * (best effort, bounded), stop the agent, then run the profile's delete
 * command, if any, because close does not remove the session everywhere.
 * Never throws.
 */
async function closeAndCleanUpDiscoverySession(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  agent: AcpBridgeAgentCommand;
  cwd: string;
  env: Record<string, string | undefined>;
}): Promise<void> {
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!args.connection.exited) {
      await Promise.race([
        args.connection
          .request({
            method: "session/close",
            params: { sessionId: args.sessionId },
            resultSchema: z.unknown(),
          })
          .catch(() => undefined),
        new Promise<void>((resolveClose) => {
          closeTimer = setTimeout(resolveClose, DISCOVERY_SESSION_CLOSE_TIMEOUT_MS);
        }),
      ]);
    }
  } catch {
    // Best effort.
  } finally {
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    try {
      await args.connection.kill();
    } catch {
      // Already gone.
    }
  }
  if (args.agent.sessionCleanup !== undefined) {
    scheduleDiscoverySessionCleanup({
      cleanup: args.agent.sessionCleanup,
      sessionId: args.sessionId,
      cwd: args.cwd,
      env: args.env,
    });
  }
}

/**
 * Pin the ACP session to a model. Prefer the advertised "model" config option
 * (`session/set_config_option`); fall back to `session/set_model` for agents
 * such as OpenCode that historically only implement the legacy method. Throws
 * the agent's error when it refuses the model both ways.
 */
async function requestAcpSessionModel(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  modelId: string;
  modelOption: AcpConfigOption | undefined;
}): Promise<AcpConfigStateResult | null> {
  if (args.modelOption) {
    try {
      return await args.connection.request({
        method: "session/set_config_option",
        params: {
          sessionId: args.sessionId,
          configId: args.modelOption.id,
          value: args.modelId,
        },
        resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
      });
    } catch {
      // Fall through to the legacy method.
    }
  }
  return args.connection.request({
    method: "session/set_model",
    params: { sessionId: args.sessionId, modelId: args.modelId },
    resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
  });
}

/**
 * `requestAcpSessionModel` for callers that must not abort on a refusal (model
 * discovery probes): a stale or catalog-mismatched id leaves the agent's
 * advertised current model in place.
 */
async function setAcpSessionModel(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  modelId: string;
  modelOption: AcpConfigOption | undefined;
}): Promise<AcpConfigStateResult | null> {
  try {
    return await requestAcpSessionModel(args);
  } catch {
    return null;
  }
}

async function discoverAcpNativeReasoningByModel(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  modelIds: readonly string[];
  modelOption: AcpConfigOption | undefined;
  initialConfigOptions: readonly AcpConfigOption[] | undefined;
  currentModelId: string | undefined;
  reasoningProbePriorityModelIds: readonly string[];
}): Promise<ReadonlyMap<string, AcpNativeReasoningSupport> | null> {
  if (args.modelIds.length === 0) {
    return null;
  }
  const added = new Set<string>();
  const modelIdsToProbe: string[] = [];
  for (const id of args.reasoningProbePriorityModelIds) {
    if (args.modelIds.includes(id) && !added.has(id)) {
      modelIdsToProbe.push(id);
      added.add(id);
    }
  }
  for (const id of args.modelIds) {
    if (!added.has(id)) {
      modelIdsToProbe.push(id);
    }
  }

  // Seed the current model from session/new before any switch. OpenCode
  // advertises `thought_level` for the selected model immediately; if later
  // probes time out, that model still keeps its real ladder instead of the
  // agent-managed medium fallback.
  const supportByModel = new Map<string, AcpNativeReasoningSupport>();
  if (args.currentModelId !== undefined) {
    supportByModel.set(
      args.currentModelId,
      buildAcpNativeReasoningSupport(
        findAcpThoughtLevelConfigOption(args.initialConfigOptions),
      ),
    );
  }

  // Each probe is one model-switch round trip to the local agent, so work is
  // bounded by the time budget rather than a model-count cutoff (omp's catalog
  // alone is ~90 models). The budget is short on purpose: the picker already has
  // every model id from session/new, and waiting out a long probe used to miss
  // the host RPC deadline. On timeout the partial map is kept.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutReached = new Promise<
    ReadonlyMap<string, AcpNativeReasoningSupport>
  >((resolve) => {
    timeout = setTimeout(() => {
      args.connection.kill();
      resolve(supportByModel);
    }, ACP_NATIVE_REASONING_DISCOVERY_TIMEOUT_MS);
  });

  try {
    return await Promise.race([
      (async () => {
        for (const modelId of modelIdsToProbe) {
          const configState = await setAcpSessionModel({
            connection: args.connection,
            sessionId: args.sessionId,
            modelId,
            modelOption: args.modelOption,
          });
          supportByModel.set(
            modelId,
            buildAcpNativeReasoningSupport(
              findAcpThoughtLevelConfigOption(configState?.configOptions),
            ),
          );
        }
        return supportByModel;
      })(),
      timeoutReached,
    ]);
  } catch {
    return supportByModel.size > 0 ? supportByModel : null;
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}

function isMissingExecutableError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ENOENT" &&
    "syscall" in error &&
    typeof error.syscall === "string" &&
    error.syscall.startsWith("spawn")
  );
}

class AcpModelListAuthRequiredError extends Error {
  readonly code = "auth_required";

  constructor() {
    super(AUTH_REQUIRED_MODEL_LIST_ERROR_MESSAGE);
    this.name = "AcpModelListAuthRequiredError";
  }
}

function isAuthRequiredModelListError(
  error: unknown,
  stdout: string,
  stderr: string,
): boolean {
  const text = [
    error instanceof Error ? error.message : String(error),
    stdout,
    stderr,
  ].join("\n");
  return (
    text.includes("Authentication required") &&
    (text.includes("agent login") ||
      text.includes("CURSOR_API_KEY") ||
      text.includes("CURSOR_AUTH_TOKEN") ||
      text.includes("auth token") ||
      text.includes("api key") ||
      text.includes("login"))
  );
}

/**
 * Resolve the session's model pin to the exact raw agent id and compose global
 * launch args before the ACP subcommand. CLI model selection still resolves
 * reasoning by model-id variant; agents such as Grok can additionally receive
 * reasoning as a separate global flag (`grok --reasoning-effort high agent
 * stdio`).
 */
async function resolveAgentLaunchArgs(
  params: AcpSessionParams,
): Promise<{ args: string[]; warning: string | undefined }> {
  const selection = params.modelSelection;
  const agentArgs = applyPermissionCliArgs(
    params.agent.args,
    params.permissionCli,
    params.permissionMode,
  );
  const prefixArgs: string[] = [];
  let warning: string | undefined;

  if (selection && "selectFlag" in selection) {
    let resolved: string | undefined;
    const variantReasoningLevel =
      params.reasoningCli === undefined ? selection.reasoningLevel : undefined;
    // Resolve whenever the selection narrows the raw id: an explicit reasoning
    // effort, or Fast mode (which picks the model's `-fast` twin).
    if (
      variantReasoningLevel !== undefined ||
      selection.serviceTier === "fast"
    ) {
      // Prefer the catalog cached by the last model/list (the picker the
      // selection came from) over re-running the list command per spawn.
      const key = JSON.stringify(selection.listCommand);
      const catalog =
        cachedModelCatalog?.key === key
          ? cachedModelCatalog.catalog
          : await loadAgentModelCatalog(selection.listCommand);
      resolved = catalog?.resolveVariant({
        model: selection.model,
        reasoningLevel: variantReasoningLevel,
        serviceTier: selection.serviceTier,
      });
      if (resolved === undefined && variantReasoningLevel !== undefined) {
        warning = `Model "${selection.model}" has no ${variantReasoningLevel} reasoning variant; launching it at its default effort.`;
      }
    }
    prefixArgs.push(selection.selectFlag, resolved ?? selection.model);
  }

  if (
    params.reasoningCli !== undefined &&
    params.launchReasoningLevel !== undefined
  ) {
    const reasoningValue = resolveReasoningCliValue({
      reasoningCli: params.reasoningCli,
      reasoningLevel: params.launchReasoningLevel,
    });
    if (reasoningValue !== undefined) {
      prefixArgs.push(params.reasoningCli.flag, reasoningValue);
    } else if (warning === undefined) {
      warning = `Reasoning level "${params.launchReasoningLevel}" is not supported by this ACP agent's launch flag; launching it at its default effort.`;
    }
  }

  return {
    args: [...prefixArgs, ...agentArgs],
    warning,
  };
}

/**
 * Apply an ACP-native model, effort, and service tier to the session and keep
 * `session.configOptions` / `session.models` current with what the agent
 * reports back.
 *
 * Construction (no `followUp`) applies everything and tolerates an agent that
 * refuses the model: the session keeps the model the agent advertised. A
 * follow-up turn applies only the parts that changed (a changed model also
 * re-asserts effort and tier, which belong to the model) and surfaces the
 * agent's refusal instead of running the prompt on the wrong model.
 *
 * `appliedSelection` records only what the agent confirmed: a model it
 * refused, or an effort that failed to apply, stays unrecorded so the next
 * turn asks the agent again rather than assuming it already took effect.
 */
async function selectAcpNativeModel(args: {
  session: AcpThreadSession;
  sessionId: string;
  configOptions: readonly AcpConfigOption[] | undefined;
  models: AcpSessionModels | undefined;
  modelSelection: AcpSessionParams["modelSelection"];
  nativeReasoning: AcpBridgeNativeReasoning | undefined;
  followUp?: AcpNativeSelectionChange;
}): Promise<void> {
  const { session, followUp } = args;
  session.configOptions = args.configOptions;
  session.models = args.models;
  const selection = args.modelSelection;
  if (!selection || !("modelId" in selection)) {
    return;
  }
  const modelSet = followUp === undefined || followUp.model;
  if (
    modelSet &&
    acpNativeModelNeedsSet(
      selection.modelId,
      session.configOptions,
      session.models,
    )
  ) {
    const modelOption = findAcpModelConfigOption(session.configOptions);
    try {
      const configState = await requestAcpSessionModel({
        connection: session.connection,
        sessionId: args.sessionId,
        modelId: selection.modelId,
        modelOption,
      });
      recordAcpConfigState(session, configState);
      // An agent that acknowledges without state still switched: remember the
      // model so a later turn can tell where the session stands.
      if (configState?.configOptions === undefined) {
        session.configOptions = withAcpConfigValue(
          session.configOptions,
          modelOption?.id,
          selection.modelId,
        );
      }
      if (configState?.models === undefined && session.models) {
        session.models = {
          ...session.models,
          currentModelId: selection.modelId,
        };
      }
    } catch (error) {
      if (followUp !== undefined) {
        throw error;
      }
      // A stale or catalog-mismatched id must not abort session construction.
      // Leave the agent's advertised current model in place.
    }
  }
  // A setter that resolved but left the agent on another model is as much a
  // refusal as one that threw: only the agent's own state confirms the model.
  const modelConfirmed =
    !modelSet ||
    !acpNativeModelNeedsSet(
      selection.modelId,
      session.configOptions,
      session.models,
    );
  if (!modelConfirmed && followUp !== undefined) {
    throw new Error(
      `ACP agent did not switch to model "${selection.modelId}".`,
    );
  }
  if (modelSet && modelConfirmed) {
    // Effort and tier belong to the model and the agent may have reset them:
    // start over and record each as it settles.
    session.appliedSelection = { modelId: selection.modelId };
  }
  // The applied selection is recorded as each part settles, so a later setter
  // that throws (the service tier) cannot leave a switched model looking
  // unapplied. A changed model always re-applies effort, which records it.
  if (followUp === undefined || followUp.model || followUp.reasoning) {
    let reasoningApplied = true;
    try {
      recordAcpConfigState(
        session,
        await selectAcpNativeReasoning({
          connection: session.connection,
          sessionId: args.sessionId,
          configOptions: session.configOptions,
          modelSelection: selection,
          nativeReasoning: args.nativeReasoning,
        }),
      );
    } catch {
      // Unsupported or stale thought levels should leave the agent default
      // intact. They are not recorded, so the next turn tries again.
      reasoningApplied = false;
    }
    if (modelConfirmed && reasoningApplied) {
      session.appliedSelection = {
        ...session.appliedSelection,
        modelId: selection.modelId,
        reasoningLevel: selection.reasoningLevel,
      };
    }
  }
  if (followUp === undefined || followUp.model || followUp.serviceTier) {
    recordAcpConfigState(
      session,
      await selectAcpNativeServiceTier({
        connection: session.connection,
        sessionId: args.sessionId,
        configOptions: session.configOptions,
        modelSelection: selection,
      }),
    );
    if (modelConfirmed) {
      session.appliedSelection = {
        ...session.appliedSelection,
        modelId: selection.modelId,
        serviceTier: selection.serviceTier,
      };
    }
  }
}

/** Whether the agent's reported state says `modelId` still has to be set. */
function acpNativeModelNeedsSet(
  modelId: string,
  configOptions: readonly AcpConfigOption[] | undefined,
  models: AcpSessionModels | undefined,
): boolean {
  const modelOption = findAcpModelConfigOption(configOptions);
  if (modelOption) {
    return modelOption.currentValue !== modelId;
  }
  return (
    (models?.availableModels ?? []).some((model) => model.modelId === modelId) &&
    models?.currentModelId !== modelId
  );
}

/** Take the config state a setter returned as the session's latest. */
function recordAcpConfigState(
  session: AcpThreadSession,
  configState: AcpConfigStateResult | null | undefined,
): void {
  if (configState?.configOptions !== undefined) {
    session.configOptions = configState.configOptions;
  }
  if (configState?.models !== undefined) {
    session.models = configState.models;
  }
}

function withAcpConfigValue(
  configOptions: readonly AcpConfigOption[] | undefined,
  configId: string | undefined,
  value: string,
): readonly AcpConfigOption[] | undefined {
  return configOptions?.map((option) =>
    option.id === configId ? { ...option, currentValue: value } : option,
  );
}

/**
 * Re-apply the model, effort, and service tier a follow-up turn asks for, when
 * they differ from what the session last applied. A selection that rides a
 * launch flag (or no selection at all) is left alone: this bridge cannot
 * relaunch a live agent, and an absent model never resets one.
 */
async function reconcileAcpNativeSelection(
  session: AcpThreadSession,
  requested: AcpSessionParams["modelSelection"],
  nativeReasoning: AcpBridgeNativeReasoning | undefined,
): Promise<void> {
  if (!requested || !("modelId" in requested)) {
    return;
  }
  const applied = session.appliedSelection;
  const followUp: AcpNativeSelectionChange = {
    model: requested.modelId !== applied?.modelId,
    reasoning: requested.reasoningLevel !== applied?.reasoningLevel,
    serviceTier: requested.serviceTier !== applied?.serviceTier,
  };
  if (!followUp.model && !followUp.reasoning && !followUp.serviceTier) {
    return;
  }
  // A refusal throws out of here with `appliedSelection` still on the previous
  // model, so the next turn asks the agent again.
  await selectAcpNativeModel({
    session,
    sessionId: session.providerThreadId,
    configOptions: session.configOptions,
    models: session.models,
    modelSelection: requested,
    nativeReasoning,
    followUp,
  });
}

async function selectAcpNativeReasoning(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  configOptions: readonly AcpConfigOption[] | undefined;
  modelSelection: Extract<
    AcpSessionParams["modelSelection"],
    { modelId: string }
  >;
  nativeReasoning: AcpBridgeNativeReasoning | undefined;
}): Promise<AcpConfigStateResult | undefined> {
  const reasoningLevel = args.modelSelection.reasoningLevel;
  if (reasoningLevel === undefined) {
    return undefined;
  }
  const thoughtLevelOption =
    findAcpThoughtLevelConfigOption(args.configOptions) ??
    nativeReasoningToThoughtLevelOption(args.nativeReasoning);
  if (!thoughtLevelOption) {
    return undefined;
  }
  const value = acpNativeReasoningLevelToValue(
    reasoningLevel,
    thoughtLevelOption,
  );
  if (value === undefined) {
    return undefined;
  }
  return args.connection.request({
    method: "session/set_config_option",
    params: {
      sessionId: args.sessionId,
      configId: thoughtLevelOption.id,
      value,
    },
    resultSchema: acpConfigStateResultSchema,
  });
}

async function selectAcpNativeServiceTier(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  configOptions: readonly AcpConfigOption[] | undefined;
  modelSelection: Extract<
    AcpSessionParams["modelSelection"],
    { modelId: string }
  >;
}): Promise<AcpConfigStateResult | undefined> {
  const serviceTier = args.modelSelection.serviceTier;
  if (serviceTier === undefined) {
    return undefined;
  }
  const fastOption = (args.configOptions ?? []).find(
    (option) => option.id === "fast" && option.type === "select",
  );
  const value = serviceTier === "fast" ? "true" : "false";
  if (!fastOption?.options?.some((option) => option.value === value)) {
    return undefined;
  }
  return args.connection.request({
    method: "session/set_config_option",
    params: {
      sessionId: args.sessionId,
      configId: fastOption.id,
      value,
    },
    resultSchema: acpConfigStateResultSchema,
  });
}

async function selectAcpNativeMode(args: {
  connection: AcpAgentConnection;
  sessionId: string;
  configOptions: readonly AcpConfigOption[] | undefined;
  acpMode: string | undefined;
}): Promise<readonly AcpConfigOption[] | undefined> {
  if (args.acpMode === undefined) return args.configOptions;
  const modeOption = findAcpModeConfigOption(args.configOptions);
  if (
    !modeOption?.options?.some((option) => option.value === args.acpMode) ||
    modeOption.currentValue === args.acpMode
  ) {
    return args.configOptions;
  }
  try {
    const configState = await args.connection.request({
      method: "session/set_config_option",
      params: {
        sessionId: args.sessionId,
        configId: modeOption.id,
        value: args.acpMode,
      },
      resultSchema: acpConfigStateResultSchema,
    });
    return configState.configOptions ?? args.configOptions;
  } catch {
    return args.configOptions;
  }
}

// ---------------------------------------------------------------------------
// Prompt content
// ---------------------------------------------------------------------------

function buildPromptContentBlocks(
  session: AcpThreadSession,
  input: PromptInput[],
): AcpContentBlock[] {
  const blocks: AcpContentBlock[] = [];

  const instructions = session.pendingInstructions;
  const injectedInstructions = Boolean(instructions);
  if (instructions) {
    session.pendingInstructions = undefined;
    blocks.push({
      type: "text",
      text: wrapSystemInstructions(instructions),
    });
  }

  for (const item of input) {
    switch (item.type) {
      case "text":
        blocks.push({ type: "text", text: item.text });
        break;
      case "image":
        blocks.push({ type: "text", text: `[image attachment: ${item.url}]` });
        break;
      case "localImage": {
        if (!session.supportsImageInput) {
          blocks.push({
            type: "text",
            text: `[image attachment on disk: ${item.path}]`,
          });
          break;
        }
        try {
          const data = readFileSync(item.path).toString("base64");
          blocks.push({
            type: "image",
            data,
            mimeType: mimeTypeFromExtension(item.path),
          });
        } catch {
          blocks.push({
            type: "text",
            text: `[unreadable image attachment: ${item.path}]`,
          });
        }
        break;
      }
      case "localFile":
        blocks.push({
          type: "resource_link",
          uri: `file://${item.path}`,
          name: item.name ?? basename(item.path),
        });
        break;
    }
  }

  if (injectedInstructions) {
    session.translator.armSystemInstructionEcho(
      concatenatedAcpPromptText(blocks),
    );
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// Permission policy
// ---------------------------------------------------------------------------

function findOptionIdByKinds(
  options: AcpPermissionOption[],
  kinds: AcpPermissionOption["kind"][],
): string | undefined {
  for (const kind of kinds) {
    const option = options.find((candidate) => candidate.kind === kind);
    if (option) {
      return option.optionId;
    }
  }
  return undefined;
}

function pickPermissionOptionId(
  options: AcpPermissionOption[],
  decision: "allow_once" | "allow_for_session" | "deny",
): string | undefined {
  switch (decision) {
    case "allow_once":
      return findOptionIdByKinds(options, ["allow_once", "allow_always"]);
    case "allow_for_session":
      return findOptionIdByKinds(options, ["allow_always", "allow_once"]);
    case "deny":
      return findOptionIdByKinds(options, ["reject_once", "reject_always"]);
  }
}

// Permission requests an ACP agent raises are put to the host native-tool policy
// before any auto-allow or human prompt. An agent that raises no request for a
// tool (e.g. one running with every permission pre-granted) is not covered.
const nativeToolDecisionTracker = createNativeToolDecisionTracker(send);

function acpPolicyCall(
  session: AcpThreadSession,
  toolCall: z.infer<typeof acpRequestPermissionParamsSchema>["toolCall"],
): { threadId: string; providerThreadId: string; callId: string; toolName: string; input: Record<string, unknown> } {
  const command = acpRawInputCommandSchema.safeParse(toolCall?.rawInput);
  return {
    threadId: session.bbThreadId,
    providerThreadId: session.providerThreadId,
    callId: toolCall?.toolCallId ?? "acp-permission",
    toolName: `acp.${toolCall?.kind ?? "tool"}`,
    input: {
      ...(toolCall?.title ? { title: toolCall.title } : {}),
      ...(toolCall?.kind ? { kind: toolCall.kind } : {}),
      ...(command.success ? { command: command.data.command } : {}),
      ...(toolCall?.locations ? { locations: toolCall.locations } : {}),
    },
  };
}

function respondPermission(
  pending: PendingAcpPermission,
  decision: "allow_once" | "allow_for_session" | "deny" | null,
): void {
  if (decision === null) {
    pending.responder.result({ outcome: { outcome: "cancelled" } });
    return;
  }
  const optionId = pickPermissionOptionId(pending.options, decision);
  if (optionId === undefined) {
    pending.responder.result({ outcome: { outcome: "cancelled" } });
    return;
  }
  pending.responder.result({ outcome: { outcome: "selected", optionId } });
}

function cancelPendingPermissions(session: AcpThreadSession): void {
  for (const pending of session.pendingPermissions) {
    pending.responder.result({ outcome: { outcome: "cancelled" } });
  }
  session.pendingPermissions.clear();
  nativeToolDecisionTracker.cancel(session);
}

const acpRawInputCommandSchema = z
  .object({ command: z.string() })
  .passthrough();

function handlePermissionRequest(
  session: AcpThreadSession,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  const parsed = acpRequestPermissionParamsSchema.safeParse(params);
  if (!parsed.success) {
    responder.error(-32602, "Invalid session/request_permission params");
    return;
  }

  if (
    session.stopping ||
    session.cancelRequested ||
    session.activePromptKind !== "turn"
  ) {
    responder.result({ outcome: { outcome: "cancelled" } });
    return;
  }

  const pending: PendingAcpPermission = {
    responder,
    options: parsed.data.options,
  };

  const rawToolCall = parsed.data.toolCall;
  if (isPlanAcpMode(session.acpMode) && rawToolCall) {
    const mapped: AcpPermissionToolCall = {
      toolCallId: rawToolCall.toolCallId ?? "acp-permission",
      ...(rawToolCall.title ? { title: rawToolCall.title } : {}),
      ...(rawToolCall.kind ? { kind: rawToolCall.kind } : {}),
      ...(rawToolCall.locations ? { locations: rawToolCall.locations } : {}),
      ...(rawToolCall.content ? { content: rawToolCall.content } : {}),
    };
    if (isAcpFileChangePermission(mapped)) {
      const paths = extractAcpWritePaths(mapped);
      const allowed =
        paths.length > 0 &&
        paths.every((path) => isPlanArtifactWritePath(session.cwd, path));
      if (!allowed) {
        respondPermission(pending, "deny");
        return;
      }
    }
  }

  // Held in the pending set while the policy decides, so a stop or cancel
  // answers the agent and a late decision is dropped.
  session.pendingPermissions.add(pending);
  const call = acpPolicyCall(session, rawToolCall);
  const decided =
    call.providerThreadId === ""
      ? Promise.resolve<NativeToolDecision>({
          action: "deny",
          reason: "native policy thread unavailable",
        })
      : nativeToolDecisionTracker.decide(call, session);
  void decided.then((decision) => {
    if (!session.pendingPermissions.delete(pending)) {
      return;
    }
    if (decision.action !== "allow") {
      respondPermission(pending, "deny");
      return;
    }
    continuePermissionRequest(session, parsed.data, pending);
  }).catch(() => {
    // Fail closed: an unanswered permission would hang the agent.
    if (session.pendingPermissions.delete(pending)) respondPermission(pending, "deny");
  });
}

function continuePermissionRequest(
  session: AcpThreadSession,
  params: z.infer<typeof acpRequestPermissionParamsSchema>,
  pending: PendingAcpPermission,
): void {
  if (
    session.stopping ||
    session.cancelRequested ||
    session.activePromptKind !== "turn"
  ) {
    respondPermission(pending, null);
    return;
  }

  if (session.policy.permissionMode === "full") {
    respondPermission(pending, "allow_once");
    return;
  }

  session.pendingPermissions.add(pending);
  const parsed = { data: params };

  const toolCall = parsed.data.toolCall;
  const rawInputCommand = acpRawInputCommandSchema.safeParse(
    toolCall?.rawInput,
  );
    const normalizedToolCall = toolCall?.toolCallId
    ? {
        toolCallId: toolCall.toolCallId,
        ...(toolCall.title ? { title: toolCall.title } : {}),
        ...(toolCall.kind ? { kind: toolCall.kind } : {}),
        ...(rawInputCommand.success
          ? { command: rawInputCommand.data.command }
          : {}),
        ...(toolCall.locations ? { locations: toolCall.locations } : {}),
        ...(toolCall.content ? { content: toolCall.content } : {}),
      }
    : undefined;

  {
    // The session carries the canonical PendingInteractionPayload out and
    // maps the canonical PendingInteractionResolution back.
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: normalizedToolCall,
      options: parsed.data.options,
    });
    // Turn ids are runtime-minted under the narrow grammar: `turnId: null`
    // asks the runtime to stamp its active turn for this thread.
    const interaction = startRuntimeRequest(
      BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
      {
        providerThreadId: session.providerThreadId,
        threadId: session.bbThreadId,
        turnId: null,
        payload,
        providerNativeIds: true,
      },
    );
    pending.interactionRequestId = String(interaction.requestId);
    void interaction.response
      .then((result) => {
        if (!session.pendingPermissions.delete(pending)) {
          // Already settled as cancelled (stop/cancel raced the decision).
          return;
        }
        const resolution = pendingInteractionResolutionSchema.safeParse(result);
        const response = resolution.success
          ? resolveAcpPermissionDecision({
              payload,
              resolution: resolution.data,
            })
          : null;
        respondPermission(pending, response?.decision ?? null);
      })
      .catch(() => {
        if (!session.pendingPermissions.delete(pending)) {
          return;
        }
        respondPermission(pending, null);
      });
  }
}

// ---------------------------------------------------------------------------
// Client fs methods
// ---------------------------------------------------------------------------

function isPathInsideRoots(targetPath: string, roots: string[]): boolean {
  const resolvedTarget = resolve(targetPath);
  return roots.some((root) => {
    const relativePath = relative(resolve(root), resolvedTarget);
    return (
      relativePath === "" ||
      (!relativePath.startsWith("..") && !isAbsolute(relativePath))
    );
  });
}

function sliceFileContent(
  content: string,
  line: number | null | undefined,
  limit: number | null | undefined,
): string {
  if (line == null && limit == null) {
    return content;
  }
  const lines = content.split("\n");
  const startIndex = line == null ? 0 : Math.max(0, line - 1);
  const endIndex = limit == null ? lines.length : startIndex + limit;
  return lines.slice(startIndex, endIndex).join("\n");
}

async function handleFsReadTextFile(
  params: unknown,
  responder: AcpAgentRequestResponder,
): Promise<void> {
  const parsed = acpReadTextFileParamsSchema.safeParse(params);
  if (!parsed.success) {
    responder.error(-32602, "Invalid fs/read_text_file params");
    return;
  }
  try {
    const content = await fs.readFile(parsed.data.path, "utf8");
    responder.result({
      content: sliceFileContent(content, parsed.data.line, parsed.data.limit),
    });
  } catch (error) {
    responder.error(
      -32603,
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function handleFsWriteTextFile(
  session: AcpThreadSession,
  params: unknown,
  responder: AcpAgentRequestResponder,
): Promise<void> {
  const parsed = acpWriteTextFileParamsSchema.safeParse(params);
  if (!parsed.success) {
    responder.error(-32602, "Invalid fs/write_text_file params");
    return;
  }

  if (
    isPlanAcpMode(session.acpMode) &&
    !isPlanArtifactWritePath(session.cwd, parsed.data.path)
  ) {
    responder.error(
      -32000,
      `Plan mode only allows writes under .zcc/plans: ${parsed.data.path}`,
    );
    return;
  }

  if (
    session.policy.permissionMode === "accept-edits" &&
    !isPathInsideRoots(parsed.data.path, session.policy.workspaceWriteRoots)
  ) {
    responder.error(
      -32000,
      `File writes outside the workspace are denied by ZCC's accept-edits permission mode: ${parsed.data.path}`,
    );
    return;
  }

  try {
    let oldText: string | undefined;
    try {
      oldText = await fs.readFile(parsed.data.path, "utf8");
    } catch {
      oldText = undefined;
    }
    await fs.mkdir(dirname(parsed.data.path), { recursive: true });
    await fs.writeFile(parsed.data.path, parsed.data.content, "utf8");

    const diff = buildEditDiff(parsed.data.path, oldText, parsed.data.content);
    emitForSession(session, ACP_FS_WRITE_METHOD, {
      threadId: session.bbThreadId,
      path: parsed.data.path,
      kind: oldText === undefined ? "add" : "update",
      ...(diff ? { diff } : {}),
    });
    responder.result(null);
  } catch (error) {
    responder.error(
      -32603,
      error instanceof Error ? error.message : String(error),
    );
  }
}

// ---------------------------------------------------------------------------
// Session lifecycle
// ---------------------------------------------------------------------------

function removeSession(session: AcpThreadSession): void {
  dynamicToolsByThreadId.delete(session.bbThreadId);
  if (sessionsByBbThreadId.get(session.bbThreadId) === session) {
    sessionsByBbThreadId.delete(session.bbThreadId);
    // The replay cache only matters while the session lives; drop it so it cannot grow unbounded.
    settingsResultsByThreadId.delete(session.bbThreadId);
  }
  if (
    bbThreadIdByProviderThreadId.get(session.providerThreadId) ===
    session.bbThreadId
  ) {
    bbThreadIdByProviderThreadId.delete(session.providerThreadId);
  }
}

async function releaseCursorMcpApproval(
  session: AcpThreadSession,
): Promise<void> {
  const approval = session.cursorMcpApproval;
  session.cursorMcpApproval = undefined;
  if (!approval) {
    return;
  }
  try {
    await revokeCursorSessionMcpServer(approval);
  } catch (error) {
    process.stderr.write(
      `acp bridge: failed to remove Cursor session MCP approval for thread "${session.bbThreadId}": ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
  }
}

function getSessionByProviderThreadId(
  providerThreadId: string,
): AcpThreadSession | undefined {
  const bbThreadId = bbThreadIdByProviderThreadId.get(providerThreadId);
  return bbThreadId ? sessionsByBbThreadId.get(bbThreadId) : undefined;
}

type AcpSessionStartRequest =
  | { kind: "start"; params: AcpSessionParams }
  | {
      kind: "resume";
      params: AcpSessionParams;
      /** The ACP session id to reload, when the agent supports loadSession. */
      resumeProviderThreadId: string;
      /**
       * Strict resume: the session must be reloaded natively (session/load).
       * Never falls back to session/new and never emits the fresh-session warning.
       */
      requireNativeLoad?: boolean;
    }
  | {
      kind: "fork";
      params: AcpSessionParams;
      /** The ACP session id to clone. */
      sourceProviderThreadId: string;
    };

function additionalSessionDirectories(
  params: AcpSessionParams,
  supported: boolean,
): { additionalDirectories?: string[] } {
  const directories = [...new Set(params.workspaceWriteRoots.filter(root => root !== params.cwd))];
  return supported && directories.length > 0 ? { additionalDirectories: directories } : {};
}

async function startAgentSession(
  request: AcpSessionStartRequest,
): Promise<AcpThreadSession> {
  const params = request.params;
  const bbThreadId = params.threadId;

  const existing = sessionsByBbThreadId.get(bbThreadId);
  if (existing) {
    await stopSession(existing);
  }

  const translator = createSessionTranslator(
    params.cwd,
    params.agent.command,
  );
  translator.configureInjectedTools(params.dynamicTools ?? []);
  // Ordering guarantee: thread/identity precedes any thread/event for the
  // session, so pre-identity notifications are held and flushed after the
  // identity goes out.
  const deferredEmits: {
    method: string;
    params: Record<string, unknown>;
  }[] = [];
  const emitStartNotification = (
    method: string,
    notificationParams: Record<string, unknown>,
  ): void => {
    deferredEmits.push({ method, params: notificationParams });
  };

  const launch = await resolveAgentLaunchArgs(params);
  if (launch.warning) {
    emitStartNotification(ACP_WARNING_METHOD, {
      threadId: bbThreadId,
      summary: launch.warning,
    });
  }
  const agentLabel = [params.agent.command, ...params.agent.args].join(" ");
  // The connection handlers close over `session`; they only fire after the
  // child process emits events, by which point the session is constructed.
  let session: AcpThreadSession;
  const dialect = resolveAcpDialect({
    command: params.agent.command,
    dialectId: params.dialectId,
  });
  const childEnv = {
    ...withoutBridgeRuntimeEnv(process.env),
    ...params.envVars,
    ...dialect.launchEnv?.(params.permissionMode),
    // Sign-in is an explicit user action, never a provider subprocess side effect.
    NO_OPEN_BROWSER: "1",
  };
  const connection = createAcpAgentConnection({
    command: params.agent.command,
    args: launch.args,
    cwd: params.cwd,
    env: childEnv,
    recordThreadId: bbThreadId,
    onNotification: (method, notificationParams) =>
      handleAgentNotification(session, method, notificationParams),
    onRequest: (method, requestParams, responder) =>
      handleAgentRequest(session, method, requestParams, responder),
    onExit: (info) => {
      const wasCurrent = sessionsByBbThreadId.get(bbThreadId) === session;
      cancelPendingPermissions(session);
      removeSession(session);
      if (!wasCurrent || session.stopping) {
        void releaseCursorMcpApproval(session);
        return;
      }
      void releaseCursorMcpApproval(session);
      emitSessionError(
        session,
        `ACP agent "${agentLabel}" exited unexpectedly` +
          `${info.code !== null ? ` (code ${info.code})` : ""}` +
          `${info.stderrTail ? `: ${info.stderrTail}` : ""}`,
      );
    },
  });
  session = {
    construction: params,
    dialect,
    bbThreadId,
    providerThreadId: "",
    translator,
    connection,
    agentLabel,
    supportsImageInput: false,
    supportsLoadSession: false,
    supportsAdditionalDirectories: false,
    policy: {
      permissionMode: params.permissionMode,
      permissionEscalation: params.permissionEscalation,
      workspaceWriteRoots: params.workspaceWriteRoots,
    },
    cwd: params.cwd,
    pendingInstructions: params.instructions,
    activePromptKind: null,
    queuedInputs: [],
    promptRequestPending: false,
    cancelRequested: false,
    promptSettledWaiters: [],
    loading: false,
    loadingSessionId: undefined,
    pendingLoadUsageUpdate: undefined,
    stopping: false,
    turnSettled: undefined,
    pendingPermissions: new Set(),
    configOptions: undefined,
    models: undefined,
    appliedSelection: undefined,
    acpMode: params.acpMode,
    cursorMcpApproval: undefined,
  };

  try {
    const initializeResult = await connection.request({
      method: "initialize",
      params: {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientInfo: { name: "zcc", version: "1.0.0" },
        clientCapabilities: acpClientCapabilities(
          params.parameterizedModelPicker,
          true,
        ),
      },
      resultSchema: acpInitializeResultSchema,
    });
    await authenticateAcpAgent({
      connection,
      env: childEnv,
      initializeResult,
    });
    session.supportsImageInput =
      initializeResult.agentCapabilities?.promptCapabilities?.image ?? false;
    const supportsLoadSession =
      initializeResult.agentCapabilities?.loadSession ?? false;
    const supportsFork =
      narrowAcpForkCapability({
        declared: "tip",
        agentAdvertisesFork: agentAdvertisesSessionFork(initializeResult),
      }) !== "none";
    if (request.kind === "fork" && !supportsFork) {
      throw new Error(
        `ACP agent "${agentLabel}" does not advertise session/fork support.`,
      );
    }
    session.supportsLoadSession = supportsLoadSession;
    if (
      request.kind === "resume" &&
      request.requireNativeLoad === true &&
      !supportsLoadSession
    ) {
      throw new Error(
        `ACP agent "${agentLabel}" does not advertise session/load support; cannot natively load the previous session.`,
      );
    }
    session.supportsAdditionalDirectories = initializeResult.agentCapabilities?.sessionCapabilities?.additionalDirectories != null;
    const extraDirectories = additionalSessionDirectories(params, session.supportsAdditionalDirectories);
    const mcpServers = await buildSessionMcpServers(
      params,
      initializeResult.agentCapabilities?.mcpCapabilities?.http === true,
    );
    const mcpServer = mcpServers[0];
    if (mcpServer) {
      session.cursorMcpApproval = await approveCursorSessionMcpServer({
        agentCommand: params.agent.command,
        config: mcpServer,
        cwd: params.cwd,
        env: childEnv,
      });
      if (session.cursorMcpApproval?.installedByBb) {
        process.stderr.write(
          `acp bridge: installed Cursor session MCP approval for thread "${bbThreadId}"\n`,
        );
      }
    }
    let sessionId: string | undefined;
    let loadedConfigOptions: readonly AcpConfigOption[] | undefined;
    let loadedModels: AcpSessionModels | undefined;
    if (request.kind === "fork") {
      const forkedSession = await connection.request({
        method: "session/fork",
        params: {
          sessionId: request.sourceProviderThreadId,
          cwd: params.cwd,
          mcpServers,
          ...extraDirectories,
        },
        resultSchema: acpSessionForkResultSchema,
      });
      // The agent owns this value and the schema checks only that it is a
      // string. A reused ID would overwrite the map entry of the source or of
      // another live thread, so reject it instead of registering it.
      if (
        forkedSession.sessionId === request.sourceProviderThreadId ||
        getSessionByProviderThreadId(forkedSession.sessionId) !== undefined
      ) {
        throw new Error(
          `ACP agent "${agentLabel}" returned an active session ID for session/fork.`,
        );
      }
      sessionId = forkedSession.sessionId;
      loadedConfigOptions = forkedSession.configOptions;
      loadedModels = forkedSession.models;
    } else if (request.kind === "resume" && supportsLoadSession) {
      session.loading = true;
      session.loadingSessionId = request.resumeProviderThreadId;
      session.pendingLoadUsageUpdate = undefined;
      try {
        const configState = await connection.request({
          method: "session/load",
          params: {
            sessionId: request.resumeProviderThreadId,
            cwd: params.cwd,
            mcpServers,
            ...extraDirectories,
          },
          resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
        });
        loadedConfigOptions = configState?.configOptions;
        loadedModels = configState?.models;
        sessionId = request.resumeProviderThreadId;
        session.nativeLoaded = true;
      } catch (error) {
        if (request.requireNativeLoad === true) throw error;
        sessionId = undefined;
        session.loading = false;
        session.loadingSessionId = undefined;
        session.pendingLoadUsageUpdate = undefined;
      }
    }

    if (sessionId === undefined) {
      session.loading = false;
      session.loadingSessionId = undefined;
      session.pendingLoadUsageUpdate = undefined;
      const newSession = await connection.request({
        method: "session/new",
        params: { cwd: params.cwd, mcpServers, ...extraDirectories },
        resultSchema: acpSessionNewResultSchema,
      });
      sessionId = newSession.sessionId;
      await selectAcpNativeModel({
        session,
        sessionId,
        configOptions: newSession.configOptions,
        models: newSession.models,
        modelSelection: params.modelSelection,
        nativeReasoning: params.nativeReasoning,
      });
      session.configOptions = await selectAcpNativeMode({
        connection,
        sessionId,
        configOptions: session.configOptions,
        acpMode: params.acpMode,
      });
      if (request.kind === "resume") {
        emitStartNotification(ACP_WARNING_METHOD, {
          threadId: bbThreadId,
          summary: `${agentLabel} could not restore the previous session; continuing in a fresh session without in-agent history.`,
        });
      }
    } else {
      await selectAcpNativeModel({
        session,
        sessionId,
        configOptions: loadedConfigOptions,
        models: loadedModels,
        modelSelection: params.modelSelection,
        nativeReasoning: params.nativeReasoning,
      });
      session.configOptions = await selectAcpNativeMode({
        connection,
        sessionId,
        configOptions: session.configOptions,
        acpMode: params.acpMode,
      });
      const loadUsageUpdate = session.pendingLoadUsageUpdate;
      session.loading = false;
      session.loadingSessionId = undefined;
      session.pendingLoadUsageUpdate = undefined;
      if (loadUsageUpdate) {
        emitStartNotification(ACP_UPDATE_METHOD, {
          threadId: session.bbThreadId,
          update: loadUsageUpdate,
        });
      }
    }

    session.providerThreadId = sessionId;
    sessionsByBbThreadId.set(bbThreadId, session);
    bbThreadIdByProviderThreadId.set(sessionId, bbThreadId);
    sendNotification(BRIDGE_NOTIFICATION_METHODS.threadIdentity, {
      threadId: bbThreadId,
      providerThreadId: sessionId,
      sessionRestorable: session.supportsLoadSession,
    });
    sendThreadDeltas(bbThreadId, [{ kind: "session.reset" }]);
    for (const deferred of deferredEmits) {
      emitForSession(session, deferred.method, deferred.params);
    }
    deferredEmits.length = 0;
    return session;
  } catch (error) {
    session.stopping = true;
    connection.kill();
    removeSession(session);
    await releaseCursorMcpApproval(session);
    throw error;
  }
}

async function stopSession(session: AcpThreadSession): Promise<void> {
  if (session.stopping) {
    return;
  }
  session.stopping = true;
  session.queuedInputs = [];
  cancelPendingPermissions(session);

  if (session.activePromptKind !== null && !session.connection.exited) {
    session.connection.notify("session/cancel", {
      sessionId: session.providerThreadId,
    });
    if (session.turnSettled) {
      await Promise.race([
        session.turnSettled,
        new Promise<void>((resolveTimeout) =>
          setTimeout(resolveTimeout, THREAD_STOP_CANCEL_TIMEOUT_MS),
        ),
      ]);
    }
  }

  await session.connection.kill();
  removeSession(session);
  await releaseCursorMcpApproval(session);
}

/**
 * Detach a session without the cancel-settle path: a release stop must never
 * fabricate an interruption (#1584). The agent subprocess is reaped directly;
 * any in-flight prompt rejection is swallowed by the turn loop because
 * `stopping` is already set.
 */
function releaseSession(session: AcpThreadSession): void {
  if (session.stopping) {
    return;
  }
  session.stopping = true;
  session.queuedInputs = [];
  cancelPendingPermissions(session);
  session.connection.kill();
  removeSession(session);
  void releaseCursorMcpApproval(session);
}

// ---------------------------------------------------------------------------
// Turn loop
// ---------------------------------------------------------------------------

function requestSteerCancel(session: AcpThreadSession): void {
  if (
    session.stopping ||
    session.cancelRequested ||
    !session.promptRequestPending ||
    session.connection.exited
  ) {
    return;
  }
  session.cancelRequested = true;
  cancelPendingPermissions(session);
  session.connection.notify("session/cancel", {
    sessionId: session.providerThreadId,
  });
}

function notifyPromptSettled(session: AcpThreadSession): void {
  const waiters = session.promptSettledWaiters.splice(0);
  for (const resolveWaiter of waiters) resolveWaiter();
}

function finishTurn(
  session: AcpThreadSession,
  stopReason: z.infer<typeof acpStopReasonSchema>,
): void {
  session.activePromptKind = null;
  session.queuedInputs = [];
  session.promptRequestPending = false;
  session.cancelRequested = false;
  emitForSession(session, ACP_TURN_COMPLETED_METHOD, {
    threadId: session.bbThreadId,
    stopReason,
  });
}

function runTurn(
  session: AcpThreadSession,
  firstInput: PromptInput[],
  firstOptions: BridgeExecutionOptions,
): void {
  session.activePromptKind = "turn";
  emitForSession(session, ACP_TURN_STARTED_METHOD, {
    threadId: session.bbThreadId,
  });

  session.turnSettled = (async () => {
    let input = firstInput;
    let options = firstOptions;
    for (;;) {
      if (session.stopping) {
        finishTurn(session, "cancelled");
        return;
      }

      let stopReason: z.infer<typeof acpStopReasonSchema>;
      session.cancelRequested = false;
      try {
        const previousSession = session;
        session = await reconcileSessionPolicy(session, options);
        if (session.stopping) return;
        session.activePromptKind = "turn";
        session.turnSettled = previousSession.turnSettled;
        if (session !== previousSession) {
          emitForSession(session, ACP_TURN_STARTED_METHOD, {
            threadId: session.bbThreadId,
          });
        }
        session.promptRequestPending = true;
        const promptResult = session.connection.request({
          method: "session/prompt",
          params: {
            sessionId: session.providerThreadId,
            prompt: buildPromptContentBlocks(session, input),
          },
          resultSchema: acpPromptResultSchema,
        });
        // A steer that stacked behind the cancelled prompt still needs its own
        // cancel; otherwise this prompt can hang and strand the later input.
        if (session.queuedInputs.length > 0) {
          requestSteerCancel(session);
        }
        const result = await promptResult;
        stopReason = result.stopReason;
      } catch (error) {
        session.promptRequestPending = false;
        notifyPromptSettled(session);
        session.queuedInputs = [];
        session.cancelRequested = false;
        session.activePromptKind = null;
        // An exited agent already produced an error notification from the
        // connection's exit handler; only report in-protocol prompt failures.
        if (!session.stopping && !session.connection.exited) {
          emitSessionError(
            session,
            error instanceof Error ? error.message : String(error),
          );
        }
        return;
      }
      session.promptRequestPending = false;
      notifyPromptSettled(session);

      // Hard steer cancels the current prompt, then continues this zcc turn.
      if (!session.stopping) {
        const next = session.queuedInputs.shift();
        if (next) {
          // Accept the steer only now that it actually reaches the agent.
          sendThreadDeltas(session.bbThreadId, [
            { kind: "input.accepted", clientRequestId: next.clientRequestId },
          ]);
          input = next.input;
          options = next.options;
          continue;
        }
      }

      finishTurn(session, stopReason);
      return;
    }
  })();
}

/** The permission-class settings a session can be reconciled to. */
interface SessionPolicyTarget {
  permissionMode: "accept-edits" | "full";
  permissionEscalation: "ask" | "deny" | null;
  /**
   * Every additional write root (the session cwd is always included). Undefined
   * keeps the roots the session already has.
   */
  additionalWorkspaceWriteRoots: string[] | undefined;
}

interface SessionPolicyPlan {
  construction: AcpSessionParams;
  /** The agent process must be rebuilt (launch env or CLI args differ). */
  restart: boolean;
  /** The session's additional directories differ. */
  rootsChanged: boolean;
  /** Nothing the session enforces changes. */
  unchanged: boolean;
}

function policyTargetFromExecutionOptions(
  options: BridgeExecutionOptions,
): SessionPolicyTarget {
  if (options.permissionMode === "auto")
    throw new Error('ACP does not support permission mode "auto".');
  return {
    permissionMode: options.permissionMode,
    permissionEscalation: options.permissionEscalation,
    additionalWorkspaceWriteRoots:
      options.providerOptions?.additionalWorkspaceWriteRoots !== undefined
        ? decodeAdditionalWorkspaceWriteRoots(options.providerOptions)
        : undefined,
  };
}

function planSessionPolicy(
  session: AcpThreadSession,
  target: SessionPolicyTarget,
): SessionPolicyPlan {
  const construction: AcpSessionParams = {
    ...session.construction,
    permissionMode: target.permissionMode,
    permissionEscalation: target.permissionEscalation,
    workspaceWriteRoots:
      target.additionalWorkspaceWriteRoots !== undefined
        ? [session.cwd, ...target.additionalWorkspaceWriteRoots]
        : session.policy.workspaceWriteRoots,
  };
  const restart =
    !isDeepStrictEqual(
      session.dialect.launchEnv?.(session.construction.permissionMode),
      session.dialect.launchEnv?.(construction.permissionMode),
    ) ||
    !isDeepStrictEqual(
      permissionCliArgsForMode(
        session.construction.permissionCli,
        session.construction.permissionMode,
      ),
      permissionCliArgsForMode(
        construction.permissionCli,
        construction.permissionMode,
      ),
    );
  const rootsChanged = !isDeepStrictEqual(
    additionalSessionDirectories(
      session.construction,
      session.supportsAdditionalDirectories,
    ),
    additionalSessionDirectories(
      construction,
      session.supportsAdditionalDirectories,
    ),
  );
  const unchanged =
    !restart &&
    !rootsChanged &&
    session.policy.permissionMode === construction.permissionMode &&
    session.policy.permissionEscalation === construction.permissionEscalation &&
    isDeepStrictEqual(
      session.policy.workspaceWriteRoots,
      construction.workspaceWriteRoots,
    );
  return { construction, restart, rootsChanged, unchanged };
}

/** Enforce a planned policy on a live session without rebuilding it. */
function applyPolicyInPlace(
  session: AcpThreadSession,
  construction: AcpSessionParams,
): void {
  session.policy.workspaceWriteRoots = construction.workspaceWriteRoots;
  session.policy.permissionMode = construction.permissionMode;
  session.policy.permissionEscalation = construction.permissionEscalation;
  session.construction = construction;
}

/**
 * Reconcile a session to the policy a turn carries. Runs at prompt start and
 * between steered prompts, where the previous prompt has settled.
 */
async function reconcileSessionPolicy(
  session: AcpThreadSession,
  options: BridgeExecutionOptions,
): Promise<AcpThreadSession> {
  const target = policyTargetFromExecutionOptions(options);
  const plan = planSessionPolicy(session, target);
  const { construction } = plan;
  cancelPendingPermissions(session);
  if (!plan.restart && !plan.rootsChanged) {
    applyPolicyInPlace(session, construction);
    return session;
  }
  const previousProviderThreadId = session.providerThreadId;
  const queuedInputs = session.queuedInputs.splice(0);
  // The previous prompt has settled. Releasing this process must not cancel a
  // continuation or wait on its own turnSettled promise.
  session.activePromptKind = null;
  const profile = decodeLaunchProfile(options.providerOptions);
  if (profile !== null)
    Object.assign(
      construction,
      buildAcpModelSelectionParam(
        profile,
        options,
        decodeAcpModelPickerOptions(options.providerOptions)
          .parameterizedModelPicker,
        decodeDialectId(options.providerOptions),
      ),
    );
  const replacement = await startAgentSession({
    kind: "resume",
    params: construction,
    resumeProviderThreadId: previousProviderThreadId,
  });
  replacement.queuedInputs.push(...queuedInputs);
  sendNotification(BRIDGE_NOTIFICATION_METHODS.sessionReplaced, {
    threadId: session.bbThreadId,
    providerThreadId: replacement.providerThreadId,
    reason:
      "Execution settings changed; the ACP session was rebuilt to apply them.",
    contextLost: replacement.providerThreadId !== previousProviderThreadId,
  });
  return replacement;
}

// ---------------------------------------------------------------------------
// thread/settings: change the permission policy without a prompt
// ---------------------------------------------------------------------------

const PERMISSION_MODE_RANK = { "accept-edits": 0, full: 1 } as const;

/** Last settled result per thread, so a repeated (thread, revision) replays. */
const settingsResultsByThreadId = new Map<
  string,
  { revision: number; result: AcpThreadSettingsResult }
>();

/** The runtime ids of the interactions behind the session's pending approvals. */
function pendingPermissionRequestIds(session: AcpThreadSession): string[] {
  const ids: string[] = [];
  for (const pending of session.pendingPermissions) {
    if (pending.interactionRequestId !== undefined)
      ids.push(pending.interactionRequestId);
  }
  return ids;
}

/** Resolves true once the outstanding prompt settles, false on timeout. */
function awaitPromptSettled(
  session: AcpThreadSession,
  timeoutMs: number,
): Promise<boolean> {
  if (!session.promptRequestPending) return Promise.resolve(true);
  return new Promise<boolean>((resolveSettled) => {
    const timer = setTimeout(() => {
      const index = session.promptSettledWaiters.indexOf(onSettled);
      if (index >= 0) session.promptSettledWaiters.splice(index, 1);
      resolveSettled(false);
    }, timeoutMs);
    const onSettled = (): void => {
      clearTimeout(timer);
      resolveSettled(true);
    };
    session.promptSettledWaiters.push(onSettled);
  });
}

/**
 * Cancel the active prompt and wait for it to settle. Returns whether it
 * settled inside the timeout.
 */
async function cancelActivePrompt(
  session: AcpThreadSession,
  timeoutMs: number,
): Promise<boolean> {
  if (session.activePromptKind === null || session.connection.exited)
    return true;
  session.cancelRequested = true;
  session.connection.notify("session/cancel", {
    sessionId: session.providerThreadId,
  });
  if (session.activePromptKind === "turn")
    return awaitPromptSettled(session, timeoutMs);
  if (session.turnSettled === undefined) return true;
  return Promise.race([
    session.turnSettled.then(() => true),
    new Promise<boolean>((resolveTimeout) =>
      setTimeout(() => resolveTimeout(false), timeoutMs),
    ),
  ]);
}

/**
 * Queued steers run under the thread's CURRENT policy, whatever they were
 * queued under: a narrowing must not leak through the queue.
 */
function retargetQueuedInputs(
  session: AcpThreadSession,
  options: AcpThreadSettingsParams["options"],
): void {
  for (const queued of session.queuedInputs) {
    queued.options = {
      ...queued.options,
      permissionMode: options.permissionMode,
      permissionScope: options.permissionScope,
      approvalReviewer: options.approvalReviewer,
      permissionEscalation: options.permissionEscalation,
    } as BridgeExecutionOptions;
  }
}

async function applyThreadSettings(
  params: AcpThreadSettingsParams,
  cancelTimeoutMs: number = THREAD_STOP_CANCEL_TIMEOUT_MS,
): Promise<AcpThreadSettingsResult> {
  const { revision, options } = params;
  const failed = (reason: string): AcpThreadSettingsResult => ({
    status: "failed",
    revision,
    reason,
  });
  const session = sessionsByBbThreadId.get(params.threadId);
  if (!session || session.stopping) return failed("no-active-session");
  const stored = settingsResultsByThreadId.get(params.threadId);
  if (stored !== undefined) {
    if (stored.revision === revision) return stored.result;
    if (stored.revision > revision) return failed("stale-revision");
  }
  // Reject before touching anything: ACP cannot enforce `auto`.
  if (options.permissionMode === "auto")
    return failed('ACP does not support permission mode "auto".');

  const plan = planSessionPolicy(session, {
    permissionMode: options.permissionMode,
    permissionEscalation: options.permissionEscalation,
    additionalWorkspaceWriteRoots: options.additionalWorkspaceWriteRoots,
  });
  const widening =
    PERMISSION_MODE_RANK[options.permissionMode] >
    PERMISSION_MODE_RANK[session.policy.permissionMode];
  const promptActive = session.activePromptKind !== null;
  const needsRestart = plan.restart || plan.rootsChanged;

  const settle = (result: AcpThreadSettingsResult): AcpThreadSettingsResult => {
    if (result.status === "applied" || result.status === "failed")
      settingsResultsByThreadId.set(params.threadId, { revision, result });
    return result;
  };
  const applied = (
    interrupted: boolean,
    cancelledRequestIds: string[],
  ): AcpThreadSettingsResult =>
    settle({
      status: "applied",
      revision,
      effective: options,
      interrupted,
      cancelledRequestIds,
    });

  if (plan.unchanged) return applied(false, []);

  if (!needsRestart) {
    // Fail closed: the new policy is what the session enforces from here on,
    // even if the prompt then fails to stop.
    applyPolicyInPlace(session, plan.construction);
    retargetQueuedInputs(session, options);
    const cancelledRequestIds = pendingPermissionRequestIds(session);
    cancelPendingPermissions(session);
    // Widening only needs the waiting approval cancelled (the agent retries
    // under the new mode); anything else must stop what runs under the old one.
    if (!promptActive || widening) return applied(false, cancelledRequestIds);
    const stopped = await cancelActivePrompt(session, cancelTimeoutMs);
    return stopped
      ? applied(true, cancelledRequestIds)
      : settle(failed("The running step did not stop."));
  }

  // Restart class: env/CLI-arg dialects and changed session directories.
  // Pre-flight before anything is torn down: without session/load the rebuilt
  // session would lose its context.
  if (!session.supportsLoadSession)
    return {
      status: "restart-required",
      revision,
      reason: "This agent cannot resume its session with new permissions.",
    };
  if (promptActive && session.queuedInputs.length > 0)
    return {
      status: "restart-required",
      revision,
      reason: "Queued messages are waiting on the running step.",
    };
  const cancelledRequestIds = pendingPermissionRequestIds(session);
  if (promptActive) {
    cancelPendingPermissions(session);
    // A timeout is fine here: the rebuild kills the process, which settles
    // the prompt. But a steer that arrived while we waited is continuing the
    // loop under the old policy, and rebuilding now would orphan it.
    await cancelActivePrompt(session, cancelTimeoutMs);
    if (session.queuedInputs.length > 0)
      return {
        status: "restart-required",
        revision,
        reason: "Queued messages are waiting on the running step.",
      };
  } else {
    cancelPendingPermissions(session);
  }
  const previousProviderThreadId = session.providerThreadId;
  session.activePromptKind = null;
  let replacement: AcpThreadSession;
  try {
    replacement = await startAgentSession({
      kind: "resume",
      params: plan.construction,
      resumeProviderThreadId: previousProviderThreadId,
      requireNativeLoad: true,
    });
  } catch {
    return settle(failed("Couldn't resume with new permissions."));
  }
  const contextLost = replacement.providerThreadId !== previousProviderThreadId;
  sendNotification(BRIDGE_NOTIFICATION_METHODS.sessionReplaced, {
    threadId: session.bbThreadId,
    providerThreadId: replacement.providerThreadId,
    reason:
      "Permissions changed; the ACP session was rebuilt to apply them.",
    contextLost,
  });
  // The replacement already runs under the new policy, so report that policy as applied even when
  // the conversation context was lost (the sessionReplaced notice above carries `contextLost`).
  return applied(promptActive, cancelledRequestIds);
}

// ---------------------------------------------------------------------------
// Manual compaction
// ---------------------------------------------------------------------------

/**
 * Manual compaction travels the prompt path: zcc's compact affordance sends a
 * standalone builtin `/compact` mention as turn input. ACP has no compaction
 * method, so the bridge runs the agent's own `/compact` command as a
 * provider-local maintenance prompt and reports it through the compaction
 * envelopes — the translator turns those into a `contextCompaction` turn, and
 * only a completed one reports `thread/compacted`.
 *
 * Whether an agent has the command at all is a per-agent fact ACP does not
 * expose: opencode's `available_commands_update` lists only its custom
 * commands, never its built-in `/compact`. So the affordance is gated by the
 * server-side per-agent `supportsManualCompaction` declaration
 * (`KNOWN_ACP_AGENTS`, `customAcpAgents`), and the bridge reports whatever the
 * agent does with the request: only an `end_turn` prompt counts as compacted,
 * every other stop reason or prompt rejection fails the turn with the agent's
 * own reason rather than being reported as a shrunk context.
 */
function startCompaction(session: AcpThreadSession): void {
  session.activePromptKind = "compaction";
  emitForSession(session, ACP_COMPACTION_STARTED_METHOD, {
    threadId: session.bbThreadId,
  });

  const finish = (outcome: Record<string, unknown>): void => {
    emitForSession(session, ACP_COMPACTION_COMPLETED_METHOD, {
      threadId: session.bbThreadId,
      ...outcome,
    });
    session.activePromptKind = null;
    session.turnSettled = undefined;
  };

  session.turnSettled = session.connection
    .request({
      method: "session/prompt",
      params: {
        sessionId: session.providerThreadId,
        prompt: [{ type: "text", text: "/compact" }],
      },
      resultSchema: acpPromptResultSchema,
    })
    .then((result) => {
      finish(
        result.stopReason === "end_turn"
          ? { status: "completed" }
          : result.stopReason === "cancelled"
            ? { status: "interrupted" }
            : {
                status: "failed",
                error: `Agent stopped compaction: ${result.stopReason}`,
              },
      );
    })
    .catch((error: unknown) => {
      finish({
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

// ---------------------------------------------------------------------------
// Agent inbound traffic
// ---------------------------------------------------------------------------

function handleAgentRequest(
  session: AcpThreadSession,
  method: string,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  switch (method) {
    case "session/request_permission":
      handlePermissionRequest(session, params, responder);
      return;
    case "fs/read_text_file":
      void handleFsReadTextFile(params, responder);
      return;
    case "fs/write_text_file":
      void handleFsWriteTextFile(session, params, responder);
      return;
    default:
      responder.error(-32601, `Unsupported ACP client method "${method}"`);
  }
}

function handleAgentNotification(
  session: AcpThreadSession,
  method: string,
  params: unknown,
): void {
  if (method !== "session/update") {
    return;
  }
  if (session.stopping) {
    return;
  }
  const parsed = acpSessionNotificationParamsSchema.safeParse(params);
  if (!parsed.success) {
    return;
  }
  if (session.loading) {
    if (
      parsed.data.sessionId === session.loadingSessionId &&
      parsed.data.update.sessionUpdate === "usage_update"
    ) {
      const usageUpdate = acpUsageUpdateSchema.safeParse(parsed.data.update);
      if (usageUpdate.success) {
        session.pendingLoadUsageUpdate = usageUpdate.data;
      }
    }
    return;
  }
  if (
    session.providerThreadId !== "" &&
    parsed.data.sessionId !== session.providerThreadId
  ) {
    return;
  }
  emitForSession(session, ACP_UPDATE_METHOD, {
    threadId: session.bbThreadId,
    update: parsed.data.update,
  });
}

// ---------------------------------------------------------------------------
// Runtime command handling
// ---------------------------------------------------------------------------

type DecodedAcpBridgeRequest =
  | { kind: "request"; request: AcpBridgeCommand & { id: string | number } }
  | { kind: "unknown-method"; id: string | number; method: string }
  | {
      kind: "invalid-params";
      id: string | number;
      method: string;
      issues: string;
    }
  | { kind: "ignored" };

function decodeAcpBridgeJsonRpcRequest(raw: unknown): DecodedAcpBridgeRequest {
  const envelope = bridgeRequestEnvelopeSchema.safeParse(raw);
  if (!envelope.success || envelope.data.id === undefined) {
    return { kind: "ignored" };
  }
  const command = acpBridgeCommandSchema.safeParse({
    method: envelope.data.method,
    params: envelope.data.params ?? {},
  });
  if (command.success) {
    return {
      kind: "request",
      request: { ...command.data, id: envelope.data.id },
    };
  }
  // Reply, never drop (#853): a silently dropped request is an undebuggable
  // 30-second timeout on the runtime side.
  if (
    !(acpBridgeCommandMethodValues as readonly string[]).includes(
      envelope.data.method,
    )
  ) {
    return {
      kind: "unknown-method",
      id: envelope.data.id,
      method: envelope.data.method,
    };
  }
  return {
    kind: "invalid-params",
    id: envelope.data.id,
    method: envelope.data.method,
    issues: command.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; "),
  };
}

/**
 * A lazy (background) refresh never starts a discovery session: it answers from
 * the profile's cheap list CLI, or fails so the caller keeps its catalog.
 * Returns true when it replied; false when the profile has no list CLI (or the
 * request is not lazy) and the caller must run the full probe.
 */
async function respondWithLazyModelList(
  id: string | number,
  params: AcpModelListParams,
): Promise<boolean> {
  if (params.lazy !== true || !params.agent?.discoveryListCommand) {
    return false;
  }
  const models = await loadLazyModels({
    list: params.agent.discoveryListCommand,
    cwd: params.agent.cwd ?? process.cwd(),
    env: {
      ...withoutBridgeRuntimeEnv(process.env),
      ...(params.agent.envVars ?? {}),
    },
    timeoutMs: MODEL_LIST_TIMEOUT_MS,
  });
  sendResult(id, {
    ...splitPrimaryModels(
      applyConfiguredReasoningToModels(models, {
        reasoningCli: params.reasoningCli,
        nativeReasoning: params.nativeReasoning,
      }),
      params.primaryModels,
    ),
    detail: "basic",
  });
  return true;
}

async function handleModelList(
  id: string | number,
  params: AcpModelListParams,
): Promise<void> {
  // Prefer ACP-native discovery when the profile asked for it: that path
  // probes per-model `thought_level` (OpenCode variants). A Cursor-style list
  // CLI with a select flag never sets `agent`, so it still uses the catalog.
  // If the throwaway session fails, fall through to the list CLI when present.
  // A lazy (background) refresh never starts that session when the profile
  // has a cheap list CLI; see respondWithLazyModelList.
  if (await respondWithLazyModelList(id, params)) return;
  const sessionDiscoveredModels = params.agent
    ? await loadSessionDiscoveredModels(
        params.agent,
        params.reasoningProbePriorityModelIds,
        params.parameterizedModelPicker,
      )
    : null;
  if (sessionDiscoveredModels) {
    sendResult(id, {
      ...splitPrimaryModels(
        applyConfiguredReasoningToModels(sessionDiscoveredModels.models, {
          reasoningCli: params.reasoningCli,
          nativeReasoning: params.nativeReasoning,
        }),
        params.primaryModels,
      ),
      ...(sessionDiscoveredModels.acpMode
        ? { acpMode: sessionDiscoveredModels.acpMode }
        : {}),
    });
    return;
  }
  const catalog = params.listCommand
    ? await loadAgentModelCatalog(params.listCommand)
    : null;
  if (catalog) {
    sendResult(
      id,
      splitPrimaryModels(
        applyConfiguredReasoningToModels(catalog.models, {
          reasoningCli: params.reasoningCli,
          nativeReasoning: params.nativeReasoning,
        }),
        params.primaryModels,
      ),
    );
    return;
  }
  sendResult(id, {
    models: [
      applyConfiguredReasoningToModel(ACP_DEFAULT_MODEL, {
        reasoningCli: params.reasoningCli,
        nativeReasoning: params.nativeReasoning,
      }),
    ],
    selectedOnlyModels: [],
  });
}

/**
 * Resolve the agent launch profile a request carries in
 * `providerOptions.acpLaunchSpec`. Session construction cannot proceed
 * without it, so absence is INVALID_PARAMS (replied by the caller).
 */
function decodeLaunchProfile(
  providerOptions: Record<string, unknown> | undefined,
  cwd?: string,
): AcpAgentProfile | null {
  const launchSpec = hostDaemonAcpLaunchSpecSchema.safeParse(
    providerOptions?.["acpLaunchSpec"],
  );
  if (!launchSpec.success) {
    return null;
  }
  const profile = acpProfileFromLaunchSpec(launchSpec.data, ACP_CANONICAL_PROVIDER_ID);
  return profile.cwd === undefined && cwd ? { ...profile, cwd } : profile;
}

const acpProviderOptionsSchema = z
  .object({
    /**
     * Environment-level extra write roots. Rides the opaque provider-options
     * bag (packed by the registry) because the wire has no core
     * field for it — same delivery as the ACP launch spec.
     */
    additionalWorkspaceWriteRoots: z.array(z.string()).optional(),
    /**
     * The agent's dialect: which vendor side channels this bridge should
     * read for it. Packed next to the launch spec for Cursor so family-id
     * selection can strip the `cursor-` prefix.
     */
    acpDialect: z.string().min(1).optional(),
    /** Enables an agent's separate model configuration options. */
    parameterizedModelPicker: z.boolean().optional(),
    /** Bare model ids shown before the collapsed "More models" pool. */
    primaryModels: z.array(z.string().min(1)).optional(),
    /** Model ids to probe first during bounded native discovery. */
    reasoningProbePriorityModelIds: z.array(z.string().min(1)).optional(),
  })
  .passthrough();

interface AcpModelPickerOptions {
  parameterizedModelPicker: boolean;
  primaryModels?: string[];
  reasoningProbePriorityModelIds: string[];
}

function decodeAcpModelPickerOptions(
  providerOptions: Record<string, unknown> | undefined,
): AcpModelPickerOptions {
  const parsed = acpProviderOptionsSchema.parse(providerOptions ?? {});
  return {
    parameterizedModelPicker: parsed.parameterizedModelPicker === true,
    ...(parsed.primaryModels === undefined
      ? {}
      : { primaryModels: [...parsed.primaryModels] }),
    reasoningProbePriorityModelIds: [
      ...(parsed.reasoningProbePriorityModelIds ?? []),
    ],
  };
}

function decodeDialectId(
  providerOptions: Record<string, unknown> | undefined,
): string | undefined {
  return acpProviderOptionsSchema.parse(providerOptions ?? {}).acpDialect;
}

function decodeAdditionalWorkspaceWriteRoots(
  providerOptions: Record<string, unknown> | undefined,
): string[] {
  return (
    acpProviderOptionsSchema.parse(providerOptions ?? {})
      .additionalWorkspaceWriteRoots ?? []
  );
}

function isCursorMaintenanceTarget(params: {
  providerId: string;
  providerOptions?: Record<string, unknown>;
}): boolean {
  if (params.providerId === "acp-cursor" || params.providerId === "cursor") {
    return true;
  }
  return isCursorLaunchCommand(
    decodeLaunchProfile(params.providerOptions)?.agentCommand.command,
  );
}

async function handleAcpProviderMaintenance(
  request: Extract<
    AcpBridgeCommand,
    {
      method:
        | "provider/health"
        | "provider/usage"
        | "provider/installation/status"
        | "provider/installation/run";
    }
  >,
): Promise<unknown> {
  const profile = decodeLaunchProfile(request.params.providerOptions, request.params.cwd);
  const launch = {
    command: profile?.agentCommand.command ?? null,
    ...(profile?.cwd === undefined ? {} : { cwd: profile.cwd }),
    ...(profile?.env === undefined ? {} : { env: profile.env }),
  };
  if (isCursorMaintenanceTarget(request.params)) {
    switch (request.method) {
      case "provider/health":
        return getCursorProviderHealth({}, launch);
      case "provider/usage":
        return getCursorProviderUsage();
      case "provider/installation/status":
        return getCursorProviderInstallationStatus();
      case "provider/installation/run":
        return getCursorProviderInstallationRun(request.params.action);
    }
  }
  if (request.method === "provider/health") {
    return getGenericAcpProviderHealth(launch);
  }
  return { supported: false };
}

async function handleRequest(
  request: AcpBridgeCommand & { id: string | number },
): Promise<void> {
  switch (request.method) {
    case "initialize":
      // The canonical handshake (@zana-ai/zcc-provider-bridge-protocol): the bridge
      // reports the session-behavior facts its own code implements. fork is
      // "tip" — ACP session/fork clones whole sessions and each agent's
      // support is verified per session at agent initialize. sessionRestore
      // stays false at the handshake; sessions that negotiate loadSession
      // report sessionRestorable per session. Compaction is not a handshake
      // fact: the `/compact` affordance is gated per agent by the server-side
      // `supportsManualCompaction` declaration (the agents this bridge serves
      // differ on it), and the per-turn honesty lives in `startCompaction`,
      // which fails the turn legibly for an agent that advertises no
      // `compact` command.
      // The `ok` field is the bridge's historical shape.
      // Typed so a capability rename cannot silently degrade this bridge:
      // an unrenamed key would be missing from InitializeResult, not
      // defaulted false.
      const result: InitializeResult = {
        ok: true,
        protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
        capabilities: {
          sessionRestore: false,
          threadArchive: false,
          threadRename: false,
          threadGoalClear: false,
          backgroundTaskStop: false,
          threadSettings: true,
          fork: "tip",
          approvalEnforcedBy: "runtime",
          grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
          steerMode: "queue",
          skills: { configure: true },
        },
      };
      sendResult(request.id, result);
      return;

    case "model/list":
      // model/list carries the launch spec in providerOptions. A missing or
      // invalid spec degrades to the synthetic default entry — model listing
      // stays resilient rather than failing the picker.
      await handleModelList(
        request.id,
        buildAcpModelListParams(
          decodeLaunchProfile(request.params.providerOptions, request.params.cwd),
          {
            ...decodeAcpModelPickerOptions(request.params.providerOptions),
            ...(request.params.lazy === true ? { lazy: true } : {}),
          },
        ),
      );
      return;

    case "provider/health":
    case "provider/usage":
    case "provider/installation/status":
    case "provider/installation/run":
      sendResult(request.id, await handleAcpProviderMaintenance(request));
      return;

    case "thread/start":
    case "thread/resume":
    case "thread/fork": {
      if (request.params.sessionKind === "automated") {
        // Generic ACP launch specifications cannot prove isolated plugin and MCP
        // configuration. Reject before discovery or process spawn.
        sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
          "Automated ACP sessions are unsupported because isolated configuration cannot be verified",
        );
        return;
      }
      if (
        request.method === "thread/fork" &&
        request.params.sourceProviderCheckpointId !== undefined
      ) {
        // ACP session/fork clones whole sessions; a fork:"tip" bridge rejects
        // checkpoint forks instead of cloning history the zcc timeline does
        // not show.
        sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.FORK_CHECKPOINT_UNSUPPORTED,
          "ACP session/fork cannot fork at a checkpoint; only tip forks are supported",
        );
        return;
      }
      const params = request.params;
      const profile = decodeLaunchProfile(params.options.providerOptions);
      if (profile === null) {
        sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
          `Invalid params for "${request.method}": options.providerOptions.acpLaunchSpec is required by the ACP bridge`,
        );
        return;
      }
      const modelPicker = decodeAcpModelPickerOptions(
        params.options.providerOptions,
      );
      const sessionParams = buildAcpSessionParams({
        additionalWorkspaceWriteRoots: decodeAdditionalWorkspaceWriteRoots(
          params.options.providerOptions,
        ),
        dialectId: decodeDialectId(params.options.providerOptions),
        cwd: params.cwd,
        dynamicTools: params.dynamicTools,
        mcpServers: params.mcpServers,
        options: {
          ...params.options,
          skillRoots: configuredSkillRoots ?? undefined,
        },
        parameterizedModelPicker: modelPicker.parameterizedModelPicker,
        profile,
        providerLabel: profile.displayName,
        threadId: params.threadId,
      });
      const session = await startAgentSession(
        request.method === "thread/resume"
          ? {
              kind: "resume",
              params: sessionParams,
              resumeProviderThreadId: request.params.providerThreadId,
              ...(request.params.requireNativeLoad === true
                ? { requireNativeLoad: true }
                : {}),
            }
          : request.method === "thread/fork"
            ? {
                kind: "fork",
                params: sessionParams,
                sourceProviderThreadId: request.params.sourceProviderThreadId,
              }
            : { kind: "start", params: sessionParams },
      );
      sendResult(request.id, {
        providerThreadId: session.providerThreadId,
        sessionRestorable: session.supportsLoadSession,
        ...(request.method === "thread/resume" &&
        request.params.requireNativeLoad === true
          ? { nativeLoaded: session.nativeLoaded === true }
          : {}),
      });
      return;
    }

    case "turn/start": {
      // Requests resolve the session by zcc threadId: a resume fallback
      // replaces the provider session id, but the zcc thread stays the stable
      // handle.
      const params = request.params;
      let session = sessionsByBbThreadId.get(params.threadId);
      if (!session || session.stopping) {
        sendError(request.id, -32000, "No active ACP session");
        return;
      }
      if (session.activePromptKind !== null) {
        sendError(request.id, -32000, "A turn is already active");
        return;
      }
      session = await reconcileSessionPolicy(session, params.options);
      // Apply a model, effort, or service tier the host changed since the last
      // turn before the input is accepted: a model the agent refuses fails the
      // turn without leaving an accepted-input correlation behind.
      const profile = decodeLaunchProfile(params.options.providerOptions);
      if (profile !== null) {
        await reconcileAcpNativeSelection(
          session,
          buildAcpModelSelectionParam(
            profile,
            params.options,
            decodeAcpModelPickerOptions(params.options.providerOptions)
              .parameterizedModelPicker,
            decodeDialectId(params.options.providerOptions),
          ).modelSelection,
          profile.nativeReasoning,
        );
      }
      // Accepted-input correlation (turn/input/accepted): queue onto the
      // translator so its onTurnStart drains it into the opening turn; a
      // still-open translator turn gets the event immediately instead.
      sendThreadDeltas(session.bbThreadId, [
        { kind: "input.accepted", clientRequestId: params.clientRequestId },
      ]);
      const requestedMode =
        typeof params.options.providerOptions?.acpMode === "string"
          ? params.options.providerOptions.acpMode
          : undefined;
      session.configOptions = await selectAcpNativeMode({
        connection: session.connection,
        sessionId: session.providerThreadId,
        configOptions: session.configOptions,
        acpMode: requestedMode,
      });
      session.acpMode = requestedMode;
      // A standalone builtin `/compact` mention is zcc's manual-compaction
      // request, not model input: it runs the agent's own compaction command
      // instead of becoming a prompt.
      if (isStandaloneBuiltinCompactCommand(params.input)) {
        startCompaction(session);
      } else {
        runTurn(session, params.input, params.options);
      }
      sendResult(request.id, { threadId: params.threadId });
      return;
    }

    case "turn/steer": {
      const params = request.params;
      const session = sessionsByBbThreadId.get(params.threadId);
      if (!session || session.stopping) {
        sendError(request.id, -32000, "No active ACP session");
        return;
      }
      if (session.activePromptKind !== "turn") {
        sendError(
          request.id,
          ACP_BRIDGE_NO_ACTIVE_TURN_ERROR_CODE,
          "No active turn to steer",
        );
        return;
      }
      // A steer joins the active turn once the cancelled prompt settles; its
      // acceptance is emitted when the re-prompt is sent, not before.
      session.queuedInputs.push({
        input: params.input,
        options: params.options,
        clientRequestId: params.clientRequestId,
      });
      requestSteerCancel(session);
      sendResult(request.id, { threadId: params.threadId });
      return;
    }

    case "thread/settings": {
      sendResult(request.id, await applyThreadSettings(request.params));
      return;
    }

    case "thread/stop": {
      const session = sessionsByBbThreadId.get(request.params.threadId);
      if (session) {
        if (request.params.intent === "release") {
          releaseSession(session);
        } else {
          await stopSession(session);
        }
      }
      sendResult(request.id, { ok: true });
      return;
    }

    case "thread/discard":
      // ACP agents have no provider-side thread to delete; discard succeeds
      // as a noop.
      sendResult(request.id, { ok: true });
      return;

    case "skills/configure":
      configuredSkillRoots = request.params.roots.map((root) => ({
        id: root.id,
        skillDirectoryRootPath: root.path,
        skills: root.skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
        })),
      }));
      sendResult(request.id, { ok: true });
      return;
  }
}

function handleParsedMessage(parsed: unknown): void {
  const response = decodeBridgeJsonRpcResponse(parsed);
  if (response && nativeToolDecisionTracker.handle(response)) {
    return;
  }
  if (response && typeof response.id === "number") {
    const pending = pendingRuntimeRequests.get(response.id);
    if (pending) {
      pendingRuntimeRequests.delete(response.id);
      pending(response);
      return;
    }
  }

  const decoded = decodeAcpBridgeJsonRpcRequest(parsed);
  if (decoded.kind === "ignored") {
    return;
  }
  if (decoded.kind === "unknown-method") {
    sendError(
      decoded.id,
      BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
      `Unknown method "${decoded.method}"`,
    );
    return;
  }
  if (decoded.kind === "invalid-params") {
    sendError(
      decoded.id,
      BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
      `Invalid params for "${decoded.method}": ${decoded.issues}`,
    );
    return;
  }
  runBridgeRequest({ request: decoded.request, handleRequest, sendError });
}

export const handleLine = createBridgeLineHandler({ handleParsedMessage });

async function stopAllSessions(): Promise<void> {
  await Promise.all(
    Array.from(sessionsByBbThreadId.values()).map((session) =>
      stopSession(session),
    ),
  );
  const dynamicToolBridge = dynamicToolBridgePromise
    ? await dynamicToolBridgePromise.catch(() => null)
    : null;
  await new Promise<void>((resolveClose) => {
    if (!dynamicToolBridge) {
      resolveClose();
      return;
    }
    dynamicToolBridge.server.close(() => resolveClose());
  });
  await new Promise<void>((resolveClose) => {
    if (!dynamicToolBridge) {
      resolveClose();
      return;
    }
    dynamicToolBridge.httpServer.close(() => resolveClose());
  });
}

// The bridge re-executes its own artifact as the MCP server child that
// exposes zcc's dynamic tools to the ACP agent (`node <artifact> --mcp-stdio`).
// That is a different program, not this bridge starting itself: the bootstrap
// imports the artifact without the flag, so importing it starts nothing.
if (process.argv.includes("--mcp-stdio")) {
  runAcpDynamicToolMcpServer();
}

/** How long shutdown waits for in-flight Windows tree kills; below the 4 s exit deadline. */
const SHUTDOWN_TREE_KILL_WAIT_MS = 3000;

let bridgeStopping = false;
function shutdownBridge(): void {
  if (bridgeStopping) return;
  bridgeStopping = true;
  stopDiscoverySessionCleanups();
  // A discovery agent still running must be killed here: the worker is one
  // short-lived process per command, so nothing else would stop its tree.
  for (const connection of [...liveDiscoveryConnections]) {
    try {
      void connection.kill();
    } catch {
      // Already gone.
    }
  }
  // Exit through Node's lifecycle so owned in-flight CLI probes are reaped.
  // Keep a wedged MCP connection below the host's five-second kill deadline.
  const deadline = setTimeout(() => process.exit(0), 4000);
  deadline.unref();
  void stopAllSessions()
    .catch(() => undefined)
    // Exiting first abandons a running `taskkill /T`, which leaves the agent's
    // shell and node children orphaned.
    .then(() => experimental_waitForProcessTreeKills(SHUTDOWN_TREE_KILL_WAIT_MS))
    .catch(() => undefined)
    .finally(() => {
      clearTimeout(deadline);
      process.exit(0);
    });
}


export const experimental_providerBridge = experimental_defineProviderBridge({
  handleLine,
  onClose: shutdownBridge,
  onSigterm: shutdownBridge,
  onSigint: shutdownBridge,
});
