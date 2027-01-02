import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createHarness } from "@zana-ai/zcc-plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

let harness: ReturnType<typeof createHarness>;
let workspace: string;
let requestLogPath: string;
const threadId = "thr_tool_discovery";
const model = "listed-model";
const visible = {
  name: "ask",
  description: "Ask",
  inputSchema: { type: "object" },
  alwaysListed: true,
};
const lookup = { name: "lookup", description: "Lookup", inputSchema: { type: "object" } };
const tools = [visible, lookup];
const flat = tools.map((tool) => ({ name: tool.name, type: "function" }));
const grouped = [
  flat[0],
  { name: "zana_tools", type: "namespace", tools: [{ ...flat[1], deferLoading: true }] },
];

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "zcc-discovery-"));
  requestLogPath = join(workspace, "requests.jsonl");
  harness = createHarness(handleLine);
});

afterEach(async () => {
  harness.sendRequest(999, "thread/stop", {
    threadId,
    providerThreadId: "codex-thread",
    intent: "release",
    activeTurnId: null,
  });
  await harness.waitForResponse(999);
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

async function start({
  child = {},
  selected = model,
  enabled = true,
  pinnedOnly = false,
  adaptive = false,
  catalog = tools,
  method = "thread/start",
}: {
  child?: Record<string, unknown>;
  selected?: string;
  enabled?: boolean;
  pinnedOnly?: boolean;
  adaptive?: boolean;
  catalog?: typeof tools;
  method?: "thread/start" | "thread/resume" | "thread/fork";
} = {}) {
  const scriptPath = join(workspace, "script.json");
  writeFileSync(
    scriptPath,
    JSON.stringify({
      requestLogPath,
      modelId: model,
      initializeResult: { userAgent: "zcc/0.167.0 (Linux)" },
      ...child,
    }),
  );
  stubFakeCodexAppServer(scriptPath);
  harness.sendRequest(1, method, {
    threadId,
    cwd: workspace,
    instructionMode: "append",
    dynamicTools: pinnedOnly ? [visible] : catalog,
    options: {
      ...FULL_ACCESS_SESSION_OPTIONS,
      model: selected,
      providerOptions: { experimentalDeferredTools: enabled, experimentalAdaptiveReads: adaptive },
    },
    ...(method === "thread/resume" ? { providerThreadId: "codex-thread" } : {}),
    ...(method === "thread/fork" ? { sourceProviderThreadId: "codex-thread" } : {}),
  });
  expect((await harness.waitForResponse(1)).error).toBeUndefined();
  const calls = readFileSync(requestLogPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const constructions = calls.filter((call) => call.method === method);
  expect(constructions).toHaveLength(1);
  const probes = calls.filter((call) => ["config/read", "model/list"].includes(call.method));
  return { sent: constructions[0].params.dynamicTools, probes };
}

it.each(["openai", "zcc-account-pool", null])(
  "checks %s and the selected model before grouping",
  async (provider) => {
    const result = await start({ child: { configRead: { config: { model_provider: provider } } } });
    expect(result.sent).toMatchObject(grouped);
    expect(result.probes.map((call) => call.method)).toEqual(["config/read", "model/list"]);
  },
);

it("resolves the default model sentinel from the configuration or catalog", async () => {
  expect((await start({ selected: "default" })).sent).toMatchObject(grouped);
});

it.each([
  { child: { configRead: { config: { model_provider: "custom" } } } },
  { child: { configRead: { config: { model_provider: 4 } } } },
  { child: { configRead: { config: { model: "custom" } } }, selected: "default" },
  { child: { modelList: { data: [] } } },
  { selected: "unlisted" },
  { child: { ignoreConfigRead: true } },
])("falls back to flat tools on unsupported, failed or stalled probes %j", async (args) => {
  const result = await start(args);
  expect(result.probes).toHaveLength(2);
  expect(result.sent).toMatchObject(flat);
});

it.each([
  { child: { initializeResult: {} } },
  { child: { initializeResult: { userAgent: "zcc/0.166.9" } } },
  { child: { initializeResult: { userAgent: "zcc/0.167.0-beta.3" } } },
  { child: { initializeResult: { userAgent: "unrecognized" } } },
  { enabled: false },
  { method: "thread/resume" as const },
  { method: "thread/fork" as const },
])("skips detection on old versions, opt-out and restored sessions %j", async (args) => {
  const result = await start(args);
  expect(result.probes).toHaveLength(0);
  expect(result.sent).toMatchObject(flat);
});

it("skips discovery without any eligible tools", async () => {
  const result = await start({ pinnedOnly: true });
  expect(result.probes).toHaveLength(0);
  expect(result.sent).toMatchObject([flat[0]]);
});

it("dispatches repeated program reads with distinct IDs while hiding direct library reads", async () => {
  const scriptPath = join(workspace, "script.json");
  const responseLogPath = join(workspace, "responses.jsonl");
  const options = {
    ...FULL_ACCESS_SESSION_OPTIONS,
    model,
    providerOptions: {
      experimentalDeferredTools: true,
      experimentalToolPrograms: true,
      experimentalProgramsOnly: true,
    },
  };
  const turnId = "turn-1";
  const code =
    "const a = await tools.library_list({}); const b = await tools.library_list({}); return [a.length, b.length];";
  writeFileSync(
    scriptPath,
    JSON.stringify({
      requestLogPath,
      responseLogPath,
      initializeResult: { userAgent: "zcc/0.171.0" },
      modelId: model,
      turns: [
        [
          {
            method: "turn/started",
            params: { threadId, turn: { id: turnId, status: "inProgress" } },
          },
          {
            kind: "request",
            method: "item/tool/call",
            params: {
              threadId,
              turnId,
              callId: "run",
              tool: "zana_program",
              namespace: null,
              arguments: { code },
            },
          },
          {
            method: "turn/completed",
            params: { threadId, turn: { id: turnId, status: "completed" } },
          },
        ],
      ],
    }),
  );
  stubFakeCodexAppServer(scriptPath);
  harness.sendRequest(1, "thread/start", {
    threadId,
    cwd: workspace,
    instructionMode: "append",
    dynamicTools: [{ ...lookup, name: "library_list" }],
    options,
  });
  const start = await harness.waitForResponse(1);
  expect(start.error).toBeUndefined();
  const { providerThreadId } = start.result as { providerThreadId: string };
  const requests = readFileSync(requestLogPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(
    requests.filter((r) => r.method === "config/read" || r.method === "model/list"),
  ).toHaveLength(0);
  expect(requests.find((r) => r.method === "thread/start")?.params.dynamicTools).toMatchObject([
    { type: "function", name: "zana_program" },
  ]);
  harness.sendRequest(2, "turn/start", {
    threadId,
    providerThreadId,
    options,
    clientRequestId: "creq_a2b3c4d5e6",
    input: [{ type: "text", text: "Read", mentions: [] }],
  });
  for (const callId of ["run:library_list", "run:library_list:2"]) {
    const request = await vi.waitFor(
      () => {
        const row = harness.messages.find(
          (m) =>
            m.method === "item/tool/call" && (m.params as { callId: string }).callId === callId,
        );
        expect(row).toBeDefined();
        return row!;
      },
      { timeout: 4_000 },
    );
    expect(request.params).toMatchObject({
      threadId,
      providerThreadId,
      tool: "library_list",
      arguments: {},
    });
    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          success: true,
          contentItems: [{ type: "inputText", text: '[{"title":"Title","relPath":"note.md"}]' }],
        },
      }),
    );
  }
  await vi.waitFor(() => {
    expect(JSON.parse(readFileSync(responseLogPath, "utf8"))).toMatchObject({
      result: { success: true, contentItems: [{ type: "inputText", text: "[1,1]" }] },
    });
  });
});

