import { useState } from "react";
import { useRpc } from "../../compat/app";
import { Button } from "../../components/button";
import { TaskPicklist } from "../../components/task-picklists";
import type { Task } from "../../shared/contract";
import { errorMessage } from "../../shared/errors";
import type { Executor, Panel } from "../../workers";

export function BackgroundQueue({ tasks }: { tasks: Task[] }) {
  const rpc = useRpc();
  const [open, setOpen] = useState(false);
  const [workers, setWorkers] = useState<Executor[]>([]);
  const [selected, select] = useState("");
  const [chosen, choose] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, report] = useState("");
  const [receipts, show] = useState<string[]>([]);
  const worker = workers.find(item => item.executor === selected);
  const candidates = tasks.filter(task =>
    ["todo", "backlog"].includes(task.status) && task.description.trim() && !task.worker);
  const batch = candidates.filter(task => chosen.includes(task.id));

  async function toggle() {
    setOpen(!open);
    if (open) return;
    report("");
    show([]);
    choose([]);
    setWorkers([]);
    if (!candidates.length) {
      report("Add a description to an unassigned Todo or Backlog task. Retry earlier runs from task details.");
      return;
    }
    setBusy(true);
    try {
      const panel = await rpc.call("workerPanel", { taskId: candidates[0]!.id }) as Panel;
      const available = panel.workers.filter(item => item.background && item.enabled && item.github === "none");
      setWorkers(available);
      select(available[0]?.executor ?? "");
      if (!available.length) report("No background worker available. Check this Project’s machine and installed workers.");
    } catch (e) { report(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function submit() {
    if (!worker || !batch.length || busy) return;
    setBusy(true);
    show([]);
    report("Keep Zana open until the machine confirms each task.");
    const results: string[] = [];
    let saved = 0;
    for (const task of batch) {
      try {
        const run = await rpc.call("runWorker", {
          taskId: task.id, executor: worker.executor, version: worker.version,
          updatedAt: task.updatedAt, retry: false, backgroundOnly: true,
        }) as Panel["run"];
        if (run?.confirmed || run?.result?.state === "succeeded") {
          saved++;
          results.push(task.key + " · Saved");
        } else {
          results.push(task.key + " · " + (run?.result?.summary ?? "Unconfirmed. Check task details."));
        }
      } catch (e) { results.push(task.key + " · " + errorMessage(e)); }
      show([...results]);
    }
    report(saved + " of " + batch.length + " saved on " + worker.background!.destination +
      (saved === batch.length ? ". You can close your laptop." : ". Check unconfirmed tasks before retrying."));
    choose([]);
    setBusy(false);
  }

  return (
    <div className="max-h-[45%] shrink-0 overflow-y-auto border-b border-border px-3 py-1 text-xs">
      <Button variant="ghost" size="sm" aria-expanded={open} disabled={busy}
        onClick={() => void toggle()}>{open ? "Close background queue" : "Queue tasks"}</Button>
      {open && <div className="flex flex-col gap-2 py-2">
        {worker && <>
          <TaskPicklist ariaLabel="Background worker" value={worker.executor}
            onChange={value => { if (!busy) select(value); }}
            options={workers.map(item => ({ value: item.executor, label: item.name + " · " + item.background!.destination }))} />
          <span>{worker.scope}</span>
          <span className="text-muted-foreground">Sends titles and descriptions in list order. One at a time, independent checkouts, no publication.</span>
          {candidates.map(task => <label key={task.id} className="flex items-center gap-2">
            <input type="checkbox" disabled={busy} checked={chosen.includes(task.id)}
              onChange={event => choose(event.target.checked ? [...chosen, task.id] : chosen.filter(id => id !== task.id))} />
            {task.key} · {task.title}
          </label>)}
          <Button disabled={busy || !batch.length} onClick={() => void submit()}>
            {busy ? "Submitting…" : "Queue selected (" + batch.length + ")"}
          </Button>
        </>}
        <div role="status">{notice || (busy ? "Checking workers…" : "")}</div>
        {receipts.map(line => <div key={line}>{line}</div>)}
      </div>}
    </div>
  );
}
