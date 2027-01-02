import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile, stat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  threadDeltaNotificationParamsSchema,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  type ThreadDelta,
} from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import { createHarnessBridge } from "./bridge.js";
import { openEngine, type Engine, type EngineOptions, type EngineAnswer } from "./engine.js";
import { createSessionTools } from "./tools.js";
import { createAgentModels } from "./models.js";
import { createWebSearchTool } from "./web-search.js";
vi.mock("./web-search.js", () => ({ createWebSearchTool: vi.fn() }));

vi.mock("./engine.js", () => ({ openEngine: vi.fn() }));
vi.mock("./tools.js", () => ({ createSessionTools: vi.fn() }));
vi.mock("./models.js", async (original) => {
  const real = await original<typeof import("./models.js")>();
  return { createAgentModels: vi.fn(() => real.createAgentModels({ OPENAI_API_KEY: "fake-key" })) };
});

let dir: string;
let bridge: ReturnType<typeof createHarnessBridge>;
let serial = 0;
const captured: Record<string, any>[] = [];
let engine: Engine;
let hooks: EngineOptions;
let toolArgs: Parameters<typeof createSessionTools>[0];
const startJobs = vi.fn(async (_abortBackground?: boolean) => {});
const stopAllJobs = vi.fn(async () => {});
const stopJob = vi.fn(async (_id: string) => true);
const ackJob = vi.fn((_id: string) => {});
let closeTools: ReturnType<typeof vi.fn<() => Promise<void>>>;
const first = "creq_23456789ab";
const second = "creq_abcdefghij";
const policy = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
};
const tools = ["library_list", "schedule_retry", "custom"].map((name) => ({
  name,
  description: name,
  inputSchema: { type: "object" },
  ...(name === "custom" ? { programNamespace: "reports" } : {}),
}));
function params(threadId = "thread-a") {
  return {
    threadId,
    cwd: dir,
    instructionMode: "append",
    options: {
      ...policy,
      instructions: "System",
      envVars: { ZCC_THREAD_ID: threadId, ZCC_THREAD_STORAGE: join(dir, threadId) },
    },
    dynamicTools: tools,
  };
}
function send(method: string, input: Record<string, unknown> = {}) {
  const id = ++serial;
  bridge.handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params: input }));
  return vi.waitFor(
    () => {
      const row = captured.find((x) => x.id === id);
      expect(row).toBeDefined();
      return row!;
    },
    { timeout: 5000, interval: 5 },
  );
}
function deltas(): ThreadDelta[] {
  return captured
    .filter((x) => x.method === "thread/delta")
    .flatMap((x) => threadDeltaNotificationParamsSchema.parse(x.params).deltas);
}
function turn(providerThreadId: string, clientRequestId = first) {
  return {
    threadId: "thread-a",
    providerThreadId,
    clientRequestId,
    input: [{ type: "text", text: "Hello", mentions: [] }],
    options: policy,
  };
}
async function start() {
  const started = await send("thread/start", params());
  expect(started.error).toBeUndefined();
  return String(started.result.providerThreadId);
}
function pending() {
  let resolve!: (answer: EngineAnswer) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<EngineAnswer>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  const result = { promise, resolve, reject };
  vi.mocked(engine.submit).mockImplementation(async ({ requestId }) => ({
    requestId,
    wait: () => result.promise,
  }));
  return result;
}
function answer(id: unknown, result: unknown) {
  bridge.handleLine(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
const hostReply = { success: true, contentItems: [{ type: "inputText", text: "[]" }] };
beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), "zana-bridge-"));
  captured.length = 0;
  engine = {
    submit: vi.fn(async ({ requestId }) => ({ requestId, wait: async () => ({ text: "Ready" }) })),
    close: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
    compact: vi.fn(async () => {}),
    attachPending: vi.fn(async () => undefined),
  };
  closeTools = vi.fn(async () => {});
  vi.mocked(openEngine).mockImplementation(async (input) => {
    hooks = input;
    await writeFile(input.databasePath, "data");
    return engine;
  });
  vi.mocked(createSessionTools).mockImplementation((input) => {
    toolArgs = input;
    return {
      instructions: "Read only",
      tools: [],
      close: closeTools,
      stopJob,
      ackJob,
      stopAllJobs,
      start: async (abortBackground) => {
        await startJobs(abortBackground);
        input.onOpenWork?.(true);
      },
    };
  });
  bridge = createHarnessBridge({ write: (line) => captured.push(JSON.parse(line)) });
});
afterEach(async () => {
  await bridge.close();
  await rm(dir, { recursive: true, force: true });
});

