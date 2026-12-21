import { WorkerBadge, useWorkerFilter } from "../../components/worker-activity.js";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  type Label,
  type Task,
  type TaskStatus,
  type TaskThread,
} from "../../shared/contract.js";
import {
  useTaskPages,
  useTasksRpc,
} from "../../shell/data.js";
import { useTasksNavigation } from "../../shell/routes.js";
import { NewTaskDialog } from "../manage/new-task-dialog.js";
import {
  applyBoardMove,
  BOARD_STATUSES,
  dropIndexForPointer,
  dropNeighborsForIndex,
  visibleBoardStatuses,
} from "./drop-position.js";
import { PriorityIcon, StatusIcon } from "./icons.js";
import { useLabels, useTaskListMeta } from "../list/data.js";
import { STATUS_LABELS } from "../list/lib.js";
import { Button } from "../../components/button.js";
import { DelayedLoading } from "../../vendor/shared-ui/components/ui/delayed-loading";
import { Icon } from "../../vendor/shared-ui/components/ui/icon";
import { Skeleton } from "../../vendor/shared-ui/components/ui/skeleton";
import { cn } from "../../vendor/shared-ui/lib/utils";

const DRAG_THRESHOLD_PX = 5;

interface BoardCardMeta {
  workingThreads: TaskThread[];
  activeThreadCount: number;
  attachmentCount: number;
  subDone: number;
  subTotal: number;
}

interface BoardData {
  tasks: Task[];
  labelsById: Map<string, Label>;
  metaByTaskId: Map<string, BoardCardMeta>;
}

const EMPTY_META: BoardCardMeta = {
  workingThreads: [],
  activeThreadCount: 0,
  attachmentCount: 0,
  subDone: 0,
  subTotal: 0,
};

type ColumnMap = Record<TaskStatus, Task[]>;

function groupColumns(tasks: readonly Task[]): ColumnMap {
  const columns: ColumnMap = {
    backlog: [],
    todo: [],
    in_progress: [],
    in_review: [],
    done: [],
    canceled: [],
  };
  for (const task of tasks) columns[task.status].push(task);
  return columns;
}

interface DragState {
  taskId: string;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  width: number;
  overStatus: TaskStatus | null;
  dropIndex: number;
}

function WorkingAgentsChip({ threads, count }: { threads: TaskThread[]; count: number }) {
  if (count === 0) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 font-medium text-success">
      <span
        aria-hidden
        className="size-1.5 shrink-0 animate-pulse rounded-full bg-success"
      />
      <span className="truncate">
        {count === 1
          ? threads[0]?.presetName ?? "Agent"
          : `${count} agents`}
      </span>
    </span>
  );
}

interface TaskCardProps {
  task: Task;
  labelsById: Map<string, Label>;
  meta: BoardCardMeta;
  ghost?: boolean;
  dragging?: boolean;
  cardRef?: (element: HTMLDivElement | null) => void;
  onPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onClick?: () => void;
}

