import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@zana-ai/zcc-plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import { stubFakeCodexAppServer } from "./fake-codex-app-server-harness.js";

// #772: `thread/settings` changes a live Codex session's permission policy.
// Codex has no hot change, so the bridge interrupts the turn, waits for it to
// settle, then cancels every approval it still holds. These tests drive the
// bridge against the fake app-server, which models the codex-cli 0.172.0
// traces: an interrupt clears a pending request, a stale reply is ignored and
// executes nothing, and `serverRequest/resolved` may arrive before, after or
// never.

const THREAD_ID = "thr_settings_1";

const ACCEPT_EDITS = {
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "ask",
} as const;

const FULL_POLICY = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
  additionalWorkspaceWriteRoots: ["/extra/root"],
  gitWritableRoots: ["/repo/.git"],
};

const NARROW_POLICY = {
  ...ACCEPT_EDITS,
  additionalWorkspaceWriteRoots: [],
  gitWritableRoots: [],
};

interface ApprovalFixture {
  name: string;
  method: string;
  params: Record<string, unknown>;
  /** Command and file-change approvals pass the native-tool veto first. */
  viaPolicy: boolean;
  kind: string;
}

const COMMON = { threadId: "codex-thread", turnId: "turn-1" };

const FIXTURES: ApprovalFixture[] = [
  {
    name: "command",
    method: "item/commandExecution/requestApproval",
    params: {
      ...COMMON,
      itemId: "cmd-1",
      command: "touch marker",
      cwd: "/tmp",
      commandActions: [],
      availableDecisions: ["accept", "acceptForSession", "decline"],
    },
    viaPolicy: true,
    kind: "approval",
  },
  {
    name: "fileChange",
    method: "item/fileChange/requestApproval",
    params: { ...COMMON, itemId: "patch-1", grantRoot: null },
    viaPolicy: true,
    kind: "approval",
  },
  {
    name: "permissions",
    method: "item/permissions/requestApproval",
    params: {
      ...COMMON,
      itemId: "perm-1",
      reason: "write outside",
      permissions: {
        network: null,
        fileSystem: { read: null, write: ["/outside"], entries: [] },
      },
    },
    viaPolicy: false,
    kind: "approval",
  },
  {
    name: "userInput",
    method: "item/tool/requestUserInput",
    params: {
      ...COMMON,
      itemId: "ask-1",
      isBlocking: true,
      autoResolutionMs: null,
      questions: [
        {
          id: "q1",
          header: "Pick",
          question: "Pick one",
          options: [{ label: "A", description: "a" }],
        },
      ],
    },
    viaPolicy: false,
    kind: "user_question",
  },
];

let workspace: string;
let bridge: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let nextId = 10;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "bb-codex-thread-settings-"));
  bridge = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  bridge.sendRequest(999_001, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: "cleanup",
    intent: "release",
    activeTurnId: null,
  });
  await bridge.waitForResponse(999_001).catch(() => undefined);
  bridge.restore();
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
  for (const dir of hostStorageDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function logPath(name: string): string {
  return join(workspace, name);
}

interface HeldReply {
  kind: string;
  stale: boolean;
  id: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

function readReplies(): HeldReply[] {
  const path = logPath("responses.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as HeldReply);
}

/** True if a reply would have let the guarded action run. */
function isGrant(reply: HeldReply): boolean {
  if (reply.error !== undefined || reply.result === undefined) return false;
  const { decision, permissions, answers } = reply.result as {
    decision?: string;
    permissions?: Record<string, unknown>;
    answers?: unknown;
  };
  if (decision !== undefined) return decision.startsWith("accept");
  if (answers !== undefined) return true;
  return permissions !== undefined && Object.keys(permissions).length > 0;
}

function readInterruptCount(): number {
  const path = logPath("requests.jsonl");
  if (!existsSync(path)) return 0;
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.includes('"turn/interrupt"')).length;
}

async function startThread(args: {
  fixture?: ApprovalFixture;
  script?: Record<string, unknown>;
  holdTurn?: boolean;
  extraThreadOptions?: Record<string, string | null | string[] | Record<string, string[]>>;
}): Promise<{ providerThreadId: string }> {
  const turn: Array<Record<string, unknown>> = [
    {
      method: "turn/started",
      params: { threadId: "codex-thread", turn: { id: "turn-1", status: "inProgress" } },
    },
  ];
  if (args.fixture !== undefined) {
    turn.push({
      kind: "heldRequest",
      method: args.fixture.method,
      params: args.fixture.params,
    });
  }
  writeFileSync(
    logPath("script.json"),
    JSON.stringify({
      responseLogPath: logPath("responses.jsonl"),
      requestLogPath: logPath("requests.jsonl"),
      turns: [turn],
      ...args.script,
    }),
  );
  stubFakeCodexAppServer(logPath("script.json"));
  bridge.sendRequest(1, "thread/start", {
    threadId: THREAD_ID,
    cwd: workspace,
    instructionMode: "append",
    options: args.extraThreadOptions ?? ACCEPT_EDITS,
  });
  const start = await bridge.waitForResponse(1);
  expect(start.error).toBeUndefined();
  return start.result as { providerThreadId: string };
}

async function startTurn(providerThreadId: string): Promise<void> {
  bridge.sendRequest(2, "turn/start", {
    threadId: THREAD_ID,
    providerThreadId,
    input: [{ type: "text", text: "Act", mentions: [] }],
    clientRequestId: "creq_a2b3c4d5e6",
    options: ACCEPT_EDITS,
  });
  expect((await bridge.waitForResponse(2)).error).toBeUndefined();
}

function answerPolicyAllow(): void {
  const policy = bridge.messages.find(
    (message) => message.method === "tool/policy/decide",
  );
  handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: policy?.id, result: { action: "allow" } }),
  );
}

