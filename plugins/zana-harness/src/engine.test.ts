import { spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, expect, it, vi } from "vitest";
import {
  openEngine,
  type Engine,
  type EngineEvent,
  type EngineOptions,
  type EngineTool,
} from "./engine.js";

const model = { provider: "engine-test", modelId: "echo" };
const settings = {
  api: "engine-faux-api",
  provider: model.provider,
  models: [{ id: model.modelId, contextWindow: 128000 }],
};
const message = fauxAssistantMessage;
const call = (name = "get_jobs") =>
  message([fauxToolCall(name, {}, { id: "call-one" })], { stopReason: "toolUse" });
const roots: string[] = [];
const engines = new Set<Engine>();
afterEach(async () => {
  for (const engine of engines) await engine.close();
  engines.clear();
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});

async function fixture(extra: Partial<EngineOptions> = {}, paced = false) {
  const dir = await mkdtemp(join(tmpdir(), "zana-engine-"));
  roots.push(dir);
  const events: EngineEvent[] = [];
  const models = createModels();
  const provider = fauxProvider({
    ...settings,
    ...(paced ? { tokensPerSecond: 120, tokenSize: { min: 1, max: 2 } } : {}),
  });
  models.setProvider(provider.provider);
  const databasePath = join(dir, "conversation.sqlite");
  const options: EngineOptions = {
    databasePath,
    models,
    model,
    onEvent: (event) => events.push(event),
    ...extra,
  };
  const open = async (overrides: Partial<EngineOptions> = {}) => {
    const engine = await openEngine({ ...options, ...overrides });
    engines.add(engine);
    return engine;
  };
  return { dir, databasePath, events, provider, open };
}

function tool(execute: EngineTool["execute"]): EngineTool {
  return {
    name: "get_jobs",
    description: "Read jobs",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute,
  };
}

it("streams only text deltas, retains the cache identity across reopen and reuses committed admissions", async () => {
  const f = await fixture({ instructions: "Check the active project." }, true);
  const sessions: Array<string | undefined> = [];
  const reply = "Start streaming and keep this answer in the next conversation.";
  f.provider.setResponses([
    (context, options) => {
      sessions.push(options?.sessionId);
      expect(options?.cacheRetention).toBe("long");
      expect(JSON.stringify(context)).toContain("Check the active project.");
      return message(reply);
    },
    (context, options) => {
      sessions.push(options?.sessionId);
      expect(JSON.stringify(context.messages)).toContain(reply);
      expect(JSON.stringify(context)).toContain("Refreshed instructions");
      return message("follow-up");
    },
  ]);
  const engine = await f.open();
  const input = { requestId: "req-1", text: "open" };
  const first = await engine.submit(input);
  const result = await first.wait();
  expect(result.text).toBe(reply);
  const deltas = f.events.filter((e) => e.type === "text");
  expect(deltas.length).toBeGreaterThan(1);
  expect(deltas.map((e) => e.delta).join("")).toEqual(reply);
  expect(f.events.at(-1)).toEqual({ type: "usage", usage: result.usage });
  expect(result.usage!.totalTokens).toBeGreaterThan(0);
  expect(await engine.attachPending()).toBeUndefined();
  await engine.close();
  const count = f.events.length;
  const reopened = await f.open({ instructions: "Refreshed instructions" });
  expect(await (await reopened.submit(input)).wait()).toEqual(result);
  expect(f.events).toHaveLength(count);
  expect((await (await reopened.submit({ requestId: "req-2", text: "again" })).wait()).text).toBe(
    "follow-up",
  );
  expect(f.provider.state.callCount).toBe(2);
  expect(sessions[0]).toBeTruthy();
  expect(sessions[1]).toEqual(sessions[0]);
});

