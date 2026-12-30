import { useEffect, useState } from "react";
import { useRpc, UrlLink } from "../../compat/app";
import { TaskPicklist } from "../../components/task-picklists";
import { resultLabels } from "../../components/worker-activity";
import {
  CircleCheck,
  CircleDashed,
  CircleAlert,
  FileDiff,
  FileText,
  RotateCcw,
  MessageSquare,
} from "lucide-react";
import { formatRelativeTime } from "./meta";
import { PatchReview } from "./patch-review";
import { Button } from "../../components/button";
import { Icon } from "../../vendor/shared-ui/components/ui/icon";
import type { Task } from "../../shared/contract";
import type { Panel } from "../../workers";
import { errorMessage } from "../../shared/errors";

export function useWorkerPanel(task: Task, target?: string | null) {
  const rpc = useRpc();
  const [snapshot, setSnapshot] = useState<{
    target: string;
    updatedAt: string;
    panel: Panel;
  }>();
  const panel =
    snapshot &&
    snapshot.target === target &&
    snapshot.updatedAt === task.updatedAt
      ? snapshot.panel
      : undefined;
  const [unavailable, setUnavailable] = useState(false);
  const [refresh, reload] = useState(0);
  const run = panel?.run;
  const active = !!run && !run.result;
  useEffect(() => {
    if (!target) return;
    const projectId = target;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = (await rpc.call("workerPanel", {
          taskId: task.id,
        })) as Panel;
        if (live) {
          setSnapshot({
            target: projectId,
            updatedAt: task.updatedAt,
            panel: next,
          });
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
  }, [rpc, task.id, task.updatedAt, target, refresh, active]);
  return {
    panel,
    unavailable: !!target && unavailable,
    reload: () => reload((v) => v + 1),
  };
}

export function WorkerControl({
  task,
  onError,
  status,
  expanded,
  setExpanded,
  verify,
  conversation,
  requestChanges,
}: {
  requestChanges?: () => void;
  conversation?: () => void;
  task: Task;
  onError: (message: string) => void;
  status: ReturnType<typeof useWorkerPanel>;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
  verify: () => void;
}) {
  const rpc = useRpc();
  const [selected, select] = useState("");
  const [busy, setBusy] = useState(false);
  const { panel, unavailable, reload } = status;
  const run = panel?.run;
  const active = !!run && !run.result;
  const workers = panel?.workers ?? [];
  const worker =
    workers.find(
      (item) =>
        item.executor === (active ? run.executor : selected || run?.executor),
    ) ?? workers[0];
  if (!worker && !run && !unavailable) return null;
  const github = worker?.github;
  const blocked =
    !worker?.enabled ||
    !task.description.trim() ||
    ["done", "canceled"].includes(task.status);
  async function act() {
    setBusy(true);
    try {
      if (active)
        await rpc.call("cancelWorker", { taskId: task.id, runId: run.runId });
      else if (worker)
        await rpc.call("runWorker", {
          taskId: task.id,
          executor: worker.executor,
          version: worker.version,
          updatedAt: task.updatedAt,
          retry: !!run?.result,
        });
      setExpanded(false);
      reload();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const output = run?.result;
  const success = run?.state === "succeeded" && !run.stale;
  const heading = run?.stale
    ? "Earlier result"
    : success && task.status === "done"
      ? "Completed"
      : output?.kind
        ? resultLabels[output.kind]
        : run &&
          {
            queued: "Queued",
            running: "Running",
            cancelled: "Cancelled",
            blocked: "Blocked",
            succeeded: "Completed",
          }[run.state];
  const Status = success ? CircleCheck : active ? CircleDashed : CircleAlert;
  return (
    <div
      className="flex min-w-0 flex-col gap-2 text-sm"
      style={{ overflowWrap: "anywhere" }}
    >
      {unavailable && (
        <div role="alert" className="text-warning">
          Worker status unavailable.{" "}
          <Button variant="ghost" size="sm" onClick={reload}>
            Refresh
          </Button>
        </div>
      )}
      {run && (
        <div
          role="status"
          className="tasks-result"
          data-tone={
            success ? "success" : active && !run.stale ? "active" : "warning"
          }
        >
          <div className="tasks-result-heading">
            <Status aria-hidden="true" />
            <strong>{heading}</strong>
            <span className="tasks-result-meta" title={run.executor}>
              {workers.find((item) => item.executor === run.executor)?.name ||
                run.executor}
              {!!run.started && (
                <>
                  {" "}
                  · Started{" "}
                  {formatRelativeTime(new Date(run.started).toISOString())}
                </>
              )}
            </span>
          </div>
          {active && run.destination && (
            <div className="text-muted-foreground">
              {run.destination} ·{" "}
              {run.confirmed
                ? "Saved on machine"
                : "Awaiting machine confirmation"}
              {run.position && run.state === "queued"
                ? " · Position " + run.position
                : ""}
              {run.offline && " · Offline, showing last known status"}
              {run.cancelRequested && " · Cancellation requested"}
            </div>
          )}
          {active && run.paused && (
            <div className="flex flex-col gap-1 text-warning">
              Queue paused. Confirm the remote process has stopped and the
              machine is ready before resuming pending jobs.
              <Button
                variant="outline"
                disabled={busy || run.stale || run.offline}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await rpc.call("resumeWorker", {
                      taskId: task.id,
                      runId: run.runId,
                    });
                    reload();
                  } catch (error) {
                    onError(errorMessage(error));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Resume machine queue
              </Button>
            </div>
          )}
          {run.stale && (
            <div className="text-warning">Earlier task revision</div>
          )}
          {output?.summary &&
            (!output.kind || output.summary !== resultLabels[output.kind]) && (
              <p className="tasks-result-summary max-h-48 overflow-y-auto">
                {output.summary}
              </p>
            )}
          <div className="tasks-result-actions">
            {output?.kind === "report" && (
              <Button onClick={verify}>
                <FileText aria-hidden="true" />
                View report
              </Button>
            )}
            {output?.url && (
              <UrlLink
                href={output.url}
                className="btn primary tasks-button"
                target="_blank"
                rel="noopener noreferrer"
              >
                <FileDiff aria-hidden="true" />
                View changes
              </UrlLink>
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
            {conversation && (
              <Button variant="outline" onClick={conversation}>
                <MessageSquare aria-hidden="true" />
                Conversation
              </Button>
            )}
            {output && requestChanges && (
              <Button variant="outline" onClick={requestChanges}>
                Request changes
              </Button>
            )}
            {active && (
              <Button
                disabled={busy || unavailable || !!run.cancelRequested}
                variant="outline"
                onClick={() => void act()}
              >
                {busy
                  ? "Sending…"
                  : run.cancelRequested
                    ? "Cancellation requested"
                    : "Cancel run"}
              </Button>
            )}
            {worker &&
              !active &&
              !expanded &&
              !["done", "canceled"].includes(task.status) && (
                <Button variant="ghost" onClick={() => setExpanded(true)}>
                  <RotateCcw aria-hidden="true" />
                  Run again
                </Button>
              )}
          </div>
          {output && (
            <div className="tasks-result-proof">
              {output.verified && !run.stale && (
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="CircleCheck" className="size-4 text-success" />{" "}
                  Worker reported checks passed
                </span>
              )}
              {!output.verified && !run.stale && (
                <span className="text-muted-foreground">
                  {output.verified === false
                    ? "Result unverified"
                    : "No check status reported"}
                </span>
              )}
              {!!output.changed?.length && (
                <span>
                  {output.changed.length}{" "}
                  {output.changed.length === 1 ? "file" : "files"} changed
                </span>
              )}
              <Button variant="ghost" className="ml-auto" onClick={verify}>
                Verification <Icon name="ChevronRight" className="size-3.5" />
              </Button>
            </div>
          )}
          {run.delivery === "unconfirmed" && (
            <div>Thread delivery unconfirmed</div>
          )}
        </div>
      )}
      {worker && !active && expanded && (
        <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-4 text-xs">
          <h3 className="text-sm font-semibold">Run with worker</h3>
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
          {["done", "canceled"].includes(task.status) && (
            <span>Reopen this task before running it again.</span>
          )}
          <Button
            className="self-start"
            variant={run ? "outline" : "default"}
            disabled={busy || unavailable || blocked}
            onClick={() => void act()}
          >
            {busy
              ? "Sending…"
              : worker.background && !output
                ? "Queue on " + worker.background.destination
                : (output ? "Run again" : "Run") +
                  (github === "none"
                    ? " for result"
                    : github === "host"
                      ? " & open draft PR"
                      : " & open PR")}
          </Button>
        </section>
      )}
    </div>
  );
}
