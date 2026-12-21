import type { z } from "zod";
import type { BbPluginApi } from "../compat/server";
import type { TasksStore } from "../db";
import { createUlid } from "../db/store";
import type {
  decideTaskDraftSchema,
  proposeTaskDraftSchema,
  TaskDraft,
  TaskDraftList,
  taskDraftScopeSchema,
} from "./contract";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;
type Scope = z.infer<typeof taskDraftScopeSchema>;
type Proposal = z.infer<typeof proposeTaskDraftSchema>;
type Decision = z.infer<typeof decideTaskDraftSchema>;
type Destination = TaskDraftList["destinations"][number];

const MAX_PENDING_PER_THREAD = 20;
const MAX_PENDING_TOTAL = 1_024;
const MAX_DECIDED_PER_THREAD = 80;
const MAX_DECIDED_TOTAL = 2_048;
const MAX_DESTINATIONS = 100;
const PENDING_RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;

interface DraftRow {
  id: string;
  title: string;
  description: string;
  priority: TaskDraft["priority"];
  task_project_id: string | null;
  state: TaskDraft["state"];
  created_at: string;
  task_key: string | null;
  task_id: string | null;
  task_title: string;
  task_status: NonNullable<TaskDraft["task"]>["status"];
}

function toDraft(row: DraftRow): TaskDraft {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    priority: row.priority,
    taskProjectId: row.task_project_id,
    state: row.state,
    createdAt: row.created_at,
    task: row.task_id && row.task_key
      ? { id: row.task_id, key: row.task_key, title: row.task_title, status: row.task_status }
      : null,
  };
}

