import { useEffect, useState } from "react";
import { useRpc, UrlLink } from "../../compat/app";
import { TaskPicklist } from "../../components/task-picklists";
import { resultLabels, WorkerBadge } from "../../components/worker-activity";
import { PatchReview } from "./patch-review";
import { Button } from "../../components/button";
import type { Task } from "../../shared/contract";
import type { Panel } from "../../workers";
import { errorMessage } from "../../shared/errors";

export function WorkerControl({
  task,
  onError,
  compact,
}: {
  task: Task;
  onError: (message: string) => void;
  compact?: boolean;
}) {
  const rpc = useRpc();
  const [panel, setPanel] = useState<Panel>();
  const [selected, select] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, reload] = useState(0);
  const [expanded, expand] = useState(false);
  const run = panel?.run;
  const active = !!run && !run.result;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = (await rpc.call("workerPanel", {
          taskId: task.id,
        })) as Panel;
        if (live) {
          setPanel(next);
          setUnavailable(false);
        }
      } catch {
        if (live) setUnavailable(true);
      }
      if (live) timer = setTimeout(load, active ? 4000 : 30000);
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rpc, task.id, task.updatedAt, refresh, active]);
  const workers = panel?.workers ?? [];
  const worker =
    workers.find(
      (item) =>
        item.executor === (active ? run.executor : selected || run?.executor),
    ) ?? workers[0];
  if (!worker && !run) return null;
  const github = worker?.github;
  const blocked =
    !worker?.enabled ||
    !task.description.trim() ||
    ["done", "canceled"].includes(task.status);
  async function act() {
    setBusy(true);
    try {
      if (active) await rpc.call("cancelWorker", { taskId: task.id, runId: run.runId });
      else if (worker)
        await rpc.call("runWorker", {
          taskId: task.id,
          executor: worker.executor,
          version: worker.version,
          updatedAt: task.updatedAt,
          retry: !!run?.result,
        });
      reload((v) => v + 1);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const output = run?.result;
  const content = (
    <div
      className="flex min-w-0 flex-col gap-2 text-xs"
      style={{ overflowWrap: "anywhere" }}
    >
      {unavailable && (
        <div role="alert" className="text-warning">
          Worker status unavailable.{" "}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => reload((v) => v + 1)}
          >
            Refresh
          </Button>
        </div>
      )}
      {run && (
        <div
          role="status"
          className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-2.5"
        >
          <WorkerBadge
            worker={{
              executor: run.executor,
              state: run.state,
              kind: output?.kind,
              stale: !!run.stale,
            }}
          />
          {active && run.destination && (
            <div className="text-muted-foreground">
              {run.destination} · {run.confirmed ? "Saved on machine" : "Awaiting machine confirmation"}
              {run.position && run.state === "queued" ? " · Position " + run.position : ""}
              {run.offline && " · Offline, showing last known status"}
              {run.cancelRequested && " · Cancellation requested"}
            </div>
          )}
          {active && run.paused && (
            <div className="flex flex-col gap-1 text-warning">
              Queue paused. Confirm the remote process has stopped and the machine is ready before resuming pending jobs.
              <Button variant="outline" disabled={busy || run.stale || run.offline}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await rpc.call("resumeWorker", { taskId: task.id, runId: run.runId });
                    reload(v => v + 1);
                  } catch (error) { onError(errorMessage(error)); }
                  finally { setBusy(false); }
                }}>Resume machine queue</Button>
            </div>
          )}
          {run.stale && (
            <div className="text-warning">Earlier task revision</div>
          )}
          {active && run.started && (
            <span className="text-muted-foreground">
              Started{" "}
              {new Date(run.started).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          )}
          {output?.verified && (
            <div className="font-medium text-success">Checks passed</div>
          )}
          {!!output?.changed?.length && (
            <details>
              <summary className="cursor-pointer">
                {output.changed.length}{" "}
                {output.changed.length === 1 ? "file" : "files"} changed
              </summary>
              {output.changed.map((path) => (
                <div
                  className="mt-1 font-mono text-muted-foreground"
                  key={path}
                >
                  {path}
                </div>
              ))}
            </details>
          )}
          {output?.summary &&
            (!output.kind || output.summary !== resultLabels[output.kind]) && (
              <p className="max-h-48 overflow-y-auto whitespace-pre-wrap">
                {output.summary}
              </p>
            )}
          {output?.url && (
            <UrlLink href={output.url}>Review pull request ↗</UrlLink>
          )}
          {output?.diff && (
            <PatchReview
              key={run.runId}
              diff={output.diff}
              title={task.key + " · " + task.title}
              description={[
                run.executor,
                output.base && "Base " + output.base.slice(0, 10),
                output.profile,
                output.verified && "Checks passed",
              ]
                .filter(Boolean)
                .join(" · ")}
              stale={run.stale}
              onError={onError}
            />
          )}
          {run.delivery === "unconfirmed" && (
            <div>Thread delivery unconfirmed</div>
          )}
        </div>
      )}
      {worker && !active && (
        <>
          {run && (
            <span className="mt-1 border-t border-border pt-2 text-muted-foreground">
              Next run
            </span>
          )}
          <TaskPicklist
            ariaLabel="Task worker"
            title={worker.name}
            className="w-full min-w-0"
            value={worker.executor}
            onChange={select}
            options={workers.map((item) => ({
              value: item.executor,
              label: item.name,
            }))}
          />
          <span className="text-muted-foreground">
            {worker.executor}
            {!worker.enabled && " · Unavailable"}
          </span>
          <span className="font-medium">
            {github === "none"
              ? "Result only · No GitHub writes"
              : github === "host"
                ? "Zana publishes the draft PR"
                : "Worker publishes the PR"}
          </span>
          <span className="text-muted-foreground">{worker.scope}</span>
          {worker.enabled && (
            <>
              <details>
                <summary>{worker.paths.length} approved files</summary>
                {worker.paths.map((path) => (
                  <div key={path}>{path}</div>
                ))}
              </details>
              <span className="text-muted-foreground">
                {task.description.trim()
                  ? "Sends title and description. Runs unattended."
                  : "Add a plan and acceptance criteria in the description."}
              </span>
            </>
          )}
        </>
      )}
      {(worker || active) && (
        <Button
          variant={run ? "outline" : "default"}
          disabled={busy || unavailable || (active ? !!run.cancelRequested : blocked)}
          onClick={() => void act()}
        >
          {busy
            ? "Sending…"
            : active
              ? run.cancelRequested ? "Cancellation requested" : "Cancel run"
              : worker?.background && !output ? "Queue on " + worker.background.destination
              : (output ? "Run again" : "Run") +
                (github === "none"
                  ? " for result"
                  : github === "host"
                    ? " & open draft PR"
                    : " & open PR")}
        </Button>
      )}
    </div>
  );
  if (compact)
    return (
      <div className="w-full">
        <Button
          variant="outline"
          onClick={() => expand(!expanded)}
          aria-expanded={expanded}
        >
          Worker {run?.state}
        </Button>
        {expanded && content}
      </div>
    );
  return (
    <section className="mt-4 min-w-0">
      <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">
        Run with worker
      </h3>
      {content}
    </section>
  );
}
