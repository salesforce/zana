import { useState } from "react";
import { CalendarDays, SlidersHorizontal, Tag } from "lucide-react";
import type {
  Label,
  Project,
  Task,
  TaskPriority,
  TaskStatus,
} from "../../shared/contract.js";
import {
  StatusPicklist,
  PriorityPicklist,
} from "../../components/task-picklists.js";
import type { Preset } from "../../shared/contract.js";
import { errorMessage } from "../../shared/errors.js";
import { useTasksQuery, useTasksRpc } from "../../shell/data.js";
import { formatDueDate } from "./meta.js";
import { DUE_DATE_PRESETS, localIsoDate } from "../list/lib.js";
import { DispatchControl } from "./threads.js";
import { DEFAULT_COLOR } from "../manage/shared.js";
import { BbProjectLinkPicker } from "../manage/bb-project-link.js";
import type { BbProjectOption } from "../../shared/contract.js";
import { Button } from "../../components/button.js";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../../vendor/shared-ui/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../vendor/shared-ui/components/ui/popover";
import { Icon } from "../../vendor/shared-ui/components/ui/icon";
import { cn } from "../../vendor/shared-ui/lib/utils";

export interface TaskPropertyUpdate {
  status?: TaskStatus;
  priority?: TaskPriority;
  dueDate?: string | null;
  labelIds?: string[];
}

interface TaskPropertiesProps {
  task: Task;
  project: Project | undefined;
  labels: Label[] | undefined;
  onUpdate: (update: TaskPropertyUpdate) => void;
}

function LabelChip({ label }: { label: Label }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-0.5 text-2xs text-muted-foreground">
      <span
        aria-hidden
        className="size-1.5 rounded-full"
        style={{ backgroundColor: label.color }}
      />
      {label.name}
    </span>
  );
}