it("routes tool calls with stable IDs, includes all rounds in usage and hides arguments from progress", async () => {
  const read = vi.fn(async () => ({
    success: true,
    contentItems: [{ type: "inputText", text: "private-job-result" }],
  }));
  const f = await fixture({ tools: [tool(read)] });
  f.provider.setResponses([
    call(),
    (context) => {
      expect(JSON.stringify(context.messages)).toContain("private-job-result");
      return message("done");
    },
  ]);
  const engine = await f.open();
  const request = { requestId: "tool-1", text: "read" };
  const answer = await (await engine.submit(request)).wait();
  expect(answer.text).toBe("done");
  expect(read).toHaveBeenCalledWith({}, expect.any(AbortSignal), "call-one");
  expect(f.events.filter((e) => e.type.startsWith("tool"))).toEqual([
    { type: "tool-start", name: "get_jobs", callId: "call-one" },
    { type: "tool-end", name: "get_jobs", callId: "call-one", success: true },
  ]);
  expect(JSON.stringify(f.events)).not.toContain("private-job-result");
  expect(f.events.filter((e) => e.type === "usage")).toHaveLength(2);
  expect(f.events.at(-1)).toEqual({ type: "usage", usage: answer.usage });
  expect(await (await engine.submit(request)).wait()).toEqual(answer);
  expect(read).toHaveBeenCalledTimes(1);
});

it("aborts an unresponsive tool, rejects concurrent turns and accepts the next turn", async () => {
  let started!: (signal: AbortSignal) => void;
  const running = new Promise<AbortSignal>((resolve) => {
    started = resolve;
  });
  const f = await fixture({
    tools: [
      tool(async (_args, signal) => {
        started(signal);
        return new Promise(() => {});
      }),
    ],
  });
  f.provider.setResponses([call(), message("recovered")]);
  const engine = await f.open();
  const submission = await engine.submit({ requestId: "stop", text: "go" });
  const wait = expect(submission.wait()).rejects.toThrow(/aborted/);
  const signal = await running;
  await expect(engine.submit({ requestId: "other", text: "busy" })).rejects.toThrow();
  await engine.abort();
  expect(signal.aborted).toBe(true);
  await wait;
  expect(await engine.attachPending()).toBeUndefined();
  expect((await (await engine.submit({ requestId: "next", text: "recover" })).wait()).text).toBe(
    "recovered",
  );
});

it("reports bad tool executions safely and isolates an observer that throws", async () => {
  const f = await fixture({
    tools: [
      tool(async () => {
        throw new Error("private exception");
      }),
    ],
    onEvent() {
      throw new Error("UI unavailable");
    },
  });
  f.provider.setResponses([
    call(),
    (context) => {
      expect(JSON.stringify(context.messages)).not.toContain("private exception");
      expect(JSON.stringify(context.messages)).toContain("Tool failed");
      return message("failure reported");
    },
  ]);
  const result = await (await (await f.open()).submit({ requestId: "tool-error", text: "run" })).wait();
  expect(result.text).toBe("failure reported");
});

it("rejects competing schedulers, invalid requests and unsafe storage files", async () => {
  const f = await fixture();
  await expect(f.open({ databasePath: "relative.sqlite" })).rejects.toThrow(/absolute/);
  const target = join(f.dir, "target");
  await writeFile(target, "");
  const link = join(f.dir, "unsafe.sqlite");
  await symlink(target, link);
  await expect(f.open({ databasePath: link })).rejects.toThrow(/Unexpected/);
  const first = await f.open();
  await expect(f.open()).rejects.toThrow(/in use/);
  await expect(first.submit({ requestId: " ", text: "hi" })).rejects.toThrow(/required/);
  await Promise.all([first.close(), first.close()]);
  await (await f.open()).close();
});