it("negotiates V3, answers maintenance requests and refuses malformed or unsupported requests", async () => {
  const init = await send("initialize", {
    protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
    client: { name: "test", version: "1" },
  });
  expect(init.result.capabilities).toMatchObject({
    sessionRestore: true,
    grammarVersions: [3, 3],
    fork: "none",
    approvalEnforcedBy: "runtime",
  });
  const provider = { providerId: "zana-harness" };
  expect((await send("model/list")).result.models.length).toBeGreaterThan(0);
  expect((await send("provider/health", provider)).result.health.status).toBe("ready");
  expect((await send("provider/usage", provider)).result.supported).toBe(false);
  expect((await send("provider/installation/status", provider)).result.installed).toBe(true);
  expect(
    (await send("provider/installation/run", { ...provider, action: "install" })).result.available,
  ).toBe(false);
  expect((await send("thread/fork")).error.code).toBe(-32601);
  expect((await send("thread/start", {})).error.code).toBe(-32602);
  bridge.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "thread/start", id: 500, params: [] }));
  expect(captured.at(-1)?.error.code).toBe(-32602);
  expect(JSON.stringify(captured)).not.toContain("fake-key");
});

it("streams, forwards only authorized tools, keeps results out of rows and accumulates exactly one usage record per turn", async () => {
  const providerThreadId = await start();
  expect(captured.findIndex((x) => x.method === "thread/identity")).toBeLessThan(
    captured.findIndex((x) => x.method === "thread/openWork"),
  );
  expect(hooks.instructions).toBe("System\n\nRead only");
  const reply = pending();
  expect((await send("turn/start", turn(providerThreadId))).error).toBeUndefined();
  const usage = {
    inputTokens: 10,
    outputTokens: 5,
    cachedInputTokens: 2,
    cacheWriteInputTokens: 0,
    totalTokens: 15,
  };
  hooks.onEvent!({ type: "text", delta: "Before." });
  hooks.onEvent!({ type: "tool-start", name: "library_list", callId: "call" });
  const signal = new AbortController().signal;
  await expect(toolArgs.dispatch("nope", {}, signal, "x")).rejects.toThrow(/unavailable/);
  const read = toolArgs.dispatch("library_list", {}, signal, "call");
  const host = captured.at(-1)!;
  expect(host).toMatchObject({
    method: "item/tool/call",
    params: {
      threadId: "thread-a",
      providerThreadId,
      turnId: first,
      tool: "library_list",
      callId: "call",
      arguments: {},
      providerNativeIds: true,
    },
  });
  answer(host.id, hostReply);
  await expect(read).resolves.toEqual(hostReply);
  hooks.onEvent!({ type: "tool-end", name: "library_list", callId: "call", success: true });
  hooks.onEvent!({ type: "text", delta: "Final" });
  hooks.onEvent!({ type: "usage", usage });
  reply.resolve({ text: "Final answer", usage });
  await vi.waitFor(() =>
    expect(deltas().at(-1)).toMatchObject({ kind: "turn.boundary", status: "completed" }),
  );
  expect(deltas().map((x) => x.kind)).toEqual([
    "session.reset",
    "turn.open",
    "input.accepted",
    "item.textDelta",
    "item.textClose",
    "item.open",
    "item.close",
    "item.textDelta",
    "item.textClose",
    "usage",
    "turn.boundary",
  ]);
  expect(deltas().find((x) => x.kind === "item.close")).toMatchObject({
    status: "completed",
    item: { type: "tool", tool: "library_list" },
  });
  expect(deltas().filter((x) => x.kind === "usage")).toMatchObject([{ total: { totalTokens: 15 } }]);
  await send("turn/start", turn(providerThreadId, second));
  await vi.waitFor(() =>
    expect(deltas().filter((x) => x.kind === "usage")).toMatchObject([
      { total: { totalTokens: 15 } },
      { total: { totalTokens: 30 } },
    ]),
  );
});

