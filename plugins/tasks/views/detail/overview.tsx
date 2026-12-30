import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import {
  ChevronRight,
  CircleCheck,
  FileDiff,
  FileText,
  ListChecks,
  ListFilter,
  MessagesSquare,
  MessageSquare,
} from "lucide-react";
import * as Tabs from "@radix-ui/react-tabs";
import { UrlLink, useBbNavigate } from "../../compat/app";
import { Button } from "../../components/button";
import { TaskPicklist } from "../../components/task-picklists";
import type {
  DisplayComment,
  Task,
  TaskPullRequest,
  TaskThread,
} from "../../shared/contract";
import type { Panel } from "../../workers";
import {
  type ComposerHandle,
  TaskActivity,
  useActivityFeed,
} from "../activity/task-activity";
import { STATUS_LABELS } from "../list/lib";
import { formatRelativeTime, isActiveThread, StatusIcon } from "./meta";
import { TaskProperties } from "./rail";
import { useWorkerPanel, WorkerControl } from "./worker-control";

function AgentUpdate({
  task,
  latest,
  threads,
  pullRequests,
  openSettings,
  requestChanges,
  onTab,
}: {
  onTab: (tab: string) => void;
  task: Task;
  latest?: DisplayComment;
  threads: TaskThread[];
  pullRequests?: TaskPullRequest[];
  openSettings?: () => void;
  requestChanges?: () => void;
}) {
  const navigate = useBbNavigate();
  const active = threads.filter(isActiveThread);
  const threadId =
    latest?.threadTitle != null
      ? latest.threadId
      : !latest && threads.length === 1
        ? threads[0]?.threadId
        : null;
  const pullRequest = threadId
    ? pullRequests?.find((pr) => pr.threadIds.includes(threadId))
    : undefined;
  const ready = task.status === "todo" || task.status === "backlog";
  const canConfigure = ready && !active.length && !!openSettings;
  const completed = task.status === "done" && !active.length;
  const canceled = task.status === "canceled";
  const summary =
    latest?.body ||
    (latest
      ? "Agent posted an attachment."
      : active.length
        ? "Waiting for the next agent update."
        : ready
          ? "Review the description and choose an agent or worker to run this task."
          : canceled
            ? "This task was canceled. Reopen it from Status to continue work."
            : "No agent update recorded.");
  return (
    <section
      aria-label="Task summary"
      className="tasks-result"
      data-tone={completed ? "success" : canceled ? "neutral" : "active"}
    >
      <div className="tasks-result-heading">
        {completed ? (
          <CircleCheck aria-hidden="true" />
        ) : (
          <StatusIcon status={task.status} className="size-4" />
        )}
        <strong>{completed ? "Completed" : STATUS_LABELS[task.status]}</strong>
        <span className="tasks-result-meta">
          {latest
            ? (latest.presetName || latest.provider?.name || "Agent") + " · "
            : "Updated "}
          {formatRelativeTime(latest?.createdAt ?? task.updatedAt)}
        </span>
      </div>
      {active.map((thread) => (
        <div className="mt-2 text-xs font-medium text-primary" key={thread.id}>
          {thread.presetName} · {thread.liveStatus}
        </div>
      ))}
      <p className="tasks-result-summary line-clamp-4">{summary}</p>
      {(threadId || canConfigure || canceled) && (
        <div className="tasks-result-actions">
          {pullRequest && (
            <UrlLink
              href={pullRequest.url}
              target="_blank"
              rel="noopener noreferrer"
              title={pullRequest.title}
              className="btn primary tasks-button"
            >
              <FileDiff aria-hidden="true" /> View changes · #
              {pullRequest.number}
            </UrlLink>
          )}
          {threadId && (
            <Button
              variant={pullRequest || canConfigure ? "outline" : "default"}
              onClick={() => navigate.toThread(threadId)}
            >
              <MessageSquare aria-hidden="true" />
              Conversation
            </Button>
          )}

          {requestChanges && (
            <Button variant="outline" onClick={requestChanges}>
              Request changes
            </Button>
          )}
          {canceled && (
            <Button variant="outline" onClick={() => onTab("Description")}>
              <FileText aria-hidden="true" />
              View description
            </Button>
          )}
          {canConfigure && <Button onClick={openSettings}>Run task</Button>}
        </div>
      )}
      {latest && (
        <div className="tasks-result-proof">
          <span className="inline-flex items-center gap-1.5">
            <MessagesSquare size={15} aria-hidden="true" />
            Latest agent update
          </span>
          <Button
            variant="ghost"
            className="ml-auto"
            onClick={() => onTab("Verification")}
          >
            Verification <ChevronRight size={14} aria-hidden="true" />
          </Button>
        </div>
      )}
    </section>
  );
}

