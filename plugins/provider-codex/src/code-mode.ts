import type { CodeModeTool } from "@zana-ai/zcc-plugin-sdk/code-mode";
import { z } from "zod";
import type { DynamicToolSpec } from "./generated/codex-app-server/schema/v2/DynamicToolSpec.js";

export const TOOL_NAMESPACE = "zana_tools";
export const EXECUTE = "zana_execute";
type Source = "scheduler" | "library";
type Read = "schedule_list" | "schedule_runs" | "library_list";
type Reader = (name: Read, input: Record<string, unknown>) => Promise<unknown>;

export function codeSources(names: ReadonlySet<string>): Source[] {
  if (names.has(EXECUTE)) return []; // Respect a tool already registered under this name.
  const sources: Source[] = [];
  if (names.has("schedule_list") && names.has("schedule_runs")) sources.push("scheduler");
  if (names.has("library_list")) sources.push("library");
  return sources;
}

export function codeTool(sources: Source[], adaptive = false): DynamicToolSpec {
  return {
    type: "function",
    name: EXECUTE,
    description: [
      adaptive
        ? "Use direct list tools for simple reads. For large filters or joins, return a small result from a synchronous JavaScript body over a read-only snapshot. No I/O or tools."
        : "For filtering, counting or joining project data, run a synchronous JavaScript function body over a read-only snapshot. Return a small JSON value. No I/O or tools.",
      ...(adaptive && sources.includes("scheduler")
        ? ["The scheduler snapshot reads both sources. Use schedule_list alone for schedule counts and schedule_runs alone for run history."]
        : []),
      ...(sources.includes("scheduler")
        ? [
            "scheduler provides schedules [{id,name,enabled}] and open runs [{scheduleId,runId,reason?,outcome,at?}] from the last 7 days. Example: return schedules.filter(s => s.enabled).map(s => [s.name,runs.filter(r => r.scheduleId === s.id).length])",
          ]
        : []),
      ...(sources.includes("library")
        ? [
            "library provides docs [{relPath,title,tags,summary}]. Example: return docs.filter(d => d.tags.includes('idea')).map(d => d.relPath).slice(0,10)",
          ]
        : []),
    ].join(" "),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["source", "code"],
      properties: {
        source: { type: "string", enum: sources },
        code: { type: "string", maxLength: 4096 },
      },
    },
  };
}

const request = z.strictObject({
  source: z.enum(["scheduler", "library"]),
  code: z.string().min(1).max(4096),
});
const reply = z.object({
  success: z.literal(true),
  contentItems: z.tuple([z.object({ type: z.literal("inputText"), text: z.string() })]),
});
const schedules = z.object({
  count: z.number().int().nonnegative(),
  schedules: z.array(z.object({ id: z.string(), name: z.string(), enabled: z.boolean() })),
});
const runs = z.object({
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
  rows: z
    .array(
      z.object({
        scheduleId: z.string(),
        runId: z.string(),
        outcome: z.string(),
        reason: z.string().optional(),
        at: z.union([z.number(), z.string()]).optional(),
      }),
    )
    .max(100),
});
const docs = z.array(
  z.object({
    relPath: z.string(),
    title: z.string(),
    summary: z.string().optional().default(""),
    tags: z.array(z.string()).optional().default([]),
  }),
);

async function snapshot(source: Source, read: Reader) {
  let remaining = 1024 * 1024;
  const load = async (name: Read, args: Record<string, unknown>) => {
    const response = reply.safeParse(await read(name, args));
    if (!response.success) throw new Error("Read failed");
    const text = response.data.contentItems[0].text;
    remaining -= Buffer.byteLength(text);
    if (remaining < 0) throw new Error("Snapshot too large");
    return JSON.parse(text) as unknown;
  };
  if (source === "library") {
    return { docs: docs.parse(await load("library_list", {})) };
  }
  const list = schedules.parse(await load("schedule_list", {}));
  const page = runs.parse(await load("schedule_runs", { state: "open", limit: 100 }));
  if (page.truncated || page.total !== page.rows.length || list.count !== list.schedules.length) {
    throw new Error("Incomplete snapshot");
  }
  return { schedules: list.schedules, runs: page.rows };
}

