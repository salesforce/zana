import { expect, it, vi, afterEach } from "vitest";
import { createFakePluginHost } from "../compat/testing";
import { createStore, registerTasksApi } from "../api";
import { registerWorkers } from "./index";
import { registerTasksCli } from "../cli";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});
async function fixture() {
  const { bb, harness } = createFakePluginHost();
  cleanup.push(() => harness.dispose());
  harness.sdk.stub("threads.queueWorkerResult", async () => ({ id: "origin" }));
  const store = createStore(bb);
  const project = store.tasks.createProject({
    name: "Utilities",
    prefix: "UT",
    color: "blue",
    linkedBbProjectId: "proj_test",
  });
  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Round durations",
    description: "Test 30 seconds",
  });
  const runner = registerWorkers(bb, store);
  registerTasksCli(bb, store, { name: "Tasks", version: "1" }, runner);
  const worker = {
    taskExecutors: vi.fn(async () =>
      ["none", "host", "worker"].map((github) => ({
        name: github,
        id: github,
        github,
        scope: "Utility",
        version: "1",
        enabled: true,
        paths: ["duration.js"],
      })),
    ),
    startTask: vi.fn(async (_input: unknown) => ({ accepted: true })),
    taskResult: vi.fn(
      async (_project: string, runId: string): Promise<unknown> => ({
        jobId: "one",
        state: "running",
        runId,
      }),
    ),
    cancelTask: vi.fn(async () => {}),
  };
  await bb.services.use<any>("tasks").registerTaskWorker("example");
  const use = bb.services.use.bind(bb.services);
  bb.services.use = ((name: string) =>
    name === "example" ? worker : use(name)) as typeof bb.services.use;
  const cli = async (command: string, ...args: string[]) => {
    const res = await harness.runCli([command, task.key, ...args, "--json"], {
      threadId: "origin",
      projectId: "proj_test",
    });
    expect(res.exitCode, res.stderr).toBe(0);
    return JSON.parse(res.stdout);
  };
  return { bb, runner, task, cli, worker, harness, store };
}
it("deduplicates dispatch, stores a verified patch and returns once to the exact origin", async () => {
  const { runner, cli, worker, harness, task, store } = await fixture();
  expect(await cli("workers")).toHaveLength(3);
  const [a, b] = await Promise.all([
    cli("dispatch", "--executor", "example/none", "--worker-version", "1"),
    cli("dispatch", "--executor", "example/none", "--worker-version", "1"),
  ]);
  expect(a.runId).toBe(b.runId);
  expect(a).not.toHaveProperty("origin");
  expect(worker.startTask.mock.calls).toEqual([
    [
      {
        runId: a.runId,
        taskKey: "UT-1",
        projectId: "proj_test",
        title: task.title,
        description: task.description,
        worker: "none",
        version: "1",
      },
    ],
  ]);
  await runner.tick();
  expect(await cli("result")).toMatchObject({ state: "running" });
  worker.taskResult.mockResolvedValue({
    runId: a.runId,
    jobId: "one",
    state: "succeeded",
    kind: "patch",
    verified: true,
    base: "a".repeat(40),
    diff: "a patch",
  });
  await runner.tick();
  await runner.tick();
  await runner.tick();
  expect(await cli("result")).toMatchObject({
    state: "succeeded",
    delivery: "sent",
    result: { diff: "a patch" },
  });
  expect(store.tasks.getTask(task.id)?.status).toBe("in_review");
  expect(harness.sdk.callsTo("threads.queueWorkerResult")).toEqual([
    ["origin", expect.stringContaining("zcc tasks result UT-1")],
  ]);
  await cli("dispatch", "--executor", "example/none", "--worker-version", "1");
  expect(worker.startTask).toHaveBeenCalledTimes(1);
  expect(
    (await cli("dispatch", "--executor", "example/none", "--worker-version", "1", "--retry")).runId,
  ).not.toBe(a.runId);
});
it.each(["none", "worker", "host"])(
  "validates PR capability %s",
  async (github) => {
    const { runner, task, worker, store, harness } = await fixture();
    const { runId } = (await harness.callRpc("runWorker", {
      taskId: task.id,
      executor: "example/" + github,
      retry: false,
      updatedAt: task.updatedAt,
      version: "1",
    })) as any;
    worker.taskResult.mockResolvedValue({
      runId,
      jobId: "a",
      state: "succeeded",
      kind: "pr",
      url: "https://github.com/demo/util/pull/10",
      verified: true,
    });
    await runner.tick();
    expect(runner.result(task.id)?.state).toBe(
      github === "none" ? "blocked" : "succeeded",
    );
    expect(store.tasks.getTask(task.id)?.status).toBe(
      github === "none" ? "todo" : "in_review",
    );
    expect(harness.sdk.callsTo("threads.queueWorkerResult")).toHaveLength(0);
  },
);
it("protects newer edits, supports cancellation and refuses cross-project dispatch", async () => {
  const { runner, worker, store, task, harness, cli } = await fixture();
  await expect(
    runner.dispatch(task.id, "example/none", false, {
      threadId: "other",
      projectId: "other",
    } as any),
  ).rejects.toThrow(/linked/);
  const { runId } = await cli("dispatch", "--executor", "example/none", "--worker-version", "1");
  await harness.callRpc("cancelWorker", { taskId: task.id, runId });
  expect(worker.cancelTask).toHaveBeenCalledWith("proj_test", runId);
  store.tasks.updateTask(task.id, {
    title: "New instructions",
    status: "done",
  });
  worker.taskResult.mockResolvedValue({
    runId,
    state: "cancelled",
    jobId: "one",
  });
  await runner.tick();
  await runner.tick();
  expect(
    await harness.callRpc("workerPanel", { taskId: task.id }),
  ).toMatchObject({ run: { state: "cancelled", stale: true } });
  expect(store.tasks.getTask(task.id)?.status).toBe("done");
  expect(harness.sdk.callsTo("threads.queueWorkerResult")).toHaveLength(0);
});
it("reconciles a lost acknowledgement, keeps results on callback failure and never repeats execution", async () => {
  const { runner, worker, harness, cli } = await fixture();
  worker.startTask.mockRejectedValueOnce(new Error("lost"));
  const { runId } = await cli("dispatch", "--executor", "example/none", "--worker-version", "1");
  worker.taskResult.mockResolvedValueOnce(null).mockResolvedValue({
    runId,
    jobId: "one",
    state: "succeeded",
    kind: "report",
    summary: "No change",
  });
  harness.sdk.stub("threads.queueWorkerResult", async () => {
    throw Error("lost");
  });
  for (let n = 0; n < 5; n++) await runner.tick();
  expect(await cli("result")).toMatchObject({
    delivery: "unconfirmed",
    result: { summary: "No change" },
  });
  expect(worker.startTask).toHaveBeenCalledTimes(1);
  expect(harness.sdk.callsTo("threads.queueWorkerResult")).toHaveLength(1);
});
it("checks authorization and task readiness before submitting", async () => {
  const { runner, worker, store, task } = await fixture();
  await expect(
    runner.dispatch(task.id, "example/none", false, undefined, {
      version: "old",
      updatedAt: task.updatedAt,
    }),
  ).rejects.toThrow(/Refresh/);
  await expect(runner.dispatch(task.id, "unknown")).rejects.toThrow(
    /unavailable/,
  );
  worker.startTask.mockResolvedValueOnce({ accepted: false });
  expect(await runner.dispatch(task.id, "example/none")).toMatchObject({
    state: "blocked",
  });
  store.tasks.updateTask(task.id, { description: "" });
  await expect(runner.dispatch(task.id, "example/none")).rejects.toThrow(
    /acceptance/,
  );
});

