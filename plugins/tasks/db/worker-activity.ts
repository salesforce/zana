import { createHash } from "node:crypto";
import type { Task } from "./types";
import type { WorkerSummary } from "../shared/contract";

export function revision(task: Task, projectId: string) {
  return createHash("sha256")
    .update(JSON.stringify([task.key, task.title, task.description, projectId]))
    .digest("hex");
}

// Join through the current project link. Never expose a previous project's run.
export const workerJoin = `LEFT JOIN task_worker_runs w ON w.task_id = t.id
  AND w.worker_project = p.linked_bb_project_id`;
export const activeWorker = "w.phase IN ('queued', 'running')";

export interface WorkerRow {
  worker_project?: string;
  executor?: string;
  phase?: WorkerSummary["state"];
  kind?: WorkerSummary["kind"];
  stale?: number;
  revision?: string;
}

export function withWorker(task: Task, row: WorkerRow): Task {
  if (!row.executor || !row.phase || !row.worker_project) return task;
  return {
    ...task,
    worker: {
      executor: row.executor,
      state: row.phase,
      kind: row.kind ?? undefined,
      stale: !!row.stale || row.revision !== revision(task, row.worker_project),
    },
  };
}