it("scopes background calls between turns and cancels blocked replies on close", async () => {
  const id = await start();
  const signal = new AbortController().signal;
  for (const name of ["schedule_retry", "unknown", "program.other.custom"])
    await expect(toolArgs.dispatch(name, {}, signal, "c", "job1")).rejects.toThrow();
  await expect(
    toolArgs.dispatch("library_list", { allProjects: true }, signal, "c", "job1"),
  ).rejects.toThrow();
  await expect(toolArgs.dispatch("library_list", {}, signal, "c")).rejects.toThrow();
  const request = toolArgs.dispatch("program.reports.custom", {}, signal, "r", "job1");
  const sent = captured.at(-1)!;
  expect(sent.params).toMatchObject({
    providerThreadId: id,
    turnId: "job:job1",
    callId: "job:job1:r",
    tool: "program.reports.custom",
  });
  bridge.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: sent.id, error: { code: -32000, message: "denied" } }),
  );
  await expect(request).rejects.toThrow(/denied/);
  const read = expect(toolArgs.dispatch("library_list", {}, signal, "read", "job1")).rejects.toThrow(
    /cancelled/,
  );
  await bridge.close();
  await read;
  expect(closeTools).toHaveBeenCalledTimes(1);
  expect(captured.filter((x) => x.method === "thread/openWork").map((x) => x.params.open)).toEqual([
    true,
  ]);
  expect(deltas()).toEqual([{ kind: "session.reset" }]);
});

it("interrupts open tool calls, ignores stale stop IDs and discards late completion", async () => {
  const id = await start();
  const submission = pending();
  await send("turn/start", turn(id));
  const pendingTool = expect(
    toolArgs.dispatch("library_list", {}, new AbortController().signal, "call-a"),
  ).rejects.toThrow(/cancelled/);
  const stop = { threadId: "thread-a", providerThreadId: id, intent: "interrupt" };
  await send("thread/stop", { ...stop, activeTurnId: second });
  expect(engine.abort).not.toHaveBeenCalled();
  expect((await send("turn/start", turn(id, second))).error).toBeDefined();
  expect((await send("turn/start", turn(id))).error).toBeUndefined();
  expect(engine.submit).toHaveBeenCalledOnce();
  expect((await send("turn/steer", { ...turn(id, second), expectedTurnId: first })).error).toBeDefined();
  await send("thread/stop", { ...stop, activeTurnId: first });
  await pendingTool;
  expect(engine.abort).toHaveBeenCalledOnce();
  expect(deltas().at(-1)).toMatchObject({ kind: "turn.boundary", status: "interrupted" });
  submission.resolve({ text: "stale message" });
  await Promise.resolve();
  expect(JSON.stringify(captured)).not.toContain("stale message");
  expect((await send("turn/steer", { ...turn(id, second), expectedTurnId: first })).error.code).toBe(
    -32001,
  );
});

it("hydrates a pending turn after release without submitting a second request", async () => {
  const id = await start();
  const task = pending();
  await send("turn/start", turn(id));
  await send("thread/stop", {
    threadId: "thread-a",
    providerThreadId: id,
    intent: "release",
    activeTurnId: null,
  });
  expect(engine.abort).not.toHaveBeenCalled();
  expect(deltas().some((x) => x.kind === "turn.boundary")).toBe(false);
  vi.mocked(engine.attachPending).mockResolvedValueOnce({
    requestId: first,
    wait: async () => ({ text: "Restored" }),
  });
  const result = await send("thread/resume", {
    ...params(),
    providerThreadId: id,
    requireNativeLoad: true,
  });
  expect(result.result).toMatchObject({
    providerThreadId: id,
    nativeLoaded: true,
    sessionRestorable: true,
  });
  expect(engine.submit).toHaveBeenCalledOnce();
  expect(deltas().at(-1)).toMatchObject({
    kind: "turn.boundary",
    status: "completed",
    providerTurnId: first,
  });
  task.resolve({ text: "stale" });
  await Promise.resolve();
  expect(JSON.stringify(captured)).not.toContain("stale");
  expect((await send("thread/discard", { threadId: "thread-a", providerThreadId: id })).result).toEqual({
    ok: true,
  });
  await expect(stat(hooks.databasePath)).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects untrusted paths and symlinked databases, and never creates a replacement on resume", async () => {
  const startArgs = params();
  for (const root of ["../thread-a", join(dir, "other")]) {
    expect(
      (
        await send("thread/start", {
          ...startArgs,
          options: { ...policy, envVars: { ZCC_THREAD_STORAGE: root, ZCC_THREAD_ID: "thread-a" } },
        })
      ).error,
    ).toBeDefined();
  }
  await mkdir(join(dir, "elsewhere"));
  await symlink(join(dir, "elsewhere"), join(dir, "thread-a"), "dir");
  expect((await send("thread/start", startArgs)).error).toBeDefined();
  expect(openEngine).not.toHaveBeenCalled();
  await rm(join(dir, "thread-a"));
  const id = await start();
  const path = hooks.databasePath;
  await send("thread/stop", {
    threadId: "thread-a",
    providerThreadId: id,
    intent: "release",
    activeTurnId: null,
  });
  await rm(path);
  await symlink(join(dir, "elsewhere"), path);
  for (const providerThreadId of [id, randomUUID(), "../../other"]) {
    expect((await send("thread/resume", { ...startArgs, providerThreadId })).error.code).toBe(-32002);
  }
  expect(openEngine).toHaveBeenCalledTimes(1);
});

