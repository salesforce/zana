import {
  PopoverPicklist,
  type PopoverPicklistProps,
} from "@zana-ai/zcc-ui/popover-picklist";
import type { ReactNode } from "react";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  type Project,
  type TaskPriority,
  type TaskStatus,
} from "../shared/contract.js";
import { PriorityIcon, StatusIcon } from "../views/list/icons.js";
import { PRIORITY_LABELS, STATUS_LABELS } from "../views/list/lib.js";

export function TaskPicklist<T extends string>(props: PopoverPicklistProps<T>) {
  return (
    <PopoverPicklist<T> searchable={props.options.length > 6} {...props} />
  );
}

type FieldProps<T extends string> = {
  value: T;
  onChange: (value: T) => void;
  className?: string;
};

// The menu can be portaled outside the Tasks panel. Scope its icon utilities there too.
function option<T extends string>(value: T, label: string, icon: ReactNode) {
  return {
    value,
    label,
    content: (
      <span className="bb-tasks flex items-center gap-2">
        {icon}
        <span className="truncate">{label}</span>
      </span>
    ),
  };
}

const statuses = TASK_STATUSES.map((value) =>
  option(value, STATUS_LABELS[value], <StatusIcon status={value} />),
);
const priorities = TASK_PRIORITIES.map((value) =>
  option(value, PRIORITY_LABELS[value], <PriorityIcon priority={value} />),
);

export function StatusPicklist(props: FieldProps<TaskStatus>) {
  return (
    <TaskPicklist
      {...props}
      ariaLabel="Status"
      options={statuses}
      triggerIcon={<StatusIcon status={props.value} />}
    />
  );
}

export function PriorityPicklist(props: FieldProps<TaskPriority>) {
  return (
    <TaskPicklist
      {...props}
      ariaLabel="Priority"
      options={priorities}
      triggerIcon={<PriorityIcon priority={props.value} />}
    />
  );
}

function projectIcon(project: Project) {
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-sm"
      style={{ backgroundColor: project.color }}
    />
  );
}

export function ProjectPicklist({
  projects,
  ...props
}: FieldProps<string> & { projects: readonly Project[] }) {
  const current = projects.find((project) => project.id === props.value);
  return (
    <TaskPicklist
      {...props}
      ariaLabel="Project"
      placeholder="Project"
      searchPlaceholder="Search projects…"
      options={projects.map((project) =>
        option(project.id, project.name, projectIcon(project)),
      )}
      triggerIcon={current && projectIcon(current)}
    />
  );
}
