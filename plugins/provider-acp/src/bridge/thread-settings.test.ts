import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assembleCapturedThreadEvents,
  captureBridgeJsonRpcOutput,
  type BridgeJsonRpcOutputMessage,
  type CapturedBridgeJsonRpcOutput,
} from "@zana-ai/zcc-provider-bridge-protocol/testing";
import { handleLine } from "./bridge.js";
import { resetDiscoverySessionCleanupsForTest } from "./discovery-session-cleanup.js";

/**
 * `thread/settings`: change the permission policy of a live ACP session
 * without a prompt. Drives the real bridge against the fake ACP agent.
 */

const FAKE_AGENT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "fake-acp-agent.mjs",
);
const CLIENT_REQUEST_ID = "creq_abcdefghjk";

let output: CapturedBridgeJsonRpcOutput;
let workspaceDir: string;
let nextRequestId = 1000;
let nextThreadSerial = 0;
const started: string[] = [];
const bbThreadIds = new Map<string, string>();

type Mode = "accept-edits" | "full";

function sendRequest(method: string, params: object): number {
  nextRequestId += 1;
  const id = nextRequestId;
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
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolveTick) => setTimeout(resolveTick, 20));
  }
}

async function waitForResponse(id: number): Promise<BridgeJsonRpcOutputMessage> {
  return waitFor(
    () => output.messages.find((message) => message.id === id),
    `response ${id}`,
  );
}

function notifications(method: string): BridgeJsonRpcOutputMessage[] {
  return output.messages.filter((message) => message.method === method);
}

function threadEvents(): Record<string, unknown>[] {
  return assembleCapturedThreadEvents(output.messages, "acp") as unknown as Record<
    string,
    unknown
  >[];
}

function completedStatuses(): unknown[] {
  return threadEvents()
    .filter((event) => event.type === "turn/completed")
    .map((event) => event.status);
}

function agentText(): string {
  return threadEvents()
    .filter((event) => event.type === "item/agentMessage/delta")
    .map((event) => String(event.delta ?? ""))
    .join("");
}

function loggedMethods(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { method?: string }).method ?? "");
}

function policyOptions(mode: Mode, escalation: "ask" | "deny" = "ask") {
  return mode === "full"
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
        permissionEscalation: escalation,
      };
}

interface Launch {
  dialectId?: string;
  agent?: { command: string; args: string[] };
  envVars?: Record<string, string>;
  permissionCli?: { full?: string[]; insertAfterArgs?: number };
}

function providerOptions(launch: Launch, extra: Record<string, unknown> = {}) {
  const agent = launch.agent ?? { command: process.execPath, args: [FAKE_AGENT_PATH] };
  return {
    ...(launch.dialectId ? { acpDialect: launch.dialectId } : {}),
    acpLaunchSpec: {
      displayName: "Fake ACP",
      command: agent.command,
      args: agent.args,
      env: launch.envVars ?? {},
      ...(launch.permissionCli ? { permissionCli: launch.permissionCli } : {}),
    },
    ...extra,
  };
}

function executionOptions(
  mode: Mode,
  launch: Launch,
  extra: Record<string, unknown> = {},
  escalation: "ask" | "deny" = "ask",
) {
  return { ...policyOptions(mode, escalation), providerOptions: providerOptions(launch, extra) };
}

async function startThread(
  mode: Mode,
  launch: Launch = {},
  extra: Record<string, unknown> = {},
  escalation: "ask" | "deny" = "ask",
): Promise<{ threadId: string; providerThreadId: string }> {
  nextThreadSerial += 1;
  const threadId = `settings-thread-${nextThreadSerial}`;
  const id = sendRequest("thread/start", {
    providerId: "fake",
    threadId,
    cwd: workspaceDir,
    instructionMode: "append",
    options: executionOptions(mode, launch, extra, escalation),
  });
  const response = await waitForResponse(id);
  if (response.error) throw new Error(`thread/start failed: ${response.error.message}`);
  const providerThreadId = (response.result as { providerThreadId: string }).providerThreadId;
  started.push(threadId);
  bbThreadIds.set(providerThreadId, threadId);
  return { threadId, providerThreadId };
}