it("rebuilds for changed tool modes without taking a turn-supplied database path and releases every session", async () => {
  const id = await start();
  const databasePath = hooks.databasePath;
  const changed = {
    ...turn(id),
    options: {
      ...policy,
      providerOptions: { toolMode: "both" },
      envVars: { ZCC_THREAD_STORAGE: "/tmp/untrusted" },
    },
  };
  expect((await send("turn/start", changed)).error).toBeUndefined();
  expect(hooks.databasePath).toBe(databasePath);
  expect(toolArgs.mode).toBe("both");
  expect(captured.find((m) => m.method === "session/replaced")).toMatchObject({
    params: { threadId: "thread-a", providerThreadId: id, contextLost: false },
  });
  expect((await send("thread/start", params("thread-b"))).error).toBeUndefined();
  await bridge.close();
  expect(closeTools).toHaveBeenCalledTimes(3);
  expect(engine.close).toHaveBeenCalledTimes(3);
});

it("reports failures without echoing model credentials and refuses unsupported input", async () => {
  const id = await start();
  expect((await send("turn/start", { ...turn(id), input: [] })).error.code).toBe(-32602);
  expect(
    (await send("turn/start", { ...turn(id), input: [{ type: "localFile", path: "private" }] })).error
      .code,
  ).toBe(-32602);
  expect((await send("turn/start", turn("wrong"))).error).toBeDefined();
  vi.mocked(engine.submit).mockRejectedValueOnce(new Error("Secret fake-key"));
  await send("turn/start", turn(id));
  expect(deltas().at(-1)).toMatchObject({
    kind: "turn.boundary",
    status: "failed",
    error: { message: "Secret [redacted]" },
  });
  expect(JSON.stringify(captured)).not.toContain("fake-key");
  expect(
    (await send("thread/start", { ...params("thread-b"), sessionKind: "automated" })).error,
  ).toBeDefined();
  expect(vi.mocked(createAgentModels)).toHaveBeenCalledWith(undefined, expect.any(Function));
});

it("passes abortPending only for a validated resume, never from an ordinary start or model options", async () => {
  const id = (await send("thread/start", { ...params(), abortPending: true })).result.providerThreadId;
  expect(hooks).not.toHaveProperty("abortPending");
  await send("thread/stop", {
    threadId: "thread-a",
    providerThreadId: id,
    intent: "release",
    activeTurnId: null,
  });
  const resume = { ...params(), providerThreadId: id };
  expect((await send("thread/resume", { ...resume, abortPending: "yes" })).error.code).toBe(-32602);
  expect(
    (await send("thread/resume", { ...resume, abortPending: true })).result.pendingRequestId,
  ).toBeNull();
  expect(hooks).toMatchObject({ abortPending: true });
});

