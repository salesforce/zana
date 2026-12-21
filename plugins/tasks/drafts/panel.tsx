import { useCallback, useEffect, useRef, useState } from "react";
import {
  useBbNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "../compat/app";
import type {
  PluginMessageDirectiveProps,
  PluginThreadPanelProps,
} from "../compat/server";
import { ULID_PATTERN } from "../shared/contract";
import { useTasksNavigation } from "../shell/routes";
import { TaskPicklist } from "../components/task-picklists";
import type { Executor } from "../workers";
import { Button } from "../vendor/shared-ui/components/ui/button";
import { Icon } from "../vendor/shared-ui/components/ui/icon";
import { PriorityIcon, StatusIcon } from "../views/list/icons";
import { PRIORITY_LABELS, STATUS_LABELS } from "../views/list/lib";
import type { TaskDraft, TaskDraftList, TaskDraftRpcContract } from "./contract";

export const TASK_DRAFTS_ACTION = "task-drafts";
export const TASK_DRAFTS_TITLE = "Task drafts";

const DRAFT_LIST_STATUS: Record<TaskDraft["state"], string> = {
  pending: "Needs review",
  created: "Task created",
  dismissed: "Draft dismissed",
};

type Scope = { projectId: string; threadId: string };
type Decision = "create" | "dismiss";
type Choice = Pick<Executor, "executor" | "version">;
type ReadState =
  | { kind: "loading" }
  | { kind: "error" }
  | ({ kind: "loaded" } & TaskDraftList);

function getDraftId(value: unknown): string | null {
  return typeof value === "string" && ULID_PATTERN.test(value) ? value : null;
}

function getEventField(payload: unknown, key: string): unknown {
  if (typeof payload !== "object" || payload === null) return undefined;
  return (payload as Record<string, unknown>)[key];
}

export function TaskDraftDirectiveCard({
  attributes,
  message,
}: PluginMessageDirectiveProps) {
  const navigate = useBbNavigate();
  const draftId = getDraftId(attributes.id);
  if (!draftId || !message.projectId || !message.threadId) return null;

  return (
    <Button
      type="button"
      variant="outline"
      className="my-3"
      onClick={() => {
        if (!navigate.openThreadPanel({
          actionId: TASK_DRAFTS_ACTION,
          title: TASK_DRAFTS_TITLE,
          threadId: message.threadId,
          params: { draftId },
        })) navigate.toThread(message.threadId);
      }}
    >
      <Icon name="ListTodo" />
      Review task draft
    </Button>
  );
}

function DraftReview({
  scope,
  dispatch,
  draft,
  destinations,
  deciding,
  decisionError,
  onDecide,
}: {
  scope: Scope;
  dispatch?: TaskDraft["dispatch"];
  draft: TaskDraft;
  destinations: TaskDraftList["destinations"];
  deciding: Decision | null;
  decisionError: boolean;
  onDecide: (decision: Decision, taskProjectId?: string, worker?: Choice) => void;
}) {
  const navigation = useTasksNavigation();
  const [destinationChoice, setDestinationChoice] = useState("");
  const destinationId = destinations.find((project) => project.id === destinationChoice)?.id
    ?? destinations.find((project) => project.id === draft.taskProjectId)?.id
    ?? (destinations.length === 1 ? destinations[0]?.id : undefined);
  const task = draft.task;
  const rpc = useRpc<TaskDraftRpcContract>();
  const [catalog, setCatalog] = useState<Executor[] | "loading" | "error">();
  const [selected, select] = useState("");
  const worker = Array.isArray(catalog) ? catalog.find(item => item.executor === selected) : undefined;
  async function discover() {
    setCatalog("loading");
    try {
      setCatalog(await rpc.call("desktop.taskDrafts.workers", scope));
    } catch {
      setCatalog("error");
    }
  }

  return (
    <section className="flex shrink-0 flex-col gap-4 rounded-lg border border-border bg-card p-4">
      <div>
        <h2 className="break-words text-base font-semibold">{draft.title}</h2>
        <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          {draft.priority !== "none" && <PriorityIcon priority={draft.priority} />}
          {PRIORITY_LABELS[draft.priority]}{draft.priority !== "none" && " priority"}
        </p>
      </div>
      {draft.description && (
        <p className="whitespace-pre-wrap break-words text-sm">{draft.description}</p>
      )}
      {draft.state === "pending" && (
        <>
          {destinations.length === 0 && (
            <div className="flex flex-col items-start gap-2">
              <p className="text-sm text-muted-foreground">
                Link a Tasks project to this Zana Project before creating a task.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => navigation.go({ kind: "all" })}
              >
                Open Tasks
                <Icon name="ArrowUpRight" />
              </Button>
            </div>
          )}
          {destinations.length === 1 && (
            <p className="break-words text-sm text-muted-foreground">
              Tasks project <strong className="font-medium text-foreground">{destinations[0]?.name}</strong>
            </p>
          )}
          {destinations.length > 1 && (
            <TaskPicklist
              ariaLabel="Tasks project"
              title="Tasks project"
              value={destinationId ?? ""}
              placeholder="Choose a Tasks project"
              onChange={setDestinationChoice}
              disabled={deciding !== null}
              options={destinations.map(project => ({ value: project.id, label: project.name }))}
            />
          )}
          {destinationId && draft.description.trim() && (
            <div className="flex min-w-0 flex-col gap-2 text-xs text-muted-foreground">
              {Array.isArray(catalog) ? catalog.length ? (
                <TaskPicklist
                  ariaLabel="Task worker"
                  title="Task worker"
                  value={selected}
                  onChange={select}
                  disabled={deciding !== null}
                  options={[{ value: "", label: "Choose a worker" }, ...catalog.map(item => ({
                    value: item.executor, label: item.name,
                  }))]}
                />
              ) : <span>No workers available. You can still create a task.</span> : (
                <Button variant="outline" disabled={catalog === "loading" || deciding !== null} onClick={() => void discover()}>
                  {catalog === "loading" ? "Finding workers…" : catalog === "error" ? "Retry finding workers" : "Choose a worker"}
                </Button>
              )}
              {worker && (
                <div className="space-y-1 break-words">
                  <p>{worker.executor} · {worker.enabled ? worker.scope : "Unavailable"}</p>
                  <p className="text-foreground">
                    {worker.github === "none" ? "Result only · No GitHub writes" :
                      worker.github === "host" ? "Zana publishes the draft PR" : "Worker publishes the PR"}
                  </p>
                  <p>Sends title and description. Runs unattended.</p>
                  <details>
                    <summary>{worker.paths.length} approved files</summary>
                    {worker.paths.map(path => <div key={path}>{path}</div>)}
                  </details>
                </div>
              )}
            </div>
          )}
          {decisionError && (
            <p role="alert" className="text-sm text-destructive">
              Couldn’t update the draft. Try again.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant={worker?.enabled ? "outline" : "default"}
              disabled={!destinationId || deciding !== null}
              onClick={() => onDecide("create", destinationId)}
            >
              {deciding === "create" ? "Creating task…" : "Create task"}
            </Button>
            {worker?.enabled && destinationId && (
              <Button disabled={deciding !== null} onClick={() => onDecide("create", destinationId, {
                executor: worker.executor, version: worker.version,
              })}>
                {worker.github === "none" ? "Create & run" : worker.github === "host" ? "Create & run · Open draft PR" : "Create & run · Open PR"}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={deciding !== null}
              onClick={() => onDecide("dismiss")}
            >
              {deciding === "dismiss" ? "Dismissing draft…" : "Dismiss draft"}
            </Button>
          </div>
        </>
      )}
      {draft.state === "dismissed" && (
        <p role="status" className="text-sm text-muted-foreground">Dismissed</p>
      )}
      {draft.state === "created" && (
        <div className="flex flex-col items-start gap-2">
          <p role="status" className="text-sm font-medium">Created</p>
          {dispatch === "submitted" && <p>Worker request sent. Open the task to track progress.</p>}
          {dispatch === "check_task" && <p role="alert">Task saved. Check the task for worker status before running again.</p>}
          {task && !task.deletedAt ? (
            <>
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <StatusIcon status={task.status} />
                {task.key} · {STATUS_LABELS[task.status]}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => navigation.go({ kind: "task", taskKey: task.key })}
              >
                Open task
                <Icon name="ArrowUpRight" />
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">The task is unavailable.</p>
          )}
        </div>
      )}
    </section>
  );
}

function ScopedTaskDrafts({
  projectId,
  threadId,
  initialDraftId,
  active,
}: Scope & { initialDraftId: string | null; active: boolean }) {
  const rpc = useRpc<TaskDraftRpcContract>();
  const connectionState = useRealtimeConnectionState();
  const requestVersion = useRef(0);
  const decidingRef = useRef(false);
  const activeRef = useRef(active);
  const previousConnection = useRef(connectionState);
  const [state, setState] = useState<ReadState>({ kind: "loading" });
  const [selectedId, setSelectedId] = useState(initialDraftId);
  const [deciding, setDeciding] = useState<Decision | null>(null);
  const [receipt, setReceipt] = useState<TaskDraft>();
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    if (!activeRef.current || decidingRef.current) return;
    const version = ++requestVersion.current;
    void rpc.call("desktop.taskDrafts.list", { projectId, threadId }).then(
      (data) => {
        if (requestVersion.current === version) setState({ kind: "loaded", ...data });
      },
      () => {
        if (requestVersion.current === version) setState({ kind: "error" });
      },
    );
  }, [rpc, projectId, threadId]);

  useEffect(() => {
    activeRef.current = active;
    if (!active) return;
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      activeRef.current = false;
      requestVersion.current += 1;
      window.removeEventListener("focus", refresh);
    };
  }, [active, refresh]);

  useEffect(() => {
    if (previousConnection.current !== "connected" && connectionState === "connected") refresh();
    previousConnection.current = connectionState;
  }, [connectionState, refresh]);

  useRealtime("task-drafts:changed", (payload) => {
    if (getEventField(payload, "projectId") === projectId &&
        getEventField(payload, "threadId") === threadId) refresh();
  });
  useRealtime("tasks:changed", (payload) => {
    const taskId = getEventField(payload, "taskId");
    if (state.kind === "loaded" &&
        state.drafts.some(({ task }) => task !== null && task.id === taskId)) refresh();
  });
  useRealtime("projects:changed", refresh);

  const decide = async (draftId: string, decision: Decision, taskProjectId?: string, worker?: Choice) => {
    if (decidingRef.current) return;
    decidingRef.current = true;
    requestVersion.current += 1;
    setDeciding(decision);
    setDecisionError(null);
    try {
      const draft = await rpc.call("desktop.taskDrafts.decide", {
        projectId, threadId, draftId, decision,
        ...(worker ? { worker } : {}),
        ...(taskProjectId === undefined ? {} : { taskProjectId }),
      });
      setReceipt(draft);
      setState((current) => current.kind === "loaded"
        ? { ...current, drafts: current.drafts.map((item) => item.id === draft.id ? draft : item) }
        : current);
    } catch {
      setDecisionError(draftId);
    } finally {
      decidingRef.current = false;
      setDeciding(null);
      refresh();
    }
  };

  const selectedDraft = state.kind === "loaded"
    ? state.drafts.find((draft) => draft.id === selectedId)
    : undefined;

  return (
    <>
      {state.kind === "loading" && (
        <p role="status" className="text-sm text-muted-foreground">Loading task drafts…</p>
      )}
      {state.kind === "error" && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">Couldn’t load task drafts.</p>
          <Button type="button" variant="outline" size="sm" onClick={refresh}>Retry</Button>
        </div>
      )}
      {state.kind === "loaded" && (
        <>
          {state.drafts.length === 0 && !selectedId ? (
            <div className="space-y-1 text-sm">
              <p>No task drafts in this thread yet.</p>
              <p className="text-muted-foreground">Ask this thread to draft a task for review.</p>
            </div>
          ) : state.drafts.length > 0 && (
            <ul className="max-h-40 shrink-0 overflow-y-auto rounded-lg border border-border">
              {state.drafts.map((draft) => (
                <li key={draft.id} className="flex items-center justify-between gap-2 border-b border-border px-2 py-1 last:border-b-0">
                  <Button
                    type="button"
                    variant="ghost"
                    aria-pressed={draft.id === selectedId}
                    className="h-auto min-h-9 min-w-0 flex-1 justify-start whitespace-normal break-words text-left"
                    onClick={() => setSelectedId(draft.id)}
                    disabled={deciding !== null}
                  >
                    {draft.title}
                  </Button>
                  <span className="shrink-0 pr-1 text-xs text-muted-foreground">{DRAFT_LIST_STATUS[draft.state]}</span>
                </li>
              ))}
            </ul>
          )}
          {selectedDraft ? (
            <DraftReview
              key={selectedDraft.id}
              scope={{ projectId, threadId }}
              dispatch={receipt?.id === selectedDraft.id ? receipt.dispatch : undefined}
              draft={selectedDraft}
              destinations={state.destinations}
              deciding={deciding}
              decisionError={decisionError === selectedDraft.id}
              onDecide={(decision, taskProjectId, worker) => void decide(selectedDraft.id, decision, taskProjectId, worker)}
            />
          ) : selectedId && (
            <p role="status" className="text-sm text-muted-foreground">
              This draft is unavailable in this thread.
            </p>
          )}
        </>
      )}
    </>
  );
}

export function TaskDraftsPanel({
  projectId,
  threadId,
  params,
  active = true,
}: PluginThreadPanelProps) {
  const initialDraftId = getDraftId(getEventField(params, "draftId"));
  return (
    <div className="bb-tasks flex h-full min-w-0 flex-col gap-4 overflow-y-auto p-4">
      <h1 className="text-lg font-semibold">{TASK_DRAFTS_TITLE}</h1>
      {projectId && threadId ? (
        <ScopedTaskDrafts
          key={JSON.stringify([projectId, threadId, initialDraftId])}
          projectId={projectId}
          threadId={threadId}
          initialDraftId={initialDraftId}
          active={active}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Open a Zana Project thread to review its task drafts.</p>
      )}
    </div>
  );
}
