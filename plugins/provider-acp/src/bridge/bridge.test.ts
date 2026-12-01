import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStandaloneBuiltinCompactCommandInput } from "@zana-ai/zcc-domain/thread-runtime";
import type { DynamicTool, ReasoningLevel } from "@zana-ai/zcc-domain/thread-runtime";
import {
  captureBridgeJsonRpcOutput,
  assembleCapturedThreadEvents,
  type BridgeJsonRpcOutputMessage,
  type CapturedBridgeJsonRpcOutput,
} from "@zana-ai/zcc-provider-bridge-protocol/testing";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION } from "@zana-ai/zcc-provider-bridge-protocol";
import { handleLine } from "./bridge.js";
import {
  resetDiscoverySessionCleanupsForTest,
  stopDiscoverySessionCleanups,
} from "./discovery-session-cleanup.js";
import { ACP_BRIDGE_NO_ACTIVE_TURN_ERROR_CODE } from "../bridge-protocol.js";
import { ACP_BRIDGE_MCP_SERVER_NAME } from "./tool-proxy-mcp.js";
import * as cursorMaintenance from "./cursor-maintenance.js";

const FAKE_AGENT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "fake-acp-agent.mjs",
);

let output: CapturedBridgeJsonRpcOutput;
let workspaceDir: string;
let nextThreadSerial = 0;
const startedProviderThreadIds: string[] = [];
const launchedOptions = new Map<string, ReturnType<typeof executionOptions>>();
let nextRequestId = 1;
const realSetTimeout = setTimeout;

function requestId(): number {
  nextRequestId += 1;
  return nextRequestId;
}

function sendRequest(method: string, params: object): number {
  const id = requestId();
  handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  return id;
}