it("keeps yielded calls alive, publishes job completion outside the turn and acknowledges only on server request", async () => {
  const providerThreadId = await start();
  const job = { id: randomUUID(), description: "Count notes" };
  const run = pending();
  await send("turn/start", turn(providerThreadId));
  hooks.onEvent!({
    type: "tool-start",
    name: "zana_program",
    callId: "program",
    description: "Count notes",
  });
  const read = toolArgs.dispatch("library_list", {}, new AbortController().signal, "read", job.id, true);
  const sent = captured.at(-1)!;
  expect(sent.params).toMatchObject({ turnId: `job:${job.id}`, callId: `job:${job.id}:read` });
  toolArgs.onJob!({ ...job, status: "running" });
  hooks.onEvent!({ type: "tool-end", name: "zana_program", callId: "program", success: true });
  run.resolve({ text: "Continuing in background" });
  await vi.waitFor(() =>
    expect(deltas().at(-1)).toMatchObject({ kind: "turn.boundary", status: "completed" }),
  );
  expect(deltas().find((d) => d.kind === "item.open")).toMatchObject({
    presentation: { label: { pending: "Count notes" } },
  });
  expect(
    deltas().filter((d) => d.kind === "item.open" && d.item.type === "backgroundTask"),
  ).toMatchObject([
    {
      key: { providerItemId: `job:${job.id}` },
      providerTurnId: first,
      item: { taskType: "local_script", taskStatus: "running", familyId: job.id },
    },
  ]);
  answer(sent.id, hostReply);
  await expect(read).resolves.toEqual(hostReply);
  toolArgs.onJob!({ ...job, status: "done", summary: "Output ready" });
  expect(deltas().at(-1)).toMatchObject({
    kind: "item.close",
    item: { taskStatus: "completed", summary: "Output ready" },
  });
  expect(ackJob).not.toHaveBeenCalled();
  const request = { threadId: "thread-a", providerThreadId, providerItemId: `job:${job.id}` };
  expect((await send("thread/backgroundTask/ack", request)).result).toEqual({ ok: true });
  expect(ackJob).toHaveBeenCalledWith(job.id);
});

it("recovers jobs without a turn, refuses invalid identifiers and scopes Stop to this conversation", async () => {
  const providerThreadId = await start();
  const job = { id: randomUUID(), description: "Reconcile data" };
  toolArgs.onJob!({ ...job, status: "running" });
  expect(deltas().at(-1)).toMatchObject({
    kind: "item.progress",
    snapshot: { familyId: job.id, status: "pending" },
  });
  const ref = { threadId: "thread-a", providerThreadId, providerItemId: `job:${job.id}` };
  for (const bad of [
    { providerThreadId: "other" },
    { providerItemId: "job:no" },
    { providerItemId: job.id },
  ])
    expect((await send("thread/backgroundTask/stop", { ...ref, ...bad })).error).toBeDefined();
  expect(stopJob).not.toHaveBeenCalled();
  expect((await send("thread/backgroundTask/stop", ref)).result).toEqual({ stopped: true });
  expect(stopJob).toHaveBeenCalledWith(job.id);
  toolArgs.onJob!({ ...job, status: "stopped" });
  expect(deltas().at(-1)).toMatchObject({
    kind: "item.close",
    status: "interrupted",
    item: { taskStatus: "stopped" },
  });
  toolArgs.onJob!({ ...job, id: randomUUID(), status: "failed" });
  expect(deltas().at(-1)).toMatchObject({
    kind: "item.close",
    status: "failed",
    item: { taskStatus: "failed" },
  });
  expect(engine.abort).not.toHaveBeenCalled();
});

it.each([false, true])(
  "projects an explicit compact action without admitting a chat prompt (failed=%s)",
  async (fail) => {
    const providerThreadId = await start();
    if (fail) vi.mocked(engine.compact).mockRejectedValueOnce(new Error("Cannot compact"));
    const request = turn(providerThreadId);
    const input = [
      {
        type: "text",
        text: "/compact",
        mentions: [
          {
            start: 0,
            end: 8,
            resource: {
              kind: "command",
              trigger: "/",
              name: "compact",
              source: "command",
              origin: "builtin",
              label: "compact",
              argumentHint: null,
            },
          },
        ],
      },
    ];
    expect((await send("turn/start", { ...request, input })).error).toBeUndefined();
    expect(engine.compact).toHaveBeenCalledOnce();
    expect(engine.submit).not.toHaveBeenCalled();
    expect(deltas().slice(-3)).toMatchObject([
      { kind: "item.open", item: { type: "compaction" } },
      { kind: "item.close", item: { type: "compaction" }, status: fail ? "failed" : "completed" },
      { kind: "turn.boundary", status: fail ? "failed" : "completed" },
    ]);
  },
);