it("filters before pagination, counts across pages and keeps patches private", async () => {
  const { task, worker, runner, store, cli } = await fixture();
  const db = store.tasks;
  const other = db.createTask({
    projectId: task.projectId,
    title: "Plain task",
  });
  const options = { workerFilter: {}, limit: 1 };
  const page = db.listTasksPage(options);
  expect(page.workerCounts).toEqual([]);
  const { runId } = await cli("dispatch", "--executor", "example/none", "--worker-version", "1");
  expect(store.sidebarSummary()[0]?.activeAgentCount).toBe(1);
  const queued = db.listTasksPage({ activeOnly: true, workerFilter: {} });
  expect(queued.tasks.map((t) => t.id)).toEqual([task.id]);
  expect(queued.tasks[0]?.worker).toMatchObject({
    state: "queued",
    stale: false,
  });
  expect(queued.workerCounts).toEqual([
    {
      executor: "example/none",
      active: 1,
      results: 0,
      blocked: 0,
      cancelled: 0,
    },
  ]);
  const first = db.listTasksPage(options);
  expect(first.nextCursor).toBeTruthy();
  expect(
    db.listTasksPage({ ...options, cursor: first.nextCursor! }).workerCounts,
  ).toBeUndefined();
  expect(() =>
    db.listTasksPage({
      workerFilter: { group: "blocked" },
      cursor: first.nextCursor!,
    }),
  ).toThrow(/filters/);
  await runner.tick();
  expect(() =>
    db.listTasksPage({ ...options, cursor: first.nextCursor! }),
  ).toThrow(/stale|changed/);
  const active = db.listTasksPage({
    workerFilter: { group: "active", executor: "example/none" },
  });
  expect(active.tasks[0]?.worker?.state).toBe("running");
  expect(
    db.listTasksPage({ workerFilter: { executor: "example/host" } }).tasks,
  ).toEqual([]);
  expect(
    db.listTasksPage({ search: other.title, workerFilter: {} }).workerCounts,
  ).toEqual([]);
  worker.taskResult.mockResolvedValue({
    runId,
    jobId: "one",
    state: "succeeded",
    kind: "patch",
    base: "a".repeat(40),
    verified: true,
    diff: "never on board",
  });
  await runner.tick();
  expect(db.listTasksPage({ activeOnly: true }).tasks).toEqual([]);
  expect(store.sidebarSummary()[0]?.activeAgentCount).toBe(0);
  const results = db.listTasksPage({ workerFilter: { group: "results" } });
  expect(results.tasks.map((t) => t.id)).toEqual([task.id]);
  expect(results.tasks[0]?.worker).toEqual({
    state: "succeeded",
    executor: "example/none",
    kind: "patch",
    stale: false,
  });
  expect(JSON.stringify(results)).not.toContain("never on board");
  db.updateTask(task.id, { title: "Updated" });
  expect(
    db.listTasksPage({ workerFilter: { group: "results" } }).tasks[0]?.worker
      ?.stale,
  ).toBe(true);
  db.updateProject(task.projectId, { linkedBbProjectId: "proj_new" });
  expect(db.listTasksPage({ workerFilter: {} }).workerCounts).toEqual([]);
  expect(
    db.listTasksPage({ workerFilter: { group: "results" } }).tasks,
  ).toEqual([]);
});

