// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "../../compat/testing-app";
import { makeTask } from "../../test-fixtures.js";

if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}

const app = await loadPluginApp(() => import("../../app"));

afterEach(cleanup);

const PROJECT_ID = "01HZZZZZZZZZZZZZZZZZZZZZP1";
const TASK_ID = "01HZZZZZZZZZZZZZZZZZZZZZT5";
const THREAD_ROW_ID = "01HZZZZZZZZZZZZZZZZZZZZZR1";
const OFFLINE_ROW_ID = "01HZZZZZZZZZZZZZZZZZZZZZR2";

const task = makeTask({
  id: TASK_ID,
  projectId: PROJECT_ID,
  number: 5,
  key: "TSK-5",
  title: "Ship the PR pill",
  position: 1,
});

function taskThreadRow(id: string, threadId: string, title: string) {
  return {
    id,
    taskId: TASK_ID,
    threadId,
    presetName: "Attached",
    title,
    liveStatus: "working",
    attachedAt: "2026-07-15T00:00:00.000Z",
    updatedAt: "2026-07-15T00:00:00.000Z",
  };
}

function detailRpc(overrides: Record<string, unknown> = {}) {
  return {
    listProjects: () => ({
      projects: [
        {
          id: PROJECT_ID,
          name: "Tasks Plugin",
          prefix: "TSK",
          nextTaskNumber: 6,
          color: "blue",
          folderId: null,
          linkedBbProjectId: null,
          createdAt: "2026-07-15T00:00:00.000Z",
        },
      ],
    }),
    listFolders: () => ({ folders: [] }),
    listPresets: () => ({ presets: [] }),
    sidebarSummary: () => ({ projects: [] }),
    getTaskByKey: () => ({ task }),
    listTasks: (input: { parentTaskId?: string } | null) =>
      input?.parentTaskId ? { tasks: [] } : { tasks: [task] },
    listLabels: () => ({ labels: [] }),
    listAttachments: () => ({ attachments: [] }),
    listTaskThreads: () => ({
      taskThreads: [taskThreadRow(THREAD_ROW_ID, "thr_worker000", "Worker")],
    }),
    listTaskPullRequests: () => ({
      pullRequests: [],
      unavailableThreadIds: [],
    }),
    listComments: () => ({ comments: [] }),
    listBbProjects: () => ({ bbProjects: [] }),
    ...overrides,
  };
}

describe("task detail pull request pills", () => {
  it("links a thread's pull request as a keyboard-reachable anchor", async () => {
    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "task/TSK-5" },
      {
        openUrl: () => true,
        rpc: detailRpc({
          listTaskPullRequests: () => ({
            pullRequests: [
              {
                url: "https://github.com/acme/bb/pull/12",
                number: 12,
                title: "Ship the PR pill",
                state: "merged",
                updatedAt: "2026-07-16T10:00:00.000Z",
                threadIds: ["thr_worker000"],
              },
            ],
            unavailableThreadIds: [],
          }),
        }),
      },
    );

    const link = (await slot.findByRole("link", {
      name: "Pull request #12: Ship the PR pill (Merged)",
    })) as HTMLAnchorElement;
    expect(link.href).toBe("https://github.com/acme/bb/pull/12");
    expect(
      (
        await slot.findByRole("link", { name: "View changes · #12" })
      ).getAttribute("href"),
    ).toBe(link.href);
    expect(link.target).toBe("_blank");
    expect(link.rel).toContain("noopener");
    expect(link.textContent).toContain("#12");
    fireEvent.click(link);
    expect(slot.navigateCalls).toEqual([]);
  });

  it("marks threads whose PR lookup failed and stays quiet otherwise", async () => {
    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "task/TSK-5" },
      {
        rpc: detailRpc({
          listTaskThreads: () => ({
            taskThreads: [
              taskThreadRow(THREAD_ROW_ID, "thr_worker000", "Worker"),
              taskThreadRow(OFFLINE_ROW_ID, "thr_offline00", "Offline worker"),
            ],
          }),
          listTaskPullRequests: () => ({
            pullRequests: [],
            unavailableThreadIds: ["thr_offline00"],
          }),
        }),
      },
    );

    await slot.findByText("Offline worker");
    expect(slot.getAllByText("PR unavailable")).toHaveLength(1);
    expect(slot.queryByRole("link")).toBeNull();
  });

  it("detaches a thread from its card after confirmation and refetches the list", async () => {
    let detached = false;
    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "task/TSK-5" },
      {
        rpc: detailRpc({
          listTaskThreads: () => ({
            taskThreads: detached
              ? []
              : [taskThreadRow(THREAD_ROW_ID, "thr_worker000", "Worker")],
          }),
          taskThreadsDetach: (input: { threadId: string }) => {
            detached = true;
            return { threadId: input.threadId };
          },
        }),
      },
    );

    fireEvent.click(await slot.findByRole("button", { name: "Detach Worker" }));
    fireEvent.click(await slot.findByRole("button", { name: "Detach" }));

    await waitFor(() => {
      expect(slot.rpcCalls).toContainEqual({
        method: "taskThreadsDetach",
        input: { taskId: TASK_ID, threadId: "thr_worker000" },
      });
    });
    await waitFor(() => expect(slot.queryByText("Worker")).toBeNull());
  });

  it("revalidates PR state on window focus without a task-thread mutation", async () => {
    const basePullRequest = {
      url: "https://github.com/acme/bb/pull/12",
      number: 12,
      title: "Ship the PR pill",
      updatedAt: "2026-07-16T10:00:00.000Z",
      threadIds: ["thr_worker000"],
    };
    let lookupCount = 0;
    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "task/TSK-5" },
      {
        rpc: detailRpc({
          listTaskPullRequests: () => {
            lookupCount += 1;
            return {
              pullRequests: [
                {
                  ...basePullRequest,
                  state: lookupCount === 1 ? "open" : "merged",
                },
              ],
              unavailableThreadIds: [],
            };
          },
        }),
      },
    );

    await slot.findByRole("link", {
      name: "Pull request #12: Ship the PR pill (Open)",
    });

    window.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(
        slot.getByRole("link", {
          name: "Pull request #12: Ship the PR pill (Merged)",
        }),
      ).toBeTruthy();
    });
  });
});

