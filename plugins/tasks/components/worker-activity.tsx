import { useState } from "react";
import type {
  WorkerCounts,
  WorkerFilter,
  WorkerSummary,
} from "../shared/contract.js";
import { Button } from "./button.js";
import { TaskPicklist } from "./task-picklists.js";

type Group = NonNullable<WorkerFilter["group"]>;
const groups = ["active", "results", "blocked", "cancelled"] as const;
const labels = {
  active: "Active",
  results: "Results",
  blocked: "Blocked",
  cancelled: "Cancelled",
};
const tones = {
  active: "text-primary",
  results: "text-success",
  blocked: "text-warning",
  cancelled: "text-muted-foreground",
};
export const resultLabels = {
  patch: "Patch ready",
  report: "Report ready",
  pr: "PR ready",
  no_changes: "No changes",
};

export function WorkerBadge({ worker }: { worker?: WorkerSummary }) {
  if (!worker) return null;
  const { state, kind, executor, stale } = worker;
  const group =
    state === "succeeded"
      ? "results"
      : state === "queued" || state === "running"
        ? "active"
        : state;
  const label =
    state === "running"
      ? "Running"
      : state === "queued"
        ? "Queued"
        : kind
          ? resultLabels[kind]
          : labels[group];
  return (
    <span
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs"
      title={
        executor + " · " + label + (stale ? " · Earlier task revision" : "")
      }
    >
      <span
        className={
          "inline-flex shrink-0 items-center gap-1.5 font-medium " +
          (stale ? tones.blocked : tones[group])
        }
      >
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
        {stale
          ? group === "active"
            ? label + " · Earlier"
            : "Earlier result"
          : label}
      </span>
      <span className="truncate text-muted-foreground">{executor}</span>
    </span>
  );
}

export function useWorkerFilter(scope: string) {
  const [saved, set] = useState<{ scope: string; value: WorkerFilter }>();
  const value = saved?.scope === scope ? saved.value : {};
  const filtered = !!(value.executor || value.group);
  return {
    value,
    filtered,
    clear: () => set(undefined),
    bar: (counts?: WorkerCounts[], inline = false) => (
      <WorkerFilters
        inline={inline}
        counts={counts ?? []}
        value={value}
        onChange={(next) => set({ scope, value: next })}
      />
    ),
  };
}

function WorkerFilters({
  counts,
  value,
  onChange,
  inline,
}: {
  inline: boolean;
  counts: WorkerCounts[];
  value: WorkerFilter;
  onChange: (next: WorkerFilter) => void;
}) {
  const { executor, group } = value;
  if (!counts.length && !executor && !group) return null;
  const options = new Set(counts.map((c) => c.executor));
  if (executor) options.add(executor);
  const total = (key: Group) =>
    counts.reduce(
      (sum, item) =>
        !executor || item.executor === executor ? sum + item[key] : sum,
      0,
    );
  return (
    <div
      role="group"
      aria-label="Worker activity"
      className={
        "flex min-w-0 flex-wrap items-center gap-1 " +
        (inline ? "" : "shrink-0 border-b border-border-hairline px-3 py-2")
      }
    >
      <TaskPicklist
        className="tasks-compact-field min-w-0 max-w-56"
        ariaLabel="Filter by worker"
        value={executor ?? "all"}
        onChange={(id) =>
          onChange({ ...value, executor: id === "all" ? undefined : id })
        }
        options={[
          { value: "all", label: "All workers" },
          ...Array.from(options, (id) => ({ value: id, label: id })),
        ]}
      />
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={!group}
        onClick={() => onChange({ executor })}
      >
        All
      </Button>
      {groups.map((key) => {
        const n = total(key);
        if (!n && group !== key) return null;
        return (
          <Button
            key={key}
            size="sm"
            variant="ghost"
            aria-pressed={group === key}
            onClick={() =>
              onChange({ executor, group: group === key ? undefined : key })
            }
          >
            <span
              aria-hidden
              className={"size-1.5 rounded-full bg-current " + tones[key]}
            />
            {labels[key]}{" "}
            <span className="tabular-nums text-muted-foreground">{n}</span>
          </Button>
        );
      })}
      {(executor || group) && (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Clear worker filters"
          className="ml-auto"
          onClick={() => onChange({})}
        >
          Clear
        </Button>
      )}
    </div>
  );
}