function TaskCard({
  task,
  labelsById,
  meta,
  ghost = false,
  dragging = false,
  cardRef,
  onPointerDown,
  onClick,
}: TaskCardProps) {
  const labels = task.labelIds
    .map((labelId) => labelsById.get(labelId))
    .filter((label): label is Label => label !== undefined);
  return (
    <div
      ref={cardRef}
      data-task-key={task.key}
      role={ghost ? undefined : "button"}
      tabIndex={ghost ? undefined : 0}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick?.();
        }
      }}
      onPointerDown={onPointerDown}
      onClick={onClick}
      className={cn(
        "shrink-0 rounded-lg border border-border bg-card px-2.5 py-2 shadow-2xs select-none",
        ghost
          ? "rotate-2 shadow-md"
          : "cursor-pointer hover:border-input focus-visible:ring-2 focus-visible:ring-ring",
        onPointerDown && "touch-none",
        dragging && "opacity-40",
      )}
    >
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <span className="tabular-nums">{task.key}</span>
        <WorkingAgentsChip
          threads={meta.workingThreads}
          count={meta.activeThreadCount}
        />
      </div>
      <div className="mt-1 line-clamp-2 text-sm leading-snug font-medium">
        {task.title}
      </div>
      {task.worker && (
        <div className="mt-2 flex">
          <WorkerBadge worker={task.worker} />
        </div>
      )}
      {(task.priority !== "none" ||
        labels.length > 0 ||
        meta.subTotal > 0 ||
        meta.attachmentCount > 0) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {task.priority !== "none" && (
            <PriorityIcon priority={task.priority} />
          )}
          {labels.map((label) => (
            <span
              key={label.id}
              className="flex items-center gap-1 rounded-md border border-border px-1.5 text-2xs text-muted-foreground"
            >
              <span
                aria-hidden
                className="size-1.5 rounded-full"
                style={{ backgroundColor: label.color }}
              />
              {label.name}
            </span>
          ))}
          {meta.subTotal > 0 ? (
            <span className="flex items-center gap-0.5 text-2xs text-muted-foreground">
              <Icon name="GitBranch" className="size-3" />
              {meta.subDone}/{meta.subTotal}
            </span>
          ) : null}
          {meta.attachmentCount > 0 ? (
            <Icon
              name="Paperclip"
              className="size-3 text-muted-foreground"
              aria-label={`${meta.attachmentCount} attachments`}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

function BoardSkeleton() {
  return (
    <DelayedLoading>
      <div className="flex h-full items-start gap-3 overflow-x-auto p-4">
        {BOARD_STATUSES.map((status) => (
          <div
            key={status}
            className="flex w-[230px] shrink-0 flex-col gap-2 p-1"
          >
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-20 w-full rounded-lg" />
            <Skeleton className="h-20 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
          </div>
        ))}
      </div>
    </DelayedLoading>
  );
}

interface BoardViewProps {
  projectId: string;
}

export function BoardView({ projectId }: BoardViewProps) {
  const rpc = useTasksRpc();
  const navigation = useTasksNavigation();
  const activity = useWorkerFilter(projectId);
  const [search, setSearch] = useState({ projectId, text: "" });
  const query = projectId === search.projectId ? search.text : "";
  const filtering = activity.filtered || !!query.trim();
  const pages = useTaskPages(
    {
      projectId,
      parentTaskId: null,
      workerFilter: activity.value,
      search: query.trim(),
    },
    [projectId, activity.value.executor, activity.value.group, query.trim()],
    ["tasks:changed", "projects:changed"],
  );
  const labels = useLabels([projectId]);
  const metadata = useTaskListMeta(pages.data);
  const data = useMemo<BoardData | undefined>(
    () =>
      pages.data
        ? {
            tasks: pages.data,
            labelsById: new Map(
              (labels.data ?? []).map((label) => [label.id, label]),
            ),
            metaByTaskId: new Map(
              [...(metadata.data ?? [])].map(([id, value]) => [
                id,
                {
                  workingThreads: value.activeThreads,
                  activeThreadCount:
                    value.activeThreadCount ?? value.activeThreads.length,
                  attachmentCount: value.attachmentCount ?? 0,
                  subDone: value.subDone ?? 0,
                  subTotal: value.subTotal ?? 0,
                },
              ]),
            ),
          }
        : undefined,
    [pages.data, labels.data, metadata.data],
  );
  const board = { ...pages, data };

  const [columns, setColumns] = useState<ColumnMap | undefined>(undefined);
  useEffect(() => {
    setColumns(undefined);
  }, [projectId]);
  useEffect(() => {
    if (board.data) setColumns(groupColumns(board.data.tasks));
  }, [pages.data]);
  const columnsRef = useRef(columns);
  columnsRef.current = columns;

  const [drag, setDrag] = useState<DragState | null>(null);
  const [quickAddStatus, setQuickAddStatus] = useState<TaskStatus | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (boardRef.current) boardRef.current.scrollLeft = 0;
  }, [projectId, activity.value.executor, activity.value.group, query.trim()]);
  const columnRefs = useRef(new Map<TaskStatus, HTMLDivElement>());
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const findDropTarget = (
    x: number,
    y: number,
    draggedTaskId: string,
  ): { status: TaskStatus; index: number } | null => {
    const current = columnsRef.current;
    if (!current) return null;
    const boardRect = boardRef.current?.getBoundingClientRect();
    if (
      boardRect &&
      (y < boardRect.top - 24 ||
        y > boardRect.bottom + 24 ||
        x < boardRect.left ||
        x > boardRect.right)
    ) {
      return null;
    }
    for (const status of visibleBoardStatuses(current)) {
      const columnElement = columnRefs.current.get(status);
      if (!columnElement) continue;
      const rect = columnElement.getBoundingClientRect();
      if (x < rect.left - 6 || x > rect.right + 6) continue;
      const centers = current[status]
        .filter((task) => task.id !== draggedTaskId)
        .map((task) => {
          const cardElement = cardRefs.current.get(task.id);
          if (!cardElement) return Number.NEGATIVE_INFINITY;
          const cardRect = cardElement.getBoundingClientRect();
          return cardRect.top + cardRect.height / 2;
        });
      return { status, index: dropIndexForPointer(centers, y) };
    }
    return null;
  };

  const commitDrop = (
    taskId: string,
    toStatus: TaskStatus,
    dropIndex: number,
  ) => {
    const current = columnsRef.current;
    if (!current) return;
    const neighbors = dropNeighborsForIndex(
      current[toStatus].map((task) => task.id),
      taskId,
      dropIndex,
    );
    setColumns(applyBoardMove(current, taskId, toStatus, dropIndex));
    void rpc
      .call("boardMove", {
        taskId,
        status: toStatus,
        beforeTaskId: neighbors.beforeTaskId,
        afterTaskId: neighbors.afterTaskId,
        authorName: "You",
      })
      .then(
        (result) => {
          if (!result.ok) board.refresh();
        },
        () => board.refresh(),
      );
  };

  const handleCardPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    task: Task,
  ) => {
    if (event.button !== 0 || dragCleanupRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const start = {
      x: event.clientX,
      y: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
    };
    let active = false;

    const updateDrag = (moveEvent: PointerEvent) => {
      const target = findDropTarget(
        moveEvent.clientX,
        moveEvent.clientY,
        task.id,
      );
      setDrag({
        taskId: task.id,
        x: moveEvent.clientX,
        y: moveEvent.clientY,
        offsetX: start.offsetX,
        offsetY: start.offsetY,
        width: start.width,
        overStatus: target?.status ?? null,
        dropIndex: target?.index ?? 0,
      });
    };

    const onMove = (moveEvent: PointerEvent) => {
      if (!active) {
        const distance = Math.hypot(
          moveEvent.clientX - start.x,
          moveEvent.clientY - start.y,
        );
        if (distance < DRAG_THRESHOLD_PX) return;
        active = true;
      }
      moveEvent.preventDefault();
      updateDrag(moveEvent);
    };
    const finish = (upEvent: PointerEvent | null) => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      if (!active) return;
      if (upEvent) {
        const target = findDropTarget(
          upEvent.clientX,
          upEvent.clientY,
          task.id,
        );
        if (target) commitDrop(task.id, target.status, target.index);
      }
      setDrag(null);
      suppressClickRef.current = true;
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    };
    const onUp = (upEvent: PointerEvent) => finish(upEvent);
    const onCancel = () => finish(null);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    dragCleanupRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  };

  const openTask = (task: Task) => {
    if (suppressClickRef.current) return;
    navigation.go({ kind: "task", taskKey: task.key });
  };

  if (columns === undefined) {
    if (board.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">
          <p>Failed to load the board: {board.error}</p>
          <Button variant="outline" size="sm" onClick={board.refresh}>
            Retry
          </Button>
        </div>
      );
    }
    return <BoardSkeleton />;
  }

  const labelsById = board.data?.labelsById ?? new Map<string, Label>();
  const metaByTaskId =
    board.data?.metaByTaskId ?? new Map<string, BoardCardMeta>();
  const ghostTask = drag
    ? Object.values(columns)
        .flat()
        .find((task) => task.id === drag.taskId)
    : undefined;

  const renderColumn = (status: TaskStatus) => {
    const cards = columns[status];
    const isDragOver = drag !== null && drag.overStatus === status;
    const remaining = drag
      ? cards.filter((task) => task.id !== drag.taskId)
      : cards;
    const indicatorBeforeTaskId = isDragOver
      ? (remaining[drag.dropIndex]?.id ?? null)
      : undefined;
    const indicator = (
      <div
        key="drop-indicator"
        className="h-0.5 shrink-0 rounded-full bg-primary"
      />
    );
    const children: ReactNode[] = [];
    for (const task of cards) {
      if (task.id === indicatorBeforeTaskId) children.push(indicator);
      children.push(
        <TaskCard
          key={task.id}
          task={task}
          labelsById={labelsById}
          meta={metaByTaskId.get(task.id) ?? EMPTY_META}
          dragging={drag?.taskId === task.id}
          cardRef={(element) => {
            if (element) cardRefs.current.set(task.id, element);
            else cardRefs.current.delete(task.id);
          }}
          onPointerDown={
            filtering || pages.isLoading || !pages.data
              ? undefined
              : (event) => handleCardPointerDown(event, task)
          }
          onClick={() => openTask(task)}
        />,
      );
    }
    if (indicatorBeforeTaskId === null) children.push(indicator);

    return (
      <div key={status} className="flex max-h-full w-[230px] shrink-0 flex-col">
        <div className="flex items-center gap-1.5 px-1 pb-2 text-sm font-semibold">
          <StatusIcon status={status} />
          <span>{STATUS_LABELS[status]}</span>
          <span className="font-normal text-muted-foreground">
            {cards.length}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto size-6 text-muted-foreground"
            aria-label={`New ${STATUS_LABELS[status]} task`}
            onClick={() => setQuickAddStatus(status)}
          >
            <Icon name="Plus" className="size-3.5" />
          </Button>
        </div>
        <div
          ref={(element) => {
            if (element) columnRefs.current.set(status, element);
            else columnRefs.current.delete(status);
          }}
          data-board-column={status}
          className={cn(
            "flex min-h-16 flex-col gap-2 overflow-y-auto rounded-lg p-1",
            isDragOver &&
              "bg-surface-selected outline-2 outline-dashed outline-input",
          )}
        >
          {children}
        </div>
      </div>
    );
  };

  const empty =
    !pages.isLoading && !pages.error && !pages.data?.length && filtering;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-hairline px-3 py-2">
        {activity.bar(pages.workerCounts, true)}
        <label className="flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-surface-recessed-solid px-2 py-1 focus-within:ring-1 focus-within:ring-ring">
          <Icon name="Search" className="size-3.5 text-muted-foreground" />
          <input
            aria-label="Search board"
            type="search"
            placeholder="Find a task"
            value={query}
            onChange={(event) =>
              setSearch({ projectId, text: event.target.value })
            }
            className="min-w-0 w-40 bg-transparent text-sm outline-none"
          />
        </label>
      </div>
      {filtering && !empty && (
        <span className="px-4 pt-2 text-xs text-muted-foreground">
          Clear filters to reorder tasks
        </span>
      )}
      {empty && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
          No tasks match these filters
          <Button
            variant="outline"
            onClick={() => {
              activity.clear();
              setSearch({ projectId, text: "" });
            }}
          >
            Clear filters
          </Button>
        </div>
      )}
      <div
        ref={boardRef}
        className={cn(
          "min-h-0 flex-1 items-start gap-3 overflow-x-auto p-4",
          empty ? "hidden" : "flex",
          drag !== null && "cursor-grabbing",
        )}
      >
        {pages.data &&
          visibleBoardStatuses(columns)
            .filter((status) => !filtering || columns[status].length > 0)
            .map(renderColumn)}
        {pages.hasMore ? (
          <Button
            variant="outline"
            className="shrink-0"
            disabled={pages.isLoadingMore}
            onClick={() => void pages.loadMore()}
          >
            {pages.isLoadingMore ? "Loading tasks…" : "Load more tasks"}
          </Button>
        ) : null}
        {pages.error ? <p role="alert">{pages.error}</p> : null}
        {drag && ghostTask ? (
          <div
            className="pointer-events-none fixed z-50"
            style={{
              left: drag.x - drag.offsetX,
              top: drag.y - drag.offsetY,
              width: drag.width,
            }}
          >
            <TaskCard
              task={ghostTask}
              labelsById={labelsById}
              meta={metaByTaskId.get(ghostTask.id) ?? EMPTY_META}
              ghost
            />
          </div>
        ) : null}
        <NewTaskDialog
          open={quickAddStatus !== null}
          onOpenChange={(open) => {
            if (!open) setQuickAddStatus(null);
          }}
          projectId={projectId}
          defaultStatus={quickAddStatus ?? undefined}
        />
      </div>
    </div>
  );
}
