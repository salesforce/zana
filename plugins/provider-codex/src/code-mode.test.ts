import { describe, expect, it, vi } from "vitest";
import { codeSources, executeRead, toolRouter, TOOL_NAMESPACE } from "./code-mode.js";
import { toCodexDynamicTools } from "./session-params.js";

const tools = ["library_list", "schedule_list", "schedule_runs", "agent_inbox", "schedule_retry"].map(
  (name) => ({ name, description: name, inputSchema: { type: "object" } }),
);
const options = { experimentalCodeMode: true, experimentalDeferredTools: true };
const reply = (value: unknown) => ({
  success: true,
  contentItems: [{ type: "inputText", text: JSON.stringify(value) }],
});
const list = { count: 1, schedules: [{ id: "a", name: "Alpha", enabled: true, prompt: "hidden" }] };
const page = {
  total: 1,
  truncated: false,
  rows: [{ scheduleId: "a", runId: "r", outcome: "error", message: "hidden" }],
};
const library = [{ relPath: "a.md", title: "Alpha", content: "hidden" }];
const run = (code: string) =>
  executeRead({ source: "library", code }, ["library"], async () => reply(library));

describe("Codex tool catalog", () => {
  it("leaves flat catalogs unchanged by default and keeps empty sessions empty", () => {
    expect(toCodexDynamicTools(tools)).toEqual(tools.map((tool) => ({ ...tool, type: "function" })));
    expect(toCodexDynamicTools([], options)).toEqual([]);
    expect(toCodexDynamicTools(undefined, options)).toBeUndefined();
    expect(toCodexDynamicTools(tools.slice(3), { experimentalCodeMode: true })).toHaveLength(2);
    expect(codeSources(new Set(["schedule_list"]))).toEqual([]);
    expect(codeSources(new Set(["zana_execute", "library_list"]))).toEqual([]);
  });

  it("defers existing definitions, exposes only applicable snapshots and keeps the runner eager", () => {
    const specs = toCodexDynamicTools(tools, options)!;
    expect(specs).toEqual([
      {
        type: "namespace",
        name: TOOL_NAMESPACE,
        description: expect.any(String),
        tools: tools.map((tool) => ({ ...tool, type: "function", deferLoading: true })),
      },
      expect.objectContaining({ type: "function", name: "zana_execute" }),
    ]);
    expect(toCodexDynamicTools(tools.slice(0, 1), options)?.[1]).toMatchObject({
      inputSchema: { properties: { source: { enum: ["library"] } } },
    });
    expect(toCodexDynamicTools(tools.slice(1), options)?.[1]?.description).not.toContain("docs.filter");
  });

  it("validates namespace plus catalog membership and forwards direct actions unchanged", async () => {
    const route = toolRouter(tools, options);
    const dispatch = vi.fn(async () => reply([]));
    for (const call of [
      { tool: "schedule_retry" },
      { tool: "schedule_retry", namespace: "other" },
      { tool: "absent", namespace: TOOL_NAMESPACE },
      { tool: "zana_execute", namespace: TOOL_NAMESPACE },
    ])
      await expect(route(call, dispatch)).rejects.toThrow(/outside/);
    expect(dispatch).not.toHaveBeenCalled();
    await route(
      { tool: "schedule_retry", namespace: TOOL_NAMESPACE, arguments: { open: true } },
      dispatch,
    );
    expect(dispatch).toHaveBeenCalledWith("schedule_retry", { open: true }, false);
    await toolRouter(tools, {})({ tool: "library_list", namespace: null }, dispatch);
    expect(dispatch).toHaveBeenLastCalledWith("library_list", {}, false);
  });
});

