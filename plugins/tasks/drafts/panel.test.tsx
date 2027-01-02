// @vitest-environment jsdom

import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "../compat/testing-app";
import type { TaskDraft, TaskDraftList } from "./contract";

const app = await loadPluginApp(() => import("../app"));
const action = app.threadPanelActions.find(({ id }) => id === "task-drafts")!;
const directive = app.messageDirectives.find(({ id }) => id === "task-draft")!;
const scope = { projectId: "proj_release", threadId: "thr_release" };
const primaryProject = { id: "01HZ0000000000000000000001", name: "Release" };
const otherProject = { id: "01HZ0000000000000000000002", name: "Operations" };
const draft: TaskDraft = {
  id: "01HZ0000000000000000000003",
  title: "Audit release checklist",
  description: "Check rollback links.\nConfirm the release owner.",
  priority: "high",
  taskProjectId: null,
  state: "pending",
  createdAt: "2026-11-25T00:00:00.000Z",
  task: null,
};
const task = {
  id: "01HZZZZZZZZZZZZZZZZZZZT1",
  key: "REL-7",
  title: draft.title,
  status: "todo",
} as const;
const panelProps = { pluginId: "tasks", ...scope, params: null };
const directiveProps = {
  pluginId: "tasks",
  attributes: { id: draft.id },
  source: '::task-draft{id="' + draft.id + '"}',
  message: { id: "msg_release", turnId: "turn_release", ...scope },
  openWorkspaceFile: null,
};
const listMethod = "desktop.taskDrafts.list";
const decideMethod = "desktop.taskDrafts.decide";

afterEach(cleanup);