async function raiseHostInteraction(
  fixture: ApprovalFixture,
): Promise<{ id: string | number }> {
  if (fixture.viaPolicy) {
    await vi.waitFor(() =>
      expect(bridge.messages.some((m) => m.method === "tool/policy/decide")).toBe(true),
    );
    answerPolicyAllow();
  }
  await vi.waitFor(() =>
    expect(bridge.messages.some((m) => m.method === "interaction/request")).toBe(true),
  );
  const request = bridge.messages.find((m) => m.method === "interaction/request");
  return { id: request?.id as string | number };
}

async function changeSettings(
  providerThreadId: string,
  revision: number,
  options: Record<string, string | null | string[]> = FULL_POLICY,
): Promise<{ result?: Record<string, unknown>; error?: unknown }> {
  nextId += 1;
  bridge.sendRequest(nextId, "thread/settings", {
    threadId: THREAD_ID,
    providerThreadId,
    revision,
    options,
  });
  return bridge.waitForResponse(nextId) as Promise<{
    result?: Record<string, unknown>;
    error?: unknown;
  }>;
}

it("advertises the threadSettings capability", async () => {
  bridge.sendRequest(1, "initialize", {
    protocolVersion: 2,
    client: { name: "test", version: "0" },
    grammarVersions: [3, 3],
  });
  const init = await bridge.waitForResponse(1);
  expect(
    (init.result as { capabilities: { threadSettings: boolean } }).capabilities
      .threadSettings,
  ).toBe(true);
});

it.each(FIXTURES)(
  "interrupts a pending $name approval, cancels it and reports its request id",
  async (fixture) => {
    const { providerThreadId } = await startThread({ fixture });
    await startTurn(providerThreadId);
    const interaction = await raiseHostInteraction(fixture);

    const response = await changeSettings(providerThreadId, 1);

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      status: "applied",
      revision: 1,
      interrupted: true,
      cancelledRequestIds: [String(interaction.id)],
      effective: { permissionMode: "full", gitWritableRoots: ["/repo/.git"] },
    });
    expect(readInterruptCount()).toBe(1);

    // The host answering late (allow) must not reach Codex or execute. The
    // cancellation itself is logged as a stale reply from the fake app-server's
    // own process, possibly after this point, so only live replies are compared.
    const liveBefore = readReplies().filter((reply) => !reply.stale);
    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: interaction.id,
        result: { kind: "approval", decision: "allow_once", grantedPermissions: null },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(readReplies().filter((reply) => !reply.stale)).toEqual(liveBefore);
    expect(readReplies().some(isGrant)).toBe(false);
    expect(readReplies().every((reply) => reply.stale)).toBe(true);
  },
  30_000,
);