it("exposes filtered counts via RPC and cancels the selected run via CLI", async () => {
  const { task, cli, harness, worker, store, bb } = await fixture();
  registerTasksApi(bb, store);
  const { projectId } = task;
  store.tasks.createTask({ projectId, title: "Manual task" });
  const help = await harness.runCli(["cancel-run", "--help"]);
  expect(help.stdout).toContain("cancel-run <key>");
  expect(worker.cancelTask).not.toHaveBeenCalled();
  const { runId } = await cli("dispatch", "--executor", "example/none", "--worker-version", "1");
  const filtered = await harness.callRpc("listTasks", {
    projectId,
    workerFilter: { group: "active" },
  });
  expect(filtered).toMatchObject({
    tasks: [{ id: task.id }],
    workerCounts: [{ executor: "example/none", active: 1 }],
  });
  expect(await cli("cancel-run", "--run-id", runId)).toEqual({ requested: true });
  expect(worker.cancelTask).toHaveBeenCalledExactlyOnceWith("proj_test", runId);
});

it("rejects missing or stale worker versions and never cancels a replacement run", async () => {
  const { harness, cli, worker, task, runner } = await fixture();
  for (const args of [[], ["--worker-version", "old"]]) {
    const rejected = await harness.runCli(["dispatch", task.key, "--executor", "example/none", ...args]);
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr).toMatch(/worker-version|Refresh/);
  }
  expect(worker.startTask).not.toHaveBeenCalled();
  const first = await cli("dispatch", "--executor", "example/none", "--worker-version", "1");
  worker.taskResult.mockResolvedValueOnce({ jobId: "one", state: "cancelled", runId: first.runId });
  await runner.tick();
  const next = await cli("dispatch", "--executor", "example/none", "--worker-version", "1", "--retry");
  expect(next.runId).not.toEqual(first.runId);
  await expect(harness.callRpc("cancelWorker", { taskId: task.id, runId: first.runId })).rejects.toThrow(/Run changed/);
  for (const args of [[], ["--run-id", first.runId]]) {
    const rejected = await harness.runCli(["cancel-run", task.key, ...args]);
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr).toMatch(/run-id|Run changed/);
  }
  expect(worker.cancelTask).not.toHaveBeenCalled();
});

