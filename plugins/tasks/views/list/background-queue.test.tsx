// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, it, vi, expect } from "vitest";
import { makeTask } from "../../test-fixtures";
import { BackgroundQueue } from "./background-queue";
import { choosePicklistValue } from "../../../../scripts/testing/picklist";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../compat/app", () => ({ useRpc: () => ({ call }) }));
afterEach(() => { cleanup(); call.mockReset(); });
const jobs = ["one", "two", "three"].map(id => makeTask({
  id, key: id, title: "Fix " + id, description: "Run checks", status: "todo",
}));
const workers = ["first", "second"].map(executor => ({
  name: executor, executor, enabled: true, github: "none", scope: "Repository",
  version: "v1", background: { destination: "Machine" },
}));
it("selects a worker and submits independent snapshots in display order with partial receipts", async () => {
  call.mockResolvedValueOnce({ workers }).mockResolvedValueOnce({ confirmed: true })
    .mockRejectedValueOnce(Error("Machine unavailable")).mockResolvedValueOnce({ confirmed: false });
  const ui = render(<BackgroundQueue tasks={jobs} />);
  fireEvent.click(ui.getByText("Queue tasks"));
  choosePicklistValue(await ui.findByLabelText("Background worker"), "second");
  for (const box of ui.getAllByRole("checkbox").reverse()) fireEvent.click(box);
  fireEvent.click(ui.getByText("Queue selected (3)"));
  expect(await ui.findByText(/1 of 3 saved/)).toBeDefined();
  expect(ui.getByText(/two · Machine unavailable/)).toBeDefined();
  expect(ui.getByText(/three · Unconfirmed/)).toBeDefined();
  expect(call.mock.calls.slice(1).map(([, input]) => input.taskId)).toEqual(["one", "two", "three"]);
  expect(call.mock.calls[1][1]).toMatchObject({ executor: "second", retry: false, backgroundOnly: true });
  fireEvent.click(ui.getByText("Close background queue"));
  expect(ui.queryByRole("checkbox")).toBeNull();
});
it("offers no submission for empty tasks, incompatible providers or failed discovery", async () => {
  const ui = render(<BackgroundQueue tasks={[]} />);
  fireEvent.click(ui.getByText("Queue tasks"));
  expect(ui.getByText(/Add a description/)).toBeDefined();
  fireEvent.click(ui.getByText("Close background queue"));
  ui.rerender(<BackgroundQueue tasks={jobs} />);
  call.mockResolvedValueOnce({ workers: [{ ...workers[0], github: "worker" }] });
  fireEvent.click(ui.getByText("Queue tasks"));
  expect(await ui.findByText(/No background worker/)).toBeDefined();
  fireEvent.click(ui.getByText("Close background queue"));
  call.mockRejectedValueOnce(Error("Probe failed"));
  fireEvent.click(ui.getByText("Queue tasks"));
  expect(await ui.findByText("Probe failed")).toBeDefined();
});
it("only reports readiness to close after every machine acknowledgement", async () => {
  call.mockResolvedValueOnce({ workers }).mockResolvedValueOnce({ confirmed: true });
  const ui = render(<BackgroundQueue tasks={jobs} />);
  fireEvent.click(ui.getByText("Queue tasks"));
  fireEvent.click((await ui.findAllByRole("checkbox"))[0]!);
  fireEvent.click(ui.getByText("Queue selected (1)"));
  expect(await ui.findByText(/You can close your laptop/)).toBeDefined();
});
