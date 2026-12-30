// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { makeTask } from "../../test-fixtures";
import { WorkerControl, useWorkerPanel } from "./worker-control";

const rpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../compat/app", () => ({ useRpc: () => rpc }));
afterEach(() => { cleanup(); rpc.call.mockReset(); });
const worker = { executor: "example/test", version: "1", name: "Example", github: "none",
  paths: [], scope: "Remote repository", enabled: true, background: { destination: "Host B" } };
const task = makeTask({ id: "first", description: "Test the queue" });
function Control({task, onError}: {task: ReturnType<typeof makeTask>; onError: (message: string) => void}) {
  const status = useWorkerPanel(task, "dev");
  return <WorkerControl task={task} onError={onError} expanded status={status} setExpanded={()=>{}} verify={()=>{}}/>;
}
const run = { executor: worker.executor, runId: "one", state: "queued", destination: "Host B", position: 2 };
it("shows an unconfirmed receipt, then the machine position and confirmed cancellation request", async () => {
  let state: object | undefined;
  rpc.call.mockImplementation(async (method) => {
    if (method === "workerPanel") return { workers: [worker], run: state };
    if (method === "runWorker") state = { ...run, confirmed: false, offline: true };
    if (method === "cancelWorker") state = { ...run, confirmed: true, cancelRequested: true };
  });
  const ui = render(<Control task={task} onError={vi.fn()} />);
  fireEvent.click(await ui.findByText("Queue on Host B"));
  expect(await ui.findByText(/Awaiting machine confirmation.*Position 2.*Offline/)).toBeDefined();
  fireEvent.click(ui.getByText("Cancel run"));
  expect(await ui.findByText(/Saved on machine.*Cancellation requested/)).toBeDefined();
  expect(rpc.call).toHaveBeenCalledWith("cancelWorker", { taskId: "first", runId: "one" });
});

it("resumes only a paused queue and surfaces failed requests", async () => {
  rpc.call.mockImplementation(async (method) => {
    if (method === "workerPanel") return { workers: [], run: { ...run, paused: true, confirmed: true } };
    throw Error("Original machine unavailable");
  });
  const onError = vi.fn();
  const ui = render(<Control task={task} onError={onError} />);
  fireEvent.click(await ui.findByText("Resume machine queue"));
  await waitFor(() => expect(onError).toHaveBeenCalledWith("Original machine unavailable"));
  expect(rpc.call).toHaveBeenCalledWith("resumeWorker", { taskId: "first", runId: "one" });
});

it("reloads after a successful resume and clears the paused state without dispatching again", async () => {
  let paused = true;
  rpc.call.mockImplementation(async method => {
    if (method === "resumeWorker") { paused = false; return { requested: true }; }
    if (method === "workerPanel") return { workers: [worker], run: {
      ...run, confirmed: true, paused, state: paused ? "queued" : "running",
    } };
    throw Error("Unexpected dispatch");
  });
  const onError = vi.fn();
  const ui = render(<Control task={task} onError={onError} />);
  fireEvent.click(await ui.findByText("Resume machine queue"));
  await waitFor(() => expect(ui.queryByText("Resume machine queue")).toBeNull());
  expect(ui.getByText(/Host B · Saved on machine/).textContent).not.toContain("Position");
  expect(rpc.call).toHaveBeenCalledWith("resumeWorker", { taskId: "first", runId: "one" });
  expect(onError).not.toHaveBeenCalled();
});
