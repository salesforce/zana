// @vitest-environment happy-dom
// Radix portal queries are expensive in jsdom under coverage; Electron covers layout.
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { installTestPluginRuntime, renderSlot } from "../../compat/testing-app";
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

installTestPluginRuntime();
const { TaskOverview } = await import("./overview");
const { TasksRefreshProvider } = await import("../../shell/refresh");

function RailHarness(
  props: Omit<
    ComponentProps<typeof TaskOverview>,
    "tab" | "onTab" | "children"
  >,
) {
  const [tab, setTab] = useState("Description");
  return (
    <TasksRefreshProvider>
      <TaskOverview {...props} tab={tab} onTab={setTab}>
        Description body
      </TaskOverview>
    </TasksRefreshProvider>
  );
}

afterEach(cleanup);

const PROJECT_ID = "01HZZZZZZZZZZZZZZZZZZZZZP1";
const BB_PROJECT_ID = "proj_bb0000000000000000000001";

function projectRow(linkedBbProjectId: string | null) {
  return {
    id: PROJECT_ID,
    name: "Tasks Plugin",
    prefix: "TSK",
    nextTaskNumber: 6,
    color: "blue",
    folderId: null,
    linkedBbProjectId,
    createdAt: "2026-07-15T00:00:00.000Z",
  };
}

const task = makeTask({
  id: "01HZZZZZZZZZZZZZZZZZZZZZT5",
  projectId: PROJECT_ID,
  number: 5,
  key: "TSK-5",
  title: "Ship the rail",
  position: 1,
});

function railProps(linkedBbProjectId: string | null) {
  return {
    task,
    project: projectRow(linkedBbProjectId),
    labels: [],
    threads: [],
    presets: [],
    onUpdate: () => {},
    onError: () => {},
  };
}

describe("dispatch target rail control", () => {
  it("links a discovered Zana project", async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const slot = renderSlot({ component: RailHarness }, railProps(null), {
      rpc: {
        listBbProjects: () => ({
          bbProjects: [{ id: BB_PROJECT_ID, name: "bb monorepo" }],
        }),
        updateProject: (input: Record<string, unknown>) => {
          updateCalls.push(input);
          return {
            project: {
              ...projectRow(input.linkedBbProjectId as string | null),
            },
          };
        },
      },
    });
    fireEvent.click(slot.getByRole("button", { name: "Run settings" }));
    fireEvent.click(await slot.findByLabelText("Linked Zana project"));
    fireEvent.click(await slot.findByRole("option", { name: "bb monorepo" }));
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateCalls).toHaveLength(1));
    expect(updateCalls[0]).toEqual({
      projectId: PROJECT_ID,
      linkedBbProjectId: BB_PROJECT_ID,
    });
  });

  it("shows the linked Zana project's name and unlinks it", async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const slot = renderSlot(
      { component: RailHarness },
      railProps(BB_PROJECT_ID),
      {
        rpc: {
          listBbProjects: () => ({
            bbProjects: [{ id: BB_PROJECT_ID, name: "bb monorepo" }],
          }),
          updateProject: (input: Record<string, unknown>) => {
            updateCalls.push(input);
            return {
              project: {
                ...projectRow(input.linkedBbProjectId as string | null),
              },
            };
          },
        },
      },
    );
    fireEvent.click(slot.getByRole("button", { name: "Run settings" }));
    const trigger = slot.getByRole("button", {
      name: "Linked Zana project",
    });
    await slot.findByText("bb monorepo");

    fireEvent.click(trigger);
    fireEvent.click(await slot.findByRole("option", { name: "Unlink" }));
    fireEvent.click(await slot.findByRole("button", { name: "Unlink" }));
    await waitFor(() => expect(updateCalls).toHaveLength(1));
    expect(updateCalls[0]).toEqual({
      projectId: PROJECT_ID,
      linkedBbProjectId: null,
    });
  });
});

