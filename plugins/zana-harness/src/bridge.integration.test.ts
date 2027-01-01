import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  threadDeltaNotificationParamsSchema,
  type ThreadDelta,
} from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import { createHarnessBridge } from "./bridge.js";
import { createAgentModels } from "./models.js";

vi.mock("./models.js", () => ({ createAgentModels: vi.fn() }));

it("runs the real engine, queries the host once from Code Mode and replays a committed turn after reopening SQLite", async () => {
  const dir = await mkdtemp(join(tmpdir(), "harness-wire-"));
  const model = { provider: "bridge-faux", modelId: "demo" };
  const provider = fauxProvider({
    provider: model.provider,
    api: "bridge-test-wire",
    models: [{ id: model.modelId, contextWindow: 128000 }],
  });
  const models = createModels();
  models.setProvider(provider.provider);
  vi.mocked(createAgentModels).mockReturnValue({
    models,
    settingsFor: () => ({ model, thinkingLevel: "off" }),
    listCatalog: () => ({ models: [], selectedOnlyModels: [] }),
    contextWindowOf: () => 128000,
    health: () => ({ available: true }),
    redact: (text) => text,
  });
  const code = "const docs = await tools.library_list({}); return docs.map(row => row.title);";
  let inference = 0;
  provider.setResponses([
    () => {
      inference++;
      return fauxAssistantMessage([fauxToolCall("zana_program", { code }, { id: "program-call" })], {
        stopReason: "toolUse",
      });
    },
    (context) => {
      inference++;
      expect(JSON.stringify(context.messages)).toContain("Selected note");
      expect(JSON.stringify(context.messages)).not.toContain("unselected content");
      return fauxAssistantMessage("The selected note is ready.");
    },
  ]);
  let toolCalls = 0;
  const output: Record<string, any>[] = [];
  const deltas: ThreadDelta[] = [];
  function open() {
    return createHarnessBridge({
      write: (line) => {
        const x = JSON.parse(line);
        output.push(x);
        if (x.method === "thread/delta")
          deltas.push(...threadDeltaNotificationParamsSchema.parse(x.params).deltas);
        if (x.method === "item/tool/call") {
          expect(x.params.tool).toBe("library_list");
          expect(x.params.arguments).toEqual({});
          toolCalls++;
          const data = JSON.stringify([
            { title: "Selected note", relPath: "hello.md", content: "unselected content" },
          ]);
          queueMicrotask(() =>
            bridge.handleLine(
              JSON.stringify({
                jsonrpc: "2.0",
                id: x.id,
                result: { success: true, contentItems: [{ type: "inputText", text: data }] },
              }),
            ),
          );
        }
      },
    });
  }
  let bridge = open();
  let serial = 0;
  async function request(method: string, params: Record<string, unknown>) {
    const id = ++serial;
    bridge.handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    const reply = await vi.waitFor(
      () => {
        const row = output.find((m) => m.id === id);
        expect(row).toBeDefined();
        return row!;
      },
      { timeout: 5000 },
    );
    expect(reply.error).toBeUndefined();
    return reply.result;
  }
  const threadId = "thr_bridge_test";
  const options = {
    permissionMode: "full",
    permissionScope: "full",
    approvalReviewer: null,
    permissionEscalation: null,
    envVars: { ZCC_THREAD_ID: threadId, ZCC_THREAD_STORAGE: join(dir, threadId) },
  };
  const start = {
    threadId,
    cwd: dir,
    instructionMode: "append",
    options,
    dynamicTools: [
      { name: "library_list", description: "List metadata", inputSchema: { type: "object" } },
    ],
  };
  try {
    const { providerThreadId } = await request("thread/start", start);
    const input = {
      threadId,
      providerThreadId,
      options,
      clientRequestId: "creq_a2b3c4d5e6",
      input: [{ type: "text", text: "Read a note", mentions: [] }],
    };
    await request("turn/start", input);
    await vi.waitFor(() => expect(deltas.at(-1)?.kind).toBe("turn.boundary"), { timeout: 8000 });
    expect(deltas.at(-1)).toMatchObject({
      kind: "turn.boundary",
      status: "completed",
      providerTurnId: input.clientRequestId,
    });
    expect(
      deltas
        .filter((d) => d.kind === "item.open")
        .map((d) => (d.item.type === "tool" ? d.item.tool : "")),
    ).toEqual(["zana_program", "library_list"]);
    expect(deltas.filter((d) => d.kind === "item.close")).toHaveLength(2);
    expect(deltas.filter((d) => d.kind === "item.textClose")).toMatchObject([
      { text: "The selected note is ready." },
    ]);
    expect(deltas.filter((d) => d.kind === "usage")).toHaveLength(1);
    await bridge.close();
    bridge = open();
    expect(await request("thread/resume", { ...start, providerThreadId })).toMatchObject({
      nativeLoaded: true,
      pendingRequestId: null,
    });
    await request("turn/start", input);
    await vi.waitFor(() => expect(deltas.filter((d) => d.kind === "turn.boundary")).toHaveLength(2), {
      timeout: 5000,
    });
    expect(deltas.filter((d) => d.kind === "item.textClose").at(-1)).toMatchObject({
      text: "The selected note is ready.",
    });
    expect(toolCalls).toBe(1);
    expect(inference).toBe(2);
  } finally {
    await bridge.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("replays an unacknowledged script completion after restart without extra model work", async () => {
  const dir = await mkdtemp(join(tmpdir(), "harness-job-restart-"));
  const model = { provider: "jobs-faux", modelId: "test" };
  const provider = fauxProvider({
    provider: model.provider,
    api: "jobs-faux",
    models: [{ id: model.modelId, contextWindow: 128000 }],
  });
  const models = createModels();
  models.setProvider(provider.provider);
  vi.mocked(createAgentModels).mockReturnValue({
    models,
    settingsFor: () => ({ model, thinkingLevel: "off" }),
    listCatalog: () => ({ models: [], selectedOnlyModels: [] }),
    contextWindowOf: () => 128000,
    health: () => ({ available: true }),
    redact: (text) => text,
  });
  const description = "Summarize open work";
  const code = "return 'hidden-result-body'";
  let calls = 0;
  provider.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage(
        [fauxToolCall("zana_program", { code, description, background: true }, { id: "script-call" })],
        { stopReason: "toolUse" },
      );
    },
    () => {
      calls++;
      return fauxAssistantMessage("Started.");
    },
  ]);
  const deltas: ThreadDelta[] = [];
  const replies = new Map<number, any>();
  const work: boolean[] = [];
  const open = () =>
    createHarnessBridge({
      write: (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "thread/delta")
          deltas.push(...threadDeltaNotificationParamsSchema.parse(msg.params).deltas);
        if (msg.method === "thread/openWork") work.push(msg.params.open);
        if (msg.id !== undefined) replies.set(msg.id, msg);
      },
    });
  let bridge = open();
  let sequence = 0;
  const ask = async (method: string, params: Record<string, unknown>) => {
    const id = ++sequence;
    bridge.handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    await vi.waitFor(() => expect(replies.has(id)).toBe(true), { timeout: 6000 });
    expect(replies.get(id).error).toBeUndefined();
    return replies.get(id).result;
  };
  const threadId = "durable-job";
  const options = {
    permissionMode: "full",
    permissionScope: "full",
    approvalReviewer: null,
    permissionEscalation: null,
    envVars: { ZCC_THREAD_ID: threadId, ZCC_THREAD_STORAGE: join(dir, threadId) },
  };
  const params = { threadId, options, cwd: dir, instructionMode: "append" };
  const completions = () =>
    deltas.filter((d) => d.kind === "item.close" && d.item.type === "backgroundTask");
  try {
    const { providerThreadId } = await ask("thread/start", params);
    await ask("turn/start", {
      threadId,
      providerThreadId,
      options,
      clientRequestId: "creq_a2b3c4d5e6",
      input: [{ type: "text", text: "Summarize", mentions: [] }],
    });
    await vi.waitFor(() => {
      expect(completions()).toHaveLength(1);
      expect(deltas.some((d) => d.kind === "turn.boundary" && d.status === "completed")).toBe(true);
    });
    const row = deltas.find((d) => d.kind === "item.open" && d.item.type === "backgroundTask");
    expect(row).toMatchObject({
      item: { description, taskType: "local_script", taskStatus: "running" },
    });
    expect(deltas.find((d) => d.kind === "item.open" && d.item.type === "tool")).toMatchObject({
      presentation: { label: { pending: description } },
    });
    const providerItemId = row?.kind === "item.open" ? row.key.providerItemId : undefined;
    expect(providerItemId).toMatch(/^job:/);
    expect(JSON.stringify(deltas)).not.toContain("hidden-result-body");
    expect(work.at(-1)).toBe(true);
    await bridge.close();
    bridge = open();
    await ask("thread/resume", { ...params, providerThreadId });
    expect(completions()).toHaveLength(2);
    expect(completions()[1]).toEqual(completions()[0]);
    await ask("thread/backgroundTask/ack", { threadId, providerThreadId, providerItemId });
    expect(work.at(-1)).toBe(false);
    await bridge.close();
    bridge = open();
    await ask("thread/resume", { ...params, providerThreadId });
    expect(completions()).toHaveLength(2);
    expect(calls).toBe(2);
  } finally {
    await bridge.close();
    await rm(dir, { recursive: true, force: true });
  }
});