// A fresh WASM runtime has no host callbacks, modules, file handles or network.
// Pass JSON as data. Serialize inside the interrupted VM, never inspect guest objects.
async function evaluate(code: string, data: Awaited<ReturnType<typeof snapshot>>) {
  const [{ newQuickJSWASMModuleFromVariant }, variant] = await Promise.all([
    import("quickjs-emscripten-core"),
    import("@jitl/quickjs-singlefile-cjs-release-sync"),
  ]);
  const module = await newQuickJSWASMModuleFromVariant(variant.default);
  const runtime = module.newRuntime();
  try {
    runtime.setMemoryLimit(16 * 1024 * 1024);
    runtime.setMaxStackSize(256 * 1024);
    const deadline = performance.now() + 150;
    runtime.setInterruptHandler(() => performance.now() > deadline);
    const vm = runtime.newContext();
    try {
      const input = vm.newString(JSON.stringify(data));
      vm.setProp(vm.global, "__snapshot", input);
      input.dispose();
      const result = vm.evalCode(`
        const {docs,schedules,runs} = JSON.parse(__snapshot);
        const output = (function() { "use strict";\n${code}\n})();
        if (typeof output?.then === "function") throw new Error("Asynchronous result");
        JSON.stringify(output)
      `);
      if (result.error) {
        result.error.dispose();
        throw new Error("Invalid code or execution limit exceeded");
      }
      try {
        if (vm.typeof(result.value) !== "string") throw new Error("Return a JSON value");
        const json = vm.getString(result.value);
        if (Buffer.byteLength(json) > 8192) throw new Error("Result exceeds 8 KiB");
        JSON.parse(json);
        return json;
      } finally {
        result.value.dispose();
      }
    } finally {
      vm.dispose();
    }
  } finally {
    runtime.dispose();
  }
}

export async function executeRead(input: unknown, sources: Source[], read: Reader) {
  const respond = (success: boolean, text: string) => ({
    success,
    contentItems: [{ type: "inputText", text }],
  });
  const parsed = request.safeParse(input);
  if (!parsed.success || !sources.includes(parsed.data.source))
    return respond(false, "Invalid source or code.");
  let data;
  try {
    data = await snapshot(parsed.data.source, read);
  } catch {
    return respond(
      false,
      "Unavailable, oversized or incomplete project data. Use the direct tools and check truncation.",
    );
  }
  try {
    return respond(true, await evaluate(parsed.data.code, data));
  } catch {
    return respond(
      false,
      "Use synchronous JavaScript and return at most 8 KiB of JSON within the execution limit.",
    );
  }
}

const PROGRAM = "zana_program";
interface Tool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  alwaysListed?: true;
  programNamespace?: string;
}
interface Options {
  experimentalAdaptiveReads?: boolean;
  experimentalCodeMode?: boolean;
  experimentalDeferredTools?: boolean;
  experimentalToolPrograms?: boolean;
  experimentalProgramsOnly?: boolean;
  allowRestoredNamespace?: boolean;
}

// The advertised catalog and dispatch must agree on the namespace. Pin only
// reads that the host actually supplied. No additional capabilities are granted.
const frequentReads: ReadonlySet<string> = new Set<Read>(["schedule_list", "schedule_runs", "library_list"]);

export function shouldDeferTool(tool: Tool, options: Options): boolean {
  return options.experimentalDeferredTools === true && !tool.alwaysListed &&
    !(options.experimentalAdaptiveReads && frequentReads.has(tool.name));
}

function snapshotSources(names: ReadonlySet<string>, options: Options) {
  return options.experimentalAdaptiveReads || options.experimentalCodeMode ? codeSources(names) : [];
}

const noArgs = z.strictObject({});
const inboxArgs = z.strictObject({
  query: z.string().max(256).optional(),
  before: z.string().min(1).max(256).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
const historyArgs = z.strictObject({
  scheduleIds: z.array(z.string().min(1).max(256)).min(1).max(50).optional(),
  reasonCodes: z.array(z.string().min(1).max(80)).min(1).max(32).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
const inbox = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      ts: z.number(),
      subject: z.string().optional(),
      intent: z.string().optional(),
      report: z.boolean().optional(),
    }),
  ),
  hasMore: z.boolean(),
});
const coreReads = {
  library_list: {
    namespace: "library",
    args: noArgs,
    output: docs,
    description: "List this project's document metadata as an array. No document bodies.",
  },
  schedule_list: {
    namespace: "scheduler",
    args: noArgs,
    output: schedules,
    description: "List this project's schedules with names and enabled status.",
  },
  schedule_runs: {
    namespace: "scheduler",
    args: historyArgs,
    output: runs,
    description:
      "Read open runs in this project from the last seven days. Check truncated before counting.",
  },
  inbox_search: {
    namespace: "inbox",
    args: inboxArgs,
    output: inbox,
    description: "Find project Inbox headers. Check hasMore and page with before.",
  },
};
type CoreRead = keyof typeof coreReads;
const isCoreRead = (name: string): name is CoreRead => Object.hasOwn(coreReads, name);