async function waitFor<T>(
  resolveValue: () => T | undefined,
  description: string,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = resolveValue();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${description}`);
    }
    await new Promise((resolveTick) => setTimeout(resolveTick, 20));
  }
}

async function waitForFileWithRealTimer(path: string, expectedContent?: string | ((content: string) => boolean)): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    // The client fs/write is not atomic: the file exists before its content is
    // fully flushed. Existence alone races an empty read under load, so when a
    // caller cares about the content, poll until it matches.
    if (existsSync(path)) {
      if (expectedContent === undefined) return;
      try {
        const content = readFileSync(path, "utf8");
        if (typeof expectedContent === "function" ? expectedContent(content) : content === expectedContent) return;
      } catch {
        // transient read during the write — keep polling
      }
    }
    await new Promise((resolveTick) => realSetTimeout(resolveTick, 20));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

function findResponse(id: number): BridgeJsonRpcOutputMessage | undefined {
  return output.messages.find((message) => message.id === id);
}

async function waitForResponse(
  id: number,
): Promise<BridgeJsonRpcOutputMessage> {
  return waitFor(() => findResponse(id), `response ${id}`);
}

function notifications(method: string): BridgeJsonRpcOutputMessage[] {
  return output.messages.filter((message) => message.method === method);
}

/**
 * The canonical thread events the bridge's output assembles to, oldest first.
 * The bridge emits `thread/delta` notifications; every session-scoped
 * assertion runs the full capture through a real runtime delta assembler
 * (the exact translation the bridge-protocol adapter performs). A fresh
 * assembler per call over the full ordered capture keeps ids deterministic.
 */
function threadEvents(): Record<string, unknown>[] {
  return assembleCapturedThreadEvents(
    output.messages,
    "acp",
  ) as unknown as Record<string, unknown>[];
}

function threadEventsOfType(type: string): Record<string, unknown>[] {
  return threadEvents().filter((event) => event.type === type);
}

/** The zcc thread id a provider session id belongs to. */
const bbThreadIdByProviderThreadId = new Map<string, string>();

function bbThreadIdFor(providerThreadId: string): string {
  const recorded = bbThreadIdByProviderThreadId.get(providerThreadId);
  if (recorded !== undefined) {
    return recorded;
  }
  // Sessions started with a raw request are only visible through the identity
  // the bridge announced for them.
  for (const message of notifications("thread/identity")) {
    const params = message.params;
    if (
      typeof params === "object" &&
      params !== null &&
      !Array.isArray(params) &&
      params.providerThreadId === providerThreadId &&
      typeof params.threadId === "string"
    ) {
      return params.threadId;
    }
  }
  throw new Error(`No bb thread id recorded for ${providerThreadId}`);
}

const CLIENT_REQUEST_ID = "creq_abcdefghjk";

function executionOptions(args: {
  permissionMode?: "accept-edits" | "full";
  permissionEscalation?: "ask" | "deny" | null;
  envVars?: Record<string, string>;
  instructions?: string;
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: "default" | "fast";
  providerOptions?: Record<string, unknown>;
}): Record<string, unknown> {
  const permissionMode = args.permissionMode ?? "full";
  return {
    ...(permissionMode === "full"
      ? {
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        }
      : {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: args.permissionEscalation ?? "ask",
        }),
    ...(args.envVars ? { envVars: args.envVars } : {}),
    ...(args.instructions ? { instructions: args.instructions } : {}),
    ...(args.model ? { model: args.model } : {}),
    ...(args.reasoningLevel ? { reasoningLevel: args.reasoningLevel } : {}),
    ...(args.serviceTier ? { serviceTier: args.serviceTier } : {}),
    ...(args.providerOptions ? { providerOptions: args.providerOptions } : {}),
  };
}

interface AgentLaunchArgs {
  dialectId?: string;
  parameterizedModelPicker?: boolean;
  agent?: { command: string; args: string[] };
  envVars?: Record<string, string>;
  /** `listArgs` the agent binary itself understands (see the fake agent). */
  modelListArgs?: string[];
  selectFlag?: string;
  discoverySessionCleanup?: { command: string; args: string[] };
  discoveryListCommand?: { command: string; args: string[] };
  primaryModels?: string[];
  reasoningProbePriorityModelIds?: string[];
  modelPickerPrimaryModels?: string[];
  reasoningCli?: {
    flag: string;
    supportedLevels: ReasoningLevel[];
    levelValues?: Partial<Record<ReasoningLevel, string>>;
    defaultLevel?: ReasoningLevel;
  };
  nativeReasoning?: {
    configId: string;
    supportedLevels: ReasoningLevel[];
    levelValues?: Partial<Record<ReasoningLevel, string>>;
    defaultLevel?: ReasoningLevel;
  };
  permissionCli?: {
    full?: string[];
    workspaceWrite?: string[];
    readonly?: string[];
    insertAfterArgs?: number;
  };
}

/**
 * The ACP launch spec a request carries in `options.providerOptions`; the
 * bridge derives the agent command, model discovery, and every CLI flag set
 * from it.
 */
function acpLaunchSpec(args: AgentLaunchArgs): Record<string, unknown> {
  const agent = args.agent ?? {
    command: process.execPath,
    args: [FAKE_AGENT_PATH],
  };
  return {
    displayName: "Fake ACP",
    command: agent.command,
    args: agent.args,
    env: args.envVars ?? {},
    ...(args.modelListArgs
      ? {
          modelCli: {
            // The bridge runs the agent binary itself for model discovery, so
            // the list args replace the launch args entirely.
            listArgs: [...agent.args, ...args.modelListArgs],
            ...(args.selectFlag ? { selectFlag: args.selectFlag } : {}),
            primaryModels: args.primaryModels ?? [],
          },
        }
      : {}),
    ...(args.discoverySessionCleanup
      ? { discoverySessionCleanup: args.discoverySessionCleanup }
      : {}),
    ...(args.discoveryListCommand
      ? { discoveryListCommand: args.discoveryListCommand }
      : {}),
    ...(args.reasoningCli ? { reasoningCli: args.reasoningCli } : {}),
    ...(args.nativeReasoning ? { nativeReasoning: args.nativeReasoning } : {}),
    ...(args.permissionCli ? { permissionCli: args.permissionCli } : {}),
  };
}

/**
 * The `providerOptions` a turn carries so the bridge can recompute the agent's
 * model selection from that turn's execution options (the runtime sends the
 * launch spec with every request).
 */
function launchProviderOptions(
  args: AgentLaunchArgs,
): Record<string, unknown> {
  return {
    ...(args.dialectId ? { acpDialect: args.dialectId } : {}),
    ...(args.parameterizedModelPicker === true
      ? { parameterizedModelPicker: true }
      : {}),
    acpLaunchSpec: acpLaunchSpec(args),
  };
}

interface StartThreadArgs extends AgentLaunchArgs {
  permissionMode?: "accept-edits" | "full";
  permissionEscalation?: "ask" | "deny" | null;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  mcpServers?: Record<string, unknown>[];
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: "default" | "fast";
  additionalWorkspaceWriteRoots?: string[];
  acpMode?: string;
  providerId?: string;
  sessionKind?: "automated";
}

async function startThread(args?: StartThreadArgs): Promise<{
  bbThreadId: string;
  providerThreadId: string;
}> {
  nextThreadSerial += 1;
  const bbThreadId = `thread-${nextThreadSerial}`;
  const id = sendRequest("thread/start", {
    providerId: args?.providerId ?? "fake",
    threadId: bbThreadId,
    cwd: workspaceDir,
    instructionMode: "append",
    options: executionOptions({
      ...args,
      providerOptions: {
        ...(args?.dialectId ? { acpDialect: args.dialectId } : {}),
        ...(args?.parameterizedModelPicker === true
          ? { parameterizedModelPicker: true }
          : {}),
        ...(args?.reasoningProbePriorityModelIds
          ? {
              reasoningProbePriorityModelIds:
                args.reasoningProbePriorityModelIds,
            }
          : {}),
        ...(args?.modelPickerPrimaryModels
          ? { primaryModels: args.modelPickerPrimaryModels }
          : {}),
        acpLaunchSpec: acpLaunchSpec(args ?? {}),
        ...(args?.additionalWorkspaceWriteRoots
          ? {
              additionalWorkspaceWriteRoots: args.additionalWorkspaceWriteRoots,
            }
          : {}),
        ...(args?.acpMode ? { acpMode: args.acpMode } : {}),
      },
    }),
    ...(args?.dynamicTools ? { dynamicTools: args.dynamicTools } : {}),
    ...(args?.mcpServers ? { mcpServers: args.mcpServers } : {}),
    ...(args?.sessionKind ? { sessionKind: args.sessionKind } : {}),
  });
  const response = await waitForResponse(id);
  if (response.error) {
    throw new Error(`thread/start failed: ${response.error.message}`);
  }
  const result = response.result;
  if (
    typeof result !== "object" ||
    result === null ||
    Array.isArray(result) ||
    typeof result.providerThreadId !== "string"
  ) {
    throw new Error("thread/start did not return a providerThreadId");
  }
  launchedOptions.set(result.providerThreadId, executionOptions(args ?? {}));
  startedProviderThreadIds.push(result.providerThreadId);
  bbThreadIdByProviderThreadId.set(result.providerThreadId, bbThreadId);
  return { bbThreadId, providerThreadId: result.providerThreadId };
}

async function stopThread(providerThreadId: string): Promise<void> {
  const id = sendRequest("thread/stop", {
    threadId: bbThreadIdFor(providerThreadId),
    providerThreadId,
    intent: "interrupt",
    activeTurnId: null,
  });
  await waitForResponse(id);
}

/** Send a turn request in the canonical shape, keyed by provider session id. */
/** Send `model/list` with the launch spec the bridge derives everything from. */
function sendModelList(
  args: AgentLaunchArgs & {
    modelLines?: string;
    cwd?: string;
    lazy?: boolean;
  } = {},
): number {
  const { modelLines, cwd, lazy, ...launch } = args;
  return sendRequest("model/list", {
    ...(cwd ? { cwd } : {}),
    ...(lazy === true ? { lazy: true } : {}),
    providerOptions: {
      ...(launch.dialectId ? { acpDialect: launch.dialectId } : {}),
      ...(launch.parameterizedModelPicker === true
        ? { parameterizedModelPicker: true }
        : {}),
      ...(launch.reasoningProbePriorityModelIds
        ? {
            reasoningProbePriorityModelIds:
              launch.reasoningProbePriorityModelIds,
          }
        : {}),
      ...(launch.modelPickerPrimaryModels
        ? { primaryModels: launch.modelPickerPrimaryModels }
        : {}),
      acpLaunchSpec: acpLaunchSpec(
        modelLines === undefined
          ? launch
          : {
              ...launch,
              modelListArgs: launch.modelListArgs ?? ["--list-models"],
              envVars: {
                ...launch.envVars,
                FAKE_ACP_MODEL_LINES: modelLines,
              },
            },
      ),
    },
  });
}

function sendTurnRequest(
  method: "turn/start" | "turn/steer",
  providerThreadId: string,
  params: Record<string, unknown>,
): number {
  return sendRequest(method, {
    threadId: bbThreadIdFor(providerThreadId),
    providerThreadId,
    clientRequestId: CLIENT_REQUEST_ID,
    options: launchedOptions.get(providerThreadId) ?? executionOptions({}),
    ...params,
  });
}

/**
 * The composer's standalone builtin `/compact` mention, as a turn/start input:
 * zcc's manual-compaction request rides the ordinary turn path.
 */
function compactCommandInput(): unknown[] {
  return JSON.parse(
    JSON.stringify(createStandaloneBuiltinCompactCommandInput()),
  ) as unknown[];
}

/** Prompt texts the fake agent recorded, oldest first. */
function loggedAcpRequests(path: string): {
  method?: string;
  params?: Record<string, unknown>;
}[] {
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> });
}

function loggedPrompts(path: string): string[] {
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string);
}

async function waitForTurnCompleted(): Promise<Record<string, unknown>> {
  return waitFor(
    () => threadEventsOfType("turn/completed").at(-1),
    "turn/completed thread event",
  );
}

/** Run one follow-up turn with its own execution options; the last agent text. */
async function completeTurnWith(
  providerThreadId: string,
  text: string,
  options: Record<string, unknown>,
): Promise<string | undefined> {
  const completedBefore = threadEventsOfType("turn/completed").length;
  const turnId = sendTurnRequest("turn/start", providerThreadId, {
    input: [{ type: "text", text, mentions: [] }],
    options,
  });
  expect((await waitForResponse(turnId)).error).toBeUndefined();
  await waitFor(
    () =>
      threadEventsOfType("turn/completed").length > completedBefore
        ? true
        : undefined,
    "next turn/completed thread event",
  );
  return agentMessageTexts().at(-1);
}

/**
 * Assistant text as the runtime sees it: the agent-message items the
 * translator opened, with their streamed deltas applied.
 */
function agentMessageTexts(): string[] {
  const textsByItemId = new Map<string, string>();
  const order: string[] = [];
  const track = (itemId: string): void => {
    if (!textsByItemId.has(itemId)) {
      order.push(itemId);
      textsByItemId.set(itemId, "");
    }
  };
  for (const event of threadEvents()) {
    if (event.type === "item/agentMessage/delta") {
      const itemId = String(event.itemId);
      track(itemId);
      textsByItemId.set(
        itemId,
        (textsByItemId.get(itemId) ?? "") + String(event.delta ?? ""),
      );
      continue;
    }
    const item = event.item;
    if (
      event.type !== "item/completed" ||
      typeof item !== "object" ||
      item === null ||
      Array.isArray(item)
    ) {
      continue;
    }
    const typedItem = item as { id: string; type: string; text?: string };
    if (typedItem.type !== "agentMessage") {
      continue;
    }
    track(typedItem.id);
    textsByItemId.set(typedItem.id, typedItem.text ?? "");
  }
  return order.map((id) => textsByItemId.get(id) ?? "");
}

function callDynamicToolBridge(args: {
  callId: string;
  host: string;
  port: number;
  threadId: string;
  token: string;
  tool: string;
  toolArguments: Record<string, unknown>;
}): Promise<unknown> {
  return new Promise((resolveCall, rejectCall) => {
    const socket = createConnection({ host: args.host, port: args.port });
    let buffer = "";
    let settled = false;
    const rejectOnce = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      rejectCall(error);
    };
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(
        `${JSON.stringify({
          arguments: args.toolArguments,
          callId: args.callId,
          threadId: args.threadId,
          token: args.token,
          tool: args.tool,
        })}\n`,
      );
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }
      const line = buffer.slice(0, newlineIndex);
      socket.end();
      if (settled) {
        return;
      }
      settled = true;
      try {
        resolveCall(JSON.parse(line));
      } catch (error) {
        rejectCall(error);
      }
    });
    socket.on("error", rejectOnce);
    socket.on("end", () => {
      if (!settled) {
        rejectOnce(
          new Error("Dynamic tool bridge socket closed without a response"),
        );
      }
    });
  });
}

/** Wait for the bridge's native tool policy question and answer it. */
async function answerPolicy(
  decision: { action: "allow" } | { action: "deny"; reason: string },
): Promise<Record<string, unknown>> {
  const asked = await waitFor(
    () => output.messages.find((message) => message.method === "tool/policy/decide" && message.id !== undefined),
    "native tool policy request",
  );
  handleLine(JSON.stringify({ jsonrpc: "2.0", id: asked.id, result: decision }));
  return asked.params as Record<string, unknown>;
}

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-acp-bridge-test-"));
  output = captureBridgeJsonRpcOutput();
});

afterEach(async () => {
  for (const providerThreadId of startedProviderThreadIds.splice(0)) {
    await stopThread(providerThreadId);
  }
  vi.unstubAllEnvs();
  output.restore();
  // A stopped agent behind a cmd.exe shim ends through taskkill.exe on
  // Windows (about 1.5 s) and can hold the directory as its cwd until then.
  rmSync(workspaceDir, { recursive: true, force: true, maxRetries: 40, retryDelay: 100 });
});

describe("acp bridge", () => {
  it("answers initialize and lists grouped models without spawning an agent", async () => {
    const initializeId = sendRequest("initialize", {
      protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
      client: { name: "zcc", version: "1.0.0" },
    });
    expect((await waitForResponse(initializeId)).result).toMatchObject({
      protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
      capabilities: { fork: "tip", approvalEnforcedBy: "runtime" },
    });

    const modelListId = sendModelList({
      modelLines:
        "Available models\n\nauto - Auto\ngrouped-1-low - Grouped One Low\ngrouped-1 - Grouped One\ngrouped-1-high - Grouped One High",
      primaryModels: ["auto"],
    });
    const response = await waitForResponse(modelListId);
    expect(response.result).toMatchObject({
      models: [{ id: "auto", displayName: "Auto", isDefault: true }],
      selectedOnlyModels: [
        {
          id: "grouped-1",
          displayName: "Grouped One",
          isDefault: false,
          defaultReasoningEffort: "medium",
        },
      ],
    });
    const selectedOnly = (
      response.result as {
        selectedOnlyModels: {
          supportedReasoningEfforts: { reasoningEffort: string }[];
        }[];
      }
    ).selectedOnlyModels;
    expect(
      selectedOnly[0]?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["low", "medium", "high"]);
  });

  it("reports OpenCode health from the launch command instead of a Cursor-only noop", async () => {
    const healthId = sendRequest("provider/health", {
      providerId: "acp-opencode",
      providerOptions: {
        acpLaunchSpec: {
          displayName: "OpenCode",
          command: process.execPath,
          args: ["acp"],
          env: {},
        },
      },
    });
    expect((await waitForResponse(healthId)).result).toMatchObject({
      supported: true,
      health: { status: "ready" },
    });
  });

  it("checks the configured executable with its own cwd and environment", async () => {
    const command = join(workspaceDir, "health-wrapper");
    writeFileSync(command, '#!/bin/sh\n[ "$PWD" = "$EXPECTED_CWD" ] && [ "$AGENT_READY" = "yes" ] || exit 42\necho 1.2.3\n');
    chmodSync(command, 0o755);
    const configuredCwd = await import("node:fs/promises").then(fs => fs.realpath(workspaceDir));
    const providerOptions = { acpLaunchSpec: {
      displayName: "Custom", command, args: ["acp"], cwd: configuredCwd,
      env: { EXPECTED_CWD: configuredCwd, AGENT_READY: "yes" },
    } };
    const health = await waitForResponse(sendRequest("provider/health", {
      providerId: "acp-opencode", cwd: "/ignored-request-cwd", providerOptions,
    }));
    expect(health.result).toMatchObject({ health: { status: "ready", installedVersion: "1.2.3" } });
    writeFileSync(command, '#!/bin/sh\necho "missing wrapper dependency" >&2\nexit 127\n');
    const broken = await waitForResponse(sendRequest("provider/health", {
      providerId: "acp-opencode", providerOptions,
    }));
    expect(broken.result).toMatchObject({ health: { status: "unknown", statusMessage: expect.stringContaining("missing wrapper dependency") } });
  });

  it("uses the request cwd when the configured launch has no native cwd", async () => {
    const command = join(workspaceDir, "health-request-cwd");
    writeFileSync(command, `#!${process.execPath}\nif (process.cwd() !== process.env.EXPECTED_CWD) process.exit(42);\nconsole.log("2.3.4");\n`);
    chmodSync(command, 0o755);
    const cwd = await import("node:fs/promises").then(fs => fs.realpath(workspaceDir));
    const result = await waitForResponse(sendRequest("provider/health", {
      providerId: "custom-acp",
      cwd,
      providerOptions: { acpLaunchSpec: {
        displayName: "Custom", command, args: [], env: { EXPECTED_CWD: cwd },
      } },
    }));
    expect(result.result).toMatchObject({ health: { status: "ready", installedVersion: "2.3.4" } });
  });

  it("reports unsupported maintenance when no launch profile or dialect is configured", async () => {
    expect((await waitForResponse(sendRequest("provider/health", { providerId: "custom-acp" }))).result)
      .toEqual({ supported: false });
    expect((await waitForResponse(sendRequest("provider/usage", { providerId: "custom-acp" }))).result)
      .toEqual({ supported: false });
  });

  it("dispatches Cursor maintenance and preserves configured health launch context", async () => {
    const healthResult = { supported: false } as const;
    const usageResult = { supported: true, usage: { status: "unauthenticated" } } as const;
    const installResult: Awaited<ReturnType<typeof cursorMaintenance.getCursorProviderInstallationStatus>> = {
      executableName: "cursor-agent",
      executablePath: null,
      installed: false,
      installSource: "notInstalled",
      currentVersion: null,
      latestVersion: null,
      minimumSupportedVersion: null,
      npmPackageName: null,
      npmGlobalPackageVersion: null,
      installAction: null,
      needsUpdate: false,
      versionUnsupported: false,
    };
    const runResult = { available: false, message: "No update available" } as const;
    const health = vi.spyOn(cursorMaintenance, "getCursorProviderHealth").mockResolvedValue(healthResult);
    const usage = vi.spyOn(cursorMaintenance, "getCursorProviderUsage").mockResolvedValue(usageResult);
    const installation = vi.spyOn(cursorMaintenance, "getCursorProviderInstallationStatus")
      .mockResolvedValue(installResult);
    const run = vi.spyOn(cursorMaintenance, "getCursorProviderInstallationRun").mockResolvedValue(runResult);
    const launch = { command: "/configured/cursor-agent", cwd: workspaceDir, env: { HOME: workspaceDir } };
    const params = { providerId: "custom-acp", providerOptions: { acpLaunchSpec: {
      displayName: "Custom Cursor", args: [], ...launch,
    } } };
    try {
      for (const [method, result] of [
        ["provider/health", healthResult],
        ["provider/usage", usageResult],
        ["provider/installation/status", installResult],
        ["provider/installation/run", runResult],
      ] as const) {
        expect((await waitForResponse(sendRequest(method, { ...params, action: "update" }))).result).toEqual(result);
      }
      expect(health).toHaveBeenCalledWith({}, launch);
      expect(run).toHaveBeenCalledWith("update");
      expect(usage).toHaveBeenCalledOnce();
      expect(installation).toHaveBeenCalledOnce();
    } finally {
      health.mockRestore();
      usage.mockRestore();
      installation.mockRestore();
      run.mockRestore();
    }
  });

  it("acknowledges thread/discard without a live session", async () => {
    const response = await waitForResponse(
      sendRequest("thread/discard", {
        threadId: "thread-never-started",
        providerThreadId: "provider-thread-never-started",
      }),
    );
    expect(response.error).toBeUndefined();
    expect(response.result).toEqual({ ok: true });
  });

  it("answers a minimal model/list (no params) with the synthetic default", async () => {
    // The packaged-bridge smoke test sends `model/list` with empty params and
    // no agent binary on PATH; the bridge must still respond (not hang) so the
    // generic cross-bridge smoke contract holds.
    const modelListId = sendRequest("model/list", {});
    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [{ id: "acp-default", isDefault: true }],
      selectedOnlyModels: [],
    });
  });

  it("uses the CLI model list when a select flag makes it the discovery surface", async () => {
    const modelListId = sendModelList({
      // Cursor-style: effort lives in listed ids, so the list command wins
      // even though the agent could also answer session-discovery.
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      modelLines: "cli-model - CLI Model",
      selectFlag: "--model",
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [{ id: "cli-model", displayName: "CLI Model", isDefault: true }],
      selectedOnlyModels: [],
    });
  });

  it("probes ACP thought_level when a list CLI has no select flag", async () => {
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
      // OpenCode-shaped: `opencode models` lists bare ids, so a throwaway
      // ACP session must still run to read per-model thought_level.
      modelLines: "cli-model - CLI Model",
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
        },
        {
          id: "fake/strong",
          supportedReasoningEfforts: [
            { reasoningEffort: "none" },
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
            { reasoningEffort: "xhigh" },
          ],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  describe("lazy model list", () => {
    const printIds = (ids: string): { command: string; args: string[] } => ({
      command: process.execPath,
      args: ["-e", `process.stdout.write(${JSON.stringify(ids)})`],
    });

    it("lists basic models from the discovery CLI without starting a session", async () => {
      const requestLog = join(workspaceDir, "lazy-requests.log");
      const modelListId = sendModelList({
        lazy: true,
        envVars: { FAKE_ACP_MODEL_CONFIG: "1", FAKE_ACP_REQUEST_LOG: requestLog },
        discoveryListCommand: printIds("p/one\n\np/two\np/one\nnot a model\n"),
      });
      const response = await waitForResponse(modelListId);
      expect(response.error).toBeUndefined();
      const result = response.result as {
        detail?: string;
        models: Array<{ id: string; displayName: string; isDefault: boolean }>;
      };
      expect(result.detail).toBe("basic");
      expect(result.models.map((model) => model.id)).toEqual(["p/one", "p/two"]);
      expect(result.models.map((model) => model.displayName)).toEqual(["p/one", "p/two"]);
      expect(result.models.map((model) => model.isDefault)).toEqual([true, false]);
      // The fake agent logs every request it receives; it was never spawned.
      expect(existsSync(requestLog)).toBe(false);
    });

    it("fails instead of opening a session when the discovery CLI fails", async () => {
      const requestLog = join(workspaceDir, "lazy-fail-requests.log");
      const modelListId = sendModelList({
        lazy: true,
        envVars: { FAKE_ACP_MODEL_CONFIG: "1", FAKE_ACP_REQUEST_LOG: requestLog },
        discoveryListCommand: {
          command: process.execPath,
          args: ["-e", "process.exit(3)"],
        },
      });
      const response = await waitForResponse(modelListId);
      expect(response.error).toBeDefined();
      expect(existsSync(requestLog)).toBe(false);
    });

    it("fails when the discovery CLI lists nothing or is missing", async () => {
      const empty = sendModelList({
        lazy: true,
        envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
        discoveryListCommand: printIds("\n  \n"),
      });
      expect((await waitForResponse(empty)).error).toBeDefined();
      const missing = sendModelList({
        lazy: true,
        envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
        discoveryListCommand: {
          command: join(workspaceDir, "no-such-list-binary"),
          args: [],
        },
      });
      expect((await waitForResponse(missing)).error).toBeDefined();
    });

    it("does a full session discovery when lazy but the profile has no discovery CLI", async () => {
      const modelListId = sendModelList({
        lazy: true,
        envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      });
      const response = await waitForResponse(modelListId);
      expect(response.error).toBeUndefined();
      const result = response.result as { detail?: string; models: unknown[] };
      expect(result.detail).toBeUndefined();
      expect(result.models.length).toBeGreaterThan(0);
    });

    it("runs the CLI only for lazy requests; a full request still opens a session", async () => {
      const requestLog = join(workspaceDir, "full-requests.log");
      const modelListId = sendModelList({
        envVars: { FAKE_ACP_MODEL_CONFIG: "1", FAKE_ACP_REQUEST_LOG: requestLog },
        discoveryListCommand: printIds("cli/only\n"),
      });
      const response = await waitForResponse(modelListId);
      const result = response.result as { detail?: string; models: Array<{ id: string }> };
      expect(result.detail).toBeUndefined();
      expect(result.models.map((model) => model.id)).not.toContain("cli/only");
      expect(readFileSync(requestLog, "utf8")).toContain("session/new");
    });
  });

  describe("discovery session cleanup", () => {
    // `node -e` leaves extra argv entries at process.argv[1..], so the script
    // can log whatever the bridge substituted for `{sessionId}`.
    const recordScript =
      "require('fs').appendFileSync(process.argv[1], process.argv[2] + '\\n')";

    async function readLines(path: string): Promise<string[]> {
      return waitFor(() => {
        try {
          const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
          return lines.length > 0 ? lines : undefined;
        } catch {
          return undefined;
        }
      }, `cleanup log ${path}`);
    }

    it("closes the throwaway session and runs the cleanup command with the session id", async () => {
      const cleanupLog = join(workspaceDir, "cleanup.log");
      const requestLog = join(workspaceDir, "cleanup-requests.log");
      const modelListId = sendModelList({
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
          CLEANUP_CASE: "invoked",
        },
        discoverySessionCleanup: {
          command: process.execPath,
          args: ["-e", recordScript, cleanupLog, "{sessionId}"],
        },
      });
      expect((await waitForResponse(modelListId)).result).toMatchObject({
        models: expect.any(Array),
      });
      const [line] = await readLines(cleanupLog);
      expect(line).toMatch(/^fake-sess-\d+$/u);
      const requests = readFileSync(requestLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((entry) => JSON.parse(entry) as { method?: string; params?: { sessionId?: string } });
      const close = requests.find((entry) => entry.method === "session/close");
      expect(close?.params?.sessionId).toBe(line);
    });

    it("does not run cleanup when the profile declares none", async () => {
      const requestLog = join(workspaceDir, "no-cleanup-requests.log");
      const modelListId = sendModelList({
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
          CLEANUP_CASE: "none",
        },
      });
      await waitForResponse(modelListId);
      // session/close is still attempted; no cleanup command exists to run.
      await waitFor(
        () =>
          readFileSync(requestLog, "utf8").includes("session/close")
            ? true
            : undefined,
        "session/close request",
      );
    });

    it("still returns the catalog when the cleanup binary is missing", async () => {
      const modelListId = sendModelList({
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          CLEANUP_CASE: "missing",
        },
        discoverySessionCleanup: {
          command: join(workspaceDir, "no-such-cleanup-binary"),
          args: ["{sessionId}"],
        },
      });
      const response = await waitForResponse(modelListId);
      expect(response.error).toBeUndefined();
      const result = response.result as { models: Array<{ id: string }> };
      expect(result.models.map((model) => model.id)).toEqual(
        expect.arrayContaining(["fake/default"]),
      );
    });

    it("returns the catalog without waiting for a hanging cleanup", async () => {
      const pidFile = join(workspaceDir, "hang.pid");
      const startedAt = Date.now();
      const modelListId = sendModelList({
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          CLEANUP_CASE: "hang",
        },
        discoverySessionCleanup: {
          command: process.execPath,
          args: [
            "-e",
            "require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 120000)",
            pidFile,
            "{sessionId}",
          ],
        },
      });
      const response = await waitForResponse(modelListId);
      expect(response.error).toBeUndefined();
      expect(Date.now() - startedAt).toBeLessThan(8_000);
      const pid = Number(await waitFor(() => {
        try {
          return readFileSync(pidFile, "utf8") || undefined;
        } catch {
          return undefined;
        }
      }, "hanging cleanup pid"));
      // The in-flight child is owned by the bridge; shutdown reaps it.
      stopDiscoverySessionCleanups();
      await waitFor(() => {
        try {
          process.kill(pid, 0);
          return undefined;
        } catch {
          return true;
        }
      }, "hanging cleanup killed");
      resetDiscoverySessionCleanupsForTest();
    });
  });

  it("runs ACP-native model and mode discovery in the requested project cwd", async () => {
    const modelListId = sendModelList({
      cwd: workspaceDir,
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_MODE_CONFIG: "1",
        FAKE_ACP_MODE_OPTIONS: "build:Build,plan:Plan,doc-vault:Doc-Vault",
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      acpMode: {
        currentValue: "build",
        options: [
          { value: "build", name: "Build" },
          { value: "plan", name: "Plan" },
          { value: "doc-vault", name: "Doc-Vault" },
        ],
      },
    });
  });

  it("discovers ACP-native models and per-model reasoning from session configOptions", async () => {
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          model: "fake/default",
          displayName: "Fake Default",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
        },
        {
          id: "fake/strong",
          model: "fake/strong",
          displayName: "Fake Strong",
          isDefault: false,
          defaultReasoningEffort: "none",
          supportedReasoningEfforts: [
            { reasoningEffort: "none" },
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
            { reasoningEffort: "xhigh" },
          ],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it("advertises Cursor's parameterized model picker during discovery", async () => {
    const requestLog = join(workspaceDir, "cursor-discovery-requests.jsonl");
    const modelListId = sendModelList({
      dialectId: "cursor",
      parameterizedModelPicker: true,
      reasoningProbePriorityModelIds: ["grok-4.6", "grok-4.5"],
      modelPickerPrimaryModels: ["default", "composer-2.5", "grok-4.6"],
      envVars: {
        FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    const result = (await waitForResponse(modelListId)).result as {
      models: {
        id: string;
        supportedReasoningEfforts: { reasoningEffort: string }[];
      }[];
      selectedOnlyModels: { id: string }[];
    };
    const initialize = loggedAcpRequests(requestLog).find(
      (request) => request.method === "initialize",
    );
    expect.soft(initialize?.params).toMatchObject({
      clientCapabilities: {
        _meta: { parameterizedModelPicker: true },
      },
    });
    expect.soft(result.models.map((model) => model.id)).toContain("grok-4.6");
    expect(
      result.models
        .find((model) => model.id === "grok-4.6")
        ?.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
    ).toEqual(["low", "medium", "high", "xhigh"]);
    expect(
      loggedAcpRequests(requestLog)
        .filter((request) => request.method === "session/set_config_option")
        .map((request) => request.params?.["value"])
        .slice(0, 2),
    ).toEqual(["grok-4.6", "grok-4.5"]);
    expect(result.models.map((model) => model.id)).toEqual([
      "default",
      "composer-2.5",
      "grok-4.6",
    ]);
    expect(result.selectedOnlyModels.map((model) => model.id)).toEqual([
      "grok-4.5",
      "claude-sonnet-4-6",
    ]);
  });

  it.each(["default", "auto"])("starts Cursor Auto and accepts repeated turns: %s", async (model) => {
    const requestLog = join(workspaceDir, "cursor-auto-requests.jsonl");
    const launch: AgentLaunchArgs = {
      dialectId: "cursor", parameterizedModelPicker: true,
      envVars: { FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1", FAKE_ACP_REQUEST_LOG: requestLog },
    };
    const { providerThreadId } = await startThread({
      ...launch, model, reasoningLevel: "medium", serviceTier: "default",
    });
    for (let turn = 0; turn < 2; turn += 1) {
      expect(await completeTurnWith(providerThreadId, "echo-selected-model", executionOptions({
        model, reasoningLevel: "medium", serviceTier: "default",
        providerOptions: launchProviderOptions(launch),
      }))).toBe("selected-model:default");
    }
    expect(loggedAcpRequests(requestLog).filter(request =>
      request.method === "session/set_model" || request.method === "session/set_config_option"
    )).toEqual([]);
  });

  it("pins a parameterized Cursor family over session/set_config_option", async () => {
    const requestLog = join(workspaceDir, "cursor-session-requests.jsonl");
    await startThread({
      dialectId: "cursor",
      parameterizedModelPicker: true,
      envVars: {
        FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
      model: "grok-4.6",
      reasoningLevel: "high",
      serviceTier: "fast",
    });

    expect(
      loggedAcpRequests(requestLog)
        .filter((request) => request.method === "session/set_config_option")
        .map((request) => ({
          configId: request.params?.["configId"],
          value: request.params?.["value"],
        })),
    ).toEqual([
      { configId: "model", value: "grok-4.6" },
      { configId: "effort", value: "high" },
      { configId: "fast", value: "true" },
    ]);
  });

  it("discovers ACP-native models from session models state", async () => {
    const modelListId = sendModelList({
      envVars: { FAKE_ACP_MODELS_FIELD: "1" },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          model: "fake/default",
          displayName: "Fake Default",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
        },
        {
          id: "fake/strong",
          model: "fake/strong",
          displayName: "Fake Strong",
          isDefault: false,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it("advertises launch-time reasoning CLI levels on ACP-native models", async () => {
    const modelListId = sendModelList({
      envVars: { FAKE_ACP_MODELS_FIELD: "1" },
      reasoningCli: {
        flag: "--reasoning-effort",
        supportedLevels: ["low", "medium", "high"],
        defaultLevel: "high",
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
          ],
        },
        {
          id: "fake/strong",
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
          ],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it.each(["cached_token", "cursor_login"])("authenticates with %s before ACP-native model discovery", async (methodId) => {
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_AUTH_METHODS: methodId,
        FAKE_ACP_MODEL_CONFIG: "1",
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          model: "fake/default",
          displayName: "Fake Default",
        },
        {
          id: "fake/strong",
          model: "fake/strong",
          displayName: "Fake Strong",
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it.each(["1", "0"])("never opens a browser during Cursor model discovery (saved credentials: %s)", async (authenticated) => {
    const requestLog = join(workspaceDir, "cursor-auth-discovery.jsonl");
    const browserLog = join(workspaceDir, "cursor-browser-opened");
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_AUTH_METHODS: "cursor_login",
        FAKE_ACP_CURSOR_LOGIN_MISSING: authenticated === "1" ? "0" : "1",
        FAKE_ACP_BROWSER_LOG: browserLog,
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
        NO_OPEN_BROWSER: "",
      },
    });
    const response = await waitForResponse(modelListId);
    expect(loggedAcpRequests(requestLog).map((request) => request.method)).toContain("authenticate");
    expect(existsSync(browserLog)).toBe(false);
    if (authenticated === "1") {
      expect(response.result).toMatchObject({ models: [{ id: "fake/default" }, { id: "fake/strong" }] });
    } else {
      expect(response.error?.message).toBe("ACP agent is not authenticated.");
    }
  });

  it("probes per-model reasoning across large catalogs instead of falling back", async () => {
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
        FAKE_ACP_MODEL_COUNT: "60",
      },
    });

    const result = (await waitForResponse(modelListId)).result as {
      models: {
        id: string;
        supportedReasoningEfforts: { reasoningEffort: string }[];
      }[];
    };
    expect(result.models).toHaveLength(60);
    const lastGenerated = result.models.find(
      (model) => model.id === "fake/gen-59",
    );
    expect(lastGenerated?.supportedReasoningEfforts).toEqual([
      { reasoningEffort: "low", description: "low" },
      { reasoningEffort: "medium", description: "medium" },
      { reasoningEffort: "high", description: "high" },
    ]);
  });

  it("falls back to session/set_model when thought_level probing cannot use set_config_option", async () => {
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
        FAKE_ACP_SET_CONFIG_MODEL_ERROR: "1",
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          model: "fake/default",
          displayName: "Fake Default",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
        },
        {
          id: "fake/strong",
          model: "fake/strong",
          displayName: "Fake Strong",
          isDefault: false,
          defaultReasoningEffort: "none",
          supportedReasoningEfforts: [
            { reasoningEffort: "none" },
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
            { reasoningEffort: "xhigh" },
          ],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it("probes thought_level from session models via session/set_model", async () => {
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_MODELS_FIELD: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
    });

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [
        {
          id: "fake/default",
          supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
        },
        {
          id: "fake/strong",
          defaultReasoningEffort: "none",
          supportedReasoningEfforts: [
            { reasoningEffort: "none" },
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
            { reasoningEffort: "xhigh" },
          ],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it("keeps session/new thought_level on the current model when later probes time out", async () => {
    const sessionReadyFile = join(workspaceDir, "discovery-session-ready.txt");
    let modelListId: number;

    vi.useFakeTimers();
    try {
      modelListId = sendModelList({
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
          FAKE_ACP_DEFAULT_EFFORTS: "none,default,high,xhigh",
          FAKE_ACP_HANG_MODEL_SWITCH: "1",
          FAKE_ACP_SESSION_READY_FILE: sessionReadyFile,
        },
      });
      await waitForFileWithRealTimer(sessionReadyFile);
      await new Promise((resolveTick) => realSetTimeout(resolveTick, 100));
      await vi.advanceTimersByTimeAsync(4_000);
    } finally {
      vi.useRealTimers();
    }

    const result = (
      await waitFor(
        () => findResponse(modelListId),
        `response ${modelListId}`,
        5_000,
      )
    ).result as {
      models: {
        id: string;
        defaultReasoningEffort: string;
        supportedReasoningEfforts: { reasoningEffort: string }[];
      }[];
    };
    const current = result.models.find((model) => model.id === "fake/default");
    expect(current?.defaultReasoningEffort).toBe("none");
    expect(current?.supportedReasoningEfforts.map((e) => e.reasoningEffort)).toEqual(
      ["none", "medium", "high", "xhigh"],
    );
    expect(
      result.models.find((model) => model.id === "fake/strong")
        ?.supportedReasoningEfforts,
    ).toEqual([{ reasoningEffort: "medium", description: expect.any(String) }]);
  });

  it("times out hung ACP-native discovery, kills the child, and falls back to the synthetic model", async () => {
    const signalFile = join(workspaceDir, "discovery-agent-signal.txt");
    const readyFile = join(workspaceDir, "discovery-agent-ready.txt");
    let modelListId: number;

    vi.useFakeTimers();
    try {
      modelListId = sendModelList({
        envVars: {
          FAKE_ACP_HANG_INITIALIZE: "1",
          FAKE_ACP_READY_FILE: readyFile,
          FAKE_ACP_SIGNAL_FILE: signalFile,
        },
      });
      await waitForFileWithRealTimer(readyFile);
      await vi.advanceTimersByTimeAsync(30_000);
    } finally {
      vi.useRealTimers();
    }

    expect((await waitForResponse(modelListId!)).result).toMatchObject({
      models: [{ id: "acp-default", isDefault: true }],
      selectedOnlyModels: [],
    });
    await waitFor(
      () => (existsSync(signalFile) ? true : undefined),
      "discovery agent termination",
      5_000,
    );
  });

  it("serves ACP-native discovered models from cache within the TTL and re-discovers after it", async () => {
    const launchLog = join(workspaceDir, "discovery-launches.txt");
    const discoveryEnv = {
      FAKE_ACP_MODEL_CONFIG: "1",
      FAKE_ACP_LAUNCH_LOG: launchLog,
    };
    const launchCount = () =>
      existsSync(launchLog)
        ? readFileSync(launchLog, "utf8").trim().split("\n").filter(Boolean)
            .length
        : 0;
    const listModels = async () =>
      (await waitForResponse(sendModelList({ envVars: discoveryEnv }))).result;

    // Fake only Date so real timers/I/O still drive the subprocess discovery
    // and the wait helpers; we advance the clock to cross the discovery TTL.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_000_000);
      await listModels();
      expect(launchCount()).toBe(1);

      // Within the 60s TTL: served from cache, no new discovery spawn.
      vi.setSystemTime(1_030_000);
      await listModels();
      expect(launchCount()).toBe(1);

      // Past the TTL: re-discovers, spawning the agent again.
      vi.setSystemTime(1_061_000);
      const refreshed = await listModels();
      expect(launchCount()).toBe(2);
      expect(refreshed).toMatchObject({
        models: [
          { id: "fake/default", isDefault: true },
          { id: "fake/strong", isDefault: false },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the synthetic model when ACP-native session discovery has no model option", async () => {
    const modelListId = sendModelList();

    expect((await waitForResponse(modelListId)).result).toMatchObject({
      models: [{ id: "acp-default", isDefault: true }],
      selectedOnlyModels: [],
    });
  });

  it("fails model/list with a clear error when the list command is missing", async () => {
    const failingId = sendModelList({
      agent: { command: "/nonexistent/acp-model-lister", args: [] },
      modelLines: "",
    });
    const failingResponse = await waitForResponse(failingId);
    expect(failingResponse.error?.message).toMatch(
      /spawn \/nonexistent\/acp-model-lister ENOENT/,
    );
  });

  it("fails model/list when the list command reports ACP auth is required", async () => {
    const authId = sendModelList({
      envVars: {
        FAKE_ACP_MODEL_LIST_STDERR:
          "Error: Authentication required. Run 'agent login', pass --api-key/--auth-token, or set CURSOR_API_KEY/CURSOR_AUTH_TOKEN.",
      },
      modelLines: "",
    });

    const response = await waitForResponse(authId);
    expect(response.error?.message).toBe("ACP agent is not authenticated.");
  });

  it("falls back to the synthetic model when the list command prints no models", async () => {
    const emptyId = sendModelList({ modelLines: "no model lines here" });
    expect((await waitForResponse(emptyId)).result).toMatchObject({
      models: [{ id: "acp-default", isDefault: true }],
    });
  });

  it("keeps CLI reasoning on the resolved model variant instead of ACP config", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    // Seed the bridge's catalog cache the way a picker would. The fake agent
    // runs via its shebang so the bridge's leading `--model <id>` lands in the
    // agent's argv instead of node's.
    const cliModelLaunch = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: {
        FAKE_ACP_MODEL_LINES:
          "pinme-low - Pin Me Low\npinme - Pin Me\npinme-extra-high - Pin Me Extra High",
      },
    };
    await waitForResponse(sendModelList(cliModelLaunch));

    const { providerThreadId } = await startThread({
      ...cliModelLaunch,
      model: "pinme",
      reasoningLevel: "xhigh",
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();
    expect(
      agentMessageTexts().some(
        (text) => text === "argv:--model pinme-extra-high",
      ),
    ).toBe(true);
  });

  it.each(["full", "accept-edits"] as const)(
    "applies OpenCode policy from %s, restores mode changes, and avoids same-mode restarts",
    async (initialMode) => {
      const requestLog = join(workspaceDir, "permission-requests.jsonl");
      const launch = {
        dialectId: "opencode",
        envVars: {
          FAKE_ACP_LOAD_SESSION: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
          OPENCODE_PERMISSION: '{"bash":"allow"}',
        },
      };
      const { providerThreadId } = await startThread({
        ...launch,
        permissionMode: initialMode,
      });
      for (const mode of [
        initialMode,
        initialMode,
        initialMode === "full" ? "accept-edits" : "full",
        initialMode,
      ] as const) {
        const outside = mode === "full" ? "allow" : "ask";
        expect(
          await completeTurnWith(
            providerThreadId,
            "echo-permission-env",
            executionOptions({
              permissionMode: mode,
              providerOptions: launchProviderOptions(launch),
            }),
          ),
        ).toBe(
          `permission:${JSON.stringify({ edit: "allow", bash: outside, webfetch: outside, external_directory: outside })}`,
        );
      }
      expect(
        loggedAcpRequests(requestLog).filter((r) => r.method === "initialize"),
      ).toHaveLength(3);
      expect(notifications("session/replaced")).toHaveLength(2);
      expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
        providerThreadId,
        contextLost: false,
      });
    },
  );

  it.each(["full", "accept-edits"] as const)(
    "applies the queued steer's %s policy before the replacement prompt",
    async (permissionMode) => {
      const launch = {
        dialectId: "opencode",
        envVars: { FAKE_ACP_LOAD_SESSION: "1" },
      };
      const { providerThreadId } = await startThread({
        ...launch,
        permissionMode: permissionMode === "full" ? "accept-edits" : "full",
      });
      const turn = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hang", mentions: [] }],
      });
      expect((await waitForResponse(turn)).error).toBeUndefined();
      const steer = sendTurnRequest("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: "echo-permission-env", mentions: [] }],
        options: executionOptions({
          permissionMode,
          providerOptions: launchProviderOptions(launch),
        }),
      });
      expect((await waitForResponse(steer)).error).toBeUndefined();
      await waitFor(
        () =>
          agentMessageTexts()
            .join("")
            .includes(`"bash":"${permissionMode === "full" ? "allow" : "ask"}"`)
            ? true
            : undefined,
        "queued steer reply",
      );
      await waitFor(
        () =>
          threadEventsOfType("turn/completed").some(
            (event) => event.status === "completed",
          )
            ? true
            : undefined,
        "queued steer completion",
      );
      expect(agentMessageTexts().join("")).toContain(
        `"bash":"${permissionMode === "full" ? "allow" : "ask"}"`,
      );
      expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
        contextLost: false,
      });
      expect(
        threadEventsOfType("turn/completed").map((event) => event.status),
      ).not.toContain("failed");
    },
  );

  it("does not inject OpenCode policy or restart a generic agent when permission mode changes", async () => {
    vi.stubEnv("OPENCODE_PERMISSION", "");
    const requestLog = join(workspaceDir, "generic-requests.jsonl");
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_REQUEST_LOG: requestLog },
    });
    for (const permissionMode of ["full", "accept-edits", "full"] as const) {
      expect(
        await completeTurnWith(
          providerThreadId,
          "echo-permission-env",
          executionOptions({ permissionMode }),
        ),
      ).toBe("permission:");
    }
    expect(
      loggedAcpRequests(requestLog).filter((r) => r.method === "initialize"),
    ).toHaveLength(1);
    expect(notifications("session/replaced")).toHaveLength(0);
  });

  it("reports context loss when OpenCode cannot reload after a permission change", async () => {
    const launch = {
      dialectId: "opencode",
      envVars: { FAKE_ACP_FAIL_LOAD: "1" },
    };
    const { providerThreadId } = await startThread(launch);
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-permission-env",
        executionOptions({
          permissionMode: "accept-edits",
          providerOptions: launchProviderOptions(launch),
        }),
      ),
    ).toContain('"bash":"ask"');
    expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
      contextLost: true,
    });
  });

  it("launches ACP agents with a configured reasoning CLI flag", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const { providerThreadId } = await startThread({
      agent: { command: FAKE_AGENT_PATH, args: [] },
      reasoningLevel: "xhigh",
      reasoningCli: {
        flag: "--reasoning-effort",
        supportedLevels: ["low", "medium", "high"],
        levelValues: { xhigh: "high", max: "high" },
        defaultLevel: "high",
      },
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(
      agentMessageTexts().some(
        (text) => text === "argv:--reasoning-effort high",
      ),
    ).toBe(true);
  });

  it("launches full-mode ACP agents with configured permission CLI args", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const { providerThreadId } = await startThread({
      agent: { command: FAKE_AGENT_PATH, args: ["agent", "stdio"] },
      permissionMode: "full",
      permissionCli: {
        full: ["--always-approve"],
        insertAfterArgs: 1,
      },
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(
      agentMessageTexts().some(
        (text) => text === "argv:agent --always-approve stdio",
      ),
    ).toBe(true);
  });

  it("does not apply full-mode permission CLI args in workspace-write mode", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const { providerThreadId } = await startThread({
      agent: { command: FAKE_AGENT_PATH, args: [] },
      permissionMode: "accept-edits",
      permissionCli: {
        full: ["--always-approve"],
      },
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("argv:");
  });

  it("uses modelCli only for model selection when reasoningCli owns effort", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const cliModelLaunch: AgentLaunchArgs = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: { FAKE_ACP_MODEL_LINES: "pinme - Pin Me" },
      reasoningCli: {
        flag: "--reasoning-effort",
        supportedLevels: ["low", "medium", "high"],
        levelValues: { max: "high" },
      },
    };
    await waitForResponse(sendModelList(cliModelLaunch));

    const { providerThreadId } = await startThread({
      ...cliModelLaunch,
      model: "pinme",
      reasoningLevel: "max",
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(
      agentMessageTexts().some(
        (text) => text === "argv:--model pinme --reasoning-effort high",
      ),
    ).toBe(true);
  });

  it("leaves the agent's default model pinned when the host sent the default sentinel", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      model: "default",
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-model:fake/default");
  });

  it("selects ACP-native models with session/set_config_option before the first prompt", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      model: "fake/strong",
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-model:fake/strong");
  });

  it("applies advertised ACP mode at construction and updates it before the next turn", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_MODE_CONFIG: "1" },
      acpMode: "plan",
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-mode", mentions: [] }],
      options: executionOptions({
        providerOptions: { acpMode: "build" },
      }),
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-mode:build");
  });

  it("does not send an unadvertised ACP mode", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_MODE_CONFIG: "1" },
      acpMode: "missing",
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-mode", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-mode:build");
  });

  it("falls back to session/set_model when the model config option errors", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_SET_CONFIG_MODEL_ERROR: "1",
      },
      model: "fake/strong",
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-model:fake/strong");
  });

  it("keeps the session when both native model pins fail", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_SET_CONFIG_MODEL_ERROR: "1",
      },
      model: "missing/model",
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(providerThreadId).toMatch(/^fake-sess-/);
    expect(agentMessageTexts()).toContain("selected-model:fake/default");
  });

  it("selects ACP-native models from session models state", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_MODELS_FIELD: "1" },
      model: "fake/strong",
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-model:fake/strong");
  });

  it("selects ACP-native reasoning with session/set_config_option before the first prompt", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
      model: "fake/strong",
      reasoningLevel: "max",
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-effort", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-effort:xhigh");
  });

  it("applies OpenCode default as bb medium over session/set_config_option", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
        FAKE_ACP_DEFAULT_EFFORTS: "none,default,high,xhigh",
      },
      model: "fake/default",
      reasoningLevel: "medium",
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-effort", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-effort:default");
  });

  it("applies configured native reasoning when the ACP agent does not advertise thought_level", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_ACCEPT_NATIVE_REASONING: "1",
      },
      model: "fake/strong",
      reasoningLevel: "max",
      nativeReasoning: {
        configId: "reasoning_effort",
        supportedLevels: ["none", "low", "medium", "high", "xhigh", "max"],
        defaultLevel: "medium",
      },
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-effort", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-effort:max");
  });

  it.each<{ label: string; env: Record<string, string> }>([
    { label: "model config option", env: { FAKE_ACP_MODEL_CONFIG: "1" } },
    { label: "session models state", env: { FAKE_ACP_MODELS_FIELD: "1" } },
  ])(
    "applies a changed ACP-native model before a follow-up prompt ($label)",
    async ({ env }) => {
      const requestLog = join(workspaceDir, "native-model-switch.jsonl");
      const launch: AgentLaunchArgs = {
        envVars: { ...env, FAKE_ACP_REQUEST_LOG: requestLog },
      };
      const { providerThreadId } = await startThread({
        ...launch,
        model: "fake/strong",
      });
      const turnOptions = (model: string) =>
        executionOptions({
          model,
          providerOptions: launchProviderOptions(launch),
        });

      for (const model of ["fake/strong", "fake/default", "fake/strong"]) {
        expect(
          await completeTurnWith(
            providerThreadId,
            "echo-selected-model",
            turnOptions(model),
          ),
        ).toBe(`selected-model:${model}`);
      }
      const methods = loggedAcpRequests(requestLog).map(
        (request) => request.method,
      );
      expect(methods.filter((method) => method === "session/new")).toHaveLength(
        1,
      );
      expect(methods).not.toContain("session/load");
    },
  );

  it.each<{ label: string; env: Record<string, string> }>([
    { label: "model config option", env: { FAKE_ACP_MODEL_CONFIG: "1" } },
    { label: "session models state", env: { FAKE_ACP_MODELS_FIELD: "1" } },
  ])(
    "switches ACP-native models A to B to A when setters return no state ($label)",
    async ({ env }) => {
      const launch: AgentLaunchArgs = {
        envVars: { ...env, FAKE_ACP_EMPTY_MODEL_RESULT: "1" },
      };
      const { providerThreadId } = await startThread({
        ...launch,
        model: "fake/strong",
      });

      for (const model of ["fake/default", "fake/strong"]) {
        expect(
          await completeTurnWith(
            providerThreadId,
            "echo-selected-model",
            executionOptions({
              model,
              providerOptions: launchProviderOptions(launch),
            }),
          ),
        ).toBe(`selected-model:${model}`);
      }
    },
  );

  it("applies a changed ACP-native effort before a follow-up prompt", async () => {
    const launch: AgentLaunchArgs = {
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/strong",
      reasoningLevel: "low",
    });

    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-effort",
        executionOptions({
          model: "fake/strong",
          reasoningLevel: "max",
          providerOptions: launchProviderOptions(launch),
        }),
      ),
    ).toBe("selected-effort:xhigh");
  });

  it("re-asserts the requested effort after a follow-up model change", async () => {
    // fake/default has no "high" rung, so leaving it resets the agent's effort
    // on the way back to fake/strong unless the bridge applies it again.
    const launch: AgentLaunchArgs = {
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
        FAKE_ACP_DEFAULT_EFFORTS: "none,low",
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/strong",
      reasoningLevel: "high",
    });
    const turnOptions = (model: string) =>
      executionOptions({
        model,
        reasoningLevel: "high",
        providerOptions: launchProviderOptions(launch),
      });

    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        turnOptions("fake/default"),
      ),
    ).toBe("selected-model:fake/default");
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-effort",
        turnOptions("fake/strong"),
      ),
    ).toBe("selected-effort:high");
  });

  it.each(["default", "auto"])("returns a pinned Cursor session to Auto on later turns: %s", async (model) => {
    const launch: AgentLaunchArgs = {
      dialectId: "cursor", parameterizedModelPicker: true,
      envVars: { FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1" },
    };
    const { providerThreadId } = await startThread({ ...launch, model: "grok-4.6" });
    for (let turn = 0; turn < 2; turn += 1) {
      expect(await completeTurnWith(providerThreadId, "echo-selected-model", executionOptions({
        model, providerOptions: launchProviderOptions(launch),
      }))).toBe("selected-model:default");
    }
  });

  it("applies a changed ACP-native service tier before a follow-up prompt", async () => {
    const launch: AgentLaunchArgs = {
      dialectId: "cursor",
      parameterizedModelPicker: true,
      envVars: { FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1" },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "grok-4.6",
      reasoningLevel: "low",
      serviceTier: "default",
    });
    const turnOptions = (serviceTier: "default" | "fast") =>
      executionOptions({
        model: "grok-4.6",
        reasoningLevel: "low",
        serviceTier,
        providerOptions: launchProviderOptions(launch),
      });

    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-fast",
        turnOptions("fast"),
      ),
    ).toBe("selected-fast:true");
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-fast",
        turnOptions("default"),
      ),
    ).toBe("selected-fast:false");
  });

  it("sends no ACP-native setters when a follow-up keeps the same selection", async () => {
    const requestLog = join(workspaceDir, "native-model-unchanged.jsonl");
    const launch: AgentLaunchArgs = {
      dialectId: "cursor",
      parameterizedModelPicker: true,
      envVars: {
        FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "grok-4.6",
      reasoningLevel: "high",
      serviceTier: "fast",
    });
    const setterCount = () =>
      loggedAcpRequests(requestLog).filter(
        (request) =>
          request.method === "session/set_config_option" ||
          request.method === "session/set_model",
      ).length;
    const afterStart = setterCount();
    expect(afterStart).toBeGreaterThan(0);

    for (let turn = 0; turn < 2; turn += 1) {
      expect(
        await completeTurnWith(
          providerThreadId,
          "echo-selected-model",
          executionOptions({
            model: "grok-4.6",
            reasoningLevel: "high",
            serviceTier: "fast",
            providerOptions: launchProviderOptions(launch),
          }),
        ),
      ).toBe("selected-model:grok-4.6");
    }
    expect(setterCount()).toBe(afterStart);
  });

  it("keeps the session's selection when a turn carries no launch spec or model", async () => {
    const requestLog = join(workspaceDir, "native-model-no-spec.jsonl");
    const launch: AgentLaunchArgs = {
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/strong",
    });
    const afterStart = loggedAcpRequests(requestLog).length;

    // No launch spec: the bridge cannot recompute a selection.
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        executionOptions({ model: "fake/default" }),
      ),
    ).toBe("selected-model:fake/strong");
    // A launch spec but no model (the default sentinel): nothing to pin.
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        executionOptions({
          model: "default",
          providerOptions: launchProviderOptions(launch),
        }),
      ),
    ).toBe("selected-model:fake/strong");

    expect(
      loggedAcpRequests(requestLog)
        .slice(afterStart)
        .filter((request) => request.method?.startsWith("session/set_")),
    ).toEqual([]);
  });

  it("leaves a launch-flag model alone on a follow-up turn", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const requestLog = join(workspaceDir, "cli-model-follow-up.jsonl");
    const cliModelLaunch: AgentLaunchArgs = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: {
        FAKE_ACP_MODEL_LINES: "pinme - Pin Me\nother - Other",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    };
    await waitForResponse(sendModelList(cliModelLaunch));
    const { providerThreadId } = await startThread({
      ...cliModelLaunch,
      model: "pinme",
    });

    // The model rides the launch argv, which a live session cannot change.
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-argv",
        executionOptions({
          model: "other",
          providerOptions: launchProviderOptions(cliModelLaunch),
        }),
      ),
    ).toBe("argv:--model pinme");
    expect(
      loggedAcpRequests(requestLog).filter((request) =>
        request.method?.startsWith("session/set_"),
      ),
    ).toEqual([]);
  });

  it("fails a follow-up turn whose ACP-native model the agent rejects", async () => {
    const promptLog = join(workspaceDir, "rejected-model-prompts.jsonl");
    const launch: AgentLaunchArgs = {
      envVars: { FAKE_ACP_MODEL_CONFIG: "1", FAKE_ACP_PROMPT_LOG: promptLog },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/strong",
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
      options: executionOptions({
        model: "fake/missing",
        providerOptions: launchProviderOptions(launch),
      }),
    });

    expect((await waitForResponse(turnId)).error?.message).toContain(
      "model not found: fake/missing",
    );
    expect(loggedPrompts(promptLog)).toEqual([]);
    // The rejected turn was never accepted, and the session still serves the
    // model it was on once the host asks for that one again.
    expect(JSON.stringify(output.messages)).not.toContain("input.accepted");
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        executionOptions({
          model: "fake/strong",
          providerOptions: launchProviderOptions(launch),
        }),
      ),
    ).toBe("selected-model:fake/strong");
  });

  it("fails a follow-up turn whose service tier the agent rejects, keeping the switched model", async () => {
    const promptLog = join(workspaceDir, "rejected-tier-prompts.jsonl");
    const launch: AgentLaunchArgs = {
      dialectId: "cursor",
      parameterizedModelPicker: true,
      envVars: {
        FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
        FAKE_ACP_SET_CONFIG_FAST_ERROR: "1",
        FAKE_ACP_PROMPT_LOG: promptLog,
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "grok-4.6",
    });

    // The model switches, then the Fast setter fails: the turn is refused and
    // never reaches the agent.
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
      options: executionOptions({
        model: "grok-4.5",
        serviceTier: "fast",
        providerOptions: launchProviderOptions(launch),
      }),
    });
    expect((await waitForResponse(turnId)).error?.message).toContain(
      "fast config update failed",
    );
    expect(loggedPrompts(promptLog)).toEqual([]);

    // The agent is now on grok-4.5, so asking for the original model switches
    // back instead of assuming the session never left it.
    expect(
      await completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        executionOptions({
          model: "grok-4.6",
          providerOptions: launchProviderOptions(launch),
        }),
      ),
    ).toBe("selected-model:grok-4.6");
  });

  it("retries a rejected follow-up model instead of treating it as applied", async () => {
    const requestLog = join(workspaceDir, "rejected-model-retry.jsonl");
    const launch: AgentLaunchArgs = {
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/strong",
    });
    const rejectedOptions = executionOptions({
      model: "fake/missing",
      providerOptions: launchProviderOptions(launch),
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
        options: rejectedOptions,
      });
      expect((await waitForResponse(turnId)).error?.message).toContain(
        "model not found: fake/missing",
      );
    }
  });

  it.each<{ label: string; env: Record<string, string> }>([
    { label: "model config option", env: { FAKE_ACP_MODEL_CONFIG: "1" } },
    { label: "session models state", env: { FAKE_ACP_MODELS_FIELD: "1" } },
  ])(
    "fails a follow-up turn when the agent acknowledges a model switch but stays on another model ($label)",
    async ({ env }) => {
      const requestLog = join(workspaceDir, "ignored-model-set.jsonl");
      const promptLog = join(workspaceDir, "ignored-model-set-prompts.jsonl");
      const launch: AgentLaunchArgs = {
        envVars: {
          ...env,
          FAKE_ACP_IGNORE_MODEL_SET: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
          FAKE_ACP_PROMPT_LOG: promptLog,
        },
      };
      // The agent answers the construction-time setter without switching; the
      // session still starts, but must not remember fake/strong as applied.
      const { providerThreadId } = await startThread({
        ...launch,
        model: "fake/strong",
      });
      const setterCount = () =>
        loggedAcpRequests(requestLog).filter(
          (request) =>
            request.method === "session/set_config_option" ||
            request.method === "session/set_model",
        ).length;

      let previousSetterCount = setterCount();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const turnId = sendTurnRequest("turn/start", providerThreadId, {
          input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
          options: executionOptions({
            model: "fake/strong",
            providerOptions: launchProviderOptions(launch),
          }),
        });
        expect((await waitForResponse(turnId)).error?.message).toContain(
          'did not switch to model "fake/strong"',
        );
        // Each attempt asks the agent again instead of trusting a recorded model.
        expect(setterCount()).toBeGreaterThan(previousSetterCount);
        previousSetterCount = setterCount();
      }
      expect(loggedPrompts(promptLog)).toEqual([]);
      expect(JSON.stringify(output.messages)).not.toContain("input.accepted");
    },
  );

  it("does not record a model the agent refused at session construction", async () => {
    const promptLog = join(workspaceDir, "refused-start-model-prompts.jsonl");
    const launch: AgentLaunchArgs = {
      envVars: { FAKE_ACP_MODEL_CONFIG: "1", FAKE_ACP_PROMPT_LOG: promptLog },
    };
    // Construction tolerates the refusal (the thread still starts) ...
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/missing",
    });

    // ... but a follow-up asking for that same model must not be waved through
    // onto the agent's default.
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
      options: executionOptions({
        model: "fake/missing",
        providerOptions: launchProviderOptions(launch),
      }),
    });
    expect((await waitForResponse(turnId)).error?.message).toContain(
      "model not found: fake/missing",
    );
    expect(loggedPrompts(promptLog)).toEqual([]);
  });

  it.each<{ label: string; startLevel: "low" | undefined }>([
    { label: "changed on a follow-up turn", startLevel: undefined },
    { label: "applied at session construction", startLevel: "low" },
  ])(
    "retries an effort the agent failed to apply on the next turn ($label)",
    async ({ startLevel }) => {
      const requestLog = join(workspaceDir, "failed-effort-retry.jsonl");
      const launch: AgentLaunchArgs = {
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
          FAKE_ACP_SET_CONFIG_EFFORT_ERROR: "1",
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
      };
      const { providerThreadId } = await startThread({
        ...launch,
        model: "fake/strong",
        ...(startLevel ? { reasoningLevel: startLevel } : {}),
      });
      const effortSetterCount = () =>
        loggedAcpRequests(requestLog).filter(
          (request) =>
            request.method === "session/set_config_option" &&
            request.params?.configId === "effort",
        ).length;
      const afterStart = effortSetterCount();
      expect(afterStart).toBe(startLevel ? 1 : 0);

      // A failed effort does not fail the turn, but is not remembered either.
      for (let turn = 1; turn <= 2; turn += 1) {
        expect(
          await completeTurnWith(
            providerThreadId,
            "echo-selected-model",
            executionOptions({
              model: "fake/strong",
              reasoningLevel: startLevel ?? "high",
              providerOptions: launchProviderOptions(launch),
            }),
          ),
        ).toBe("selected-model:fake/strong");
        expect(effortSetterCount()).toBe(afterStart + turn);
      }
    },
  );

  it("retries an effort that failed on a switched model even when it matches the previous model's", async () => {
    const requestLog = join(workspaceDir, "failed-effort-switched.jsonl");
    const launch: AgentLaunchArgs = {
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
        FAKE_ACP_DEFAULT_EFFORTS: "none,low,medium,high",
        FAKE_ACP_SET_CONFIG_EFFORT_ERROR: "fake/default",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      model: "fake/strong",
      reasoningLevel: "high",
    });
    const effortSetterCount = () =>
      loggedAcpRequests(requestLog).filter(
        (request) =>
          request.method === "session/set_config_option" &&
          request.params?.configId === "effort",
      ).length;
    // fake/strong took "high"; fake/default will refuse the same level.
    expect(effortSetterCount()).toBe(1);

    for (let turn = 1; turn <= 2; turn += 1) {
      expect(
        await completeTurnWith(
          providerThreadId,
          "echo-selected-model",
          executionOptions({
            model: "fake/default",
            reasoningLevel: "high",
            providerOptions: launchProviderOptions(launch),
          }),
        ),
      ).toBe("selected-model:fake/default");
      // The agent may have reset effort on the switch, so the matching level
      // is not assumed applied: every turn asks again.
      expect(effortSetterCount()).toBe(1 + turn);
    }
  });

  it("keeps ACP-native models without thought_level at the single managed level", async () => {
    const modelListId = sendModelList({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
    });

    const response = await waitForResponse(modelListId);
    const models = (
      response.result as {
        models: {
          id: string;
          supportedReasoningEfforts: { reasoningEffort: string }[];
        }[];
      }
    ).models;
    expect(
      models.find((model) => model.id === "fake/strong")
        ?.supportedReasoningEfforts,
    ).toEqual([{ reasoningEffort: "medium", description: expect.any(String) }]);
  });

  it("keeps reasoning empty when an ACP-native model advertises only unmapped thought levels", async () => {
    const modelListId = sendModelList({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_UNMAPPED_REASONING_CONFIG: "1",
      },
    });

    const response = await waitForResponse(modelListId);
    const models = (
      response.result as {
        models: {
          id: string;
          supportedReasoningEfforts: { reasoningEffort: string }[];
        }[];
      }
    ).models;
    expect(
      models.find((model) => model.id === "fake/strong")
        ?.supportedReasoningEfforts,
    ).toEqual([]);
  });

  it("shows configured native reasoning for ACP-native models without thought_level", async () => {
    const modelListId = sendModelList({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      nativeReasoning: {
        configId: "reasoning_effort",
        supportedLevels: ["none", "low", "medium", "high", "xhigh", "max"],
        defaultLevel: "medium",
      },
    });

    const response = await waitForResponse(modelListId);
    const models = (
      response.result as {
        models: {
          id: string;
          supportedReasoningEfforts: { reasoningEffort: string }[];
          defaultReasoningEffort: string;
        }[];
      }
    ).models;
    const strong = models.find((model) => model.id === "fake/strong");
    expect(strong?.defaultReasoningEffort).toBe("medium");
    expect(strong?.supportedReasoningEfforts).toEqual([
      { reasoningEffort: "none", description: "No extended thinking" },
      { reasoningEffort: "low", description: "Low reasoning effort" },
      { reasoningEffort: "medium", description: "Medium reasoning effort" },
      { reasoningEffort: "high", description: "High reasoning effort" },
      { reasoningEffort: "xhigh", description: "Extra high reasoning effort" },
      { reasoningEffort: "max", description: "Maximum reasoning effort" },
    ]);
  });

  it("does not leak bridge-only Electron env to the spawned agent", async () => {
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
    const { providerThreadId } = await startThread();

    sendTurnRequest("turn/start", providerThreadId, {
      input: [
        { type: "text", text: "echo-electron-run-as-node", mentions: [] },
      ],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("electron-run-as-node:missing");
  });

  it("preserves Electron Node mode for the dynamic-tool MCP process only", async () => {
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
    const { providerThreadId } = await startThread({
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });

    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
    });
    await waitForTurnCompleted();

    const configPrefix = "mcp-server-config:";
    const configText = agentMessageTexts().find((text) =>
      text.startsWith(configPrefix),
    );
    if (!configText) {
      throw new Error("Fake ACP agent did not report MCP server config");
    }
    const [mcpServerConfig] = JSON.parse(
      configText.slice(configPrefix.length),
    ) as { args: string[]; env: { name: string; value: string }[] }[];
    expect(mcpServerConfig?.args.at(-2)).toBe(
      fileURLToPath(new URL("./bridge.ts", import.meta.url)),
    );
    expect(mcpServerConfig?.args.at(-1)).toBe("--mcp-stdio");
    expect(
      mcpServerConfig?.env.find(({ name }) => name === "ELECTRON_RUN_AS_NODE")
        ?.value,
    ).toBe("1");

    sendTurnRequest("turn/start", providerThreadId, {
      input: [
        { type: "text", text: "echo-electron-run-as-node", mentions: [] },
      ],
    });
    await waitFor(
      () =>
        agentMessageTexts().find(
          (text) => text === "electron-run-as-node:missing",
        ),
      "agent environment report",
    );
  });

  it("warns and launches the family id when a reasoning variant is missing", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const cliModelLaunch = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: { FAKE_ACP_MODEL_LINES: "solo-2 - Solo Two" },
    };
    await waitForResponse(sendModelList(cliModelLaunch));

    const { providerThreadId } = await startThread({
      ...cliModelLaunch,
      model: "solo-2",
      reasoningLevel: "max",
    });
    sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
    });
    await waitForTurnCompleted();
    expect(
      agentMessageTexts().some((text) => text === "argv:--model solo-2"),
    ).toBe(true);
    expect(threadEventsOfType("provider/warning").at(-1)).toMatchObject({
      summary: expect.stringContaining("no max reasoning variant"),
    });
  });

  it("starts a session and runs a prompt turn end to end", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    expect(providerThreadId).toMatch(/^fake-sess-\d+$/);

    const identity = notifications("thread/identity").at(-1);
    expect(identity?.params).toEqual({
      threadId: bbThreadId,
      providerThreadId,
      sessionRestorable: false,
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hello there", mentions: [] }],
    });
    await waitForResponse(turnId);

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(agentMessageTexts()).toContain("echo:hello there");
  });

  it.each(["cached_token", "cursor_login"])("authenticates ACP sessions with %s when advertised", async (methodId) => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_AUTH_METHODS: methodId },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-auth-method", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain(`auth-method:${methodId}`);
  });

  it.each(["1", "0"])("never opens a browser during Cursor session creation (saved credentials: %s)", async (authenticated) => {
    const requestLog = join(workspaceDir, "cursor-auth-session.jsonl");
    const browserLog = join(workspaceDir, "cursor-browser-opened");
    const launch = {
      envVars: {
        FAKE_ACP_AUTH_METHODS: "cursor_login",
        FAKE_ACP_CURSOR_LOGIN_MISSING: authenticated === "1" ? "0" : "1",
        FAKE_ACP_BROWSER_LOG: browserLog,
        FAKE_ACP_REQUEST_LOG: requestLog,
        NO_OPEN_BROWSER: "",
      },
    };
    if (authenticated === "1") {
      const { providerThreadId } = await startThread(launch);
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hello", mentions: [] }],
      });
      await waitForResponse(turnId);
      await waitForTurnCompleted();
      expect(agentMessageTexts()).toContain("echo:hello");
    } else {
      const response = await waitForResponse(sendRequest("thread/start", {
        threadId: `thread-${++nextThreadSerial}`,
        cwd: workspaceDir,
        instructionMode: "append",
        options: executionOptions({ providerOptions: { acpLaunchSpec: acpLaunchSpec(launch) } }),
      }));
      expect(response.error?.message).toBe("ACP agent is not authenticated.");
    }
    expect(loggedAcpRequests(requestLog).map((request) => request.method)).toContain("authenticate");
    expect(existsSync(browserLog)).toBe(false);
  });

  it.each(["cached_token", "cursor_login"])("preserves unrelated %s authentication failures", async (methodId) => {
    const response = await waitForResponse(sendRequest("thread/start", {
      threadId: `thread-${++nextThreadSerial}`,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({ providerOptions: { acpLaunchSpec: acpLaunchSpec({
        envVars: { FAKE_ACP_AUTH_METHODS: methodId, FAKE_ACP_AUTH_ERROR: "Network unavailable" },
      }) } }),
    }));
    expect(response.error?.message).toBe("Network unavailable");
  });

  it("authenticates Codex-style api-key when OPENAI_API_KEY is available", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_AUTH_METHODS: "cached_token,api-key",
        OPENAI_API_KEY: "sk-test-key",
      },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-auth-method", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("auth-method:api-key");
  });

  it("prefers xAI API-key auth when XAI_API_KEY is available", async () => {
    const { providerThreadId } = await startThread({
      envVars: {
        FAKE_ACP_AUTH_METHODS: "cached_token,xai.api_key",
        XAI_API_KEY: "xai-test-key",
      },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-auth-method", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("auth-method:xai.api_key");
  });

  it("lets agents surface their own error for unsupported advertised auth methods", async () => {
    nextThreadSerial += 1;
    const id = sendRequest("thread/start", {
      threadId: `thread-${nextThreadSerial}`,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_AUTH_METHODS: "agent.login" },
          }),
        },
      }),
    });
    const response = await waitForResponse(id);

    expect(response.error?.message).toContain("Authentication required");
    expect(response.error?.message).not.toContain("does not support");
  });

  it("passes dynamic tools to ACP sessions as an MCP server", async () => {
    expect(ACP_BRIDGE_MCP_SERVER_NAME).toBe("zcc");
    const { providerThreadId } = await startThread({
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-servers", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain(
      `mcp-servers:${ACP_BRIDGE_MCP_SERVER_NAME}`,
    );
  });

  it("uses session-scoped HTTP MCP when the ACP agent advertises it", async () => {
    const { providerThreadId } = await startThread({
      dynamicTools: [
        {
          name: "execution_start",
          description: "Start durable execution.",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      envVars: { FAKE_ACP_HTTP_MCP: "1" },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    const configPrefix = "mcp-server-config:";
    const configText = agentMessageTexts().find((text) => text.startsWith(configPrefix));
    if (!configText) throw new Error("Fake ACP agent did not report MCP server config");
    const [server] = JSON.parse(configText.slice(configPrefix.length)) as Array<{
      headers: { name: string; value: string }[];
      name: string;
      type: string;
      url: string;
    }>;
    expect(server).toMatchObject({
      name: ACP_BRIDGE_MCP_SERVER_NAME,
      type: "http",
    });
    expect(server?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/thread-/);
    // The HTTP MCP transport must carry the per-bridge bearer token — a thread
    // id alone is a routing key, not a secret.
    expect(server.headers).toEqual([
      { name: "Authorization", value: expect.stringMatching(/^Bearer \S+$/) },
    ]);
    const authHeaders = Object.fromEntries(server.headers.map((h) => [h.name, h.value]));

    // A request WITHOUT the bearer token is rejected before it can drive tools.
    const unauthorized = await fetch(server!.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
    });
    expect(unauthorized.status).toBe(401);

    const initialize = await fetch(server!.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...authHeaders },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
    });
    const initializeBody = await initialize.json();
    expect(initialize.status, JSON.stringify(initializeBody)).toBe(200);
    expect(initializeBody).toMatchObject({
      result: { capabilities: { tools: {} }, protocolVersion: "2025-03-26" },
    });
    const listed = await fetch(server!.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...authHeaders },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(await listed.json()).toMatchObject({ result: { tools: [{ name: "execution_start" }] } });
  });

  it("forwards ACP dynamic tool calls through the runtime tool-call contract", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    const configPrefix = "mcp-server-config:";
    const configText = agentMessageTexts().find((text) =>
      text.startsWith(configPrefix),
    );
    if (!configText) {
      throw new Error("Fake ACP agent did not report MCP server config");
    }
    const [mcpServerConfig] = JSON.parse(
      configText.slice(configPrefix.length),
    ) as { env: { name: string; value: string }[]; name: string }[];
    if (!mcpServerConfig) {
      throw new Error("Fake ACP agent reported no MCP server config");
    }
    expect(mcpServerConfig?.name).toBe(ACP_BRIDGE_MCP_SERVER_NAME);
    const env = new Map(
      mcpServerConfig.env.map(({ name, value }) => [name, value]),
    );
    const host = env.get("ZCC_ACP_DYNAMIC_TOOL_HOST");
    const port = Number(env.get("ZCC_ACP_DYNAMIC_TOOL_PORT"));
    const threadId = env.get("ZCC_ACP_DYNAMIC_TOOL_THREAD_ID");
    const token = env.get("ZCC_ACP_DYNAMIC_TOOL_TOKEN");
    if (!host || !Number.isInteger(port) || !threadId || !token) {
      throw new Error("MCP server config is missing dynamic tool bridge env");
    }

    const bridgeCall = callDynamicToolBridge({
      callId: "test-dynamic-tool-call",
      host,
      port,
      threadId,
      token,
      tool: "update_environment_directory",
      toolArguments: { path: "/tmp/next-worktree" },
    });
    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "item/tool/call" && message.id !== undefined,
        ),
      "forwarded dynamic tool call",
    );
    expect(forwarded.params).toMatchObject({
      arguments: { path: "/tmp/next-worktree" },
      providerThreadId,
      threadId: bbThreadId,
      tool: "update_environment_directory",
      turnId: null,
    });

    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: forwarded.id,
        result: {
          success: true,
          contentItems: [
            { type: "inputText", text: "environment directory updated" },
          ],
        },
      }),
    );

    await expect(bridgeCall).resolves.toEqual({
      content: "environment directory updated",
      contentBlocks: [
        { type: "text", text: "environment directory updated" },
      ],
      images: [],
      isError: false,
      ok: true,
    });
  });

  it("binds a forwarded dynamic tool to the agent's generic MCP announcement", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      dynamicTools: [
        {
          name: "execution_start",
          description: "Start a durable execution.",
          inputSchema: { type: "object" },
        },
        {
          name: "ask_user_question",
          description: "Ask the user a question.",
          inputSchema: { type: "object" },
        },
      ],
      envVars: { FAKE_ACP_HTTP_MCP: "1" },
    });

    const configPrefix = "mcp-server-config:";
    const configTurnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
    });
    await waitForResponse(configTurnId);
    await waitForTurnCompleted();
    const configText = await waitFor(
      () => agentMessageTexts().find((text) => text.startsWith(configPrefix)),
      "MCP server config",
    );
    const [mcpServerConfig] = JSON.parse(configText.slice(configPrefix.length)) as Array<{ url: string; headers: { name: string; value: string }[] }>;
    const authHeaders = Object.fromEntries(mcpServerConfig.headers.map((h) => [h.name, h.value]));

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "announce-mcp-tool", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitFor(
      () => threadEventsOfType("item/started").find((event) =>
        (event.item as { type?: string; tool?: string } | undefined)?.type === "toolCall" &&
        (event.item as { tool?: string } | undefined)?.tool === "other"),
      "generic MCP tool announcement",
    );

    const bridgeCall = fetch(mcpServerConfig.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...authHeaders },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "execution-start-call",
        method: "tools/call",
        params: { name: "execution_start", arguments: { launchRequestId: "launch-1" } },
      }),
    }).then((response) => response.json());
    const forwarded = await waitFor(
      () => output.messages.find((message) =>
        message.method === "item/tool/call" && message.id !== undefined),
      "forwarded execution tool call",
    );
    handleLine(JSON.stringify({
      jsonrpc: "2.0",
      id: forwarded.id,
      result: { success: true, contentItems: [{ type: "inputText", text: "started" }] },
    }));
    await expect(bridgeCall).resolves.toMatchObject({
      result: { content: [{ text: "started", type: "text" }] },
    });

    const stopId = sendRequest("thread/stop", {
      threadId: bbThreadId,
      providerThreadId,
      intent: "interrupt",
      activeTurnId: null,
    });
    await waitForResponse(stopId);
    const completed = await waitFor(
      () => threadEventsOfType("item/completed").find((event) =>
        (event.item as { type?: string; tool?: string } | undefined)?.type === "toolCall" &&
        (event.item as { tool?: string } | undefined)?.tool === "execution_start"),
      "bound execution tool completion",
    );
    expect(completed.item).toMatchObject({
      server: "zcc",
      tool: "execution_start",
    });
    startedProviderThreadIds.pop();
  }, 10_000);

  // Canonical sessions carry no skill roots in their options; the roots the
  // runtime configures once per process must reach the session instructions of
  // every session built afterwards, or injected skills are silently dropped.
  it("lists skills/configure roots in canonical session instructions", async () => {
    const configureId = sendRequest("skills/configure", {
      roots: [
        {
          id: "root_a",
          path: "/staged/acp-skills",
          skills: [{ name: "deploy", description: "Ship the app." }],
        },
      ],
    });
    expect((await waitForResponse(configureId)).error).toBeUndefined();

    try {
    const promptLog = join(workspaceDir, "canonical-skills-prompt-log.jsonl");
    const threadId = "thread-canonical-skills";
    const startId = sendRequest("thread/start", {
      threadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: {
        instructions: "Be terse.",
        envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: {
          acpLaunchSpec: {
            displayName: "Fake ACP Agent",
            command: process.execPath,
            args: [FAKE_AGENT_PATH],
            env: {},
          },
        },
      },
    });
    const startResponse = await waitForResponse(startId);
    expect(startResponse.error).toBeUndefined();
    const providerThreadId =
      typeof startResponse.result === "object" &&
      startResponse.result !== null &&
      !Array.isArray(startResponse.result) &&
      typeof startResponse.result.providerThreadId === "string"
        ? startResponse.result.providerThreadId
        : "";
    startedProviderThreadIds.push(providerThreadId);

    const turnId = sendRequest("turn/start", {
      threadId,
      providerThreadId,
      clientRequestId: "creq_abcdefghjk",
      input: [{ type: "text", text: "hi", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
    });
    await waitForResponse(turnId);
    await waitForFileWithRealTimer(promptLog, content => content.endsWith("\n") && typeof JSON.parse(content.trim().split("\n")[0] ?? "null") === "string");

    const prompt: unknown = JSON.parse(
      readFileSync(promptLog, "utf8").trim().split("\n")[0] ?? "null",
    );
    expect(prompt).toContain("Available ZCC skills:");
    expect(prompt).toContain(
      "- deploy: Ship the app. (SKILL.md: /staged/acp-skills/deploy/SKILL.md)",
    );
    } finally {
      // The latch is process-scoped; clear it even if an assertion fails.
      await waitForResponse(sendRequest("skills/configure", { roots: [] }));
    }
  });

  it("prepends instructions to the first prompt only", async () => {
    const { providerThreadId } = await startThread({
      instructions: "Be terse.",
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hi", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    const texts = agentMessageTexts();
    expect(texts.at(-1)).toBe(
      "echo:<system_instructions>\nBe terse.\n</system_instructions>\nhi",
    );
  });

  it("hides a leading system-instruction prompt echo from the assistant stream", async () => {
    const { providerThreadId } = await startThread({
      instructions: "Be terse.",
      envVars: { FAKE_ACP_REPLAY_INSTRUCTION_ECHO: "1" },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hi", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    const texts = agentMessageTexts();
    expect(texts.at(-1)).toBe("Hi.");
    expect(texts.join("")).not.toContain("<system_instructions>");
  });

  it("auto-allows permission requests in full mode", async () => {
    const { providerThreadId } = await startThread({ permissionMode: "full" });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "request-permission", mentions: [] }],
    });
    await waitForResponse(turnId);
    const asked = await answerPolicy({ action: "allow" });
    await waitForTurnCompleted();

    expect(asked).toMatchObject({
      threadId: expect.any(String),
      providerThreadId,
      callId: "perm-tool-1",
      toolName: "acp.execute",
      input: { kind: "execute", title: "Run rm", command: "rm -rf /tmp/scratch" },
    });
    expect(
      output.messages.filter(
        (message) => message.method === "interaction/request",
      ),
    ).toHaveLength(0);
    expect(agentMessageTexts()).toContain("permission:yes");
  });

  it.each(["full", "accept-edits"] as const)(
    "refuses a permission request the policy denies in %s mode, without asking a human",
    async (permissionMode) => {
      const { providerThreadId } = await startThread({
        permissionMode,
        permissionEscalation: "ask",
      });
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "request-permission", mentions: [] }],
      });
      await waitForResponse(turnId);
      await answerPolicy({ action: "deny", reason: "no shell" });
      await waitForTurnCompleted();

      expect(agentMessageTexts()).toContain("permission:no");
      expect(
        output.messages.filter((message) => message.method === "interaction/request"),
      ).toHaveLength(0);
    },
  );

  it.each(["full", "accept-edits"] as const)(
    "refuses a Cursor-dialect permission request the policy denies in %s mode",
    async (permissionMode) => {
      const { providerThreadId } = await startThread({
        dialectId: "cursor",
        permissionMode,
        permissionEscalation: "ask",
      });
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "request-permission", mentions: [] }],
      });
      await waitForResponse(turnId);
      const asked = await answerPolicy({ action: "deny", reason: "no shell" });
      await waitForTurnCompleted();

      expect(asked).toMatchObject({ toolName: "acp.execute" });
      expect(agentMessageTexts()).toContain("permission:no");
      expect(
        output.messages.filter((message) => message.method === "interaction/request"),
      ).toHaveLength(0);
    },
  );

  it("refuses a permission request when the policy answer is invalid", async () => {
    const { providerThreadId } = await startThread({ permissionMode: "full" });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "request-permission", mentions: [] }],
    });
    await waitForResponse(turnId);
    const asked = await waitFor(
      () => output.messages.find((message) => message.method === "tool/policy/decide" && message.id !== undefined),
      "native tool policy request",
    );
    handleLine(JSON.stringify({ jsonrpc: "2.0", id: asked.id, result: { action: "maybe" } }));
    await waitForTurnCompleted();
    expect(agentMessageTexts()).toContain("permission:no");
  });

  it("forwards permission requests to the runtime in ask mode", async () => {
    const { bbThreadId, providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "request-permission", mentions: [] }],
    });
    await waitForResponse(turnId);
    await answerPolicy({ action: "allow" });

    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "interaction/request" &&
            message.id !== undefined,
        ),
      "forwarded permission request",
    );
    // The canonical interaction carries the approval payload; the turn id is
    // runtime-stamped under the narrow grammar, so the bridge sends the
    // wire contract's unresolved marker (null) and the runtime attaches its
    // active turn for the thread.
    expect(forwarded.params).toMatchObject({
      threadId: bbThreadId,
      providerThreadId,
      turnId: null,
      payload: {
        kind: "approval",
        subject: expect.objectContaining({ command: "rm -rf /tmp/scratch" }),
      },
    });

    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: forwarded.id,
        result: { decision: "deny" },
      }),
    );

    await waitForTurnCompleted();
    expect(agentMessageTexts()).toContain("permission:no");
  });

  it("answers session-grant decisions with the allow_always option", async () => {
    const { providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "request-permission", mentions: [] }],
    });
    await waitForResponse(turnId);
    await answerPolicy({ action: "allow" });
    const forwarded = await waitFor(
      () =>
        output.messages.find(
          (message) =>
            message.method === "interaction/request" &&
            message.id !== undefined,
        ),
      "forwarded permission request",
    );
    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: forwarded.id,
        result: { decision: "allow_for_session", grantedPermissions: null },
      }),
    );
    await waitForTurnCompleted();
    expect(agentMessageTexts()).toContain("permission:always");
  });

  it("performs client fs writes inside the workspace and reports them", async () => {
    const targetPath = join(workspaceDir, "agent-output.txt");
    const { bbThreadId, providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
      envVars: { FAKE_ACP_WRITE_PATH: targetPath },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "write-file", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("write:ok");
    expect(readFileSync(targetPath, "utf8")).toBe("hello from agent\n");
    expect(
      threadEventsOfType("item/completed").map((event) => event.item),
    ).toContainEqual(
      expect.objectContaining({
        type: "fileChange",
        changes: [expect.objectContaining({ path: targetPath, kind: "add" })],
      }),
    );
  });

  it("plays a scripted reply: streamed text, then a client fs write", async () => {
    const targetPath = join(workspaceDir, ".zcc", "teams", "docs-squad.json");
    const scriptPath = join(workspaceDir, "script.json");
    writeFileSync(scriptPath, JSON.stringify({
      match: "Docs Squad",
      steps: [
        { say: "Setting it up now. ", wordMs: 0 },
        { write: { path: targetPath, content: "{}\n" } },
        { say: "Done.", wordMs: 0 },
      ],
    }));
    const { providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
      envVars: { FAKE_ACP_SCRIPT: scriptPath },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "Set up a Docs Squad", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts().join("")).toContain("Setting it up now. Done.");
    expect(readFileSync(targetPath, "utf8")).toBe("{}\n");
  });

  it("plays scripted zcc tool calls over HTTP MCP, filling captured values into later steps", async () => {
    const scriptPath = join(workspaceDir, "tool-script.json");
    writeFileSync(scriptPath, JSON.stringify({
      match: "Draft a doc",
      steps: [
        { tool: { name: "design_doc_create", arguments: { title: "Pricing" }, capture: { doc: "Created design doc (\\S+)" } } },
        { tool: { name: "design_doc_comment", arguments: { doc: "{{doc}}", resolve: "c_1" } } },
        { say: "::design-doc{id=\"{{doc}}\"} {{missing}}", wordMs: 0 },
      ],
    }));
    const { providerThreadId } = await startThread({
      dynamicTools: [
        { name: "design_doc_create", description: "Create.", inputSchema: { type: "object" } },
        { name: "design_doc_comment", description: "Comment.", inputSchema: { type: "object" } },
      ],
      envVars: { FAKE_ACP_SCRIPT: scriptPath, FAKE_ACP_HTTP_MCP: "1" },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "Draft a doc", mentions: [] }],
    });
    const answered = new Set<string | number>();
    const answer = async (tool: string, text: string, isError = false) => {
      const call = await waitFor(
        () => output.messages.find((message) =>
          message.method === "item/tool/call" && message.id !== undefined && !answered.has(message.id) &&
          (message.params as { tool?: string } | undefined)?.tool === tool),
        `forwarded ${tool}`,
      );
      answered.add(call.id!);
      handleLine(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: { success: !isError, contentItems: [{ type: "inputText", text }] } }));
      return call.params as { arguments?: Record<string, unknown> };
    };
    expect((await answer("design_doc_create", "Created design doc dd_42 (\"Pricing\").")).arguments).toEqual({ title: "Pricing" });
    expect((await answer("design_doc_comment", "No such comment", true)).arguments).toEqual({ doc: "dd_42", resolve: "c_1" });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts().join("")).toContain("::design-doc{id=\"dd_42\"} {{missing}}");
    const tools = threadEventsOfType("item/completed")
      .map((event) => event.item as { type?: string; tool?: string; status?: string })
      .filter((item) => item.type === "toolCall");
    expect(tools.map((item) => item.tool)).toEqual(["design_doc_create", "design_doc_comment"]);

    // A later turn still sees what the first one captured.
    writeFileSync(scriptPath, JSON.stringify({ match: "Again", steps: [{ say: "again {{doc}}", wordMs: 0 }] }));
    const second = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "Again", mentions: [] }],
    });
    await waitForResponse(second);
    await waitFor(() => agentMessageTexts().join("").includes("again dd_42") || undefined, "second turn reuses dd_42");
  });

  it("reports a scripted tool call as failed when no HTTP MCP server was offered", async () => {
    const scriptPath = join(workspaceDir, "tool-script-no-mcp.json");
    writeFileSync(scriptPath, JSON.stringify({
      match: "Use a tool",
      steps: [{ tool: { name: "design_doc_create" } }, { say: "after", wordMs: 0 }],
    }));
    const { providerThreadId } = await startThread({ envVars: { FAKE_ACP_SCRIPT: scriptPath } });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "Use a tool", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();
    expect(agentMessageTexts().join("")).toContain("after");
    expect(output.messages.some((message) => message.method === "item/tool/call")).toBe(false);
  });

  it("denies client fs writes outside the workspace in accept-edits mode", async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), "bb-acp-outside-"));
    const targetPath = join(outsideDir, "outside.txt");
    try {
      const { providerThreadId } = await startThread({
        permissionMode: "accept-edits",
        permissionEscalation: "ask",
        envVars: { FAKE_ACP_WRITE_PATH: targetPath },
      });
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "write-file", mentions: [] }],
      });
      await waitForResponse(turnId);
      await waitForTurnCompleted();

      expect(agentMessageTexts()).toContain("write:denied");
      expect(existsSync(targetPath)).toBe(false);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("allows plan-mode client fs writes under .zcc/plans", async () => {
    const targetPath = join(workspaceDir, ".zcc", "plans", "ship.plan.md");
    const { providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
      acpMode: "plan",
      envVars: { FAKE_ACP_WRITE_PATH: targetPath },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "write-file", mentions: [] }],
      options: executionOptions({
        permissionMode: "accept-edits",
        permissionEscalation: "ask",
        providerOptions: { acpMode: "plan" },
      }),
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("write:ok");
    expect(readFileSync(targetPath, "utf8")).toBe("hello from agent\n");
  });

  it("denies plan-mode client fs writes outside .zcc/plans", async () => {
    const targetPath = join(workspaceDir, "src", "foo.ts");
    const { providerThreadId } = await startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
      acpMode: "plan",
      envVars: { FAKE_ACP_WRITE_PATH: targetPath },
    });
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "write-file", mentions: [] }],
      options: executionOptions({
        permissionMode: "accept-edits",
        permissionEscalation: "ask",
        providerOptions: { acpMode: "plan" },
      }),
    });
    await waitForResponse(turnId);
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("write:denied");
    expect(existsSync(targetPath)).toBe(false);
  });

  // The canonical wire has no core field for the daemon's extra write roots;
  // they ride the provider-scoped options bag. Without them a canonical
  // accept-edits session sandboxes to cwd alone and denies writes the legacy
  // dialect allowed (thread storage, a second workspace root).
  it("allows canonical accept-edits writes into a configured extra write root", async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), "bb-acp-extra-root-"));
    const targetPath = join(outsideDir, "outside.txt");
    try {
      const threadId = "thread-canonical-extra-root";
      const startId = sendRequest("thread/start", {
        threadId,
        cwd: workspaceDir,
        instructionMode: "append",
        options: {
          envVars: { FAKE_ACP_WRITE_PATH: targetPath },
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
          providerOptions: {
            additionalWorkspaceWriteRoots: [outsideDir],
            acpLaunchSpec: {
              displayName: "Fake ACP Agent",
              command: process.execPath,
              args: [FAKE_AGENT_PATH],
              env: {},
            },
          },
        },
      });
      const startResponse = await waitForResponse(startId);
      expect(startResponse.error).toBeUndefined();
      const providerThreadId =
        typeof startResponse.result === "object" &&
        startResponse.result !== null &&
        !Array.isArray(startResponse.result) &&
        typeof startResponse.result.providerThreadId === "string"
          ? startResponse.result.providerThreadId
          : "";
      startedProviderThreadIds.push(providerThreadId);

      const turnId = sendRequest("turn/start", {
        threadId,
        providerThreadId,
        clientRequestId: "creq_abcdefghjk",
        input: [{ type: "text", text: "write-file", mentions: [] }],
        options: {
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "ask",
        },
      });
      await waitForResponse(turnId);
      await waitForFileWithRealTimer(targetPath, "hello from agent\n");

      expect(readFileSync(targetPath, "utf8")).toBe("hello from agent\n");
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("cancels a hung prompt and continues the same turn with steer input", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    const steerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "steered", mentions: [] }],
    });
    await waitForResponse(steerId);

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(agentMessageTexts()).toContain("echo:steered");
    expect(agentMessageTexts()).not.toContain("echo:hang");
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(threadEventsOfType("turn/completed")).toHaveLength(1);
  });

  it("accepts a steer only once its re-prompt reaches the agent", async () => {
    const { providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);
    const steerRequestId = "creq_steer23456";
    const steerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: steerRequestId,
      input: [{ type: "text", text: "steered", mentions: [] }],
    });
    await waitForResponse(steerId);
    await waitForTurnCompleted();
    const accepted = threadEventsOfType("turn/input/accepted")
      .filter((event) => event.clientRequestId === steerRequestId);
    expect(accepted).toHaveLength(1);
    expect(agentMessageTexts()).toContain("echo:steered");
  });

  it("keeps partial output from the cancelled prompt then continues", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "slow first", mentions: [] }],
    });
    await waitForResponse(turnId);
    await waitFor(
      () =>
        agentMessageTexts().includes("echo:slow first") ? true : undefined,
      "first prompt echo",
    );

    const steerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "steered", mentions: [] }],
    });
    await waitForResponse(steerId);

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    // The cancelled prompt's partial output and the steered continuation
    // stream into the same assistant item.
    expect(agentMessageTexts().join("")).toContain("echo:slow first");
    expect(agentMessageTexts().join("")).toContain("echo:steered");
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(threadEventsOfType("turn/completed")).toHaveLength(1);
  });

  it("delivers stacked steers on the same turn", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    const firstSteerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "first-steer", mentions: [] }],
    });
    const secondSteerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "second-steer", mentions: [] }],
    });
    await waitForResponse(firstSteerId);
    await waitForResponse(secondSteerId);

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(agentMessageTexts().join("")).toContain("echo:first-steer");
    expect(agentMessageTexts().join("")).toContain("echo:second-steer");
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(threadEventsOfType("turn/completed")).toHaveLength(1);
  });

  it("cancels a stacked steer prompt that also hangs", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    // The first steer also hangs, so the second steer must trigger a second
    // cancel instead of waiting for a prompt that never finishes.
    const firstSteerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "hang again", mentions: [] }],
    });
    const secondSteerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "second-steer", mentions: [] }],
    });
    await waitForResponse(firstSteerId);
    await waitForResponse(secondSteerId);

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(agentMessageTexts()).toContain("echo:second-steer");
    expect(threadEventsOfType("turn/started")).toHaveLength(1);
    expect(threadEventsOfType("turn/completed")).toHaveLength(1);
  });

  it("runs the builtin /compact command as compaction, not as a prompt", async () => {
    const promptLog = join(workspaceDir, "compact-prompt-log.jsonl");
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    // The compaction turn is a context-maintenance turn, not model input: the
    // agent ran its own /compact command and the thread reports compaction.
    expect(threadEventsOfType("thread/compacted")).toHaveLength(1);
    expect(
      threadEvents().filter(
        (event) =>
          event.type === "item/started" &&
          (event.item as { type?: string } | undefined)?.type ===
            "contextCompaction",
      ),
    ).toHaveLength(1);
    expect(loggedPrompts(promptLog)).toEqual(["/compact"]);
    expect(agentMessageTexts()).not.toContain("echo:/compact");
  });

  it("fails the compaction turn legibly when the agent rejects the request", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_PROMPT_ERROR: "1" },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();

    // The agent's own reason reaches the thread, and a rejected maintenance
    // prompt never reports a shrunk context.
    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({
      status: "failed",
      error: { message: "Fake prompt failure" },
    });
    expect(threadEventsOfType("thread/compacted")).toEqual([]);
  });

  it("does not report an ACP refusal as successful compaction", async () => {
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_COMPACT_STOP_REASON: "refusal" },
    });

    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });
    expect((await waitForResponse(turnId)).error).toBeUndefined();

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({
      status: "failed",
      error: { message: "Agent stopped compaction: refusal" },
    });
    expect(threadEventsOfType("thread/compacted")).toEqual([]);
  });

  it("rejects steers when no turn is active", async () => {
    const { providerThreadId } = await startThread();
    const steerId = sendTurnRequest("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "late", mentions: [] }],
    });
    const response = await waitForResponse(steerId);
    expect(response.error?.code).toBe(ACP_BRIDGE_NO_ACTIVE_TURN_ERROR_CODE);
    expect(response.error?.message).toMatch(/No active turn/);
  });

  it("cancels the active turn on thread/stop", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await waitForResponse(turnId);

    const stopId = sendRequest("thread/stop", {
      threadId: bbThreadIdFor(providerThreadId),
      providerThreadId,
      intent: "interrupt",
      activeTurnId: null,
    });
    const stopResponse = await waitForResponse(stopId);
    expect(stopResponse.result).toEqual({ ok: true });

    const completed = await waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "interrupted" });
    startedProviderThreadIds.pop();
  });

  describe("plugin MCP servers and native-tool policy edge cases", () => {
    const PLUGIN_SERVER = {
      name: "plugin_demo_srv",
      type: "stdio",
      command: "node",
      args: ["srv.js"],
      env: { TOKEN: "secret" },
    };
    const DYNAMIC_TOOL: DynamicTool = {
      name: "demo_tool",
      description: "Demo.",
      inputSchema: { type: "object", properties: {} },
    };

    async function reportedMcpServers(
      args: StartThreadArgs,
    ): Promise<{ name: string }[]> {
      const { providerThreadId } = await startThread(args);
      sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "echo-mcp-server-config", mentions: [] }],
      });
      await waitForTurnCompleted();
      const prefix = "mcp-server-config:";
      const text = agentMessageTexts().find((t) => t.startsWith(prefix));
      if (!text) throw new Error("Fake ACP agent did not report MCP servers");
      return JSON.parse(text.slice(prefix.length)) as { name: string }[];
    }

    it("offers plugin servers even when the session has no dynamic tools", async () => {
      const servers = await reportedMcpServers({ mcpServers: [PLUGIN_SERVER] });
      expect(servers).toEqual([
        {
          name: "plugin_demo_srv",
          command: "node",
          args: ["srv.js"],
          env: [{ name: "TOKEN", value: "secret" }],
        },
      ]);
    });

    it("appends plugin servers after the zcc bridge server", async () => {
      const servers = await reportedMcpServers({
        dynamicTools: [DYNAMIC_TOOL],
        mcpServers: [PLUGIN_SERVER],
      });
      expect(servers.map((server) => server.name)).toEqual([
        ACP_BRIDGE_MCP_SERVER_NAME,
        "plugin_demo_srv",
      ]);
    });

    it("withholds plugin servers from a cursor-agent binary", async () => {
      const launcher = join(workspaceDir, "cursor-agent");
      writeFileSync(
        launcher,
        `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT_PATH}" "$@"\n`,
      );
      chmodSync(launcher, 0o755);
      const servers = await reportedMcpServers({
        agent: { command: launcher, args: [] },
        mcpServers: [PLUGIN_SERVER],
      });
      expect(servers).toEqual([]);
    });

    it("puts a bare permission request to the policy under fallback ids", async () => {
      const { providerThreadId } = await startThread({
        permissionMode: "full",
        envVars: { FAKE_ACP_PERMISSION_BARE: "1" },
      });
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "request-permission", mentions: [] }],
      });
      await waitForResponse(turnId);
      const asked = await answerPolicy({ action: "allow" });
      await waitForTurnCompleted();

      expect(asked).toMatchObject({
        providerThreadId,
        callId: "acp-permission",
        toolName: "acp.tool",
        input: {},
      });
      expect(agentMessageTexts()).toContain("permission:yes");
    });

    it("forwards tool-call locations to the policy", async () => {
      const { providerThreadId } = await startThread({
        permissionMode: "full",
        envVars: { FAKE_ACP_PERMISSION_BARE: "locations" },
      });
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "request-permission", mentions: [] }],
      });
      await waitForResponse(turnId);
      const asked = await answerPolicy({ action: "allow" });
      await waitForTurnCompleted();

      expect(asked).toMatchObject({
        input: { locations: [{ path: "/tmp/scratch/file.txt", line: 3 }] },
      });
    });

    it("drops a late allow when the thread is interrupted while the policy decides", async () => {
      const { providerThreadId } = await startThread({
        permissionMode: "full",
      });
      const turnId = sendTurnRequest("turn/start", providerThreadId, {
        input: [{ type: "text", text: "request-permission", mentions: [] }],
      });
      await waitForResponse(turnId);
      const asked = await waitFor(
        () =>
          output.messages.find(
            (message) =>
              message.method === "tool/policy/decide" &&
              message.id !== undefined,
          ),
        "native tool policy request",
      );

      const stopId = sendRequest("thread/stop", {
        threadId: bbThreadIdFor(providerThreadId),
        providerThreadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await waitForResponse(stopId);
      startedProviderThreadIds.pop();

      // The late allow arrives after the stop already answered the agent.
      handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: asked.id, result: { action: "allow" } }),
      );
      await waitForTurnCompleted();
      expect(agentMessageTexts()).not.toContain("permission:yes");
      expect(agentMessageTexts().filter((t) => t.startsWith("permission:yes"))).toEqual([]);
      expect(
        output.messages.filter((message) => message.method === "interaction/request"),
      ).toHaveLength(0);
    });
  });

  it.each([
    ["thread/start", "session/new", {}],
    ["thread/resume", "session/load", { FAKE_ACP_LOAD_SESSION: "1" }],
    ["thread/fork", "session/fork", { FAKE_ACP_FORK_SESSION: "1" }],
  ] as const)(
    "forwards only approved extra roots on %s for capable agents",
    async (requestMethod, sessionMethod, capabilities) => {
      const requestLog = join(workspaceDir, "root-requests.jsonl");
      const extraRoot = join(workspaceDir, "extra");
      const id = sendRequest(requestMethod, {
        threadId: "thread-extra-dirs",
        cwd: workspaceDir,
        instructionMode: "append",
        ...(requestMethod === "thread/resume"
          ? { providerThreadId: "source-roots" }
          : requestMethod === "thread/fork"
            ? { sourceProviderThreadId: "source-roots" }
            : {}),
        options: executionOptions({
          providerOptions: {
            ...launchProviderOptions({
              envVars: {
                ...capabilities,
                FAKE_ACP_ADDITIONAL_DIRECTORIES: "1",
                FAKE_ACP_REQUEST_LOG: requestLog,
              },
            }),
            additionalWorkspaceWriteRoots: [workspaceDir, extraRoot, extraRoot],
          },
        }),
      });
      const response = await waitForResponse(id);
      expect(response.error).toBeUndefined();
      const providerThreadId = (response.result as { providerThreadId: string })
        .providerThreadId;
      startedProviderThreadIds.push(providerThreadId);
      const forwarded = loggedAcpRequests(requestLog).find(
        (r) => r.method === sessionMethod,
      );
      expect(forwarded?.params).toMatchObject({
        cwd: workspaceDir,
        additionalDirectories: [extraRoot],
      });
    },
  );

  it.each([undefined, "null", "1"])(
    "omits native directories when capability or extra roots are absent (%s)",
    async (capability) => {
      const requestLog = join(workspaceDir, "no-extra-dirs.jsonl");
      await startThread({
        additionalWorkspaceWriteRoots:
          capability === "1" ? [workspaceDir] : [join(workspaceDir, "extra")],
        envVars: {
          FAKE_ACP_REQUEST_LOG: requestLog,
          ...(capability ? { FAKE_ACP_ADDITIONAL_DIRECTORIES: capability } : {}),
        },
      });
      expect(
        loggedAcpRequests(requestLog).find((r) => r.method === "session/new")
          ?.params,
      ).not.toHaveProperty("additionalDirectories");
    },
  );

  it("restores a capable session when only the approved write roots change", async () => {
    const requestLog = join(workspaceDir, "changed-roots.jsonl");
    const launch = {
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_ADDITIONAL_DIRECTORIES: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    };
    const { providerThreadId } = await startThread({
      ...launch,
      additionalWorkspaceWriteRoots: [join(workspaceDir, "old")],
    });
    for (const roots of [
      [join(workspaceDir, "new")],
      [join(workspaceDir, "new")],
      [],
    ]) {
      await completeTurnWith(
        providerThreadId,
        "echo-argv",
        executionOptions({
          providerOptions: {
            ...launchProviderOptions(launch),
            additionalWorkspaceWriteRoots: roots,
          },
        }),
      );
    }
    const lifecycles = loggedAcpRequests(requestLog).filter(
      (r) => r.method === "session/new" || r.method === "session/load",
    );
    expect(lifecycles).toHaveLength(3);
    expect(lifecycles[1]?.params?.additionalDirectories).toEqual([
      join(workspaceDir, "new"),
    ]);
    expect(lifecycles[2]?.params).not.toHaveProperty("additionalDirectories");
    expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
      providerThreadId,
      contextLost: false,
    });
  });

  it("does not restart an unsupported agent when approved write roots change", async () => {
    const requestLog = join(workspaceDir, "unsupported-roots.jsonl");
    const { providerThreadId } = await startThread({
      envVars: { FAKE_ACP_REQUEST_LOG: requestLog },
    });
    await completeTurnWith(
      providerThreadId,
      "echo-argv",
      executionOptions({
        providerOptions: {
          additionalWorkspaceWriteRoots: [join(workspaceDir, "new")],
        },
      }),
    );
    expect(
      loggedAcpRequests(requestLog).filter((r) => r.method === "initialize"),
    ).toHaveLength(1);
    expect(notifications("session/replaced")).toHaveLength(0);
  });

  it("forks an advertised ACP session with the target cwd and MCP servers", async () => {
    const forkLog = join(workspaceDir, "fork-params.json");
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        model: "fake/strong",
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_FORK_LOG: forkLog,
              FAKE_ACP_MODELS_FIELD: "1",
            },
          }),
        },
      }),
      dynamicTools: [
        {
          name: "fork_tool",
          description: "Tool available to the fork",
          inputSchema: { type: "object" },
        },
      ],
      sourceProviderThreadId: "source-session",
    });
    const response = await waitForResponse(forkId);
    const result = response.result;
    if (
      typeof result !== "object" ||
      result === null ||
      Array.isArray(result) ||
      typeof result.providerThreadId !== "string"
    ) {
      throw new Error("thread/fork did not return a providerThreadId");
    }
    startedProviderThreadIds.push(result.providerThreadId);
    expect(result.providerThreadId).toMatch(/^fake-fork-/u);

    await waitForFileWithRealTimer(forkLog);
    expect(JSON.parse(readFileSync(forkLog, "utf8"))).toMatchObject({
      sessionId: "source-session",
      cwd: workspaceDir,
      mcpServers: [{ name: ACP_BRIDGE_MCP_SERVER_NAME }],
    });
    expect(notifications("thread/identity").at(-1)?.params).toEqual({
      threadId: "thread-fork",
      providerThreadId: result.providerThreadId,
      sessionRestorable: false,
    });

    sendTurnRequest("turn/start", result.providerThreadId, {
      input: [{ type: "text", text: "echo-mcp-servers", mentions: [] }],
    });
    await waitForTurnCompleted();
    expect(agentMessageTexts()).toContain(
      `mcp-servers:${ACP_BRIDGE_MCP_SERVER_NAME}`,
    );

    const completedTurnCount = threadEventsOfType("turn/completed").length;
    sendTurnRequest("turn/start", result.providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });
    await waitFor(
      () =>
        threadEventsOfType("turn/completed").length > completedTurnCount
          ? threadEventsOfType("turn/completed").at(-1)
          : undefined,
      "second acp/turn/completed notification",
    );
    expect(agentMessageTexts()).toContain("selected-model:fake/strong");
  });

  it("rejects a checkpoint fork before session/fork", async () => {
    const forkLog = join(workspaceDir, "checkpoint-fork-params.json");
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-checkpoint-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_FORK_SESSION: "1", FAKE_ACP_FORK_LOG: forkLog },
          }),
        },
      }),
      sourceProviderThreadId: "source-session",
      sourceProviderCheckpointId: "message-7",
    });

    const response = await waitForResponse(forkId);
    expect(response.error?.message).toMatch(/cannot fork at a checkpoint/u);
    expect(existsSync(forkLog)).toBe(false);
    expect(notifications("thread/identity")).toEqual([]);
  });

  it.each([
    ["thread/start", {}, "acp-opencode"],
    ["thread/resume", { providerThreadId: "source-session" }, "acp-cursor"],
    ["thread/fork", { sourceProviderThreadId: "source-session" }, undefined],
  ])(
    "fails closed for automated ACP %s before starting an ACP session",
    async (method, extra, providerId) => {
      const id = sendRequest(method, {
        ...(providerId ? { providerId } : {}),
        threadId: `automated-${method}`,
        cwd: workspaceDir,
        instructionMode: "append",
        sessionKind: "automated",
        options: executionOptions({
          providerOptions: { acpLaunchSpec: acpLaunchSpec({}) },
        }),
        ...extra,
      });

      const response = await waitForResponse(id);
      expect(response.error).toMatchObject({
        code: -32602,
          message: expect.stringContaining("Automated ACP sessions are unsupported"),
      });
      expect(notifications("thread/identity")).toEqual([]);
    },
  );

  it("allows an interactive OpenCode ACP session", async () => {
    const started = await startThread({ providerId: "acp-opencode" });
    expect(started.providerThreadId).toMatch(/^fake-sess-/u);
  });

  it("rejects a fork result that reuses the source session id", async () => {
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-colliding-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_FORK_REUSE_SOURCE_ID: "1",
            },
          }),
        },
      }),
      sourceProviderThreadId: "source-session",
    });

    const response = await waitForResponse(forkId);
    expect(response.error?.message).toMatch(
      /returned an active session ID for session\/fork/u,
    );
    expect(notifications("thread/identity")).toEqual([]);
  });

  it("rejects fork before session/fork when the agent omits the capability", async () => {
    const forkLog = join(workspaceDir, "unsupported-fork-params.json");
    const forkId = sendRequest("thread/fork", {
      threadId: "thread-unsupported-fork",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_FORK_LOG: forkLog },
          }),
        },
      }),
      sourceProviderThreadId: "source-session",
    });

    const response = await waitForResponse(forkId);
    expect(response.error?.message).toMatch(
      /does not advertise session\/fork support/u,
    );
    expect(existsSync(forkLog)).toBe(false);
    expect(notifications("thread/identity")).toEqual([]);
  });

  it("resumes via session/load when the agent supports it", async () => {
    const first = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    await stopThread(first.providerThreadId);
    startedProviderThreadIds.pop();

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_LOAD_SESSION: "1" },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const response = await waitForResponse(resumeId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    expect(threadEventsOfType("provider/warning")).toHaveLength(0);
    startedProviderThreadIds.push(first.providerThreadId);
  });

  it("forwards context usage reported during session/load", async () => {
    const first = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    await stopThread(first.providerThreadId);
    startedProviderThreadIds.pop();

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_LOAD_SESSION: "1",
              FAKE_ACP_USAGE_ON_LOAD: "1",
            },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const response = await waitForResponse(resumeId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    expect(
      threadEventsOfType("thread/contextWindowUsage/updated").at(-1),
    ).toMatchObject({
      contextWindowUsage: {
        usedTokens: 24_000,
        modelContextWindow: 128_000,
        estimated: false,
      },
    });
    startedProviderThreadIds.push(first.providerThreadId);
  });

  it("ignores load-time context usage for a different session", async () => {
    const first = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    await stopThread(first.providerThreadId);
    startedProviderThreadIds.pop();

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_LOAD_SESSION: "1",
              FAKE_ACP_USAGE_ON_LOAD: "1",
              FAKE_ACP_USAGE_SESSION_ID: "different-session",
            },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const response = await waitForResponse(resumeId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    expect(threadEventsOfType("thread/contextWindowUsage/updated")).toEqual([]);
    startedProviderThreadIds.push(first.providerThreadId);
  });

  it("discards load-time context usage when session/load fails", async () => {
    const first = await startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });
    await stopThread(first.providerThreadId);
    startedProviderThreadIds.pop();

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FAIL_LOAD: "1",
              FAKE_ACP_USAGE_ON_LOAD: "1",
            },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const response = await waitForResponse(resumeId);
    const result = response.result;
    if (
      typeof result !== "object" ||
      result === null ||
      Array.isArray(result) ||
      typeof result.providerThreadId !== "string"
    ) {
      throw new Error("thread/resume did not return a providerThreadId");
    }
    expect(result.providerThreadId).not.toBe(first.providerThreadId);
    expect(threadEventsOfType("thread/contextWindowUsage/updated")).toEqual([]);
    expect(threadEventsOfType("provider/warning")).not.toHaveLength(0);
    startedProviderThreadIds.push(result.providerThreadId);
  });

  it("re-applies ACP-native reasoning after session/load resume", async () => {
    const first = await startThread({
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
    });
    await stopThread(first.providerThreadId);
    startedProviderThreadIds.pop();

    const resumeId = sendRequest("thread/resume", {
      threadId: first.bbThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        model: "fake/strong",
        reasoningLevel: "high",
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_LOAD_SESSION: "1",
              FAKE_ACP_MODEL_CONFIG: "1",
              FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
            },
          }),
        },
      }),
      providerThreadId: first.providerThreadId,
    });
    const response = await waitForResponse(resumeId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    startedProviderThreadIds.push(first.providerThreadId);

    sendTurnRequest("turn/start", first.providerThreadId, {
      input: [{ type: "text", text: "echo-selected-effort", mentions: [] }],
    });
    await waitForTurnCompleted();

    expect(agentMessageTexts()).toContain("selected-effort:high");
  });

  it("falls back to a fresh session with a warning when load is unsupported", async () => {
    const resumeId = sendRequest("thread/resume", {
      threadId: "thread-resume-fallback",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({}),
        },
      }),
      providerThreadId: "fake-sess-stale",
    });
    const response = await waitForResponse(resumeId);
    const result = response.result;
    if (
      typeof result !== "object" ||
      result === null ||
      Array.isArray(result) ||
      typeof result.providerThreadId !== "string"
    ) {
      throw new Error("thread/resume did not return a providerThreadId");
    }
    expect(result.providerThreadId).not.toBe("fake-sess-stale");
    startedProviderThreadIds.push(result.providerThreadId);

    expect(threadEventsOfType("provider/warning")).not.toHaveLength(0);
  });

  describe("strict native load (requireNativeLoad)", () => {
    function strictResume(args: {
      threadId: string;
      providerThreadId: string;
      envVars: Record<string, string>;
      requireNativeLoad?: boolean;
    }): number {
      return sendRequest("thread/resume", {
        threadId: args.threadId,
        cwd: workspaceDir,
        instructionMode: "append",
        options: executionOptions({
          providerOptions: {
            acpLaunchSpec: acpLaunchSpec({ envVars: args.envVars }),
          },
        }),
        providerThreadId: args.providerThreadId,
        ...(args.requireNativeLoad === false ? {} : { requireNativeLoad: true }),
      });
    }

    it("rejects before session/new when the agent cannot load sessions", async () => {
      const requestLog = join(workspaceDir, "strict-unsupported.jsonl");
      const id = strictResume({
        threadId: "thread-strict-unsupported",
        providerThreadId: "fake-sess-stale",
        envVars: { FAKE_ACP_REQUEST_LOG: requestLog },
      });
      const response = await waitForResponse(id);
      expect(response.error).toBeDefined();
      expect(response.result).toBeUndefined();
      const methods = loggedAcpRequests(requestLog).map((r) => r.method);
      expect(methods).not.toContain("session/new");
      expect(methods).not.toContain("session/load");
      expect(threadEventsOfType("provider/warning")).toEqual([]);
    });

    it("rethrows a session/load failure without a fresh session or warning", async () => {
      const first = await startThread({
        envVars: { FAKE_ACP_LOAD_SESSION: "1" },
      });
      await stopThread(first.providerThreadId);
      startedProviderThreadIds.pop();

      const requestLog = join(workspaceDir, "strict-fail-load.jsonl");
      const id = strictResume({
        threadId: first.bbThreadId,
        providerThreadId: first.providerThreadId,
        envVars: { FAKE_ACP_FAIL_LOAD: "1", FAKE_ACP_REQUEST_LOG: requestLog },
      });
      const response = await waitForResponse(id);
      expect(response.error).toBeDefined();
      expect(response.result).toBeUndefined();
      const methods = loggedAcpRequests(requestLog).map((r) => r.method);
      expect(methods).toContain("session/load");
      expect(methods).not.toContain("session/new");
      expect(threadEventsOfType("provider/warning")).toEqual([]);
    });

    it("reports nativeLoaded: true after a successful session/load", async () => {
      const first = await startThread({
        envVars: { FAKE_ACP_LOAD_SESSION: "1" },
      });
      await stopThread(first.providerThreadId);
      startedProviderThreadIds.pop();

      const id = strictResume({
        threadId: first.bbThreadId,
        providerThreadId: first.providerThreadId,
        envVars: { FAKE_ACP_LOAD_SESSION: "1" },
      });
      const response = await waitForResponse(id);
      expect(response.result).toEqual({
        providerThreadId: first.providerThreadId,
        sessionRestorable: true,
        nativeLoaded: true,
      });
      expect(threadEventsOfType("provider/warning")).toEqual([]);
      startedProviderThreadIds.push(first.providerThreadId);
    });

    it("keeps the fresh-session fallback when the flag is absent", async () => {
      const first = await startThread({
        envVars: { FAKE_ACP_LOAD_SESSION: "1" },
      });
      await stopThread(first.providerThreadId);
      startedProviderThreadIds.pop();

      const id = strictResume({
        threadId: first.bbThreadId,
        providerThreadId: first.providerThreadId,
        envVars: { FAKE_ACP_FAIL_LOAD: "1" },
        requireNativeLoad: false,
      });
      const response = await waitForResponse(id);
      const result = response.result as Record<string, unknown>;
      expect(result.providerThreadId).not.toBe(first.providerThreadId);
      expect(result).not.toHaveProperty("nativeLoaded");
      expect(threadEventsOfType("provider/warning")).not.toHaveLength(0);
      startedProviderThreadIds.push(result.providerThreadId as string);
    });
  });

  it("reports unexpected agent exits as a single provider error", async () => {
    const { bbThreadId, providerThreadId } = await startThread();
    const turnId = sendTurnRequest("turn/start", providerThreadId, {
      input: [{ type: "text", text: "die", mentions: [] }],
    });
    await waitForResponse(turnId);

    const errors = await waitFor(() => {
      const errorNotifications = notifications("error");
      return errorNotifications.length > 0 ? errorNotifications : undefined;
    }, "agent exit error notification");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.params).toMatchObject({ threadId: bbThreadId });
    // The session is gone; a stop for it settles without error.
    startedProviderThreadIds.pop();
  });

  it("fails thread/start with a clear error when the agent command is missing", async () => {
    const id = sendRequest("thread/start", {
      threadId: "thread-missing-agent",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            agent: { command: "definitely-not-a-real-binary-bb", args: [] },
          }),
        },
      }),
    });
    const response = await waitForResponse(id);
    expect(response.error?.message).toMatch(/definitely-not-a-real-binary-bb/);
  });

  // Session construction is the one place the bridge cannot degrade: without a
  // launch spec it has no agent to speak to at all.
  it("rejects thread/start without an ACP launch spec", async () => {
    const id = sendRequest("thread/start", {
      threadId: "thread-no-launch-spec",
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({}),
    });
    expect((await waitForResponse(id)).error).toMatchObject({
      code: -32602,
      message: expect.stringContaining("acpLaunchSpec"),
    });
  });
});