it("keeps saved background runs active offline and reconciles the same ID after a day", async () => {
  const { runner, worker, task, store, harness } = await fixture();
  const descriptor = (await worker.taskExecutors())[0]!;
  worker.taskExecutors.mockResolvedValue([Object.assign(descriptor, { background: { destination: "Machine B" } })]);
  const args = { taskId: task.id, executor: "example/none", updatedAt: task.updatedAt, retry: false, version: "1", backgroundOnly: true };
  const run = await harness.callRpc("runWorker", args) as any;
  expect(run).toMatchObject({ confirmed: true, destination: "Machine B" });
  const clock = vi.spyOn(Date, "now").mockReturnValue(run.started + 90000000);
  try {
    worker.taskResult.mockRejectedValueOnce(new Error("offline"));
    await runner.tick();
    expect(runner.result(task.id)).toMatchObject({ offline: true, confirmed: true });
    worker.taskResult.mockResolvedValueOnce({ jobId: "1", runId: run.runId, state: "queued", position: 2 });
    await runner.tick();
    expect(runner.result(task.id)).toMatchObject({ offline: false, position: 2, state: "queued" });
    await runner.cancel(task.id, run.runId);
    expect(runner.result(task.id)?.cancelRequested).toBe(true);
    worker.taskResult.mockResolvedValueOnce({ jobId: "1", runId: run.runId, state: "cancelled" });
    await runner.tick();
    expect(store.tasks.getTask(task.id)?.status).toBe("todo");
    expect(worker.startTask).toHaveBeenCalledTimes(1);
  } finally { clock.mockRestore(); }
});

it("refuses a foreground fallback and recovers a lost background receipt without resubmission", async () => {
  const { runner, worker, task, harness } = await fixture();
  const args = { taskId: task.id, executor: "example/none", updatedAt: task.updatedAt, retry: false, version: "1", backgroundOnly: true };
  await expect(harness.callRpc("runWorker", args)).rejects.toThrow(/background worker/);
  worker.taskExecutors.mockResolvedValue([Object.assign((await worker.taskExecutors())[0]!, { background: { destination: "remote" } })]);
  worker.startTask.mockRejectedValueOnce(new Error("lost"));
  expect(await harness.callRpc("runWorker", args)).toMatchObject({ confirmed: false });
  await runner.tick();
  expect(runner.result(task.id)).toMatchObject({ state: "running", confirmed: true });
  expect(worker.startTask).toHaveBeenCalledTimes(1);
});

it("only resumes the matching paused run and does not resume a revised task", async () => {
  const { runner, worker, task, store, harness } = await fixture();
  const resumeTask = vi.fn(async () => {});
  Object.assign(worker, { resumeTask });
  worker.taskExecutors.mockResolvedValue([Object.assign((await worker.taskExecutors())[0]!, { background: { destination: "Machine" } })]);
  const run = (await runner.dispatch(task.id, "example/none"))!;
  const args = { taskId: task.id, runId: run.runId };
  await expect(harness.callRpc("resumeWorker", args)).rejects.toThrow(/paused task/);
  worker.taskResult.mockResolvedValue({ jobId: "1", runId: run.runId, state: "queued", paused: true });
  await runner.tick();
  await harness.callRpc("resumeWorker", args);
  expect(resumeTask).toHaveBeenCalledWith(run.projectId, run.runId);
  store.tasks.updateTask(task.id, { title: "Changed" });
  await expect(harness.callRpc("resumeWorker", args)).rejects.toThrow(/paused task/);
  expect(resumeTask).toHaveBeenCalledTimes(1);
});