function turn(
  method: "turn/start" | "turn/steer",
  threadId: string,
  providerThreadId: string,
  text: string,
  options: Record<string, unknown>,
): number {
  return sendRequest(method, {
    threadId,
    providerThreadId,
    clientRequestId: CLIENT_REQUEST_ID,
    ...(method === "turn/steer" ? { expectedTurnId: "turn-1" } : {}),
    input: [{ type: "text", text, mentions: [] }],
    options,
  });
}

interface SettingsOverrides {
  revision: number;
  mode: Mode;
  escalation?: "ask" | "deny";
  roots?: string[];
  fromMode?: Mode;
}

async function updateSettings(
  threadId: string,
  providerThreadId: string,
  settings: SettingsOverrides,
): Promise<Record<string, unknown>> {
  const id = sendRequest("thread/settings", {
    threadId,
    providerThreadId,
    revision: settings.revision,
    ...(settings.fromMode ? { fromMode: settings.fromMode } : {}),
    options: {
      ...policyOptions(settings.mode, settings.escalation ?? "ask"),
      additionalWorkspaceWriteRoots: settings.roots ?? [],
      gitWritableRoots: [],
    },
  });
  const response = await waitForResponse(id);
  expect(response.error).toBeUndefined();
  return response.result as Record<string, unknown>;
}

async function answerPolicy(): Promise<void> {
  const asked = await waitFor(
    () =>
      output.messages.find(
        (message) => message.method === "tool/policy/decide" && message.id !== undefined,
      ),
    "native tool policy request",
  );
  handleLine(JSON.stringify({ jsonrpc: "2.0", id: asked.id, result: { action: "allow" } }));
}

async function pendingApproval(
  threadId: string,
  providerThreadId: string,
  launch: Launch,
): Promise<BridgeJsonRpcOutputMessage> {
  const turnId = turn(
    "turn/start",
    threadId,
    providerThreadId,
    "request-permission",
    executionOptions("accept-edits", launch),
  );
  await waitForResponse(turnId);
  await answerPolicy();
  return waitFor(
    () =>
      output.messages.find(
        (message) => message.method === "interaction/request" && message.id !== undefined,
      ),
    "forwarded permission request",
  );
}

async function waitForTurns(count: number): Promise<void> {
  await waitFor(
    () => (completedStatuses().length >= count ? true : undefined),
    `${count} completed turn(s)`,
  );
}

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-acp-settings-test-"));
  output = captureBridgeJsonRpcOutput();
});

afterEach(async () => {
  for (const threadId of started.splice(0)) {
    const id = sendRequest("thread/stop", {
      threadId,
      providerThreadId: "",
      intent: "interrupt",
      activeTurnId: null,
    });
    await waitForResponse(id);
  }
  output.restore();
  resetDiscoverySessionCleanupsForTest();
  rmSync(workspaceDir, { recursive: true, force: true, maxRetries: 40, retryDelay: 100 });
});