it.each(["thread/resume", "thread/fork"] as const)(
  "keeps historical direct reads usable on %s and refuses a disabled runner",
  async (method) => {
    const scriptPath = join(workspace, "script.json");
    const responseLogPath = join(workspace, "responses.jsonl");
    const options = {
      ...FULL_ACCESS_SESSION_OPTIONS,
      model,
      providerOptions: { experimentalToolPrograms: true, experimentalProgramsOnly: true },
    };
    const turnId = "turn-1";
    const request = (tool: string, namespace: string | null) => ({
      kind: "request",
      method: "item/tool/call",
      params: { threadId, turnId, tool, namespace, callId: tool, arguments: {} },
    });
    writeFileSync(
      scriptPath,
      JSON.stringify({
        requestLogPath,
        responseLogPath,
        turns: [
          [
            {
              method: "turn/started",
              params: { threadId, turn: { id: turnId, status: "inProgress" } },
            },
            request("zana_execute", null),
            request("library_list", method === "thread/resume" ? null : "zana_tools"),
            {
              method: "turn/completed",
              params: { threadId, turn: { id: turnId, status: "completed" } },
            },
          ],
        ],
      }),
    );
    stubFakeCodexAppServer(scriptPath);
    harness.sendRequest(1, method, {
      threadId,
      cwd: workspace,
      instructionMode: "append",
      options,
      dynamicTools: [{ ...lookup, name: "library_list" }],
      ...(method === "thread/resume"
        ? { providerThreadId: "codex-thread" }
        : { sourceProviderThreadId: "codex-thread" }),
    });
    const start = await harness.waitForResponse(1);
    expect(start.error).toBeUndefined();
    const { providerThreadId } = start.result as { providerThreadId: string };
    harness.sendRequest(2, "turn/start", {
      threadId,
      providerThreadId,
      options,
      clientRequestId: "creq_a2b3c4d5e6",
      input: [{ type: "text", text: "Continue", mentions: [] }],
    });
    const call = await vi.waitFor(
      () => {
        const row = harness.messages.find((m) => m.method === "item/tool/call");
        expect(row?.params).toMatchObject({ tool: "library_list", threadId, providerThreadId });
        return row!;
      },
      { timeout: 4_000 },
    );
    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: call.id,
        result: { success: true, contentItems: [{ type: "inputText", text: "[]" }] },
      }),
    );
    await vi.waitFor(() => {
      const replies = readFileSync(responseLogPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(replies).toMatchObject([
        { error: { message: expect.stringContaining("Start a new thread") } },
        { result: { success: true } },
      ]);
    });
  },
);