describe("Task drafts", () => {
  it("opens a draft in the message's owning thread without an eager read", () => {
    const openThreadPanel = vi.fn(() => true);
    const slot = renderSlot(directive, directiveProps, { openThreadPanel });
    fireEvent.click(slot.getByRole("button", { name: "Review task draft" }));

    expect(openThreadPanel).toHaveBeenCalledWith({
      actionId: "task-drafts",
      title: "Task drafts",
      threadId: scope.threadId,
      params: { draftId: draft.id },
    });
    expect(slot.rpcCalls).toEqual([]);
  });

  it("ignores malformed and unscoped directives, and falls back to the source thread", () => {
    const slot = renderSlot(directive, { ...directiveProps, attributes: { id: "bad" } });
    expect(slot.queryByRole("button")).toBeNull();

    slot.lifecycle.rerender({
      ...directiveProps,
      message: { ...directiveProps.message, projectId: null },
    });
    expect(slot.queryByRole("button")).toBeNull();

    slot.lifecycle.rerender(directiveProps);
    fireEvent.click(slot.getByRole("button", { name: "Review task draft" }));
    expect(slot.navigateCalls).toContainEqual({ method: "toThread", threadId: scope.threadId });
  });

  it("shows the empty state on retry after a scoped list failure", async () => {
    const list = vi.fn()
      .mockRejectedValueOnce(new Error("private internal error"))
      .mockResolvedValue({ drafts: [], destinations: [] });
    const slot = renderSlot(action, panelProps, { rpc: { [listMethod]: list } });
    expect(slot.getByRole("heading", { name: "Task drafts" })).toBeTruthy();
    expect(slot.getByRole("status").textContent).toBe("Loading task drafts…");
    expect((await slot.findByRole("alert")).textContent).toBe("Couldn’t load task drafts.");
    fireEvent.click(slot.getByRole("button", { name: "Retry" }));
    expect(await slot.findByText("No task drafts in this thread yet.")).toBeTruthy();
    expect(slot.getByText("Ask this thread to draft a task for review.")).toBeTruthy();
    expect(slot.rpcCalls).toEqual([
      { method: listMethod, input: scope },
      { method: listMethod, input: scope },
    ]);
  });

  it("requires a Project thread and treats an unknown draft id as unavailable", async () => {
    const slot = renderSlot(action, { ...panelProps, projectId: undefined }, {
      rpc: { [listMethod]: () => ({ drafts: [], destinations: [] }) },
    });
    expect(slot.getByText("Open a Zana Project thread to review its task drafts.")).toBeTruthy();
    expect(slot.rpcCalls).toEqual([]);

    slot.lifecycle.rerender({ ...panelProps, params: { draftId: draft.id } });
    expect(await slot.findByText("This draft is unavailable in this thread.")).toBeTruthy();
    expect(slot.rpcCalls).toEqual([{ method: listMethod, input: scope }]);
  });

  it("requires a destination choice, serializes creation, then links to the live task", async () => {
    let snapshot: TaskDraftList = { drafts: [draft], destinations: [primaryProject, otherProject] };
    let finish!: (value: TaskDraft) => void;
    const pending = new Promise<TaskDraft>((resolve) => { finish = resolve; });
    const slot = renderSlot(action, panelProps, {
      rpc: {
        [listMethod]: () => snapshot,
        [decideMethod]: () => pending,
      },
    });

    fireEvent.click(await slot.findByRole("button", { name: draft.title }));
    expect(slot.getByRole("heading", { name: draft.title })).toBeTruthy();
    expect(slot.getByText("Check rollback links. Confirm the release owner.")).toBeTruthy();
    expect(slot.getByText("High priority")).toBeTruthy();
    const create = slot.getByRole<HTMLButtonElement>("button", { name: "Create task" });
    expect(create.disabled).toBe(true);
    fireEvent.click(slot.getByLabelText("Tasks project"));
    fireEvent.click(await slot.findByRole("option", { name: otherProject.name }));
    fireEvent.click(create);
    expect(slot.getByRole<HTMLButtonElement>("button", { name: "Creating task…" }).disabled).toBe(true);
    fireEvent.click(slot.getByRole("button", { name: "Dismiss draft" }));
    expect(slot.rpcCalls.filter(({ method }) => method === decideMethod)).toEqual([
      { method: decideMethod, input: { ...scope, draftId: draft.id, decision: "create", taskProjectId: otherProject.id } },
    ]);

    const created = { ...draft, state: "created" as const, taskProjectId: otherProject.id, task };
    snapshot = { ...snapshot, drafts: [created] };
    await act(async () => { finish(created); });
    expect((await slot.findByRole("status")).textContent).toBe("Created");
    expect(slot.getByText("REL-7 · Todo")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Open task" }));
    expect(slot.navigateCalls).toContainEqual({
      method: "toPluginPanel", path: "tasks", options: { subPath: "task/REL-7" },
    });

    snapshot = { ...snapshot, drafts: [{ ...created, task: { ...task, status: "done" } }] };
    await slot.behavior.emitRealtime("tasks:changed", { taskId: "unrelated-task" });
    expect(slot.queryByText("REL-7 · Done")).toBeNull();
    await slot.behavior.emitRealtime("tasks:changed", { taskId: task.id });
    expect(await slot.findByText("REL-7 · Done")).toBeTruthy();

    snapshot = { ...snapshot, drafts: [{ ...created, task: { ...task, deletedAt: "2026-11-25T10:00:00.000Z" } }] };
    await slot.behavior.emitRealtime("tasks:changed", { taskId: task.id });
    expect(await slot.findByText("The task is unavailable.")).toBeTruthy();
    expect(slot.queryByRole("button", { name: "Open task" })).toBeNull();
  });

  it("allows a draft with no mapped project to be dismissed and retries a failed decision", async () => {
    let snapshot: TaskDraftList = { drafts: [draft], destinations: [] };
    const dismissed = { ...draft, state: "dismissed" as const };
    const decide = vi.fn().mockRejectedValueOnce(new Error("private internal error"))
      .mockImplementation(() => {
        snapshot = { ...snapshot, drafts: [dismissed] };
        return dismissed;
      });
    const slot = renderSlot(action, { ...panelProps, params: { draftId: draft.id } }, {
      rpc: { [listMethod]: () => snapshot, [decideMethod]: decide },
    });

    expect(await slot.findByText("Link a Tasks project to this Zana Project before creating a task.")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Open Tasks" }));
    expect(slot.navigateCalls).toContainEqual({
      method: "toPluginPanel", path: "tasks", options: { subPath: "all" },
    });
    expect(slot.getByRole<HTMLButtonElement>("button", { name: "Create task" }).disabled).toBe(true);
    fireEvent.click(slot.getByRole("button", { name: "Dismiss draft" }));
    expect((await slot.findByRole("alert")).textContent).toBe("Couldn’t update the draft. Try again.");
    fireEvent.click(slot.getByRole("button", { name: "Dismiss draft" }));
    expect((await slot.findByRole("status")).textContent).toBe("Dismissed");
    expect(slot.rpcCalls.filter(({ method }) => method === decideMethod)).toEqual([
      { method: decideMethod, input: { ...scope, draftId: draft.id, decision: "dismiss" } },
      { method: decideMethod, input: { ...scope, draftId: draft.id, decision: "dismiss" } },
    ]);
  });

  it("uses the proposed allowed destination or the only mapped destination", async () => {
    const proposed = { ...draft, taskProjectId: otherProject.id };
    let snapshot: TaskDraftList = { drafts: [proposed], destinations: [primaryProject, otherProject] };
    const slot = renderSlot(action, { ...panelProps, params: { draftId: draft.id } }, {
      rpc: { [listMethod]: () => snapshot },
    });

    expect((await slot.findByLabelText("Tasks project")).textContent).toContain(otherProject.name);
    snapshot = { ...snapshot, destinations: [primaryProject] };
    await slot.behavior.emitRealtime("projects:changed", { projectId: otherProject.id });
    expect(await slot.findByText("Release")).toBeTruthy();
    expect(slot.queryByLabelText("Tasks project")).toBeNull();
    expect(slot.getByRole<HTMLButtonElement>("button", { name: "Create task" }).disabled).toBe(false);
  });

  it("refreshes on scoped proposal, focus, and reconnect while pausing hidden tabs", async () => {
    let snapshot: TaskDraftList = { drafts: [], destinations: [] };
    const slot = renderSlot(action, panelProps, { rpc: { [listMethod]: () => snapshot } });
    expect(await slot.findByText("No task drafts in this thread yet.")).toBeTruthy();

    snapshot = { drafts: [draft], destinations: [primaryProject] };
    await slot.behavior.emitRealtime("task-drafts:changed", { ...scope, threadId: "thr_other" });
    expect(slot.rpcCalls).toHaveLength(1);
    await slot.behavior.emitRealtime("task-drafts:changed", scope);
    expect(await slot.findByRole("button", { name: draft.title })).toBeTruthy();

    slot.lifecycle.rerender({ ...panelProps, active: false });
    await slot.behavior.emitRealtime("task-drafts:changed", scope);
    fireEvent.focus(window);
    expect(slot.rpcCalls).toHaveLength(2);
    slot.lifecycle.rerender(panelProps);
    await waitFor(() => expect(slot.rpcCalls).toHaveLength(3));

    await slot.behavior.setRealtimeConnectionState("reconnecting");
    snapshot = { drafts: [], destinations: [] };
    await slot.behavior.setRealtimeConnectionState("connected");
    expect(await slot.findByText("No task drafts in this thread yet.")).toBeTruthy();
    expect(slot.rpcCalls).toHaveLength(4);
    await act(async () => { fireEvent.focus(window); });
    expect(slot.rpcCalls).toHaveLength(5);
  });

  it("drops a response from the previous Project thread after the scope changes", async () => {
    let finish!: (value: TaskDraftList) => void;
    const pending = new Promise<TaskDraftList>((resolve) => { finish = resolve; });
    const list = ({ threadId }: { threadId: string }) => threadId === scope.threadId
      ? pending : { drafts: [], destinations: [] };
    const slot = renderSlot(action, panelProps, { rpc: { [listMethod]: list } });

    slot.lifecycle.rerender({ ...panelProps, projectId: "proj_other", threadId: "thr_other" });
    expect(await slot.findByText("No task drafts in this thread yet.")).toBeTruthy();
    await act(async () => { finish({ drafts: [draft], destinations: [primaryProject] }); });
    expect(slot.queryByText(draft.title)).toBeNull();
  });
});

it.each(["none", "host", "worker"])("shows %s delivery before submitting the chosen worker", async github => {
  const descriptor = {
    id: "build", executor: "sample/build", version: "v3", name: "Builder", enabled: true,
    github, paths: ["app.ts"], scope: "Build test",
  };
  const created: TaskDraft = { ...draft, state: "created", task };
  let snapshot: TaskDraftList = { drafts: [draft], destinations: [primaryProject] };
  const slot = renderSlot(action, { ...panelProps, params: { draftId: draft.id } }, {
    rpc: {
      [listMethod]: () => snapshot,
      "desktop.taskDrafts.workers": () => [descriptor],
      [decideMethod]: () => {
        snapshot = { ...snapshot, drafts: [created] };
        return { ...created, dispatch: github === "host" ? "check_task" : "submitted" };
      },
    },
  });
  fireEvent.click(await slot.findByRole("button", { name: "Choose a worker" }));
  expect(slot.queryByRole("button", { name: /Create & run/ })).toBeNull();
  fireEvent.click(await slot.findByLabelText("Task worker"));
  fireEvent.click(await slot.findByRole("option", { name: "Builder" }));
  expect(slot.getByText("app.ts")).toBeTruthy();
  const label = github === "none" ? "Create & run" : github === "host" ? "Create & run · Open draft PR" : "Create & run · Open PR";
  fireEvent.click(slot.getByRole("button", { name: label }));
  expect(await slot.findByText(github === "host" ? /Task saved/ : /Worker request sent/)).toBeTruthy();
  expect(slot.rpcCalls.at(-2)).toEqual({ method: decideMethod, input: {
    ...scope, draftId: draft.id, decision: "create", taskProjectId: primaryProject.id,
    worker: { executor: descriptor.executor, version: descriptor.version },
  } });
});