describe("read-only snapshots", () => {
  it("joins by ID with exactly two fixed project reads and strips private fields", async () => {
    const read = vi.fn(async (name: string) => reply(name === "schedule_list" ? list : page));
    const result = await toolRouter(tools, options)(
      {
        tool: "zana_execute",
        arguments: {
          source: "scheduler",
          code: "return schedules.map(s => [s.name, runs.filter(r => r.scheduleId === s.id).length, s.prompt, runs[0].message])",
        },
      },
      read,
    );
    expect(read.mock.calls).toEqual([
      ["schedule_list", {}, true],
      ["schedule_runs", { state: "open", limit: 100 }, true],
    ]);
    expect(result).toEqual(reply([["Alpha", 1, null, null]]));
  });

  it("exposes projected JSON only, in fresh VMs", async () => {
    expect(await run("globalThis.saved = 1; return docs")).toEqual(
      reply([{ relPath: "a.md", title: "Alpha", summary: "", tags: [] }]),
    );
    expect(
      await run("return [typeof saved, typeof process, typeof fetch, typeof require, typeof tools]"),
    ).toEqual(reply(Array(5).fill("undefined")));
    expect(await run("return docs.length")).toEqual(reply(1));
  });

  it("rejects scope changes, arbitrary dispatch, non-reads and invalid or oversized code before reading", async () => {
    const read = vi.fn();
    for (const input of [
      { source: "library", code: "return 1", allProjects: true },
      { source: "agent_inbox", code: "return 1" },
      { source: "scheduler", code: "return 1" },
      { source: "library", code: "x".repeat(4097) },
      {},
    ])
      expect((await executeRead(input, ["library"], read)).success).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects partial, malformed, oversized and failed reads without exposing contents", async () => {
    for (const response of [
      reply({ ...page, truncated: true }),
      reply({ ...page, total: 4 }),
      reply(null),
      reply("x".repeat(1024 * 1024)),
      { success: false, contentItems: [{ type: "inputText", text: "secret" }] },
    ]) {
      const result = await executeRead(
        { source: "scheduler", code: "return 1" },
        ["scheduler"],
        async (name) => (name === "schedule_list" ? reply(list) : response),
      );
      expect(result.success).toBe(false);
      expect(JSON.stringify(result)).not.toContain("secret");
    }
  });

  it.each([
    "while(true){}",
    "return '界'.repeat(3000)",
    "return undefined",
    "return Promise.resolve(1)",
    "throw 'private'",
    "return process.env",
    "return (",
  ])("bounds errors and output for %s", async (code) => {
    const result = await run(code);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("bounds concurrent reads and releases the slot on failure", async () => {
    const route = toolRouter(tools, options);
    const input = { tool: "zana_execute", arguments: { source: "library", code: "return 1" } };
    const read = vi.fn(async () => {
      throw new Error("unavailable");
    });
    const first = route(input, read);
    await expect(route(input, read)).rejects.toThrow(/already running/);
    await expect(first).resolves.toMatchObject({ success: false });
    await expect(route(input, async () => reply([]))).resolves.toEqual(reply(1));
  });
});

describe("composable project reads", () => {
  const opts = { experimentalToolPrograms: true, experimentalProgramsOnly: true };
  const catalog = [
    ...tools,
    { name: "inbox_search", description: "Inbox", inputSchema: {} },
    {
      name: "pulls",
      description: "List pull requests",
      programNamespace: "reviews",
      inputSchema: { type: "object" },
    },
  ];
  const program = (code: string) => ({ tool: "zana_program", arguments: { code } });
  const read = async (name: string) =>
    reply(
      (
        {
          library_list: library,
          schedule_list: list,
          schedule_runs: page,
          inbox_search: {
            entries: [{ id: "note", ts: 123, comments: "private", subject: "Alpha" }],
            hasMore: false,
          },
          "program.reviews.pulls": { prs: [{ title: "Alpha" }] },
        } as Record<string, unknown>
      )[name],
    );

  it("keeps the initial program hint stable across same-namespace changes, with on-demand schemas", async () => {
    const extra = { ...catalog.at(-1)!, name: "another_read", description: "New tool" };
    const runner = toCodexDynamicTools(catalog, opts)!.at(-1);
    expect(toCodexDynamicTools([extra, ...catalog], opts)!.at(-1)).toEqual(runner);
    expect(runner?.description).not.toContain("List pull requests");
    const route = toolRouter(catalog, opts);
    expect(await route(program("return api()"), read)).toEqual(
      reply(["inbox", "library", "reviews", "scheduler"]),
    );
    expect(
      await route(program("return api('reviews').map(t=>[t.name,t.inputSchema.type])"), read),
    ).toEqual(reply([["pulls", "object"]]));
    expect(await route(program("return api('scheduler').map(t=>t.name)"), read)).toEqual(
      reply(["schedule_list", "schedule_runs"]),
    );
    await expect(route({ tool: "library_list" }, read)).rejects.toThrow(/outside/);
    await expect(route({ tool: "pulls" }, read)).rejects.toThrow(/outside/);
    const pinned = [{ ...extra, alwaysListed: true as const }];
    expect(toCodexDynamicTools(pinned, opts)?.[0]).toMatchObject({ name: extra.name });
    expect(toCodexDynamicTools([{ ...extra, name: "zana_program" }, ...catalog], opts)?.length).toBe(
      catalog.length + 1,
    );
    expect(toCodexDynamicTools(tools.slice(3), opts)).toHaveLength(2);
  });

  it("composes only the needed host reads with an opted-in plugin and strips private fields", async () => {
    const dispatch = vi.fn(read);
    const route = toolRouter(catalog, opts);
    expect(
      await route(
        program(`
      const [a,b,c] = await Promise.all([tools.schedule_list(),tools.pulls({}),tools.inbox_search({limit:5})]);
      return [a.schedules[0].name,b.prs[0].title,c.entries[0].subject,Object.hasOwn(c.entries[0],'comments')];
    `),
        dispatch,
      ),
    ).toEqual(reply(["Alpha", "Alpha", "Alpha", false]));
    expect(dispatch.mock.calls.map((row) => row[0])).toEqual([
      "schedule_list",
      "program.reviews.pulls",
      "inbox_search",
    ]);
  });

  it("persists JSON between successful calls of one session and rolls back after errors or partial results", async () => {
    const route = toolRouter(catalog, opts);
    expect(await route(program("store('count', 7); return load('count')"), read)).toEqual(reply(7));
    const partial = await route(
      program("store('count', 8); return (await tools.schedule_runs({})).rows.length"),
      async () => reply({ ...page, truncated: true, total: 200 }),
    );
    expect(partial).toEqual(reply({ partial: true, sources: ["schedule_runs"], value: 1 }));
    const failure = await route(
      program("store('count', 9); try{ await tools.library_list() }catch{} return 0"),
      async () => ({ success: false, contentItems: [] }),
    );
    expect(failure).toMatchObject({ success: false });
    expect(await route(program("return load('count')"), read)).toEqual(reply(7));
    expect(await toolRouter(catalog, opts)(program("return load('count') ?? null"), read)).toEqual(
      reply(null),
    );
  });

  it("denies unknown tools, invalid arguments, scope widening and aborted programs before dispatch", async () => {
    const route = toolRouter(catalog, opts);
    const dispatch = vi.fn(read);
    for (const code of [
      "return tools.schedule_retry({})",
      "return tools.agent_inbox({})",
      "return tools.inbox_search({limit:2000})",
      "return tools.pulls({allProjects:true})",
      "return tools.schedule_runs({projectId:'p'})",
      "return tools.library_list({path:'x'})",
      "return 'x'.repeat(9000)",
    ]) {
      expect(await route(program(code), dispatch)).toMatchObject({ success: false });
    }
    expect(await route(program("return 1"), dispatch, AbortSignal.abort())).toMatchObject({
      success: false,
    });
    expect(
      await route({ tool: "zana_program", arguments: { code: "return 1", scope: "global" } }, dispatch),
    ).toMatchObject({ success: false });
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("marks incomplete pages independently of the script and bounds raw response size", async () => {
    const route = toolRouter(catalog, { experimentalToolPrograms: true });
    expect(
      await route(program("await tools.schedule_list(); return 0"), async () =>
        reply({ ...list, count: 3 }),
      ),
    ).toEqual(reply({ partial: true, sources: ["schedule_list"], value: 0 }));
    expect(
      await route(program("await tools.inbox_search(); return 0"), async () =>
        reply({ entries: [], hasMore: true }),
      ),
    ).toEqual(reply({ partial: true, sources: ["inbox_search"], value: 0 }));
    expect(
      await route(program("return tools.pulls()"), async () => reply("x".repeat(2 * 1024 * 1024))),
    ).toMatchObject({ success: false });
  });
});

describe("adaptive reads", () => {
  const adaptive = { experimentalAdaptiveReads: true, experimentalDeferredTools: true };
  it("matches the dispatch namespace to the advertised tools and preserves the host veto", async () => {
    const pinned = { ...tools[3]!, alwaysListed: true as const };
    const catalog = [...tools.slice(0, 3), pinned, tools[4]!];
    const route = toolRouter(catalog, adaptive);
    const dispatch = vi.fn(async () => reply([]));
    for (const { name } of catalog.slice(0, 4)) {
      await route({ tool: name }, dispatch);
      expect(dispatch).toHaveBeenLastCalledWith(name, {}, false);
      await expect(route({ tool: name, namespace: TOOL_NAMESPACE }, dispatch)).rejects.toThrow(/outside/);
    }
    expect(dispatch).toHaveBeenCalledTimes(4);
    await expect(route({ tool: "schedule_retry" }, dispatch)).rejects.toThrow(/outside/);
    dispatch.mockRejectedValueOnce(new Error("approval denied"));
    await expect(route({ tool: "schedule_retry", namespace: TOOL_NAMESPACE }, dispatch)).rejects.toThrow(/denied/);
    expect(dispatch).toHaveBeenCalledTimes(5);
    expect(dispatch).toHaveBeenLastCalledWith("schedule_retry", {}, false);
  });

  it("keeps simple reads cheap and provides the two-source snapshot for joins", async () => {
    const route = toolRouter(tools, adaptive);
    const dispatch = vi.fn(async (name: string) => reply(name === "schedule_list" ? list : page));
    await route({ tool: "schedule_list" }, dispatch);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith("schedule_list", {}, false);
    dispatch.mockClear();
    const answer = await route({ tool: "zana_execute", arguments: {
      source: "scheduler", code: "return schedules.filter(s=>runs.some(r=>s.id===r.scheduleId)).map(s=>s.name)",
    } }, dispatch);
    expect(answer).toEqual(reply(["Alpha"]));
    expect(dispatch.mock.calls.map(([name]) => name)).toEqual(["schedule_list", "schedule_runs"]);
  });

  it("does not add missing sources, shadow a registered runner, or defer pinned reads", async () => {
    const schedule = tools[1]!;
    expect(toCodexDynamicTools([schedule], adaptive)).toEqual([{ ...schedule, type: "function" }]);
    const catalog = [tools[0]!, { ...schedule, name: "zana_execute" }];
    const specs = toCodexDynamicTools(catalog, adaptive)!;
    expect(specs).toHaveLength(2);
    expect(specs[1]).toMatchObject({ type: "namespace", tools: [{ name: "zana_execute" }] });
    const dispatch = vi.fn(async () => reply([]));
    await expect(toolRouter(catalog, adaptive)({ tool: "zana_execute" }, dispatch)).rejects.toThrow(/outside/);
    await expect(toolRouter([schedule], adaptive)({ tool: "library_list" }, dispatch)).rejects.toThrow(/outside/);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("bounds the discovery hint and retains a Library-only snapshot with no Scheduler advice", () => {
    const extra = Array.from({ length: 20 }, (_, i) => ({ ...tools[3]!, name: "extra_read_" + i }));
    const specs = toCodexDynamicTools([tools[0]!, ...extra], adaptive)!;
    expect(specs[1]?.description).toContain("ALL_TOOLS");
    expect(specs[1]?.description.length).toBeLessThanOrEqual(250);
    expect(specs[1]).toMatchObject({ type: "namespace", tools: expect.arrayContaining([
      expect.objectContaining({ name: "extra_read_19" }),
    ]) });
    expect(specs[2]?.description).not.toContain("schedule_list");
    expect(specs[2]).toMatchObject({ inputSchema: { properties: { source: { enum: ["library"] } } } });
  });
});
