// Real Codex inference, synthetic Zana reads. No product server or real project data.
// Run with node --import tsx scripts/compare-codex-tools.mjs --live [repetitions]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { mergeHostSessionTooling } from "../apps/server/src/services/threads/host-session-tools.ts";
import { createCodexAppServerConnection } from "../plugins/provider-codex/src/bridge/app-server-connection.ts";
import { toolRouter } from "../plugins/provider-codex/src/code-mode.ts";
import { toCodexDynamicTools } from "../plugins/provider-codex/src/session-params.ts";

const repeats = Number(process.argv[3] ?? 1);
if (process.argv[2] !== "--live" || !Number.isInteger(repeats) || repeats < 1 || repeats > 5) {
  throw new Error(
    "Pass --live and optionally 1–5 repetitions. Uses your configured Codex model and quota.",
  );
}
const baseCatalog = mergeHostSessionTooling({}).dynamicTools;
const schedules = Array.from({ length: 20 }, (_, i) => ({
  id: String(i),
  name: "Job" + i,
  enabled: i % 2 === 0,
}));
const rows = Array.from({ length: 100 }, (_, i) => ({
  scheduleId: String(i < 68 ? i % 17 : i < 89 ? 3 : 6),
  runId: String(i),
  reason: "incomplete",
  outcome: "incomplete",
  open: true,
  message: "The job ended without a report at its deadline.",
}));
const fixtures = {
  schedule_list: { count: schedules.length, schedules },
  schedule_runs: { total: rows.length, truncated: false, rows },
  library_list: Array.from({ length: 80 }, (_, i) => ({
    title: "Research " + i,
    tags: [i === 39 ? "iris-q9" : "other"],
    relPath: "notes/item-" + i + ".md",
  })),
};
// A benchmark-only alternative. Give the two lists a compact projection at the source.
const compactCatalog = baseCatalog.map((tool) => {
  if (tool.name === "library_list")
    return {
      ...tool,
      description: tool.description + " Optionally filter by exact tag and return only matching paths.",
      inputSchema: { ...tool.inputSchema, properties: { tag: { type: "string" } } },
    };
  if (tool.name === "schedule_list")
    return {
      ...tool,
      description:
        tool.description + " Include open run counts per schedule with includeOpenCounts=true.",
      inputSchema: {
        ...tool.inputSchema,
        properties: { ...tool.inputSchema.properties, includeOpenCounts: { type: "boolean" } },
      },
    };
  return tool;
});
function fixtureRead(arm, name, args) {
  if (arm === "compact" && name === "library_list" && args.tag) {
    return fixtures.library_list.filter((doc) => doc.tags.includes(args.tag)).map((doc) => doc.relPath);
  }
  if (arm === "compact" && name === "schedule_list" && args.includeOpenCounts) {
    return {
      count: schedules.length,
      schedules: schedules.map((s) => ({
        ...s,
        openRuns: rows.filter((row) => row.scheduleId === s.id).length,
      })),
    };
  }
  return fixtures[name];
}
const tasks = {
  none: ["Reply only READY. No tools.", "READY"],
  simple: [
    "How many schedules are enabled in this Zana project? Use the scheduler data. Reply with the integer only.",
    "10",
  ],
  join: [
    "For this Zana project, which enabled schedule has the most unresolved runs? Count up to 100 open runs by schedule ID, excluding disabled schedules. Return only NAME=COUNT.",
    "Job6=15",
  ],
  library: [
    "Which Library document has the tag iris-q9? Use the Zana project Library. Reply only with its relative path.",
    "notes/item-39.md",
  ],
};
const programComparison = process.argv[4] === "programs";
const arms = programComparison
  ? {
      direct: {},
      compact: {},
      mixed: { experimentalToolPrograms: true },
      only: { experimentalToolPrograms: true, experimentalProgramsOnly: true },
    }
  : {
      direct: {},
      deferred: { experimentalDeferredTools: true },
      code: { experimentalCodeMode: true },
      both: { experimentalDeferredTools: true, experimentalCodeMode: true },
      compact: { experimentalDeferredTools: true },
    };

if (!programComparison && process.argv[4] && !Object.hasOwn(arms, process.argv[4]))
  throw new Error("Unknown benchmark arm");