it.each([
  { mode: "before", delay: 0 },
  { mode: "after", delay: 0 },
  { mode: "after", delay: 400 },
  { mode: "never", delay: 0 },
])(
  "handles serverRequest/resolved $mode (+$delay ms) around the settings ack",
  async ({ mode, delay }) => {
    const fixture = FIXTURES[0]!;
    const { providerThreadId } = await startThread({
      fixture,
      script: {
        interruptServerRequestResolved: mode,
        serverRequestResolvedDelayMs: delay,
      },
    });
    await startTurn(providerThreadId);
    const interaction = await raiseHostInteraction(fixture);

    const response = await changeSettings(providerThreadId, 1, NARROW_POLICY);
    expect(response.result).toMatchObject({
      status: "applied",
      interrupted: true,
      cancelledRequestIds: [String(interaction.id)],
    });
    // Let a delayed announcement land after the ack; it must be a no-op.
    await new Promise((resolve) => setTimeout(resolve, delay + 150));
    expect(readReplies().some(isGrant)).toBe(false);
    expect(bridge.messages.filter((m) => m.error !== undefined)).toEqual([]);

    // The session still serves a repeat of the same revision idempotently.
    const again = await changeSettings(providerThreadId, 1, NARROW_POLICY);
    expect(again.result).toEqual(response.result);
    expect(readInterruptCount()).toBe(1);
  },
  30_000,
);

it("declines (not drops) the held request when Codex never announces resolution", async () => {
  const fixture = FIXTURES[2]!;
  const { providerThreadId } = await startThread({
    fixture,
    script: { interruptServerRequestResolved: "never" },
  });
  await startTurn(providerThreadId);
  await raiseHostInteraction(fixture);
  await changeSettings(providerThreadId, 1);
  // The fake app server logs the decline from its own process, so it can land
  // just after the bridge acks the change.
  await vi.waitFor(() => expect(readReplies()).toHaveLength(1));
  const replies = readReplies();
  expect(replies[0]).toMatchObject({ stale: true, result: { permissions: {} } });
}, 30_000);

it("cancels an approval whose native-tool decision is still in flight", async () => {
  const fixture = FIXTURES[0]!;
  const { providerThreadId } = await startThread({ fixture });
  await startTurn(providerThreadId);
  await vi.waitFor(() =>
    expect(bridge.messages.some((m) => m.method === "tool/policy/decide")).toBe(true),
  );

  const response = await changeSettings(providerThreadId, 1);
  // No host interaction was ever raised, so there is nothing for the server to settle.
  expect(response.result).toMatchObject({
    status: "applied",
    interrupted: true,
    cancelledRequestIds: [],
  });

  // A late allow from the policy plugin must not raise a prompt or answer Codex.
  answerPolicyAllow();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(bridge.messages.some((m) => m.method === "interaction/request")).toBe(false);
  expect(readReplies().some(isGrant)).toBe(false);
}, 30_000);

it("declines an approval raised inside the interrupt window", async () => {
  const fixture = FIXTURES[2]!;
  const { providerThreadId } = await startThread({
    fixture,
    script: {
      raiseDuringInterrupt: { method: fixture.method, params: fixture.params },
    },
  });
  await startTurn(providerThreadId);
  await raiseHostInteraction(fixture);

  const response = await changeSettings(providerThreadId, 1);

  expect(response.result).toMatchObject({ status: "applied", interrupted: true });
  // The fake app-server logs replies from its own process, so wait for the decline to land.
  await vi.waitFor(() => expect(readReplies().filter((reply) => !reply.stale)).toHaveLength(1));
  const live = readReplies().filter((reply) => !reply.stale);
  expect(isGrant(live[0]!)).toBe(false);
  // The late one never became a host interaction.
  expect(bridge.messages.filter((m) => m.method === "interaction/request")).toHaveLength(1);
}, 30_000);

it("applies with interrupted:false when no turn is running", async () => {
  const { providerThreadId } = await startThread({});
  const response = await changeSettings(providerThreadId, 1);
  expect(response.result).toMatchObject({
    status: "applied",
    interrupted: false,
    cancelledRequestIds: [],
  });
  expect(readInterruptCount()).toBe(0);
}, 30_000);

const hostStorageDirs: string[] = [];

function hostRootOptions() {
  const storage = mkdtempSync(join(tmpdir(), "bb-codex-host-storage-"));
  hostStorageDirs.push(storage);
  return { ...ACCEPT_EDITS, providerOptions: { additionalWorkspaceWriteRoots: [storage] }, storage };
}

