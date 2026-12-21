import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore, registerTasksApi } from "../api";
import { createFakePluginHost, makeThreadResponse } from "../compat/testing";
import { idSchema, tasksRpcContract } from "../shared/contract";
import { taskDraftRpcContract, type TaskDraft } from "./contract";
import { registerWorkers } from "../workers";
import { registerTaskDrafts } from "./server";

const scope = { projectId: "proj_test", threadId: "thr_source" };
const otherScope = { projectId: "proj_other", threadId: "thr_other" };
const payload = { title: "Review onboarding", description: "Check the welcome copy", priority: "high" } as const;

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(dispose => dispose()));
});

function setup() {
  const { bb, zcc, harness } = createFakePluginHost({
    sdk: {
      projects: { list: async () => [
        { id: scope.projectId, name: "Current" },
        { id: otherScope.projectId, name: "Other" },
      ] },
      threads: { get: async ({ threadId }) => {
        const projectId = threadId === otherScope.threadId ? otherScope.projectId : scope.projectId;
        return makeThreadResponse({ id: threadId, projectId });
      } },
    },
  });
  cleanup.push(() => harness.dispose());
  const database = bb.storage.database();
  const store = createStore(bb);
  registerTasksApi(bb, store);
  const workers = registerWorkers(bb, store);
  const reload = () => {
    const fresh = createFakePluginHost();
    cleanup.push(() => fresh.harness.dispose());
    // Keep the same database and SDK while rebuilding every registered draft handler.
    registerTaskDrafts(fresh.zcc, { ...bb, rpc: fresh.bb.rpc }, createStore(bb), workers);
    return fresh.harness;
  };
  registerTaskDrafts(zcc, bb, store, workers);

  const tool = harness.agentTools.find(registration => registration.name === "tasks_propose")!;
  const project = (prefix: string, linkedBbProjectId: string | null = scope.projectId, name = prefix) =>
    store.tasks.createProject({ name, prefix, linkedBbProjectId, color: "#314159" });
  const propose = async (input: unknown = payload, origin: typeof scope = scope) => {
    const result = await tool.execute(input, { ...origin, desktopPresentation: true, signal: new AbortController().signal });
    const { draftId, directive } = result as { draftId: string; directive: string };
    expect(idSchema.parse(draftId)).toBe(draftId);
    expect(directive).toBe(`::task-draft{id="${draftId}"}`);
    return draftId;
  };
  const decide = async (draftId: string, decision: "create" | "dismiss", taskProjectId?: string) =>
    taskDraftRpcContract["desktop.taskDrafts.decide"].output.parse(await harness.callRpc("desktop.taskDrafts.decide", {
      ...scope, draftId, decision, ...(taskProjectId ? { taskProjectId } : {}),
    }));
  const list = async (origin = scope) => taskDraftRpcContract["desktop.taskDrafts.list"].output.parse(
    await harness.callRpc("desktop.taskDrafts.list", origin),
  );
  return { bb, workers, database, store, harness, tool, reload, project, propose, decide, list };
}

