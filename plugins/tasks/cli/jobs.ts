import { z } from "zod";
import type { BbPluginApi, PluginCliContext, PluginCliResult } from "../compat/server";
import type { TasksApiStore } from "../api";
import type { Task } from "../shared/contract";
import type { Workers } from "../workers";
import { assertAllowed, CliError, option, options, parseArgs, requireOption, requirePositionals } from "./args";
import { table } from "./format";

export const JOBS_HELP = `zcc jobs workers [--task KEY] [--json]
zcc jobs submit --task KEY [--task KEY ...] --worker PLUGIN/WORKER [--worker-version VERSION] [--retry] [--json]
zcc jobs list [--active] [--limit 1-100] [--json]
zcc jobs status|results|cancel|resume RUN_ID [--json]
Also available as zcc tasks jobs. Only result-only background workers qualify.
Submit up to 10 independent tasks from one Project in order. A short worker ID must be unique.
Check confirmed and destination before disconnecting. An uncertain submission must not be replayed.
List and lookup use the latest run per task. Resume releases pending work on the machine.`;

type Job = NonNullable<ReturnType<Workers["result"]>>;
function summary(key: string, job: Job) {
  const { result, ...status } = job;
  return { key, ...status, ...(result && { summary: result.summary, kind: result.kind, verified: result.verified }) };
}

function printJobs(rows: ReturnType<typeof summary>[]) {
  return table(["Task", "Run ID", "Worker", "Machine", "State", "Position", "Receipt"], rows.map(row => [
    row.key, row.runId, row.executor, row.destination,
    [row.state, row.paused && "paused", row.offline && "offline", row.stale && "stale", row.cancelRequested && "cancel requested"].filter(Boolean).join(", "),
    row.position ?? "-", row.confirmed ? "saved" : "unconfirmed",
  ]), "No matching background jobs.");
}

// Resolve receipts through the current tracker binding. Neither a guessed
// run ID nor a relinked Project can grant access to a different Project.
const boundJobs = `FROM task_worker_runs w
  JOIN tasks t ON t.id = w.task_id
  JOIN projects p ON p.id = t.project_id AND p.linked_bb_project_id = w.worker_project
  WHERE json_extract(w.data, '$.destination') IS NOT NULL`;