it("stops all jobs at explicit release and cancels recovered background work before dispatch", async () => {
  const providerThreadId = await start();
  const threadId = "thread-a";
  const ref = { threadId, providerThreadId, providerItemId: "all" };
  expect((await send("thread/backgroundTask/stop", ref)).result).toEqual({ stopped: true });
  expect(stopAllJobs).toHaveBeenCalledOnce();
  expect((await send("thread/backgroundTask/ack", ref)).error.code).toBe(-32602);
  await send("thread/stop", { threadId, providerThreadId, intent: "release", activeTurnId: null });
  await send("thread/resume", {
    ...params(),
    providerThreadId,
    abortPending: true,
    abortBackground: true,
  });
  expect(startJobs).toHaveBeenLastCalledWith(true);
  expect(hooks.abortPending).toBe(true);
});

it("enables native web search on the next turn and adds its usage once to the model totals", async () => {
  const id = await start();
  expect(hooks.tools?.some((t) => t.name === "web_search")).toBe(false);
  const work = pending();
  const usage = {
    inputTokens: 8,
    cachedInputTokens: 2,
    cacheWriteInputTokens: 0,
    outputTokens: 4,
    totalTokens: 12,
  };
  vi.mocked(createWebSearchTool).mockImplementationOnce((options) =>
    options.enabled
      ? {
          name: "web_search",
          description: "Search",
          inputSchema: { type: "object" },
          async execute() {
            options.onUsage(usage);
            return "OK";
          },
        }
      : undefined,
  );
  expect(
    (
      await send("turn/start", {
        ...turn(id),
        options: { ...policy, providerOptions: { webSearch: true, anthropicSearch: true, anthropicSearchFallback: true } },
      })
    ).error,
  ).toBeUndefined();
  expect(createWebSearchTool).toHaveBeenLastCalledWith(expect.objectContaining({
    enabled: true, anthropic: true, anthropicSearchFallback: true,
  }));
  const search = hooks.tools!.find((t) => t.name === "web_search")!;
  await search.execute({}, new AbortController().signal, "search-1");
  work.resolve({ text: "Result", usage });
  await vi.waitFor(() =>
    expect(deltas().filter((d) => d.kind === "usage")).toMatchObject([
      {
        total: { inputTokens: 16, cachedInputTokens: 4, outputTokens: 8, totalTokens: 24 },
        last: { totalTokens: 24 },
      },
    ]),
  );
  expect(
    (
      await send("turn/start", {
        ...turn(id, second),
        options: { ...policy, providerOptions: { webSearch: false } },
      })
    ).error,
  ).toBeUndefined();
  expect(hooks.tools?.some((t) => t.name === "web_search")).toBe(false);
});

it.each([false, true])(
  "does not reintroduce a blocked or colliding search tool (blocked=%s)",
  async (blocked) => {
    const args = params();
    const webTool = {
      name: "web_search",
      description: "Provided by owner",
      inputSchema: { type: "object" },
    };
    await send("thread/start", {
      ...args,
      disallowedTools: blocked ? ["web_search"] : [],
      dynamicTools: blocked ? [] : [webTool],
      options: { ...args.options, providerOptions: { webSearch: true } },
    });
    expect(vi.mocked(createWebSearchTool)).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  },
);

const upload = (mime: string, bytes: Buffer) => ({
  type: "image",
  url: `data:${mime};base64,${bytes.toString("base64")}`,
});
const png = Buffer.from("89504e470d0a1a0a", "hex"),
  jpeg = Buffer.from("ffd8ff", "hex"),
  webp = Buffer.from("RIFFdemoWEBP");