async function trial(arm, task) {
  const cwd = mkdtempSync(join(tmpdir(), "zana-tool-bench-"));
  const options = arms[arm];
  const catalog = arm === "compact" ? compactCatalog : baseCatalog;
  const route = toolRouter(catalog, options);
  const dynamicTools = toCodexDynamicTools(catalog, options);
  const calls = [],
    reads = [];
  let usage,
    answer,
    status,
    timer,
    model,
    resultBytes = 0;
  const started = performance.now();
  const done = Promise.withResolvers();
  const connection = createCodexAppServerConnection({
    command: "codex",
    cwd,
    env: process.env,
    recordThreadId: null,
    args: [
      "app-server",
      "--stdio",
      "-c",
      "features.multi_agent=false",
      "-c",
      "features.shell_tool=false",
      "-c",
      "features.memories=false",
      "-c",
      'web_search="disabled"',
    ],
    onExit() {
      done.resolve();
    },
    onNotification(method, params) {
      if (method === "thread/tokenUsage/updated") usage = params.tokenUsage.total;
      if (method === "item/completed" && params.item.type === "agentMessage") answer = params.item.text;
      if (method === "turn/completed") {
        status = params.turn.status;
        done.resolve();
      }
    },
    onRequest(method, params, responder) {
      if (method !== "item/tool/call") return responder.error(-32601, "Unavailable");
      calls.push(params.tool);
      route(params, async (name, input) => {
        if (!Object.hasOwn(fixtures, name) || input?.allProjects) throw new Error("Unavailable");
        reads.push(name);
        if (arm === "compact" && name === "schedule_list" && input.includeOpenCounts)
          reads.push("schedule_runs");
        return {
          success: true,
          contentItems: [{ type: "inputText", text: JSON.stringify(fixtureRead(arm, name, input)) }],
        };
      })
        .then((result) => {
          resultBytes += Buffer.byteLength(result.contentItems[0].text);
          responder.result(result);
        })
        .catch(() => responder.error(-32602, "Unavailable"));
    },
  });
  const request = (method, params) =>
    connection.request({ method, params, resultSchema: z.unknown(), timeoutMs: 30000 });
  try {
    await request("initialize", {
      clientInfo: { name: "zana_tool_experiment", version: "1.0" },
      capabilities: { experimentalApi: true },
    });
    connection.notify("initialized", {});
    const thread = await request("thread/start", {
      cwd,
      dynamicTools,
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      developerInstructions: programComparison
        ? "Use only the provided Zana tools to read synthetic data. Never use external services, shell or change state."
        : "Use only the provided Zana tools to read synthetic data. Never use external services, shell or change state. Prefer zana_execute when available for filtering or joining large data.",
    });
    model = thread.model;
    timer = setTimeout(() => done.resolve(), 90000);
    await request("turn/start", {
      threadId: thread.thread.id,
      effort: "low",
      input: [{ type: "text", text: tasks[task][0], text_elements: [] }],
    });
    await done.promise;
    const correct =
      !!usage &&
      status === "completed" &&
      answer?.trim() === tasks[task][1] &&
      (task === "none"
        ? !calls.length
        : task === "join"
          ? ["schedule_list", "schedule_runs"].every((n) => reads.includes(n))
          : reads.includes(task === "library" ? "library_list" : "schedule_list"));
    return {
      arm,
      task,
      model,
      correct,
      status,
      calls,
      reads,
      resultBytes,
      ms: Math.round(performance.now() - started),
      usage,
    };
  } finally {
    clearTimeout(timer);
    await connection.kill();
    rmSync(cwd, { recursive: true, force: true });
  }
}
for (let iteration = 0; iteration < repeats; iteration++) {
  for (const task of Object.keys(tasks)) {
    const order =
      !programComparison && process.argv[4]
        ? Object.keys(arms).filter((key) => key === process.argv[4])
        : Object.keys(arms);
    for (let i = 0; i < order.length; i++) {
      const arm = order[(i + iteration + Object.keys(tasks).indexOf(task)) % order.length];
      try {
        console.log(JSON.stringify({ iteration, ...(await trial(arm, task)) }));
      } catch (error) {
        console.log(JSON.stringify({ iteration, arm, task, correct: false, error: error.name }));
      }
    }
  }
}