describe("conversation task drafts", () => {
  it("persists a reviewed task atomically and returns a current receipt on replay", async () => {
    const { store, harness, tool, project, propose, decide, list, reload } = setup();
    const target = project("ZZ", scope.projectId, "Zeta");
    const second = project("AA", scope.projectId, "Alpha");
    project("OTHER", otherScope.projectId);
    project("UNLINKED", null);
    expect(tool.desktopOnly).toBe(true);

    const draftId = await propose({ ...payload, taskProjectId: target.id });
    expect(await propose({ ...payload, taskProjectId: target.id })).toBe(draftId);
    expect(store.tasks.listTasks()).toEqual([]);
    expect(store.tasks.getProject(target.id)?.nextTaskNumber).toBe(1);
    expect(await list()).toMatchObject({
      destinations: [{ id: second.id, name: "Alpha" }, { id: target.id, name: "Zeta" }],
      drafts: [{ id: draftId, ...payload, taskProjectId: target.id, state: "pending", task: null }],
    });

    const fresh = reload();
    const decideInput = { ...scope, draftId, decision: "create", taskProjectId: second.id };
    const [result, replay] = await Promise.all([
      decide(draftId, "create", second.id),
      fresh.callRpc("desktop.taskDrafts.decide", decideInput),
    ]);
    expect(result).toEqual(replay);
    const task = result.task!;
    expect(result).toMatchObject({
      taskProjectId: second.id,
      state: "created",
      task: { key: "AA-1", title: payload.title, status: "backlog" },
    });
    expect(store.tasks.listTasks()).toMatchObject([{ ...payload, id: task.id, projectId: second.id }]);
    expect(store.tasks.getProject(second.id)?.nextTaskNumber).toBe(2);
    expect(store.tasks.listTaskThreads(task.id)).toEqual([]);
    expect(harness.sdk.callsTo("threads.spawn")).toEqual([]);
    expect(harness.sdk.callsTo("threads.send")).toEqual([]);
    expect(harness.realtimeSignals).toEqual([
      { channel: "task-drafts:changed", payload: scope },
      { channel: "task-drafts:changed", payload: scope },
      { channel: "tasks:changed", payload: { taskId: task.id, projectId: second.id } },
    ]);
    for (const [rpc, input] of [
      ["getTask", { taskId: task.id }],
      ["getTaskByKey", { taskKey: task.key }],
    ] as const) {
      expect(tasksRpcContract[rpc].output.parse(await harness.callRpc(rpc, input))).toMatchObject({
        task: { id: task.id, sourceThreadId: scope.threadId },
      });
    }
    await expect(decide(draftId, "dismiss")).rejects.toThrow("already has a decision");
    store.tasks.updateTask(task.id, { title: "Revised", status: "todo" });
    expect(await decide(draftId, "create")).toMatchObject({ task: { title: "Revised", status: "todo" } });
    store.tasks.updateProject(second.id, { linkedBbProjectId: otherScope.projectId });
    expect(await decide(draftId, "create")).toMatchObject({ task: null });
    expect(await harness.callRpc("getTask", { taskId: task.id })).not.toHaveProperty("task.sourceThreadId");
    store.tasks.updateProject(second.id, { linkedBbProjectId: scope.projectId });
    store.tasks.deleteTask(task.id);
    expect(await decide(draftId, "create", target.id)).toMatchObject({ state: "created", task: null });
    expect(store.tasks.listTasks()).toEqual([]);
  });

  it("rejects spoofed scope and tool arguments before writing any records", async () => {
    const { harness, store, tool, list, project, propose } = setup();
    const foreign = project("OTHER", otherScope.projectId);
    const signal = new AbortController().signal;
    await expect(tool.execute(payload, { ...scope, signal, desktopPresentation: false }))
      .rejects.toThrow("require Zana desktop");
    await expect(tool.execute({ ...payload, threadId: otherScope.threadId }, { ...scope, signal, desktopPresentation: true }))
      .rejects.toThrow("threadId");
    await expect(propose({ ...payload, taskProjectId: foreign.id })).rejects.toThrow("linked to this Zana project");
    await expect(propose(payload, { ...scope, threadId: otherScope.threadId })).rejects.toThrow("registered Zana project");
    const draftId = await propose();
    await expect(harness.callRpc("desktop.taskDrafts.decide", { ...otherScope, draftId, decision: "dismiss" }))
      .rejects.toThrow("unavailable in this thread");
    await expect(harness.callRpc("desktop.taskDrafts.list", { ...otherScope, threadId: scope.threadId }))
      .rejects.toThrow("registered Zana project");
    await expect(harness.callRpc("taskDrafts.decide", { ...scope, draftId, decision: "create" }))
      .rejects.toThrow("unknown rpc");
    harness.sdk.stub("threads.get", () => makeThreadResponse({ id: scope.threadId, visibility: "hidden" }));
    await expect(list()).rejects.toThrow("visible thread");
    harness.sdk.stub("threads.get", () => makeThreadResponse({ id: scope.threadId, deletedAt: 123 }));
    await expect(list()).rejects.toThrow("visible thread");
    harness.sdk.stub("threads.get", () => makeThreadResponse({ id: scope.threadId }));
    harness.sdk.stub("projects.list", () => []);
    await expect(list()).rejects.toThrow("registered Zana project");
    expect(store.tasks.listTasks()).toEqual([]);
  });

  it("lets the user choose a linked destination at review and supports dismiss replay", async () => {
    const { harness, store, project, propose, decide, list } = setup();
    const draftId = await propose({ title: "Follow up" });
    expect(await list()).toMatchObject({ destinations: [], drafts: [{ description: "", priority: "none" }] });
    await expect(decide(draftId, "create")).rejects.toThrow("linked to this Zana project");
    const first = project("FIRST");
    const second = project("SECOND");
    await expect(decide(draftId, "create")).rejects.toThrow("linked to this Zana project");
    store.tasks.updateProject(second.id, { linkedBbProjectId: otherScope.projectId });
    await expect(decide(draftId, "create", second.id)).rejects.toThrow("linked to this Zana project");
    expect(await decide(draftId, "create")).toMatchObject({ taskProjectId: first.id, state: "created" });

    const stale = await propose({ ...payload, taskProjectId: first.id });
    store.tasks.updateProject(first.id, { linkedBbProjectId: null });
    await expect(decide(stale, "create")).rejects.toThrow("linked to this Zana project");
    const dismissed = await decide(stale, "dismiss");
    expect(dismissed).toMatchObject({ state: "dismissed", task: null });
    expect(await decide(stale, "dismiss")).toEqual(dismissed);
    await expect(decide(stale, "create")).rejects.toThrow("already has a decision");
    store.tasks.updateProject(first.id, { linkedBbProjectId: scope.projectId });
    expect(await propose({ ...payload, taskProjectId: first.id })).not.toBe(stale);
    expect(harness.realtimeSignals.filter(event => event.channel === "tasks:changed")).toHaveLength(1);
  });

  it("rolls back task creation if saving lineage fails and can be retried", async () => {
    const { database, harness, store, project, propose, decide, list } = setup();
    const target = project("NEW");
    const draftId = await propose();
    database.exec(`CREATE TRIGGER fail_origin BEFORE INSERT ON task_draft_origins
      BEGIN SELECT RAISE(ABORT, 'test failure'); END;`);
    await expect(decide(draftId, "create")).rejects.toThrow("test failure");
    expect(store.tasks.listTasks()).toEqual([]);
    expect(store.tasks.getProject(target.id)?.nextTaskNumber).toBe(1);
    expect((await list()).drafts).toMatchObject([{ id: draftId, state: "pending", task: null }]);
    expect(harness.realtimeSignals).toHaveLength(1);
    database.exec("DROP TRIGGER fail_origin");
    expect(await decide(draftId, "create")).toMatchObject({ task: { key: "NEW-1" } });
  });

  it("aborts after scope validation and bounds pending drafts for a thread", async () => {
    const { database, tool, propose, decide, list } = setup();
    const controller = new AbortController();
    controller.abort(new Error("test cancelled"));
    await expect(tool.execute(payload, { ...scope, desktopPresentation: true, signal: controller.signal }))
      .rejects.toThrow("test cancelled");
    expect((await list()).drafts).toEqual([]);

    const ids: string[] = [];
    for (let i = 0; i < 20; i++) ids.push(await propose({ title: `Draft ${i}` }));
    expect(await propose({ title: "Draft 0" })).toBe(ids[0]);
    await expect(propose({ title: "One more" })).rejects.toThrow("Review existing task drafts");
    database.prepare<[string]>("UPDATE task_drafts SET created_at = '2000-01-01' WHERE id = ?").run(ids[0]!);
    await propose({ title: "New draft" });
    await expect(decide(ids[0]!, "create")).rejects.toThrow("unavailable");
    expect((await list()).drafts).toHaveLength(20);
  });

  it("keeps a task origin after older decisions leave the draft history", async () => {
    const { harness, project, propose, decide, list } = setup();
    project("HIST");
    const draftId = await propose({ title: "First draft" });
    const accepted: TaskDraft = await decide(draftId, "create");
    for (let i = 0; i < 80; i++) {
      await decide(await propose({ title: `Draft ${i}` }), "dismiss");
    }
    expect((await list()).drafts).toHaveLength(80);
    await expect(decide(draftId, "create")).rejects.toThrow("unavailable");
    expect(await harness.callRpc("getTask", { taskId: accepted.task!.id })).toMatchObject({
      task: { sourceThreadId: scope.threadId },
    });
  });
});