it("links a draft-created task to its source thread without treating it as a worker", async () => {
  const sourceThreadId = "thr_coordinator";
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "task/TSK-5" },
    {
      rpc: detailRpc({
        getTaskByKey: () => ({ task: { ...task, sourceThreadId } }),
      }),
    },
  );

  fireEvent.click(await slot.findByRole("button", { name: "Source thread" }));
  expect(slot.navigateCalls).toContainEqual({
    method: "toThread",
    threadId: sourceThreadId,
  });
  expect(await slot.findByRole("button", { name: /worker/i })).toBeTruthy();
});

describe("result-first task details", () => {
  const reply = {
    id: "reply",
    taskId: TASK_ID,
    kind: "agent",
    authorName: "Agent",
    presetName: "Reviewer",
    provider: null,
    threadId: "thr_result",
    threadTitle: "Remote navigation",
    body: "I checked the remote target.",
    notifiedCount: 0,
    createdAt: "2026-07-15T00:01:00.000Z",
  };
  function openDetail(overrides: Record<string, unknown> = {}) {
    return renderSlot(
      app.navPanels[0]!,
      { subPath: "task/TSK-5" },
      {
        rpc: detailRpc({
          getTaskByKey: () => ({
            task: {
              ...task,
              status: "done",
              description: "Keep the remote selected",
            },
          }),
          listTaskThreads: () => ({ taskThreads: [] }),
          listComments: () => ({
            comments: [
              { ...reply, id: "old", body: "Earlier update" },
              reply,
              {
                ...reply,
                id: "event",
                kind: "system",
                body: "Status changed to Done by agent (thr_result)",
                authorName: "agent (thr_result)",
              },
            ],
          }),
          ...overrides,
        }),
      },
    );
  }
  it("saves the title and inline status while keeping Activity selected", async () => {
    const slot = openDetail({ updateTask: () => ({ ok: true, task }) });
    const title = await slot.findByRole("textbox", { name: "Task title" });
    title.textContent = "Retain the selected machine";
    fireEvent.blur(title);
    fireEvent.click(slot.getByRole("button", { name: "Status" }));
    fireEvent.click(await slot.findByRole("option", { name: "In Review" }));
    await waitFor(() =>
      expect(slot.rpcCalls.filter((c) => c.method === "updateTask")).toEqual([
        {
          method: "updateTask",
          input: { taskId: TASK_ID, title: "Retain the selected machine" },
        },
        {
          method: "updateTask",
          input: { taskId: TASK_ID, status: "in_review" },
        },
      ]),
    );
    expect(
      slot.getByRole("tab", { name: "Activity" }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("reports a failed detach without removing the linked thread", async () => {
    const slot = openDetail({
      listTaskThreads: () => ({
        taskThreads: [
          taskThreadRow(THREAD_ROW_ID, "thr_result", "Reviewer thread"),
        ],
      }),
      taskThreadsDetach: () => {
        throw new Error("Could not detach reviewer");
      },
    });
    fireEvent.click(
      await slot.findByRole("button", { name: "Detach Reviewer thread" }),
    );
    fireEvent.click(await slot.findByRole("button", { name: "Detach" }));
    await slot.findByText(/Could not detach reviewer/);
    expect(slot.getByText("Reviewer thread")).toBeTruthy();
  });

  it("keeps the latest agent update separate from worker checks and opens the right conversation", async () => {
    const slot = openDetail();
    const card = await slot.findByRole("region", { name: "Task summary" });
    await waitFor(() => expect(card.textContent).toContain(reply.body));
    expect(card.textContent).not.toContain("Earlier update");
    expect(card.textContent).toContain("Completed");
    fireEvent.click(slot.getByRole("button", { name: "Conversation" }));
    expect(slot.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "thr_result",
    });
    expect(
      slot.getByRole("tab", { name: "Activity" }).getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.mouseDown(slot.getByRole("tab", { name: "Verification" }), {
      button: 0,
    });
    expect(slot.getByText("No worker checks recorded.")).toBeTruthy();
    expect(
      slot.getByRole("heading", { name: /Latest agent update/ }),
    ).toBeTruthy();
    expect(slot.queryByText(/checks passed/i)).toBeNull();
    expect(
      slot.rpcCalls.filter((c) => c.method === "listComments"),
    ).toHaveLength(1);
    expect(
      slot.rpcCalls.filter((c) => c.method === "workerPanel"),
    ).toHaveLength(0);
  });
  it("opens a change request in Activity without sending it or reopening the task", async () => {
    const slot = openDetail();
    const request = await slot.findByRole("button", {
      name: "Request changes",
    });
    fireEvent.mouseDown(slot.getByRole("tab", { name: "Description" }), {
      button: 0,
    });
    fireEvent.click(request);
    expect(
      slot.getByRole("tab", { name: "Activity" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(slot.getByText(/To Remote navigation/)).toBeTruthy();
    expect(
      slot
        .getByRole("button", { name: "Send message" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      slot.rpcCalls.some((call) =>
        ["createComment", "updateTask"].includes(call.method),
      ),
    ).toBe(false);
  });
  it("filters events without changing the agent or losing a pending comment", async () => {
    const slot = openDetail();
    await slot.findByRole("button", { name: "Conversation" });
    const timeline = slot.getByRole("region", { name: "Activity" });
    const composer = timeline.querySelector('[contenteditable="true"]');
    expect(composer).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Filter activity" }));
    fireEvent.click(await slot.findByRole("option", { name: "Comments" }));
    expect(timeline.textContent).not.toContain("Status changed to Done");
    expect(timeline.textContent).toContain(reply.body);
    fireEvent.click(slot.getByRole("button", { name: "Filter activity" }));
    fireEvent.click(await slot.findByRole("option", { name: "System events" }));
    expect(timeline.textContent).toContain("Status changed to Done by Agent");
    expect(timeline.textContent).not.toContain("thr_result");
    expect(timeline.textContent).not.toContain(reply.body);
    expect(slot.getByRole("button", { name: "Conversation" })).toBeTruthy();
    fireEvent.mouseDown(slot.getByRole("tab", { name: "Description" }), {
      button: 0,
    });
    expect(
      slot.getByRole("tabpanel", { name: "Description" }).textContent,
    ).toContain("Keep the remote selected");
    fireEvent.mouseDown(slot.getByRole("tab", { name: "Activity" }), {
      button: 0,
    });
    expect(
      slot
        .getByRole("region", { name: "Activity" })
        .querySelector('[contenteditable="true"]'),
    ).toBe(composer);
  });
  it("opens the description from the sub-task count", async () => {
    const child = {
      ...task,
      id: "child",
      key: "TSK-6",
      title: "Verify the fix",
      parentTaskId: task.id,
      status: "done",
    };
    const slot = openDetail({
      listTasks: (input: { parentTaskId?: string }) => ({
        tasks: input?.parentTaskId ? [child] : [task],
      }),
    });
    const count = await slot.findByTitle("Sub-tasks completed");
    const row = slot.getByText("Verify the fix");
    const section = row.closest("section")!;
    let scrolled = false;
    Object.defineProperty(section, "scrollIntoView", {
      value: () => {
        scrolled = true;
      },
      configurable: true,
    });
    fireEvent.click(count);
    await waitFor(() => expect(scrolled).toBe(true));
    expect(
      slot.getByRole("tabpanel", { name: "Description" }).contains(row),
    ).toBe(true);
  });
  it("does not link an unresolved update to an unrelated attached agent", async () => {
    const slot = openDetail({
      listComments: () => ({ comments: [{ ...reply, threadTitle: null }] }),
      listTaskThreads: () => ({
        taskThreads: [
          taskThreadRow(THREAD_ROW_ID, "another", "Different agent"),
        ],
      }),
    });
    await slot.findByText("Different agent");
    await waitFor(() =>
      expect(
        slot.getByRole("region", { name: "Task summary" }).textContent,
      ).toContain(reply.body),
    );
    expect(slot.queryByRole("button", { name: "Conversation" })).toBeNull();
  });
});
