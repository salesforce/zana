import { existsSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

const connect = vi.hoisted(() => vi.fn());
vi.mock("../plugins/provider-codex/src/bridge/app-server-connection.ts", () => ({
  createCodexAppServerConnection: connect,
}));

const original = process.argv;
afterEach(() => {
  process.argv = original;
  vi.restoreAllMocks();
  connect.mockReset();
});

async function run(...args) {
  vi.resetModules();
  process.argv = [...original.slice(0, 2), ...args];
  const output = [];
  vi.spyOn(console, "log").mockImplementation(line => output.push(JSON.parse(line)));
  await import("./compare-codex-tools.mjs");
  return output;
}

it("requires explicit consent, a bounded run count and a known arm before starting Codex", async () => {
  for (const args of [[], ["--live", "6"], ["--live", "0"], ["--live", "1.5"], ["--live", "1", "other"]]) {
    await expect(run(...args)).rejects.toThrow(/Pass --live|Unknown benchmark arm/);
  }
  expect(connect).not.toHaveBeenCalled();
});

// Feed the real tool router with app-server events. Compute the answer from the
// returned fixture so that a stale oracle or a missing projection fails the test.
function fakeServer({ onRequest, onNotification }) {
  let tools;
  const call = (tool, args = {}) => new Promise((resolve, reject) => {
    const namespace = tools.find(t => t.tools?.some(item => item.name === tool))?.name;
    onRequest("item/tool/call", { tool, namespace, arguments: args }, {
      error: reject, result: data => resolve(JSON.parse(data.contentItems[0].text)),
    });
  });
  return {
    notify: vi.fn(),
    kill: vi.fn(),
    async request({ method, params }) {
      if (method === "thread/start") {
        expect(params).toMatchObject({ sandbox: "read-only", ephemeral: true, approvalPolicy: "never" });
        tools = params.dynamicTools;
        return { thread: { id: "test" }, model: "offline" };
      }
      if (method !== "turn/start") return;
      const prompt = params.input[0].text;
      let text = "READY";
      if (prompt.includes("Library")) {
        const docs = await call("library_list", { tag: "iris-q9" });
        text = docs.length === 1 ? docs[0] : docs.find(d => d.tags.includes("iris-q9")).relPath;
      } else if (prompt.includes("enabled")) {
        const join = prompt.includes("unresolved");
        const { schedules } = await call("schedule_list", { includeOpenCounts: join });
        const enabled = schedules.filter(s => s.enabled);
        text = String(enabled.length);
        if (join) {
          if (enabled[0].openRuns === undefined) {
            const { rows } = await call("schedule_runs", { limit: 100 });
            for (const s of enabled) s.openRuns = rows.filter(r => r.scheduleId === s.id).length;
          }
          const winner = enabled.sort((a, b) => b.openRuns - a.openRuns)[0];
          text = winner.name + "=" + winner.openRuns;
        }
      }
      onNotification("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 30 } } });
      onNotification("item/completed", { item: { type: "agentMessage", text } });
      onNotification("turn/completed", { turn: { status: "completed" } });
    },
  };
}

it("rotates trials, checks the join evidence and measures reduced compact response bytes", async () => {
  connect.mockImplementation(fakeServer);
  const rows = await run("--live", "2");
  expect(rows).toHaveLength(40);
  expect(rows.filter(r => !r.correct)).toEqual([]);
  expect(rows[0].arm).not.toEqual(rows[20].arm);
  const join = arm => rows.find(r => r.arm === arm && r.task === "join");
  expect(join("compact").reads).toEqual(["schedule_list", "schedule_runs"]);
  expect(join("compact").calls).toEqual(["schedule_list"]);
  expect(join("compact").resultBytes).toBeLessThan(join("direct").resultBytes);
  for (const [options] of connect.mock.calls) expect(existsSync(options.cwd)).toBe(false);
  for (const { value } of connect.mock.results) expect(value.kill).toHaveBeenCalledOnce();
});

it("rejects unsupported requests and out-of-scope reads, and fails incomplete trials", async () => {
  connect.mockImplementation(options => ({
    notify: vi.fn(),
    kill: vi.fn(),
    async request({ method }) {
      if (method === "thread/start") return { thread: { id: "test" } };
      if (method !== "turn/start") return;
      const reject = (method, params) => new Promise(resolve =>
        options.onRequest(method, params, { result: () => resolve("accepted"), error: resolve }));
      expect(await reject("other", {})).toBe(-32601);
      expect(await reject("item/tool/call", { tool: "schedule_list", arguments: { allProjects: true } })).toBe(-32602);
      options.onExit();
    },
  }));
  const rows = await run("--live", "1", "direct");
  expect(rows).toHaveLength(4);
  for (const row of rows) expect(row).toMatchObject({ correct: false, reads: [] });
});

it("keeps the program comparison bounded and records transport errors without leaking messages", async () => {
  connect.mockImplementation(() => ({
    request: async () => { throw new Error("private message"); },
    kill: vi.fn(),
  }));
  const rows = await run("--live", "1", "programs");
  expect(rows).toHaveLength(16);
  expect(new Set(rows.map(r => r.arm))).toEqual(new Set(["direct", "compact", "mixed", "only"]));
  for (const row of rows) expect(row).toMatchObject({ correct: false, error: "Error" });
  expect(JSON.stringify(rows)).not.toContain("private message");
});