describe("task property picklists", () => {
  it("shows short choices immediately and sends only changes", async () => {
    const changes: unknown[] = [];
    const slot = renderSlot(
      { component: RailHarness },
      {
        ...railProps(null),
        onUpdate: (change) => changes.push(change),
      },
      { rpc: { listBbProjects: () => ({ bbProjects: [] }) } },
    );
    for (const [field, label] of [
      ["Status", "Todo"],
      ["Status", "In Review"],
      ["Priority", "No priority"],
      ["Priority", "Urgent"],
    ]) {
      fireEvent.click(slot.getByRole("button", { name: field }));
      const menu = await slot.findByRole("listbox", { name: field });
      expect(menu.querySelector("input")).toBeNull();
      fireEvent.click(slot.getByRole("option", { name: label }));
      expect(slot.queryByRole("listbox")).toBeNull();
    }
    expect(changes).toEqual([{ status: "in_review" }, { priority: "urgent" }]);
    fireEvent.click(slot.getByRole("button", { name: "Run settings" }));
    expect(
      slot.getByRole("button", { name: /Add a preset/ }).dataset.zccTone,
    ).toBe("secondary");
  });

  it("searches projects, preserves the old link on cancel, and reports save failures", async () => {
    const errors: string[] = [];
    const slot = renderSlot(
      { component: RailHarness },
      {
        ...railProps("missing"),
        onError: (error) => errors.push(error),
      },
      {
        rpc: {
          listBbProjects: () => ({
            bbProjects: Array.from({ length: 8 }, (_, i) => ({
              id: String(i),
              name: `Project ${i}`,
            })),
          }),
          updateProject: () => {
            throw new Error("Could not link project");
          },
        },
      },
    );
    fireEvent.click(slot.getByRole("button", { name: "Run settings" }));
    const target = slot.getByRole("button", { name: "Linked Zana project" });
    fireEvent.click(target);
    const input = await slot.findByPlaceholderText("Search projects…");
    expect(slot.getByRole("option", { name: /Unavailable/ })).toBeTruthy();
    fireEvent.change(input, { target: { value: "Project 7" } });
    expect(slot.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(target.textContent).toBe("Project 7");
    expect(slot.queryByRole("button", { name: /Add a preset/ })).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Cancel" }));
    expect(target.textContent).toBe("missing");
    expect(slot.rpcCalls.some((call) => call.method === "updateProject")).toBe(
      false,
    );
    fireEvent.click(target);
    fireEvent.click(await slot.findByRole("option", { name: "Project 6" }));
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(errors[0]).toContain("Could not link project"));
    expect(
      slot.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false);
  });
});

it("shows delivery authority before running and renders a returned result", async () => {
  const props = railProps(BB_PROJECT_ID);
  const workers = ["none", "host", "worker"].map((github) => ({
    name: github,
    executor: "test/" + github,
    enabled: true,
    version: "1",
    github,
    scope: "Demo",
    paths: ["index.ts"],
  }));
  let run: any = null;
  const slot = renderSlot(
    { component: RailHarness },
    { ...props, task: { ...task, description: "Verify duration rounding" } },
    {
      rpc: {
        listBbProjects: () => ({ bbProjects: [] }),
        workerPanel: () => ({ workers, run }),
        runWorker: (args: any) => {
          run = { executor: args.executor, state: "running" };
          return run;
        },
        cancelWorker: () => {
          run = {
            ...run,
            state: "cancelled",
            result: { summary: "Stopped safely" },
          };
          return { requested: true };
        },
      },
    },
  );
  fireEvent.click(slot.getByRole("button", { name: "Run settings" }));
  const select = await slot.findByLabelText("Task worker");
  expect(slot.getByText(/No GitHub writes/)).toBeTruthy();
  fireEvent.click(select);
  fireEvent.click(await slot.findByRole("option", { name: "worker" }));
  expect(slot.getByText("Worker publishes the PR")).toBeTruthy();
  fireEvent.click(select);
  fireEvent.click(await slot.findByRole("option", { name: "host" }));
  fireEvent.click(slot.getByRole("button", { name: "Run & open draft PR" }));
  fireEvent.click(await slot.findByRole("button", { name: "Cancel run" }));
  expect(await slot.findByText("Stopped safely")).toBeTruthy();
});

it("shows a returned patch in a readable review dialog even when the worker is offline", async () => {
  const slot = renderSlot(
    { component: RailHarness },
    railProps(BB_PROJECT_ID),
    {
      rpc: {
        listBbProjects: () => ({ bbProjects: [] }),
        workerPanel: () => ({
          workers: [],
          run: {
            executor: "test/basic",
            state: "succeeded",
            result: {
              verified: true,
              profile: "node",
              base: "abcdef1234".repeat(4),
              kind: "patch",
              diff: "@@ -1 +1 @@\n-old\n+new\n",
            },
          },
        }),
      },
    },
  );
  fireEvent.click(await slot.findByRole("button", { name: "View patch" }));
  expect(await slot.findByRole("dialog")).toBeTruthy();
  expect(slot.getByText("+new")).toBeTruthy();
  expect(slot.getByRole("button", { name: "Copy patch" })).toBeTruthy();
});