export function createTaskDraftStore(db: Database, tasks: TasksStore) {
  const draftSelect = `
    SELECT d.id, d.title, d.description, d.priority, d.task_project_id,
           d.state, d.created_at, t.id AS task_id, t.title AS task_title,
           t.status AS task_status, p.prefix || '-' || t.number AS task_key
    FROM task_drafts d
    LEFT JOIN projects p ON p.id = d.task_project_id AND p.linked_bb_project_id = d.source_project_id
    LEFT JOIN tasks t ON t.id = d.task_id AND t.project_id = p.id
    WHERE d.source_project_id = ? AND d.source_thread_id = ?
  `;
  const getRow = db.prepare<[string, string, string], DraftRow>(`${draftSelect} AND d.id = ?`);
  const listRows = db.prepare<[string, string, number], DraftRow>(`
    ${draftSelect}
    ORDER BY (d.state = 'pending') DESC, d.id DESC LIMIT ?
  `);
  const getDestinations = db.prepare<[string, number], Destination>(`
    SELECT id, name FROM projects WHERE linked_bb_project_id = ?
    ORDER BY name COLLATE NOCASE, id LIMIT ?
  `);
  const prunePending = db.prepare<[string]>(`
    DELETE FROM task_drafts WHERE state = 'pending' AND created_at < ?
  `);
  const samePendingDraft = db.prepare<[string, string, string | null, string, string, string], { id: string }>(`
    SELECT id FROM task_drafts WHERE source_project_id = ? AND source_thread_id = ?
    AND state = 'pending' AND task_project_id IS ? AND title = ? AND description = ? AND priority = ?
    LIMIT 1
  `);
  const insertDraft = db.prepare<[
    string, string, string, string | null, string, string, string, string,
    string, string, number, number,
  ]>(`
    INSERT INTO task_drafts (
      id, source_project_id, source_thread_id, task_project_id, title, description,
      priority, created_at, state
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'pending'
    WHERE NOT EXISTS (
      SELECT 1 FROM task_drafts WHERE source_project_id = ? AND source_thread_id = ?
      AND state = 'pending' LIMIT 1 OFFSET ?
    ) AND NOT EXISTS (
      SELECT 1 FROM task_drafts WHERE state = 'pending' LIMIT 1 OFFSET ?
    )
  `);
  const recordDecision = db.prepare<[TaskDraft["state"], string, string | null, string | null, string]>(`
    UPDATE task_drafts SET state = ?, decided_at = ?, task_id = ?, task_project_id = ?
    WHERE id = ?
  `);
  const pruneThreadDecisions = db.prepare<[string, string, string, number]>(`
    DELETE FROM task_drafts WHERE id IN (
      SELECT id FROM task_drafts WHERE source_project_id = ? AND source_thread_id = ?
      AND decided_at IS NOT NULL AND id <> ? ORDER BY decided_at DESC, id DESC LIMIT -1 OFFSET ?
    )
  `);
  const pruneAllDecisions = db.prepare<[string, number]>(`
    DELETE FROM task_drafts WHERE id IN (
      SELECT id FROM task_drafts WHERE decided_at IS NOT NULL AND id <> ?
      ORDER BY decided_at DESC, id DESC LIMIT -1 OFFSET ?
    )
  `);
  const recordOrigin = db.prepare<[string, string, string]>(`
    INSERT INTO task_draft_origins (task_id, source_project_id, source_thread_id) VALUES (?, ?, ?)
  `);
  const requireRow = (scope: Scope, draftId: string): DraftRow => {
    const row = getRow.get(scope.projectId, scope.threadId, draftId);
    if (!row) throw new Error("Task draft is unavailable in this thread");
    return row;
  };
  const requireDestination = (scope: Scope, destinationId: string) => {
    if (tasks.getProject(destinationId)?.linkedBbProjectId !== scope.projectId) {
      throw new Error("Choose a Tasks project linked to this Zana project");
    }
    return destinationId;
  };

  const propose = db.transaction((scope: Scope, proposal: Proposal) => {
    const now = Date.now();
    prunePending.run(new Date(now - PENDING_RETENTION_MS).toISOString());
    const destinationId = proposal.taskProjectId === undefined
      ? null
      : requireDestination(scope, proposal.taskProjectId);
    const { title, description = "", priority = "none" } = proposal;
    const duplicate = samePendingDraft.get(scope.projectId, scope.threadId, destinationId, title, description, priority);
    if (duplicate) return { id: duplicate.id, changed: false };
    const id = createUlid(now);
    const inserted = insertDraft.run(
      id, scope.projectId, scope.threadId, destinationId, title, description, priority, new Date(now).toISOString(),
      scope.projectId, scope.threadId, MAX_PENDING_PER_THREAD - 1, MAX_PENDING_TOTAL - 1,
    );
    if (!inserted.changes) throw new Error("Review existing task drafts before proposing more");
    return { id, changed: true };
  });

  const decide = db.transaction((input: Decision) => {
    const row = requireRow(input, input.draftId);
    const state = input.decision === "create" ? "created" : "dismissed";
    if (row.state === state) return { draft: toDraft(row), changed: false };
    if (row.state !== "pending") throw new Error("This task draft already has a decision");

    const task = input.decision === "create" ? createApprovedTask() : null;
    recordDecision.run(state, new Date().toISOString(), task?.id ?? null, task?.projectId ?? row.task_project_id, row.id);
    pruneThreadDecisions.run(input.projectId, input.threadId, row.id, MAX_DECIDED_PER_THREAD - 1);
    pruneAllDecisions.run(row.id, MAX_DECIDED_TOTAL - 1);
    return { draft: toDraft(requireRow(input, row.id)), changed: true };

    function createApprovedTask() {
      let destinationId = input.taskProjectId ?? row.task_project_id;
      if (destinationId === null) {
        const linked = getDestinations.all(input.projectId, 2);
        if (linked.length !== 1) throw new Error("Choose a Tasks project linked to this Zana project");
        destinationId = linked[0]!.id;
      }
      const created = tasks.createTask({
        projectId: requireDestination(input, destinationId),
        title: row.title,
        description: row.description,
        priority: row.priority,
      });
      recordOrigin.run(created.id, input.projectId, input.threadId);
      return created;
    }
  });

  return {
    propose,
    decide,
    list(scope: Scope): TaskDraftList {
      return {
        drafts: listRows.all(scope.projectId, scope.threadId, MAX_PENDING_PER_THREAD + MAX_DECIDED_PER_THREAD)
          .map(toDraft),
        destinations: getDestinations.all(scope.projectId, MAX_DESTINATIONS),
      };
    },
  };
}