async function steerAfterSettings(settingsOptions: (storage: string) => Record<string, string | null | string[]>) {
  const hostRoot = hostRootOptions();
  const { providerThreadId } = await startThread({ extraThreadOptions: { ...ACCEPT_EDITS, providerOptions: hostRoot.providerOptions } });
  expect((await changeSettings(providerThreadId, 1, settingsOptions(hostRoot.storage))).result).toMatchObject({ status: "applied" });
  nextId += 1;
  bridge.sendRequest(nextId, "turn/steer", {
    threadId: THREAD_ID,
    providerThreadId,
    expectedTurnId: "turn-none",
    input: [{ type: "text", text: "more", mentions: [] }],
    clientRequestId: "creq_a2b3c4d5e7",
    options: { ...ACCEPT_EDITS, providerOptions: hostRoot.providerOptions },
  });
  return bridge.waitForResponse(nextId);
}

// A steer whose permission settings differ from the session's recorded ones
// interrupts instead; with no open turn that is reported as stale.
it("keeps the host storage root on the session after a settings change that carries it", async () => {
  const response = await steerAfterSettings((storage) => ({ ...ACCEPT_EDITS, additionalWorkspaceWriteRoots: [storage], gitWritableRoots: [] }));
  expect(response.error).toBeUndefined();
}, 30_000);

it("loses the host storage root when the settings change arrives with an empty root list", async () => {
  const response = await steerAfterSettings(() => ({ ...ACCEPT_EDITS, additionalWorkspaceWriteRoots: [], gitWritableRoots: [] }));
  expect(response.error).toBeDefined();
}, 30_000);

it("reports a stale revision, and a missing session, as failed", async () => {
  const { providerThreadId } = await startThread({});
  expect((await changeSettings(providerThreadId, 5)).result).toMatchObject({
    status: "applied",
  });
  expect((await changeSettings(providerThreadId, 4)).result).toEqual({
    status: "failed",
    revision: 4,
    reason: "Stale settings revision",
  });
  nextId += 1;
  bridge.sendRequest(nextId, "thread/settings", {
    threadId: "thr_unknown",
    providerThreadId: "x",
    revision: 1,
    options: FULL_POLICY,
  });
  expect((await bridge.waitForResponse(nextId)).result).toMatchObject({
    status: "failed",
    reason: "No active Codex session",
  });
}, 30_000);

it("rejects a concurrent change at another revision and shares one at the same revision", async () => {
  const fixture = FIXTURES[2]!;
  const { providerThreadId } = await startThread({
    fixture,
    script: { serverRequestResolvedDelayMs: 200 },
  });
  await startTurn(providerThreadId);
  await raiseHostInteraction(fixture);

  nextId += 1;
  const firstId = nextId;
  bridge.sendRequest(firstId, "thread/settings", {
    threadId: THREAD_ID,
    providerThreadId,
    revision: 1,
    options: FULL_POLICY,
  });
  nextId += 1;
  const sameId = nextId;
  bridge.sendRequest(sameId, "thread/settings", {
    threadId: THREAD_ID,
    providerThreadId,
    revision: 1,
    options: FULL_POLICY,
  });
  nextId += 1;
  const otherId = nextId;
  bridge.sendRequest(otherId, "thread/settings", {
    threadId: THREAD_ID,
    providerThreadId,
    revision: 2,
    options: NARROW_POLICY,
  });
  const [first, same, other] = await Promise.all([
    bridge.waitForResponse(firstId),
    bridge.waitForResponse(sameId),
    bridge.waitForResponse(otherId),
  ]);
  expect(first.result).toMatchObject({ status: "applied" });
  expect(same.result).toEqual(first.result);
  expect(other.result).toMatchObject({
    status: "failed",
    reason: "Another settings change is in progress",
  });
  expect(readInterruptCount()).toBe(1);
}, 30_000);

it("fails closed when Codex does not settle the interrupted turn", async () => {
  const fixture = FIXTURES[2]!;
  const { providerThreadId } = await startThread({
    fixture,
    script: { suppressInterruptSettlement: true },
  });
  await startTurn(providerThreadId);
  await raiseHostInteraction(fixture);

  const response = await changeSettings(providerThreadId, 1);

  expect(response.result).toMatchObject({
    status: "failed",
    revision: 1,
    reason: "Codex did not stop the active turn",
  });
  // The approval is still cancelled, never left answerable.
  expect(readReplies().some(isGrant)).toBe(false);
}, 30_000);

it("keeps start and steer unchanged after a settings change", async () => {
  const { providerThreadId } = await startThread({});
  await changeSettings(providerThreadId, 1, NARROW_POLICY);
  // After the change the next turn starts normally.
  await startTurn(providerThreadId);
});