function DueDateMenu({
  task,
  onUpdate,
  triggerClassName,
}: {
  task: Task;
  onUpdate: (update: TaskPropertyUpdate) => void;
  triggerClassName: string;
}) {
  const [open, setOpen] = useState(false);
  const pick = (dueDate: string | null) => {
    onUpdate({ dueDate });
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={triggerClassName}>
          <CalendarDays size={15} aria-hidden="true" />
          <span>
            {task.dueDate ? formatDueDate(task.dueDate) : "Set due date"}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-52 p-2">
        <div className="flex flex-col">
          {DUE_DATE_PRESETS.map(([label, days]) => (
            <button
              key={label}
              type="button"
              className="flex items-center justify-between rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
              onClick={() => pick(localIsoDate(days))}
            >
              {label}
              <span className="text-xs text-muted-foreground">
                {formatDueDate(localIsoDate(days))}
              </span>
            </button>
          ))}
          <input
            type="date"
            aria-label="Due date"
            className="mt-1 h-7 rounded-md border border-input bg-transparent px-2 text-sm text-foreground"
            value={task.dueDate ?? ""}
            onChange={(event) => {
              if (event.target.value) pick(event.target.value);
            }}
          />
          {task.dueDate ? (
            <button
              type="button"
              className="mt-1 flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              onClick={() => pick(null)}
            >
              <Icon name="X" className="size-3.5" />
              Remove due date
            </button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function LabelsMenu({
  task,
  labels,
  onUpdate,
  children,
}: {
  task: Task;
  labels: Label[] | undefined;
  onUpdate: (update: TaskPropertyUpdate) => void;
  children: React.ReactNode;
}) {
  const rpc = useTasksRpc();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);

  const toggle = (labelId: string) => {
    const next = task.labelIds.includes(labelId)
      ? task.labelIds.filter((id) => id !== labelId)
      : [...task.labelIds, labelId];
    onUpdate({ labelIds: next });
  };

  const createLabel = async (name: string) => {
    if (!name || creating) return;
    setCreating(true);
    try {
      const { label } = await rpc.call("createLabel", {
        projectId: task.projectId,
        name,
        color: DEFAULT_COLOR,
      });
      onUpdate({ labelIds: [...task.labelIds, label.id] });
      setQuery("");
    } finally {
      setCreating(false);
    }
  };

  const labelList = labels ?? [];
  return (
    <Popover onOpenChange={(open) => open || setQuery("")}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-56 p-0" align="start">
        <Command>
          <CommandInput
            placeholder="Add labels…"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            <CommandEmpty
              className={query.trim() !== "" ? "p-1 text-left" : undefined}
            >
              {query.trim() !== "" ? (
                <button
                  type="button"
                  disabled={creating}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                  onClick={() => void createLabel(query.trim())}
                >
                  <Icon name="Plus" className="size-3.5" />
                  Create “{query.trim()}”
                </button>
              ) : (
                "No labels in this project."
              )}
            </CommandEmpty>
            {labels !== undefined && labelList.length === 0 ? (
              <CommandGroup>
                <CommandItem
                  disabled={creating}
                  onSelect={() => {
                    const name = query.trim();
                    if (name) void createLabel(name);
                  }}
                >
                  <Icon name="Plus" className="size-3.5" />
                  New label{query.trim() ? ` “${query.trim()}”` : "…"}
                </CommandItem>
              </CommandGroup>
            ) : null}
            {labelList.length > 0 ? (
              <CommandGroup>
                {labelList.map((label) => (
                  <CommandItem
                    key={label.id}
                    value={label.name}
                    onSelect={() => toggle(label.id)}
                  >
                    <span
                      aria-hidden
                      className="size-2.5 rounded-full"
                      style={{ backgroundColor: label.color }}
                    />
                    <span className="flex-1">{label.name}</span>
                    {task.labelIds.includes(label.id) ? (
                      <Icon name="Check" className="size-3.5" />
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function DispatchTarget({
  project,
  bbProjects,
  onError,
  children,
}: {
  project: Project;
  bbProjects: readonly BbProjectOption[];
  onError: (message: string) => void;
  children: React.ReactNode;
}) {
  const rpc = useTasksRpc();
  const [selection, setSelection] = useState(project.linkedBbProjectId);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await rpc.call("updateProject", {
        projectId: project.id,
        linkedBbProjectId: selection,
      });
    } catch (error) {
      onError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <BbProjectLinkPicker
        value={selection}
        onChange={setSelection}
        disabled={saving}
        bbProjects={bbProjects}
        noneLabel={
          project.linkedBbProjectId ? "Unlink" : "Link a Zana project…"
        }
      />
      {selection === project.linkedBbProjectId ? (
        children
      ) : (
        <>
          <span className="text-xs text-muted-foreground">
            Applies to all tasks in {project.name}.
          </span>
          <div className="flex justify-end gap-1.5">
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => setSelection(project.linkedBbProjectId)}
            >
              Cancel
            </Button>
            <Button disabled={saving} onClick={() => void save()}>
              {selection === null ? "Unlink" : "Save"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function TaskFields({
  task,
  onUpdate,
}: Pick<TaskPropertiesProps, "task" | "onUpdate">) {
  const className = "tasks-compact-field";
  return (
    <>
      <StatusPicklist
        value={task.status}
        className={className}
        onChange={(status) => {
          if (status !== task.status) onUpdate({ status });
        }}
      />
      <PriorityPicklist
        value={task.priority}
        className={className}
        onChange={(priority) => {
          if (priority !== task.priority) onUpdate({ priority });
        }}
      />
      <DueDateMenu
        task={task}
        onUpdate={onUpdate}
        triggerClassName={cn("launch-model-picker-trigger", className)}
      />
    </>
  );
}

export function TaskProperties({
  task,
  project,
  labels,
  presets,
  onUpdate,
  onError,
  expanded,
  toggle,
}: TaskPropertiesProps & {
  presets: Preset[] | undefined;
  onError: (message: string) => void;
  expanded: boolean;
  toggle: () => void;
}) {
  const taskLabels = (labels ?? []).filter((label) =>
    task.labelIds.includes(label.id),
  );
  const bbProjects = useTasksQuery(
    async (query) => (await query.call("listBbProjects")).bbProjects,
    ["projects:changed"],
  );
  return (
    <>
      <div className="tasks-detail-inline-properties mb-4 flex flex-wrap items-center gap-2">
        <TaskFields task={task} onUpdate={onUpdate} />
        {taskLabels.map((label) => (
          <LabelChip key={label.id} label={label} />
        ))}
        <LabelsMenu task={task} labels={labels} onUpdate={onUpdate}>
          <Button variant="outline" aria-label="Edit labels">
            <Tag size={15} aria-hidden="true" />
            {taskLabels.length ? "Edit labels" : "Add label"}
          </Button>
        </LabelsMenu>
        <Button
          variant="ghost"
          className="ml-auto"
          aria-label="Run settings"
          title="Run settings"
          aria-expanded={expanded}
          onClick={toggle}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
        </Button>
      </div>
      {expanded && project && (
        <section className="mb-3 rounded-lg border border-border p-4">
          <h3 className="mb-2 text-sm font-semibold">
            Dispatch target · {project.name}
          </h3>
          <DispatchTarget
            key={JSON.stringify([project.id, project.linkedBbProjectId])}
            project={project}
            bbProjects={bbProjects.data ?? []}
            onError={onError}
          >
            <DispatchControl
              taskId={task.id}
              presets={presets}
              onError={onError}
              align="start"
              className="max-w-full"
            />
          </DispatchTarget>
        </section>
      )}
    </>
  );
}