function Verification({
  run,
  latest,
  unavailable,
}: {
  run?: Panel["run"];
  latest?: DisplayComment;
  unavailable: boolean;
}) {
  const output = run?.result;
  return (
    <section className="space-y-3 text-sm">
      {unavailable && (
        <p className="text-warning">
          Worker status unavailable. Any saved details may be out of date.
        </p>
      )}
      {run && (
        <>
          <h3 className="font-semibold">
            Worker verification · {run.executor}
          </h3>
          {run.stale && <p className="text-warning">Earlier task revision</p>}
          <p>
            {!output
              ? "Waiting for the worker result."
              : output.verified === true
                ? "Worker reported that checks passed."
                : output.verified === false
                  ? "Worker did not verify the result."
                  : "The worker supplied no check status."}
          </p>
          {output?.kind === "report" && output.summary && (
            <p className="whitespace-pre-wrap leading-relaxed">
              {output.summary}
            </p>
          )}
          {output?.profile && <p>Profile · {output.profile}</p>}
          {output?.base && (
            <p>
              Base · <code>{output.base}</code>
            </p>
          )}
          {!!output?.changed?.length && (
            <details>
              <summary className="cursor-pointer">
                {output.changed.length}{" "}
                {output.changed.length === 1 ? "file" : "files"} changed
              </summary>
              {output.changed.map((path) => (
                <div key={path} className="mt-1 font-mono text-xs">
                  {path}
                </div>
              ))}
            </details>
          )}
        </>
      )}
      {!run && !unavailable && (
        <p className="text-muted-foreground">No worker checks recorded.</p>
      )}
      {latest?.body && (
        <>
          <h3 className="font-semibold">
            Latest agent update · {formatRelativeTime(latest.createdAt)}
          </h3>
          <p className="whitespace-pre-wrap leading-relaxed">{latest.body}</p>
        </>
      )}
    </section>
  );
}

type OverviewProps = Omit<
  ComponentProps<typeof TaskProperties>,
  "expanded" | "toggle"
> & {
  threads: TaskThread[];
  pullRequests?: TaskPullRequest[];
  children: ReactNode;
  tab: string;
  onTab: (value: string) => void;
};

export function TaskOverview({
  children,
  threads,
  pullRequests,
  tab,
  onTab,
  ...props
}: OverviewProps) {
  const { task, project, onError } = props;
  const navigate = useBbNavigate();
  const feed = useActivityFeed(task.id);
  const latest = feed.data?.findLast(
    (entry) => entry.comment.kind === "agent",
  )?.comment;
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState("all");
  const composer = useRef<ComposerHandle>(null);
  const requestChanges =
    latest?.threadId &&
    latest.threadTitle != null &&
    (task.status === "done" || task.status === "in_review")
      ? () => {
          setFilter("all");
          onTab("Activity");
          composer.current?.requestChanges();
        }
      : undefined;
  const toggle = () => setExpanded((value) => !value);
  const status = useWorkerPanel(task, project?.linkedBbProjectId);
  const run = status.panel?.run;
  const loadingWorker =
    !!project?.linkedBbProjectId && !status.panel && !status.unavailable;
  const loading = loadingWorker || (!feed.data && feed.isLoading);
  return (
    <>
      <TaskProperties {...props} expanded={expanded} toggle={toggle} />
      <WorkerControl
        key={project?.linkedBbProjectId}
        task={task}
        status={status}
        expanded={expanded}
        setExpanded={setExpanded}
        verify={() => onTab("Verification")}
        requestChanges={requestChanges}
        conversation={
          task.sourceThreadId
            ? () => navigate.toThread(task.sourceThreadId!)
            : undefined
        }
        onError={onError}
      />
      {!run && loading && (
        <p role="status" className="py-3 text-sm text-muted-foreground">
          Loading task activity…
        </p>
      )}
      {!run && !loading && (
        <AgentUpdate
          task={task}
          latest={latest}
          threads={threads}
          pullRequests={pullRequests}
          onTab={onTab}
          openSettings={expanded ? undefined : toggle}
          requestChanges={requestChanges}
        />
      )}
      <Tabs.Root value={tab} onValueChange={onTab}>
        <div className="tasks-section-bar">
          <Tabs.List aria-label="Task details" className="tasks-detail-tabs">
            <Tabs.Trigger value="Activity">
              <MessagesSquare aria-hidden="true" />
              Activity
            </Tabs.Trigger>
            <Tabs.Trigger value="Description">
              <FileText aria-hidden="true" />
              Description
            </Tabs.Trigger>
            <Tabs.Trigger value="Verification">
              <ListChecks aria-hidden="true" />
              Verification
            </Tabs.Trigger>
          </Tabs.List>
          {tab === "Activity" && (
            <TaskPicklist
              className="tasks-compact-field tasks-feed-filter"
              triggerIcon={<ListFilter aria-hidden="true" size={15} />}
              ariaLabel="Filter activity"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All activity" },
                { value: "comments", label: "Comments" },
                { value: "system", label: "System events" },
              ]}
            />
          )}
        </div>
        {/* Preserve drafts, undo history and staged uploads across tab changes. */}
        <Tabs.Content value="Activity" forceMount hidden={tab !== "Activity"}>
          <TaskActivity
            taskId={task.id}
            feed={feed}
            filter={filter}
            composerRef={composer}
            onPosted={() => {
              if (filter === "system") setFilter("all");
            }}
          />
        </Tabs.Content>
        <Tabs.Content
          value="Description"
          forceMount
          hidden={tab !== "Description"}
        >
          {children}
        </Tabs.Content>
        <Tabs.Content value="Verification">
          {loadingWorker ? (
            <p role="status">Loading worker checks…</p>
          ) : (
            <Verification
              run={run}
              latest={latest}
              unavailable={status.unavailable}
            />
          )}
        </Tabs.Content>
      </Tabs.Root>
    </>
  );
}