it.each([false, true])(
  "reopens a crashed tool intent without replay (pending stop=%s)",
  async (abortPending) => {
    const read = vi.fn(async () => "must not repeat");
    const f = await fixture({ tools: [tool(read)] });
    const root = dirname(dirname(fileURLToPath(import.meta.url)));
    const script = `
    import {openEngine} from "./src/engine.ts";
    import {fauxProvider,fauxAssistantMessage,fauxToolCall} from "@earendil-works/pi-ai/providers/faux";
    import {createModels} from "@earendil-works/pi-ai/models";
    const faux = fauxProvider(${JSON.stringify(settings)});
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([fauxAssistantMessage([fauxToolCall("get_jobs",{},{id:"unsafe"})],{stopReason:"toolUse"})]);
    const engine = await openEngine({
      databasePath:${JSON.stringify(f.databasePath)}, models, model:${JSON.stringify(model)},
      tools:[{name:"get_jobs",description:"Read jobs",inputSchema:{type:"object",properties:{},additionalProperties:false},
        async execute(){ process.exit(78); }}]
    });
    await (await engine.submit({requestId:"before-crash",text:"read"})).wait();
  `;
    const tsx = pathToFileURL(createRequire(join(root, "../../package.json")).resolve("tsx")).href;
    const child = spawnSync(process.execPath, ["--import", tsx, "--input-type=module", "-e", script], {
      cwd: root,
      encoding: "utf8",
      timeout: 12000,
    });
    expect(child.status, child.stderr).toBe(78);
    f.provider.setResponses([
      (context) => {
        expect(JSON.stringify(context.messages)).toContain("interrupted");
        return message("recovered safely");
      },
    ]);
    const resumed = await f.open({ abortPending });
    const attached = await resumed.attachPending();
    if (abortPending) {
      expect(attached).toBeUndefined();
      expect(f.provider.state.callCount).toBe(0);
      expect(read).not.toHaveBeenCalled();
      const original = await resumed.submit({ requestId: "before-crash", text: "read" });
      await expect(original.wait()).rejects.toThrow(/aborted/);
      expect(f.provider.state.callCount).toBe(0);
      return;
    }
    expect(attached?.requestId).toBe("before-crash");
    expect(f.provider.state.callCount).toBe(0);
    const answer = await attached!.wait();
    expect(answer.text).toBe("recovered safely");
    expect(read).not.toHaveBeenCalled();
    expect(await resumed.attachPending()).toBeUndefined();
    expect(await (await resumed.submit({ requestId: "before-crash", text: "read" })).wait()).toEqual(
      answer,
    );
    expect(f.provider.state.callCount).toBe(1);
  },
);

it("compacts a long conversation and can still recover its original committed answer", async () => {
  const f = await fixture();
  f.provider.setResponses([
    message("first"),
    message("second"),
    message("retained summary"),
    (context) => {
      expect(JSON.stringify(context.messages)).toContain("retained summary");
      return message("continuation");
    },
  ]);
  const engine = await f.open();
  for (const requestId of ["first", "second"]) {
    await (await engine.submit({ requestId, text: "context ".repeat(15000) })).wait();
  }
  await engine.compact("Keep the earlier answer");
  expect((await (await engine.submit({ requestId: "next", text: "continue" })).wait()).text).toBe(
    "continuation",
  );
  expect((await (await engine.submit({ requestId: "first", text: "already sent" })).wait()).text).toBe(
    "first",
  );
  expect(f.provider.state.callCount).toBe(4);
});

it("processes JSON tool output and handles per-call host failures without surfacing raw details", async () => {
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: [1, 2] })
    .mockResolvedValueOnce({
      success: false,
      contentItems: [{ type: "inputImage", imageUrl: "secret-image" }],
    })
    .mockResolvedValueOnce("x".repeat(256 * 1024 + 1));
  const f = await fixture({ tools: [tool(execute)] });
  f.provider.setResponses([
    call(),
    (context) => {
      expect(JSON.stringify(context.messages)).toContain("rows");
      return message([fauxToolCall("get_jobs", {}, { id: "call-two" })], { stopReason: "toolUse" });
    },
    (context) => {
      expect(JSON.stringify(context.messages)).toContain("[non-text result]");
      expect(JSON.stringify(context.messages)).not.toContain("secret-image");
      return message([fauxToolCall("get_jobs", {}, { id: "call-three" })], { stopReason: "toolUse" });
    },
    (context) => {
      expect(JSON.stringify(context.messages)).toContain("Tool failed");
      return message("done");
    },
  ]);
  const engine = await f.open();
  expect((await (await engine.submit({ requestId: "multi", text: "get" })).wait()).text).toBe("done");
  expect(f.events.filter((e) => e.type === "tool-end").map((e) => e.success)).toEqual([
    true,
    false,
    false,
  ]);
});

it("releases the lock after a failed database open", async () => {
  const f = await fixture();
  await writeFile(f.databasePath, "this is not a sqlite database");
  await expect(f.open()).rejects.toThrow();
  await rm(f.databasePath);
  await (await f.open()).close();
});

it("preserves ordered text and inline image content in a durable model submission", async () => {
  const f = await fixture();
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRr8AAAAASUVORK5CYII=";
  const parts = [
    { type: "text" as const, text: "A" },
    { type: "image" as const, mimeType: "image/png", data },
    { type: "text" as const, text: "B" },
  ];
  f.provider.setResponses([
    (context) => {
      const serialized = JSON.stringify(context.messages);
      expect(serialized).toContain(data);
      return message("image processed");
    },
  ]);
  const engine = await f.open();
  expect((await (await engine.submit({ requestId: "picture", parts })).wait()).text).toBe(
    "image processed",
  );
});