it("reviews one changed file while keeping the entire patch for copying", async () => {
  const diff =
    "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+first\ndiff --git a/b.ts b/b.ts\n@@ -1 +1 @@\n-next\n+second\n";
  const slot = renderSlot(
    { component: RailHarness },
    railProps(BB_PROJECT_ID),
    {
      rpc: {
        listBbProjects: () => ({ bbProjects: [] }),
        workerPanel: () => ({
          workers: [],
          run: {
            executor: "demo/build",
            state: "succeeded",
            stale: true,
            result: {
              kind: "patch",
              verified: true,
              changed: ["a.ts", "b.ts"],
              diff,
            },
          },
        }),
      },
    },
  );
  fireEvent.click(await slot.findByRole("button", { name: "View patch" }));
  expect((await slot.findByRole("alert")).textContent).toContain(
    "Earlier task revision",
  );
  fireEvent.click(slot.getByLabelText("Show changed file"));
  fireEvent.click(await slot.findByRole("option", { name: "b.ts" }));
  expect(slot.queryByText("+first")).toBeNull();
  expect(slot.getByText("+second")).toBeTruthy();
  const copy = slot.getByRole("button", { name: "Copy full patch" });
  fireEvent.click(copy);
  await slot.findByText("Copied");
  expect(await navigator.clipboard.readText()).toBe(diff);
});

it.each([
  [true, false, "Worker reported that checks passed."],
  [true, true, "Worker reported that checks passed."],
  [false, false, "Worker did not verify the result."],
  [undefined, false, "The worker supplied no check status."],
])(
  "shows worker evidence for verified=%s and stale=%s",
  async (verified, stale, expected) => {
    const slot = renderSlot(
      { component: RailHarness },
      {
        ...railProps(BB_PROJECT_ID),
        task: { ...task, status: "done", description: "Test" },
      },
      {
        rpc: {
          listBbProjects: () => ({ bbProjects: [] }),
          listComments: () => ({ comments: [] }),
          workerPanel: () => ({
            workers: [
              {
                name: "Demo",
                executor: "test/build",
                enabled: true,
                github: "none",
                paths: [],
                scope: "Isolated",
              },
            ],
            run: {
              state: "succeeded",
              executor: "test/build",
              stale,
              result: {
                kind: "report",
                summary: "Complete",
                verified,
                profile: "Node",
                base: "abcdef",
                changed: ["file.ts"],
              },
            },
          }),
        },
      },
    );
    await slot.findByText("Complete");
    expect(slot.queryByText("Worker reported checks passed") !== null).toBe(
      !!verified && !stale,
    );
    fireEvent.click(slot.getByRole("button", { name: "Verification" }));
    const evidence = slot.getByRole("tabpanel", { name: "Verification" });
    expect(evidence.textContent).toContain(expected);
    expect(evidence.textContent).toContain("file.ts");
    expect(evidence.textContent).toContain("abcdef");
    expect(evidence.textContent?.includes("Earlier task revision")).toBe(stale);
    expect(slot.queryByRole("button", { name: "Run again" })).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Run settings" }));
    expect(
      slot
        .getByRole("button", { name: "Run again for result" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      slot.rpcCalls.filter((c) => c.method === "workerPanel"),
    ).toHaveLength(1);
  },
);

it("recovers from an unavailable worker without starting a run", async () => {
  let offline = true;
  const slot = renderSlot(
    { component: RailHarness },
    railProps(BB_PROJECT_ID),
    {
      rpc: {
        listComments: () => ({ comments: [] }),
        listBbProjects: () => ({ bbProjects: [] }),
        workerPanel: () => {
          if (offline) throw Error("Offline");
          return {
            workers: [],
            run: {
              state: "running",
              executor: "demo/test",
              started: Date.now(),
            },
          };
        },
      },
    },
  );
  fireEvent.mouseDown(await slot.findByRole("tab", { name: "Verification" }), {
    button: 0,
  });
  await slot.findByText(/Any saved details/);
  offline = false;
  fireEvent.click(slot.getByRole("button", { name: "Refresh" }));
  await slot.findByText("Waiting for the worker result.");
  expect(slot.queryByRole("alert")).toBeNull();
  expect(slot.rpcCalls.some((c) => c.method === "runWorker")).toBe(false);
});