function programCatalog(tools: readonly Tool[], options: Options): CodeModeTool[] {
  if (!options.experimentalToolPrograms || tools.some((t) => t.name === PROGRAM)) return [];
  const catalog: CodeModeTool[] = [];
  for (const tool of tools) {
    if (isCoreRead(tool.name)) {
      const { namespace, args, description, output } = coreReads[tool.name];
      catalog.push({
        name: tool.name,
        namespace,
        description,
        inputSchema: z.toJSONSchema(args),
        outputSchema: z.toJSONSchema(output, { io: "output" }),
      });
    } else if (tool.programNamespace && /^[a-z][a-z0-9_-]{0,47}$/.test(tool.programNamespace)) {
      catalog.push({
        name: tool.name,
        namespace: tool.programNamespace,
        description: tool.description,
        inputSchema: tool.inputSchema,
      });
    }
  }
  return catalog.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function programOnlyNames(tools: readonly Tool[], options: Options) {
  const eligible = new Set<string>();
  if (!options.experimentalProgramsOnly) return eligible;
  const pinned = new Set(tools.filter((tool) => tool.alwaysListed).map((tool) => tool.name));
  for (const tool of programCatalog(tools, options)) if (!pinned.has(tool.name)) eligible.add(tool.name);
  return eligible;
}

export function codeModeTools(tools: readonly Tool[], options: Options): DynamicToolSpec[] {
  const extra: DynamicToolSpec[] = [];
  const sources = snapshotSources(new Set(tools.map((t) => t.name)), options);
  if (sources.length) extra.push(codeTool(sources, options.experimentalAdaptiveReads));
  const catalog = programCatalog(tools, options);
  if (catalog.length) {
    const namespaces = [...new Set(catalog.map((t) => t.namespace))].sort().join(", ");
    const hints = catalog.flatMap(({ name }) => {
      switch (name) {
        case "library_list":
          return ["library_list() → [{title,relPath,tags,summary}]"];
        case "schedule_list":
          return ["schedule_list() → {schedules:[{id,name,enabled}]}"];
        case "schedule_runs":
          return [
            "schedule_runs({limit:100}) → {rows:[{scheduleId,runId,outcome,reason}],truncated} (open only)",
          ];
        case "inbox_search":
          return ["inbox_search({query,limit}) → {entries:[{id,ts,subject}],hasMore}"];
        default:
          return [];
      }
    });
    extra.push({
      type: "function",
      name: PROGRAM,
      description:
        "Run an async JavaScript body to combine authorized reads. Return small JSON. " +
        "Use return api() to list groups, return api('group') to see input and output schemas. " +
        "Await tools.exact_name({}) or Promise.all. No files, network or writes. " +
        "Keep small JSON values with store(key, value) and load(key) during this active session. " +
        "Only use successful results. Never treat errors or partial pages as zero. " +
        "Groups: " +
        (namespaces.length <= 320 ? namespaces : "return api()") +
        ". " +
        hints.join(". "),
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["code"],
        properties: { code: { type: "string", minLength: 1, maxLength: 16384 } },
      },
    });
  }
  return extra;
}