describe("acp bridge thread/settings", () => {
  it("advertises the threadSettings capability", async () => {
    const id = sendRequest("initialize", {
      protocolVersion: 3,
      client: { name: "zcc", version: "1.0.0" },
    });
    expect(
      (await waitForResponse(id)).result as { capabilities: { threadSettings: boolean } },
    ).toMatchObject({ capabilities: { threadSettings: true } });
  });

  it("applies a change on an idle session without a prompt and replays the same revision", async () => {
    const log = join(workspaceDir, "idle.jsonl");
    const launch = { envVars: { FAKE_ACP_REQUEST_LOG: log } };
    const { threadId, providerThreadId } = await startThread("accept-edits", launch);

    const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "full" });
    expect(result).toMatchObject({
      status: "applied",
      revision: 1,
      interrupted: false,
      cancelledRequestIds: [],
      effective: { permissionMode: "full" },
    });
    // Same (thread, revision): the stored result, nothing re-run.
    expect(await updateSettings(threadId, providerThreadId, { revision: 1, mode: "accept-edits" })).toEqual(result);
    // An older revision is refused.
    expect(
      await updateSettings(threadId, providerThreadId, { revision: 0, mode: "accept-edits" }),
    ).toMatchObject({ status: "failed", reason: "stale-revision" });
    // Same policy again changes nothing.
    expect(
      await updateSettings(threadId, providerThreadId, { revision: 2, mode: "full" }),
    ).toMatchObject({ status: "applied", interrupted: false, cancelledRequestIds: [] });
    expect(loggedMethods(log)).not.toContain("session/prompt");
    expect(loggedMethods(log)).not.toContain("session/cancel");
    // A later turn enforces the new policy: full may write outside the workspace.
    const outside = join(mkdtempSync(join(tmpdir(), "bb-acp-outside-")), "out.txt");
    try {
      const writeLaunch = { envVars: { FAKE_ACP_WRITE_PATH: outside } };
      const second = await startThread("accept-edits", writeLaunch);
      await updateSettings(second.threadId, second.providerThreadId, { revision: 1, mode: "full" });
      await waitFor(
        () => (turn("turn/start", second.threadId, second.providerThreadId, "write-file", executionOptions("full", writeLaunch)), true),
        "turn sent",
      );
      await waitForTurns(1);
      expect(agentText()).toContain("write:ok");
    } finally {
      rmSync(dirname(outside), { recursive: true, force: true });
    }
  });

  it("rejects `auto`, a missing session, and does not touch the session", async () => {
    const { threadId, providerThreadId } = await startThread("accept-edits");
    const autoId = sendRequest("thread/settings", {
      threadId,
      providerThreadId,
      revision: 1,
      options: {
        permissionMode: "auto",
        permissionScope: "workspace",
        approvalReviewer: "automatic",
        permissionEscalation: "ask",
        additionalWorkspaceWriteRoots: [],
        gitWritableRoots: [],
      },
    });
    expect((await waitForResponse(autoId)).result).toMatchObject({
      status: "failed",
      revision: 1,
      reason: expect.stringContaining("auto"),
    });
    expect(
      await updateSettings("no-such-thread", providerThreadId, { revision: 1, mode: "full" }),
    ).toMatchObject({ status: "failed", reason: "no-active-session" });
  });

  it.each([
    ["generic", undefined],
    ["cursor", "cursor"],
  ] as const)(
    "widening to Full cancels only the waiting approval without interrupting (%s dialect)",
    async (_name, dialectId) => {
      const log = join(workspaceDir, `widen-${_name}.jsonl`);
      const launch: Launch = {
        ...(dialectId ? { dialectId } : {}),
        envVars: { FAKE_ACP_REQUEST_LOG: log },
      };
      const { threadId, providerThreadId } = await startThread("accept-edits", launch);
      const forwarded = await pendingApproval(threadId, providerThreadId, launch);

      const result = await updateSettings(threadId, providerThreadId, {
        revision: 1,
        mode: "full",
        fromMode: "accept-edits",
      });
      expect(result).toEqual({
        status: "applied",
        revision: 1,
        effective: expect.objectContaining({ permissionMode: "full" }),
        interrupted: false,
        // The host stores the interaction's JSON-RPC id as its request id.
        cancelledRequestIds: [String(forwarded.id)],
      });
      await waitForTurns(1);
      // The agent was answered "cancelled" and never asked to stop the prompt.
      expect(agentText()).toContain("permission:cancelled");
      expect(loggedMethods(log)).not.toContain("session/cancel");
      // A late answer to the cancelled interaction changes nothing.
      handleLine(JSON.stringify({ jsonrpc: "2.0", id: forwarded.id, result: { decision: "allow_once" } }));
      expect(completedStatuses()).toHaveLength(1);
    },
  );

  it("narrowing cancels the running prompt and reports applied only after it settled", async () => {
    const log = join(workspaceDir, "narrow.jsonl");
    const launch = { envVars: { FAKE_ACP_REQUEST_LOG: log } };
    const { threadId, providerThreadId } = await startThread("full", launch);
    const turnId = turn("turn/start", threadId, providerThreadId, "hang", executionOptions("full", launch));
    await waitForResponse(turnId);
    await waitFor(
      () => (loggedMethods(log).includes("session/prompt") ? true : undefined),
      "prompt reached the agent",
    );

    const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "accept-edits" });
    expect(result).toMatchObject({ status: "applied", interrupted: true, cancelledRequestIds: [] });
    expect(loggedMethods(log)).toContain("session/cancel");
    await waitForTurns(1);
    expect(completedStatuses()).toEqual(["interrupted"]);
  });

  it("narrowing the escalation reports the cancelled approval id and stops the prompt", async () => {
    const launch: Launch = {};
    const { threadId, providerThreadId } = await startThread("accept-edits", launch);
    const forwarded = await pendingApproval(threadId, providerThreadId, launch);
    const result = await updateSettings(threadId, providerThreadId, {
      revision: 1,
      mode: "accept-edits",
      escalation: "deny",
    });
    expect(result).toMatchObject({
      status: "applied",
      interrupted: true,
      cancelledRequestIds: [String(forwarded.id)],
    });
  });

  it("fails closed when the prompt will not stop, keeping the narrower policy", async () => {
    const launch: Launch = { envVars: { FAKE_ACP_IGNORE_CANCEL: "1" } };
    const { threadId, providerThreadId } = await startThread("full", launch);
    const turnId = turn("turn/start", threadId, providerThreadId, "hang", executionOptions("full", launch));
    await waitForResponse(turnId);
    const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "accept-edits" });
    expect(result).toMatchObject({ status: "failed", revision: 1, reason: "The running step did not stop." });
    // The narrower policy stays in force and a repeat replays the stored failure.
    expect(
      await updateSettings(threadId, providerThreadId, { revision: 1, mode: "full" }),
    ).toEqual(result);
  }, 20_000);

  it("queued steers run under the narrowed policy, in order", async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), "bb-acp-queue-"));
    const outside = join(outsideDir, "queued.txt");
    try {
      const launch: Launch = { envVars: { FAKE_ACP_WRITE_PATH: outside } };
      const { threadId, providerThreadId } = await startThread("full", launch);
      const first = turn("turn/start", threadId, providerThreadId, "hang", executionOptions("full", launch));
      await waitForResponse(first);
      // Queued while the thread was Full.
      const steer = turn("turn/steer", threadId, providerThreadId, "write-file", executionOptions("full", launch));
      expect((await waitForResponse(steer)).error).toBeUndefined();

      const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "accept-edits" });
      expect(result).toMatchObject({ status: "applied", interrupted: true });
      await waitFor(
        () => (agentText().includes("write:") ? true : undefined),
        "queued steer reply",
      );
      // Queued under Full, delivered under Accept Edits: the outside write is refused.
      expect(agentText()).toContain("write:denied");
      expect(existsSync(outside)).toBe(false);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  describe("restart-class dialects", () => {
    const opencode = (log: string): Launch => ({
      dialectId: "opencode",
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_REQUEST_LOG: log,
        OPENCODE_PERMISSION: '{"bash":"allow"}',
      },
    });

    it("rebuilds an OpenCode session through session/load after a pre-flight", async () => {
      const log = join(workspaceDir, "opencode.jsonl");
      const launch = opencode(log);
      const { threadId, providerThreadId } = await startThread("accept-edits", launch);

      const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "full" });
      expect(result).toMatchObject({ status: "applied", interrupted: false, cancelledRequestIds: [] });
      expect(loggedMethods(log).filter((method) => method === "initialize")).toHaveLength(2);
      expect(loggedMethods(log)).toContain("session/load");
      expect(notifications("session/replaced").at(-1)?.params).toMatchObject({
        providerThreadId,
        contextLost: false,
      });
      // The next prompt runs in the rebuilt process, under the new env.
      turn("turn/start", threadId, providerThreadId, "echo-permission-env", executionOptions("full", launch));
      await waitForTurns(1);
      expect(agentText()).toContain('"bash":"allow"');
    });

    it("stops a running turn before rebuilding when the change narrows", async () => {
      const log = join(workspaceDir, "opencode-running.jsonl");
      const launch = opencode(log);
      const { threadId, providerThreadId } = await startThread("full", launch);
      const turnId = turn("turn/start", threadId, providerThreadId, "hang", executionOptions("full", launch));
      await waitForResponse(turnId);
      await waitFor(
        () => (loggedMethods(log).includes("session/prompt") ? true : undefined),
        "prompt reached the agent",
      );
      const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "accept-edits" });
      expect(result).toMatchObject({ status: "applied", interrupted: true });
      expect(loggedMethods(log)).toContain("session/load");
      await waitForTurns(1);
    });

    it("reports restart-required without tearing anything down when session/load is unsupported", async () => {
      const log = join(workspaceDir, "opencode-noload.jsonl");
      const launch: Launch = {
        dialectId: "opencode",
        envVars: { FAKE_ACP_REQUEST_LOG: log, OPENCODE_PERMISSION: '{"bash":"allow"}' },
      };
      const { threadId, providerThreadId } = await startThread("accept-edits", launch);
      const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "full" });
      expect(result).toMatchObject({ status: "restart-required", revision: 1 });
      expect(loggedMethods(log).filter((method) => method === "initialize")).toHaveLength(1);
      expect(notifications("session/replaced")).toHaveLength(0);
      // The old session still serves the thread.
      turn("turn/start", threadId, providerThreadId, "echo-permission-env", executionOptions("accept-edits", launch));
      await waitForTurns(1);
    });

    it("reports restart-required rather than orphaning steers queued on the running prompt", async () => {
      const log = join(workspaceDir, "opencode-queued.jsonl");
      const launch = opencode(log);
      const { threadId, providerThreadId } = await startThread("full", launch);
      await waitForResponse(turn("turn/start", threadId, providerThreadId, "hang", executionOptions("full", launch)));
      await waitForResponse(turn("turn/steer", threadId, providerThreadId, "echo-permission-env", executionOptions("full", launch)));
      const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "accept-edits" });
      expect(result).toMatchObject({ status: "restart-required" });
      expect(loggedMethods(log).filter((method) => method === "initialize")).toHaveLength(1);
    });

    it("drops the replay cache with the session, so a stopped thread reports no-active-session", async () => {
    const { threadId, providerThreadId } = await startThread("accept-edits", {
      envVars: { FAKE_ACP_REQUEST_LOG: join(workspaceDir, "stopped.jsonl") },
    });
    expect(await updateSettings(threadId, providerThreadId, { revision: 1, mode: "full" })).toMatchObject({ status: "applied" });
    const stopId = sendRequest("thread/stop", { threadId, providerThreadId, intent: "release", activeTurnId: null });
    await waitForResponse(stopId);
    // Without the cleanup this would replay the stored revision-1 `applied` result.
    expect(await updateSettings(threadId, providerThreadId, { revision: 1, mode: "full" })).toMatchObject({
      status: "failed",
      reason: "no-active-session",
    });
  });

  it("fails, never applied, when the agent cannot reload the session", async () => {
      const log = join(workspaceDir, "opencode-failload.jsonl");
      const launch: Launch = {
        dialectId: "opencode",
        envVars: { FAKE_ACP_REQUEST_LOG: log },
      };
      const failing = { ...launch, envVars: { ...launch.envVars, FAKE_ACP_FAIL_LOAD: "1" } };
      const { threadId, providerThreadId } = await startThread("accept-edits", failing);
      const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "full" });
      expect(result).toMatchObject({
        status: "failed",
        revision: 1,
        reason: "Couldn't resume with new permissions.",
      });
    });

    it("applies a CLI-arg permission dialect (grok) by restarting with the new flags", async () => {
      chmodSync(FAKE_AGENT_PATH, 0o755);
      const log = join(workspaceDir, "grok.jsonl");
      const launch: Launch = {
        agent: { command: FAKE_AGENT_PATH, args: ["agent", "stdio"] },
        envVars: { FAKE_ACP_LOAD_SESSION: "1", FAKE_ACP_REQUEST_LOG: log },
        permissionCli: { full: ["--always-approve"], insertAfterArgs: 1 },
      };
      const { threadId, providerThreadId } = await startThread("accept-edits", launch);
      const result = await updateSettings(threadId, providerThreadId, { revision: 1, mode: "full" });
      expect(result).toMatchObject({ status: "applied" });
      turn("turn/start", threadId, providerThreadId, "echo-argv", executionOptions("full", launch));
      await waitForTurns(1);
      expect(agentText()).toContain("argv:agent --always-approve stdio");
    });

    it("rebuilds the session when only the approved write roots change", async () => {
      const log = join(workspaceDir, "roots.jsonl");
      const launch: Launch = {
        envVars: {
          FAKE_ACP_LOAD_SESSION: "1",
          FAKE_ACP_ADDITIONAL_DIRECTORIES: "1",
          FAKE_ACP_REQUEST_LOG: log,
        },
      };
      const { threadId, providerThreadId } = await startThread("accept-edits", launch);
      const extra = join(workspaceDir, "extra");
      const result = await updateSettings(threadId, providerThreadId, {
        revision: 1,
        mode: "accept-edits",
        roots: [extra],
      });
      expect(result).toMatchObject({ status: "applied" });
      const load = readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
        .find((message) => message.method === "session/load");
      expect(load?.params).toMatchObject({ additionalDirectories: [extra] });
    });
  });
});