export async function runJobs(
  bb: BbPluginApi, store: TasksApiStore, workers: Workers | undefined, ctx: PluginCliContext,
  argv: string[], resolve: (address: string) => Promise<Task>,
): Promise<PluginCliResult> {
  const [command, ...rest] = argv;
  if (!command || command === "help" || argv.includes("--help") || argv.includes("-h"))
    return { exitCode: 0, stdout: JOBS_HELP };
  if (!workers) throw new CliError("Workers unavailable.");
  if (ctx.threadId && !ctx.projectId) throw new CliError("Use a thread in the linked Project.");
  const args = parseArgs(rest);
  const json = args.flags.has("json");
  const output = (value: unknown, text?: string) => ({
    exitCode: 0, stdout: !json && text !== undefined ? text : JSON.stringify(value, null, json ? 0 : 2),
  });
  const db = bb.storage.database();
  const scoped = ctx.projectId ? " AND w.worker_project = ?" : "";
  const scope = ctx.projectId ? [ctx.projectId] : [];

  if (command === "list") {
    assertAllowed(args, ["limit"], ["active"]);
    requirePositionals(args, 0, JOBS_HELP);
    const limit = Number(option(args, "limit") ?? 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new CliError("Limit must be 1-100.");
    const active = args.flags.has("active") ? " AND w.phase IN ('queued','running')" : "";
    const tasks = db.prepare<(string | number)[], { taskId: string; key: string }>(
      `SELECT t.id AS taskId, p.prefix || '-' || t.number AS key ${boundJobs}${scoped}${active}
       ORDER BY json_extract(w.data, '$.started') DESC, w.rowid DESC LIMIT ?`,
    ).all(...scope, limit);
    const jobs = tasks.flatMap(({ taskId, key }) => {
      const run = workers.result(taskId, ctx);
      return run?.destination ? [summary(key, run)] : [];
    });
    return output(jobs, printJobs(jobs));
  }

  if (command === "submit" || command === "workers") {
    const submit = command === "submit";
    assertAllowed(args, submit ? ["task", "worker", "worker-version"] : ["task"], submit ? ["retry"] : []);
    requirePositionals(args, 0, JOBS_HELP);
    const keys = options(args, "task");
    if (submit ? !keys.length || keys.length > 10 : keys.length > 1)
      throw new CliError(submit ? "Provide 1-10 --task values." : "Provide at most one --task.");
    let project = ctx.projectId;
    const tasks: Task[] = [];
    for (const key of keys) {
      const task = await resolve(key);
      const linked = store.tasks.getProject(task.projectId)?.linkedBbProjectId;
      if (!linked || (project && linked !== project)) throw new CliError("Use tasks linked to the same Zana Project as the caller.");
      if (tasks.some(t => t.id === task.id)) throw new CliError("Duplicate task.");
      if (submit && (!task.description.trim() || ["done", "canceled"].includes(task.status)))
        throw new CliError("Provide open tasks with descriptions and acceptance checks.");
      project = linked;
      tasks.push(task);
    }
    if (!project) throw new CliError("Use --task KEY to identify a linked Project.");
    const catalog = (await workers.catalogForProject(project)).filter(w => w.background && w.github === "none");
    if (!submit) {
      return output(catalog, table(["Worker", "Machine", "Enabled", "Version", "Scope"],
        catalog.map(w => [w.executor, w.background!.destination, w.enabled, w.version, w.scope]),
        "No background workers. Check the remote Project, machine connection, worker plugin and daemon version."));
    }
    const name = requireOption(args, "worker");
    const matches = catalog.filter(w => w.executor === name || w.id === name);
    if (matches.length > 1) throw new CliError("Ambiguous worker. Use PLUGIN/WORKER.");
    const worker = matches[0];
    if (!worker?.enabled) throw new CliError("No enabled result-only background worker matched. Run zcc jobs workers --task KEY.");
    const version = option(args, "worker-version") ?? worker.version;
    if (version !== worker.version) throw new CliError("Worker changed. Refresh worker discovery.");
    const jobs: ReturnType<typeof summary>[] = [];
    for (const task of tasks) {
      try {
        const run = await workers.dispatch(task.id, worker.executor, args.flags.has("retry"), { ...ctx, projectId: project },
          { version, updatedAt: task.updatedAt, backgroundOnly: true, destination: worker.background!.destination });
        if (!run || !run.destination) throw new CliError("Check the original submission in Tasks.");
        jobs.push(summary(task.key, run));
        if (!run.confirmed || run.state === "blocked" || run.state === "cancelled") {
          return { ...output(tasks.length === 1 ? jobs[0] : jobs, printJobs(jobs)), exitCode: 1,
            stderr: `Stopped at ${task.key}. Check the saved run before retrying.` };
        }
      } catch (error) {
        if (!jobs.length) throw error;
        return { ...output(jobs, printJobs(jobs)), exitCode: 1,
          stderr: `Stopped at ${task.key}. Check its status before retrying. No later tasks were submitted.` };
      }
    }
    return output(tasks.length === 1 ? jobs[0] : jobs, printJobs(jobs));
  }

  if (!["status", "results", "cancel", "resume"].includes(command)) throw new CliError(JOBS_HELP);
  assertAllowed(args, []);
  const [id] = requirePositionals(args, 1, JOBS_HELP);
  if (!z.string().uuid().safeParse(id).success) throw new CliError("Use the run ID returned by submit.");
  const task = db.prepare<string[], { taskId: string; key: string }>(
    `SELECT t.id AS taskId, p.prefix || '-' || t.number AS key ${boundJobs}${scoped}
      AND json_extract(w.data, '$.runId') = ? LIMIT 1`,
  ).get(...scope, id!);
  if (!task) throw new CliError("No current background job with that run ID in this Project.");
  const run = workers.result(task.taskId, ctx);
  if (!run?.destination || run.runId !== id) throw new CliError("Run changed. Refresh the job list.");
  if (command === "status") return output(summary(task.key, run), printJobs([summary(task.key, run)]));
  if (command === "results") return output({ key: task.key, ...run });
  const receipt = command === "cancel"
    ? await workers.cancel(task.taskId, id, ctx)
    : await workers.resume(task.taskId, id, ctx);
  return output({ ...receipt, runId: id, key: task.key, destination: run.destination });
}