const imageOptions = { ...policy, providerOptions: { allowImageInput: true } };
it("passes ordered inline image parts through opt-in model capability checks", async () => {
  const id = await start();
  const input = [
    { type: "text", text: "Before" },
    upload("image/png", png),
    { type: "text", text: "After" },
    upload("image/jpeg", jpeg),
    upload("image/webp", webp),
  ];
  expect((await send("turn/start", { ...turn(id), input })).error.code).toBe(-32602);
  expect(
    (await send("turn/start", { ...turn(id), input, options: imageOptions })).error,
  ).toBeUndefined();
  expect(engine.submit).toHaveBeenCalledWith({
    requestId: first,
    parts: [
      { type: "text", text: "Before" },
      { type: "image", mimeType: "image/png", data: png.toString("base64") },
      { type: "text", text: "After" },
      { type: "image", mimeType: "image/jpeg", data: jpeg.toString("base64") },
      { type: "image", mimeType: "image/webp", data: webp.toString("base64") },
    ],
  });
  expect(
    (
      await send("turn/start", {
        ...turn(id, second),
        input: [upload("image/png", png)],
        options: imageOptions,
      })
    ).error,
  ).toBeUndefined();
  expect(JSON.stringify(captured)).not.toContain(png.toString("base64"));
});

it("refuses external URLs, arbitrary paths, malformed images, too many uploads and oversized aggregate data before model admission", async () => {
  const id = await start();
  const normal = upload("image/png", png);
  const large = upload("image/png", Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]));
  for (const input of [
    [{ type: "image", url: "https://example.org/test.png" }],
    [{ type: "localImage", path: "/etc/passwd" }],
    [{ type: "image", url: "data:image/png;base64,abc" }],
    [upload("image/png", jpeg)],
    [upload("image/webp", png)],
    [upload("image/jpeg", webp)],
    [upload("image/gif", png)],
    Array(5).fill(normal),
    [large, large],
  ])
    expect((await send("turn/start", { ...turn(id), input, options: imageOptions })).error.code).toBe(
      -32602,
    );
  expect(engine.submit).not.toHaveBeenCalled();
});

it("refuses uploads when the model does not support image input", async () => {
  const id = await start();
  vi.spyOn(hooks.models, "getModel").mockReturnValueOnce(undefined);
  const response = await send("turn/start", {
    ...turn(id),
    input: [upload("image/png", png)],
    options: imageOptions,
  });
  expect(response.error.message).toMatch(/model that accepts images/);
  expect(engine.submit).not.toHaveBeenCalled();
});

it.each(['accepted','refused','unknown'] as const)('settles a fallback as %s only after the transport resolves', async state=>{
 const id=await start();
 const work=pending();
 await send('turn/start',turn(id));
 const route=vi.mocked(createAgentModels).mock.calls.at(-1)![1]!;
 const abort=new AbortController();
 const retryAt=Date.now()+120000;
 const waiting=route({provider:hooks.model.provider,model:hooks.model.modelId,retryAt},abort.signal);
 const asked=captured.find(e=>e.method==='account/quota')!;
 expect(asked.params).toMatchObject({threadId:'thread-a',providerThreadId:id,turnId:first});
 answer(asked.id,{key:'sk-fixture-never-display',label:'Backup'});
 const replacement=await waiting;
 expect(replacement?.key).toBe('sk-fixture-never-display');
 expect(deltas().filter(row=>row.kind==='item.close')).toHaveLength(0);
 const earlier=retryAt-10000;
 replacement?.onResult?.({state,retryAt:state==='refused'?earlier:null});
 expect(await route({provider:'openai',model:hooks.model.modelId,retryAt},abort.signal)).toBeUndefined();
 if(state==='accepted')work.resolve({text:'Done',usage:{inputTokens:33,outputTokens:7,totalTokens:40,cachedInputTokens:0,cacheWriteInputTokens:0}});
 else work.reject(Error('transport failure'));
 await vi.waitFor(()=>expect(deltas().at(-1)?.kind).toBe('turn.boundary'));
 const closed=deltas().filter(row=>row.kind==='item.close');
 expect(closed).toHaveLength(1);
 expect(closed[0]).toMatchObject({status:state==='accepted'?'completed':'failed'});
 if(state==='accepted')expect(JSON.stringify(closed)).toContain('33 input, 7 output tokens');
 if(state==='refused')expect(JSON.stringify(deltas().at(-1))).toContain(new Date(earlier).toISOString());
 if(state==='unknown'){
  expect(JSON.stringify(deltas().at(-1))).toContain('Inspect usage');
  expect(JSON.stringify(deltas().at(-1))).not.toContain('retry time');
 }
 expect(JSON.stringify(deltas())).not.toContain('sk-fixture-never-display');
});