it.each(["current", "changed", "rejected"])("creates once and checks %s worker permissions on review", async mode => {
  const { bb, project, propose, harness, store } = setup();
  const taskProjectId = project("OPS").id;
  const draftId = await propose();
  const plugin = {
    taskExecutors: vi.fn(async () => [{
      id: "report", name: "Report", version: "2", github: "none", enabled: true, scope: "Read", paths: [],
    }]),
    startTask: vi.fn(async () => ({ accepted: mode !== "rejected" })),
  };
  await bb.services.use<{ registerTaskWorker(name: string): void }>("tasks").registerTaskWorker("sample");
  const original = bb.services.use.bind(bb.services);
  bb.services.use = ((name: string) => name === "sample" ? plugin : original(name)) as typeof bb.services.use;
  await expect(harness.callRpc("desktop.taskDrafts.workers", { ...scope, threadId: otherScope.threadId })).rejects.toThrow();
  expect(plugin.taskExecutors).not.toHaveBeenCalled();
  expect(await harness.callRpc("desktop.taskDrafts.workers", scope)).toMatchObject([{ executor: "sample/report" }]);
  const input = {
    ...scope, draftId, taskProjectId, decision: "create",
    worker: { executor: "sample/report", version: mode === "changed" ? "1" : "2" },
  };
  const approve = () => harness.callRpc("desktop.taskDrafts.decide", input);
  expect(await approve()).toMatchObject({ state: "created", dispatch: mode === "current" ? "submitted" : "check_task" });
  expect(await approve()).toMatchObject({ state: "created", dispatch: "check_task" });
  expect(plugin.startTask).toHaveBeenCalledTimes(mode === "changed" ? 0 : 1);
  expect(store.tasks.listTasks()).toHaveLength(1);
  expect(store.tasks.listTasks()[0]?.status).toBe(mode === "current" ? "in_progress" : mode === "changed" ? "backlog" : "todo");
});