type Dispatch = (
  name: string,
  input: unknown,
  nested: boolean,
  signal?: AbortSignal,
) => Promise<unknown>;
const programArgs = z.strictObject({ code: z.string().trim().min(1).max(16384) });
const response = (success: boolean, text: string) => ({
  success,
  contentItems: [{ type: "inputText", text }],
});
async function executeProgram(
  input: unknown,
  catalog: CodeModeTool[],
  dispatch: Dispatch,
  state: { store: Record<string, unknown> },
  signal?: AbortSignal,
) {
  const request = programArgs.safeParse(input);
  if (!request.success)
    return response(false, "Expected one JavaScript body in code (up to 16384 characters).");
  const allowed = new Map(catalog.map((tool) => [tool.name, tool]));
  const partial = new Set<string>();
  let failure: string | undefined;
  let bytes = 0;
  try {
    const { runProgram } = await import("@zana-ai/zcc-plugin-sdk/code-mode");
    const result = await runProgram({
      code: request.data.code,
      tools: catalog,
      store: state.store,
      signal,
      limits: { maxOutputBytes: 8192, maxCalls: 12, maxConcurrent: 4 },
      async call(name, args, nestedSignal) {
        try {
          const tool = allowed.get(name);
          if (!tool || ["allProjects", "projectId", "threadId"].some((k) => Object.hasOwn(args, k)))
            throw new Error();
          const parsed = isCoreRead(name) ? coreReads[name].args.parse(args) : args;
          const scoped = name === "schedule_runs" ? { state: "open", limit: 100, ...parsed } : parsed;
          // A dotted envelope cannot collide with a registered tool. Older servers reject it.
          const route = isCoreRead(name) ? name : `program.${tool.namespace}.${name}`;
          const raw = reply.parse(await dispatch(route, scoped, true, nestedSignal)).contentItems[0]
            .text;
          bytes += Buffer.byteLength(raw);
          if (bytes > 2 * 1024 * 1024) throw new Error();
          const value: unknown = JSON.parse(raw);
          const data = isCoreRead(name) ? coreReads[name].output.parse(value) : value;
          if (data && typeof data === "object" && !Array.isArray(data)) {
            const record = data as Record<string, unknown>;
            if (
              record.truncated === true ||
              record.hasMore === true ||
              (Array.isArray(record.rows) && record.total !== record.rows.length) ||
              (Array.isArray(record.schedules) && record.count !== record.schedules.length)
            )
              partial.add(name);
          }
          return data;
        } catch {
          failure = `Read failed for ${name}. Check api('${allowed.get(name)?.namespace}') and the project scope. No result was computed.`;
          throw new Error(failure);
        }
      },
    });
    if (failure) return response(false, failure);
    if (!partial.size) state.store = result.store;
    return response(
      true,
      JSON.stringify(
        partial.size
          ? { partial: true, sources: [...partial].sort(), value: result.value }
          : result.value,
      ),
    );
  } catch (error) {
    const issue = error instanceof Error ? error.message.slice(0, 320) : "Program failed";
    return response(
      false,
      failure ?? `${issue}. Use return api() for groups and await tools.<name>({}) for data.`,
    );
  }
}

/** Bind the injected names at construction. A namespace is never a routing prefix. */
export function toolRouter(tools: readonly Tool[] | undefined, options: Options) {
  const entries = tools ?? [];
  const names = new Map(entries.map((tool) => [tool.name, tool]));
  const sources = snapshotSources(new Set(names.keys()), options);
  const catalog = programCatalog(entries, options);
  const hidden = programOnlyNames(entries, options);
  const state = { store: {} };
  let busy = false;
  return async (
    call: { tool: string; namespace?: string | null; arguments?: unknown },
    dispatch: Dispatch,
    signal?: AbortSignal,
  ) => {
    const program = catalog.length > 0 && call.tool === PROGRAM;
    if ((program || (sources.length && call.tool === EXECUTE)) && call.namespace == null) {
      if (busy) throw new Error("A Code Mode read is already running");
      busy = true;
      try {
        return program
          ? await executeProgram(call.arguments, catalog, dispatch, state, signal)
          : await executeRead(call.arguments, sources, (name, args) => dispatch(name, args, true));
      } finally {
        busy = false;
      }
    }
    const tool = names.get(call.tool);
    const namespace = call.namespace ?? null;
    const expected = tool && shouldDeferTool(tool, options) ? TOOL_NAMESPACE : null;
    const restored =
      options.allowRestoredNamespace && (namespace === TOOL_NAMESPACE || namespace === null);
    if (!tool || hidden.has(call.tool) || (!restored && namespace !== expected)) {
      throw new Error("Tool is outside this Codex session catalog");
    }
    return dispatch(call.tool, call.arguments ?? {}, false);
  };
}
