// @vitest-environment happy-dom
// Radix portal queries are expensive in jsdom under coverage; Electron covers layout.
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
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
const { PropertiesRail } = await import("./rail");
const { TasksRefreshProvider } = await import("../../shell/refresh");

function RailHarness(props: ComponentProps<typeof PropertiesRail>) {
  return (
    <TasksRefreshProvider>
      <PropertiesRail {...props} />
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
    fireEvent.click(slot.getByRole("option", { name: "Project 6" }));
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(errors[0]).toContain("Could not link project"));
    expect(
      slot.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false);
  });
});