const adaptiveLists = ["library_list", "schedule_list", "schedule_runs"].map(name => ({ ...lookup, name }));
it("does not probe native discovery when all remaining reads are pinned", async () => {
  const result = await start({ adaptive: true, catalog: adaptiveLists });
  expect(result.probes).toHaveLength(0);
  expect(result.sent.map((spec: { name: string }) => spec.name)).toEqual([
    "library_list", "schedule_list", "schedule_runs", "zana_execute",
  ]);
});

it("offers same-step lookup only for eligible tools on a supported new thread", async () => {
  const result = await start({ adaptive: true, catalog: [...adaptiveLists, visible, lookup] });
  expect(result.probes).toHaveLength(2);
  expect(result.sent).toMatchObject([
    ...adaptiveLists.map(({ name }) => ({ type: "function", name })),
    { name: "ask", type: "function" },
    { name: "zana_tools", description: expect.stringContaining("ALL_TOOLS"),
      tools: [{ name: "lookup", deferLoading: true }] },
    { name: "zana_execute", description: expect.stringContaining("schedule_list alone") },
  ]);
});

it.each([
  { child: { configRead: { config: { model_provider: "custom" } } } },
  { enabled: false },
  { method: "thread/resume" as const },
  { method: "thread/fork" as const },
])("keeps adaptive snapshots without advertising unavailable discovery %j", async args => {
  const result = await start({ ...args, adaptive: true, catalog: [...adaptiveLists, lookup] });
  expect(result.sent.map((spec: { name: string }) => spec.name)).toEqual([
    "library_list", "schedule_list", "schedule_runs", "lookup", "zana_execute",
  ]);
  expect(JSON.stringify(result.sent)).not.toContain("ALL_TOOLS");
});
