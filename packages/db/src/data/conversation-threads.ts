import { toThreadPermissionPolicy, type ThreadPermissionPolicyRow } from './thread-permission-policy.js';
import type { ZccDatabase } from '../connection.js';
import { SERVER_PLACEMENT_HOST_ID } from './hosts.js';
import { createThreadId } from '../ids.js';
import {
  evaluateThreadLifecycleEvent,
  type ThreadLifecycleEvent
} from '@zana-ai/zcc-domain/thread-runtime';

export type ConversationThreadStatus = 'idle' | 'starting' | 'active' | 'stopping' | 'error';
export type ConversationThreadVisibility = 'visible' | 'hidden';
/** 'prompt' is a placeholder the auto-namer may replace; 'auto' and 'user' are final. */
export type ConversationThreadTitleSource = 'prompt' | 'auto' | 'user';

export interface ConversationThreadRow {
  id: string;
  projectId: string;
  hostId: string;
  environmentId: string | null;
  providerId: string;
  status: ConversationThreadStatus;
  originKind: 'fork' | null;
  originPluginId: string | null;
  visibility: ConversationThreadVisibility;
  title: string | null;
  providerThreadId: string | null;
  parentThreadId: string | null;
  archivedAt: number | null;
  pinnedAt: number | null;
  pinOrder: number | null;
  createdAt: number;
  updatedAt: number;
}

interface ConversationThreadSqlRow {
  id: string;
  project_id: string;
  host_id: string;
  environment_id: string | null;
  provider_id: string;
  status: ConversationThreadStatus;
  origin_kind: 'fork' | null;
  origin_plugin_id: string | null;
  visibility: ConversationThreadVisibility;
  title: string | null;
  provider_thread_id: string | null;
  parent_thread_id: string | null;
  archived_at: number | null;
  pinned_at: number | null;
  pin_order: number | null;
  created_at: number;
  updated_at: number;
}

function toThread(row: ConversationThreadSqlRow): ConversationThreadRow {
  return {
    id: row.id,
    projectId: row.project_id,
    hostId: row.host_id,
    environmentId: row.environment_id,
    providerId: row.provider_id,
    status: row.status,
    originKind: row.origin_kind,
    originPluginId: row.origin_plugin_id ?? null,
    visibility: row.visibility,
    title: row.title,
    providerThreadId: row.provider_thread_id,
    parentThreadId: row.parent_thread_id,
    archivedAt: row.archived_at,
    pinnedAt: row.pinned_at ?? null,
    pinOrder: row.pin_order ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function createConversationThread(
  db: ZccDatabase,
  input: {
    id?: string;
    projectId: string;
    hostId: string;
    environmentId: string | null;
    providerId: string;
    status?: ConversationThreadStatus;
    title?: string | null;
    /** Omitted: the title is fixed and never auto-named. */
    titleSource?: ConversationThreadTitleSource | null;
    visibility?: ConversationThreadVisibility;
    parentThreadId?: string | null;
    originKind?: 'fork' | null;
    originPluginId?: string | null;
  }
): ConversationThreadRow {
  const now = Date.now();
  if (input.hostId === SERVER_PLACEMENT_HOST_ID && input.environmentId !== null) {
    throw new Error('Server-placed threads cannot have a machine environment');
  }
  const id = input.id ?? createThreadId();
  db.sqlite.prepare(
    `INSERT INTO threads (
       id, project_id, host_id, environment_id, provider_id, status, origin_kind,
       origin_plugin_id, visibility, title, title_source, provider_thread_id, parent_thread_id, archived_at,
       pinned_at, pin_order, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?)`
  ).run(
    id,
    input.projectId,
    input.hostId,
    input.environmentId,
    input.providerId,
    input.status ?? 'starting',
    input.originKind ?? null,
    input.originPluginId ?? null,
    input.visibility ?? 'visible',
    input.title ?? null,
    input.titleSource ?? null,
    input.parentThreadId ?? null,
    now,
    now
  );
  return getConversationThread(db, id)!;
}

export function getConversationThread(db: ZccDatabase, id: string): ConversationThreadRow | null {
  const row = db.sqlite.prepare('SELECT * FROM threads WHERE id = ?').get(id) as ConversationThreadSqlRow | undefined;
  return row ? toThread(row) : null;
}

/**
 * Recheck visibility and Project scope after an asynchronous history read.
 * Preserve its rank, including archived matches, even if a row disappeared.
 */
export function visibleConversationThreadsById(db: ZccDatabase, ids: readonly string[], projectId?: string | null): ConversationThreadRow[] {
  if (!ids.length) return [];
  const rows = db.sqlite.prepare(`
    SELECT t.* FROM json_each(?) AS requested JOIN threads t ON t.id = requested.value
    WHERE t.visibility = 'visible' AND (? IS NULL OR t.project_id = ?)
    ORDER BY requested.key
  `).all(JSON.stringify(ids), projectId ?? null, projectId ?? null) as ConversationThreadSqlRow[];
  return rows.map(toThread);
}

export type ConversationLaunchParent = Pick<ConversationThreadRow, 'id' | 'projectId' | 'title'>;

// Both detail and list reads use the same visibility rules and first-request
// attribution. Never infer a parent from a later message or expose a hidden one.
const LAUNCH_PARENT_JOIN = `LEFT JOIN threads AS parent
  ON child.origin_kind IS NOT 'fork' AND parent.visibility = 'visible'
  AND parent.id <> child.id AND parent.id = COALESCE(child.parent_thread_id, (
    SELECT CASE WHEN json_valid(payload) THEN
      CASE WHEN json_extract(payload, '$.source') = 'spawn'
        AND json_extract(payload, '$.target.kind') = 'thread-start'
        AND json_extract(payload, '$.messageSource.kind') = 'thread'
        AND json_extract(payload, '$.messageSource.pluginId') = 'sdk'
      THEN json_extract(payload, '$.messageSource.threadId') END
    END
    FROM thread_events WHERE thread_id = child.id AND type = 'client/turn/requested'
    ORDER BY sequence LIMIT 1
  ))`;

export function getConversationLaunchParent(
  db: ZccDatabase,
  thread: Pick<ConversationThreadRow, 'id' | 'originKind' | 'parentThreadId'>
): ConversationLaunchParent | null {
  if (thread.originKind === 'fork') return null;
  const row = db.sqlite.prepare(`
    WITH child(id, parent_thread_id, origin_kind) AS (VALUES (?, ?, NULL))
    SELECT parent.id, parent.project_id AS projectId, parent.title
    FROM child ${LAUNCH_PARENT_JOIN} WHERE parent.id IS NOT NULL
  `).get(thread.id, thread.parentThreadId) as ConversationLaunchParent | undefined;
  return row ?? null;
}

export interface ConversationRosterMetadata {
  launchParent: ConversationLaunchParent | null;
  cwd: string | null;
  branchName: string | null;
  isWorktree: boolean;
  hasPendingInteraction: boolean;
  hasPendingPeerReview: boolean;
  policy: ThreadPermissionPolicyRow | null;
}

type RosterSqlRow = Parameters<typeof toThreadPermissionPolicy>[0] & {
  id: string; cwd: string | null; branchName: string | null; isWorktree: number | null;
  parentId: string | null; parentProject: string; parentTitle: string | null;
  pending: number; review: number;
};

/** One bounded projection per batch, preserving the caller's list order and filters. */
export function conversationRosterMetadata(db: ZccDatabase, threadIds: readonly string[]) {
  const result = new Map<string, ConversationRosterMetadata>();
  if (!threadIds.length) return result;
  const statement = db.sqlite.prepare(`
    SELECT child.id, env.path AS cwd, env.branch_name AS branchName, env.is_worktree AS isWorktree,
      parent.id AS parentId, parent.project_id AS parentProject, parent.title AS parentTitle,
      EXISTS(SELECT 1 FROM pending_interactions WHERE thread_id = child.id AND status = 'pending') AS pending,
      EXISTS(SELECT 1 FROM peer_review_messages WHERE owner_thread_id = child.id AND status = 'pending') AS review,
      policy.*
    FROM threads AS child
    LEFT JOIN environments AS env ON env.id = child.environment_id
    LEFT JOIN thread_permission_policy AS policy ON policy.thread_id = child.id
    ${LAUNCH_PARENT_JOIN}
    WHERE child.id IN (SELECT value FROM json_each(?))
  `);
  for (let offset = 0; offset < threadIds.length; offset += 500) {
    const ids = JSON.stringify(threadIds.slice(offset, offset + 500));
    for (const row of statement.iterate(ids) as Iterable<RosterSqlRow>) {
      result.set(row.id, {
        launchParent: row.parentId === null ? null : { id: row.parentId, projectId: row.parentProject, title: row.parentTitle },
        cwd: row.cwd,
        branchName: row.branchName,
        isWorktree: row.isWorktree === 1,
        hasPendingInteraction: row.pending === 1,
        hasPendingPeerReview: row.review === 1,
        policy: row.thread_id == null ? null : toThreadPermissionPolicy(row)
      });
    }
  }
  return result;
}

/** Compare-and-swap the location without replacing history, read state or provider identity. */
export function relocateConversationThread(
  db: ZccDatabase,
  input: { threadId: string; expectedProjectId: string; projectId: string; environmentId: string }
): ConversationThreadRow | null {
  const result = db.sqlite.prepare(`UPDATE threads SET project_id = ?, environment_id = ?, updated_at = ?
    WHERE id = ? AND project_id = ? AND archived_at IS NULL AND status IN ('idle', 'error')
    AND EXISTS (SELECT 1 FROM environments WHERE id = ? AND project_id = ? AND host_id = threads.host_id AND status = 'ready')`
  ).run(input.projectId, input.environmentId, Date.now(), input.threadId, input.expectedProjectId,
    input.environmentId, input.projectId);
  return result.changes === 1 ? getConversationThread(db, input.threadId) : null;
}

export function listConversationThreadsByProject(
  db: ZccDatabase,
  projectId: string,
  includeArchived = false,
  opts?: { includeHidden?: boolean }
): ConversationThreadRow[] {
  const includeHidden = opts?.includeHidden === true;
  const clauses = ['project_id = ?'];
  if (!includeArchived) clauses.push('archived_at IS NULL');
  if (!includeHidden) clauses.push("visibility = 'visible'");
  const order = includeArchived
    ? 'ORDER BY updated_at DESC'
    : 'ORDER BY (pinned_at IS NULL), pin_order ASC, updated_at DESC';
  const sql = `SELECT * FROM threads WHERE ${clauses.join(' AND ')} ${order}`;
  return (db.sqlite.prepare(sql).all(projectId) as ConversationThreadSqlRow[]).map(toThread);
}

export interface ConversationThreadListQuery {
  order?: 'asc' | 'desc';
  before?: { createdAt: number; id: string };
  includeHidden?: boolean;
  originKind?: 'fork' | null;
  originPluginId?: string;
  archived?: boolean;
  limit?: number;
  offset?: number;
}

/** Validate before invoking injected SDK callbacks and at the SQLite boundary. */
export function assertConversationThreadPage(query: ConversationThreadListQuery): void {
  const { order, before, limit, offset } = query;
  if (order !== undefined && order !== 'asc' && order !== 'desc') throw new Error('Invalid thread list order');
  if ((limit !== undefined && !Number.isSafeInteger(limit)) || (offset !== undefined && !Number.isSafeInteger(offset))) {
    throw new Error('Thread list limit and offset must be integers');
  }
  if (before === undefined) return;
  if (order !== 'desc' || (offset !== undefined && offset !== 0)) {
    throw new Error('A thread cursor requires descending order without an offset');
  }
  if (!before || typeof before !== 'object' || Array.isArray(before) ||
    !Number.isSafeInteger(before.createdAt) || before.createdAt < 0 ||
    typeof before.id !== 'string' || !before.id.trim() || before.id.length > 256 || /[\x00-\x1f\x7f]/.test(before.id)) {
    throw new Error('Invalid thread cursor');
  }
}

/** Plugin/SDK listing: filter by origin, visibility, and archive state. */
export function queryConversationThreads(
  db: ZccDatabase,
  query: ConversationThreadListQuery
): ConversationThreadRow[] {
  assertConversationThreadPage(query);
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (query.before) {
    // The outer range lets SQLite seek directly into a deep page even with the tie-breaker OR.
    clauses.push('created_at <= ? AND (created_at < ? OR (created_at = ? AND id < ?))');
    const { createdAt, id } = query.before;
    params.push(createdAt, createdAt, createdAt, id);
  }
  if (query.archived === true) clauses.push('archived_at IS NOT NULL');
  else if (query.archived === false) clauses.push('archived_at IS NULL');
  if (query.includeHidden !== true) clauses.push("visibility = 'visible'");
  if (query.originKind === 'fork') {
    clauses.push("origin_kind = 'fork'");
  } else if (query.originKind === null) {
    clauses.push('origin_kind IS NULL');
  }
  if (query.originPluginId) {
    clauses.push('origin_plugin_id = ?');
    params.push(query.originPluginId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(query.limit ?? 100, 500));
  const offset = Math.max(0, query.offset ?? 0);
  const orderBy = query.order === 'desc' ? 'created_at DESC, id DESC' : 'created_at ASC, id ASC';
  const sql = `SELECT * FROM threads ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`;
  return (db.sqlite.prepare(sql).all(...params, limit, offset) as ConversationThreadSqlRow[]).map(toThread);
}

/**
 * A plugin's side-panel assistant conversations (hidden or opened as threads),
 * newest first. Only rows whose origin-plugin metadata carries the host-written
 * `panelAgent` binding qualify; corrupt metadata is skipped, not thrown. With
 * `panel`, only that panel's conversations: a plugin can have several pages.
 */
export function listPanelAgentThreads(
  db: ZccDatabase,
  pluginId: string,
  limit = 20,
  panel?: string,
  scope?: { projectId?: string; view?: string }
): ConversationThreadRow[] {
  const capped = Math.max(1, Math.min(Math.trunc(limit) || 20, 100));
  const sql = `SELECT threads.* FROM threads
    JOIN thread_plugin_metadata AS meta
      ON meta.thread_id = threads.id AND meta.plugin_id = threads.origin_plugin_id
    WHERE threads.origin_plugin_id = ? AND threads.archived_at IS NULL
      AND CASE WHEN json_valid(meta.metadata_json)
        THEN json_type(meta.metadata_json, '$.panelAgent') END = 'object'
      ${panel === undefined ? '' : `AND CASE WHEN json_valid(meta.metadata_json)
        THEN json_extract(meta.metadata_json, '$.panelAgent.panel') END = ?`}
      ${scope?.projectId === undefined ? '' : 'AND threads.project_id = ?'}
      ${scope?.view === undefined ? '' : `AND CASE WHEN json_valid(meta.metadata_json)
        THEN json_extract(meta.metadata_json, '$.panelAgent.view') END = ?`}
    ORDER BY threads.updated_at DESC, threads.id DESC LIMIT ?`;
  const params: Array<string | number> = [pluginId];
  if (panel !== undefined) params.push(panel);
  if (scope?.projectId !== undefined) params.push(scope.projectId);
  if (scope?.view !== undefined) params.push(scope.view);
  params.push(capped);
  return (db.sqlite.prepare(sql).all(...params) as ConversationThreadSqlRow[]).map(toThread);
}

/** Include hidden agents and unresolved interactions without materializing a growing roster. */
export function countConversationThreadsForQuit(db: ZccDatabase): number {
  const row = db.sqlite.prepare(`SELECT COUNT(*) AS count FROM threads
    WHERE archived_at IS NULL AND (
      status IN ('starting', 'active', 'stopping') OR EXISTS (
        SELECT 1 FROM pending_interactions AS pending
        WHERE pending.thread_id = threads.id AND pending.status IN ('pending', 'resolving')
      )
    )`).get() as { count: number };
  return row.count;
}

export function listLiveConversationThreads(db: ZccDatabase): ConversationThreadRow[] {
  return (db.sqlite.prepare(
    `SELECT * FROM threads
     WHERE archived_at IS NULL AND status IN ('starting', 'active', 'stopping')
     ORDER BY updated_at DESC`
  ).all() as ConversationThreadSqlRow[]).map(toThread);
}

export function listServerThreadsToRecover(db: ZccDatabase, after: string): string[] {
  const rows = db.sqlite.prepare(`SELECT id FROM threads WHERE host_id = ? AND id > ?
    AND archived_at IS NULL AND (status IN ('starting', 'active', 'stopping')
       OR EXISTS (SELECT 1 FROM thread_open_sessions w WHERE w.thread_id = threads.id))
    ORDER BY id LIMIT 64`).all(SERVER_PLACEMENT_HOST_ID, after) as Array<{ id: string }>;
  return rows.map(row => row.id);
}

export function listLiveConversationThreadsForHost(
  db: ZccDatabase,
  hostId: string,
  opts?: { limit: number }
): ConversationThreadRow[] {
  const limit = opts ? Math.max(1, Math.min(Math.trunc(opts.limit) || 1, 4096)) : -1;
  return (db.sqlite.prepare(
    `SELECT * FROM threads
     WHERE host_id = ? AND archived_at IS NULL AND status IN ('starting', 'active', 'stopping')
     ORDER BY updated_at DESC LIMIT ?`
  ).all(hostId, limit) as ConversationThreadSqlRow[]).map(toThread);
}

// Server conversations already resume their active turn on startup. Only an
// explicit background-work notification keeps an idle scheduler alive.
export function setServerThreadOpenWork(db: ZccDatabase, threadId: string, open: boolean): void {
  const thread = getConversationThread(db, threadId);
  if (thread?.hostId !== SERVER_PLACEMENT_HOST_ID || thread.archivedAt !== null) return;
  if (open) markConversationSessionOpen(db, threadId);
  else clearConversationSessionOpen(db, threadId);
}

/** Record that a thread's provider session is open (a run started on it). */
export function markConversationSessionOpen(db: ZccDatabase, threadId: string, at = Date.now()): void {
  db.sqlite.prepare(
    `INSERT INTO thread_open_sessions (thread_id, opened_at) VALUES (?, ?)
     ON CONFLICT(thread_id) DO UPDATE SET opened_at = excluded.opened_at`
  ).run(threadId, at);
}

/** Forget an open provider session the user released (stop, plan cancel, archive). */
export function clearConversationSessionOpen(db: ZccDatabase, threadId: string): void {
  db.sqlite.prepare('DELETE FROM thread_open_sessions WHERE thread_id = ?').run(threadId);
}

/** Forget every open-session mark on a host, whose sessions all ended with its daemon. */
export function clearConversationSessionsOpenForHost(db: ZccDatabase, hostId: string): void {
  db.sqlite.prepare(
    'DELETE FROM thread_open_sessions WHERE thread_id IN (SELECT id FROM threads WHERE host_id = ?)'
  ).run(hostId);
}

/** Unarchived threads on a host whose provider session was open, most recent first. */
export function listOpenSessionConversationThreadsForHost(
  db: ZccDatabase,
  hostId: string,
  limit: number
): ConversationThreadRow[] {
  return (db.sqlite.prepare(
    `SELECT threads.* FROM threads
     JOIN thread_open_sessions AS open_session ON open_session.thread_id = threads.id
     WHERE threads.host_id = ? AND threads.archived_at IS NULL
     ORDER BY open_session.opened_at DESC LIMIT ?`
  ).all(hostId, Math.max(1, Math.trunc(limit) || 1)) as ConversationThreadSqlRow[]).map(toThread);
}

/** Cap for the unscoped visible-thread list (idle + error included). */
export const VISIBLE_CONVERSATION_THREAD_LIMIT = 200;

/** Idle + error included: background workflows can outlive the spawning turn. */
export function listConversationThreadsForHost(
  db: ZccDatabase,
  hostId: string,
  opts?: { limit?: number }
): ConversationThreadRow[] {
  const requested = opts?.limit ?? VISIBLE_CONVERSATION_THREAD_LIMIT;
  const limit = Math.max(1, Math.min(requested, VISIBLE_CONVERSATION_THREAD_LIMIT));
  return (db.sqlite.prepare(
    `SELECT * FROM threads
     WHERE host_id = ? AND archived_at IS NULL
     ORDER BY updated_at DESC
     LIMIT ?`
  ).all(hostId, limit) as ConversationThreadSqlRow[]).map(toThread);
}

export function listVisibleConversationThreads(
  db: ZccDatabase,
  opts?: { limit?: number }
): ConversationThreadRow[] {
  const requested = opts?.limit ?? VISIBLE_CONVERSATION_THREAD_LIMIT;
  const limit = Math.max(1, Math.min(requested, VISIBLE_CONVERSATION_THREAD_LIMIT));
  return (db.sqlite.prepare(
    `SELECT * FROM threads
     WHERE archived_at IS NULL AND visibility = 'visible'
     ORDER BY (pinned_at IS NULL), pin_order ASC, updated_at DESC
     LIMIT ?`
  ).all(limit) as ConversationThreadSqlRow[]).map(toThread);
}

/** Bounded, attention-first source for menu-bar Modern Thread projection. */
export function listMenubarConversationThreads(
  db: ZccDatabase,
  opts?: { limit?: number }
): ConversationThreadRow[] {
  const limit = Math.max(1, Math.min(opts?.limit ?? 100, 100));
  return (db.sqlite.prepare(
    `SELECT threads.* FROM threads
     WHERE threads.archived_at IS NULL
       AND threads.visibility = 'visible'
       AND (
         threads.status IN ('active', 'starting', 'error')
         OR EXISTS (
           SELECT 1 FROM pending_interactions
           WHERE pending_interactions.thread_id = threads.id
             AND pending_interactions.status = 'pending'
         )
       )
     ORDER BY
       CASE
         WHEN threads.status = 'error' THEN 0
         WHEN EXISTS (
           SELECT 1 FROM pending_interactions
           WHERE pending_interactions.thread_id = threads.id
             AND pending_interactions.status = 'pending'
         ) THEN 0
         ELSE 1
       END,
       threads.created_at DESC,
       threads.id ASC
     LIMIT ?`
  ).all(limit) as ConversationThreadSqlRow[]).map(toThread);
}

export function updateConversationThreadStatus(
  db: ZccDatabase,
  id: string,
  status: ConversationThreadStatus
): ConversationThreadRow | null {
  const now = Date.now();
  db.sqlite.prepare('UPDATE threads SET status = ?, updated_at = ? WHERE id = ?').run(status, now, id);
  return getConversationThread(db, id);
}

export type ApplyConversationThreadLifecycleNoopReason =
  | 'not-found'
  | 'illegal-transition'
  | 'superseded'
  | 'cas-conflict';

export type ApplyConversationThreadLifecycleEventOutcome =
  | { applied: true; thread: ConversationThreadRow }
  | { applied: false; reason: ApplyConversationThreadLifecycleNoopReason; detail: string };

export interface ApplyConversationThreadLifecycleEventArgs {
  event: ThreadLifecycleEvent;
  threadId: string;
}

/** Apply a lifecycle event against a loaded snapshot (CAS on snapshot.status). */
export function applyConversationThreadLifecycleEventOnRow(
  db: ZccDatabase,
  thread: ConversationThreadRow,
  event: ThreadLifecycleEvent
): ApplyConversationThreadLifecycleEventOutcome {
  const evaluation = evaluateThreadLifecycleEvent({
    event,
    thread: {
      archivedAt: thread.archivedAt,
      deletedAt: null,
      status: thread.status
    }
  });
  if ('noop' in evaluation) {
    return {
      applied: false,
      reason: evaluation.noop,
      detail: evaluation.detail
    };
  }
  const now = Date.now();
  const result = db.sqlite.prepare(
    'UPDATE threads SET status = ?, updated_at = ? WHERE id = ? AND status = ?'
  ).run(evaluation.to, now, thread.id, thread.status);
  if (result.changes === 0) {
    return {
      applied: false,
      reason: 'cas-conflict',
      detail: `status changed from ${thread.status} while applying ${event.type}`
    };
  }
  if (evaluation.to === 'active' && thread.hostId !== SERVER_PLACEMENT_HOST_ID) markConversationSessionOpen(db, thread.id, now);
  const next = getConversationThread(db, thread.id);
  if (!next) {
    return {
      applied: false,
      reason: 'not-found',
      detail: `thread not found: ${thread.id}`
    };
  }
  return { applied: true, thread: next };
}

/**
 * Single writer for conversation-thread status: evaluate THREAD_LIFECYCLE then
 * compare-and-set. Never throws on stale or illegal events.
 */
export function applyConversationThreadLifecycleEvent(
  db: ZccDatabase,
  args: ApplyConversationThreadLifecycleEventArgs
): ApplyConversationThreadLifecycleEventOutcome {
  const thread = getConversationThread(db, args.threadId);
  if (!thread) {
    return {
      applied: false,
      reason: 'not-found',
      detail: `thread not found: ${args.threadId}`
    };
  }
  return applyConversationThreadLifecycleEventOnRow(db, thread, args.event);
}

export function updateConversationThreadParent(
  db: ZccDatabase,
  id: string,
  parentThreadId: string | null
): ConversationThreadRow | null {
  const now = Date.now();
  db.sqlite.prepare('UPDATE threads SET parent_thread_id = ?, updated_at = ? WHERE id = ?').run(
    parentThreadId,
    now,
    id
  );
  return getConversationThread(db, id);
}

/**
 * A 'user' title always wins. An 'auto' title only replaces a 'prompt'
 * placeholder, so it can never overwrite a rename; null when nothing changed.
 */
export function updateConversationThreadTitle(
  db: ZccDatabase,
  id: string,
  title: string,
  source: Exclude<ConversationThreadTitleSource, 'prompt'> = 'user'
): ConversationThreadRow | null {
  const now = Date.now();
  const result = db.sqlite.prepare(
    `UPDATE threads SET title = ?, title_source = ?, updated_at = ?
     WHERE id = ?${source === 'auto' ? " AND title_source = 'prompt'" : ''}`
  ).run(title, source, now, id);
  return result.changes > 0 ? getConversationThread(db, id) : null;
}

/** True while the thread still carries a placeholder title the auto-namer may replace. */
export function conversationThreadTitleIsPlaceholder(db: ZccDatabase, id: string): boolean {
  const row = db.sqlite.prepare('SELECT title_source FROM threads WHERE id = ?').get(id) as
    { title_source: string | null } | undefined;
  return row?.title_source === 'prompt';
}

/** Show a hidden thread in the Agents list ("Open as thread"). One-way. */
export function revealConversationThread(db: ZccDatabase, id: string): ConversationThreadRow | null {
  db.sqlite.prepare("UPDATE threads SET visibility = 'visible', updated_at = ? WHERE id = ? AND visibility = 'hidden'")
    .run(Date.now(), id);
  return getConversationThread(db, id);
}

export function setConversationProviderThreadId(
  db: ZccDatabase,
  id: string,
  providerThreadId: string
): ConversationThreadRow | null {
  const now = Date.now();
  db.sqlite.prepare('UPDATE threads SET provider_thread_id = ?, updated_at = ? WHERE id = ?').run(
    providerThreadId,
    now,
    id
  );
  return getConversationThread(db, id);
}

export function archiveConversationThread(db: ZccDatabase, id: string): ConversationThreadRow | null {
  const now = Date.now();
  db.sqlite.prepare(
    `UPDATE threads SET archived_at = ?, status = 'idle', updated_at = ? WHERE id = ? AND archived_at IS NULL`
  ).run(now, now, id);
  return getConversationThread(db, id);
}

export function unarchiveConversationThread(db: ZccDatabase, id: string): ConversationThreadRow | null {
  const now = Date.now();
  db.sqlite.prepare(
    `UPDATE threads SET archived_at = NULL, updated_at = ? WHERE id = ? AND archived_at IS NOT NULL`
  ).run(now, id);
  return getConversationThread(db, id);
}

export function pinConversationThread(db: ZccDatabase, id: string): ConversationThreadRow | null {
  const thread = getConversationThread(db, id);
  if (!thread || thread.archivedAt) return thread;
  if (thread.pinnedAt != null) return thread;
  const now = Date.now();
  const max = db.sqlite.prepare(
    'SELECT MAX(pin_order) AS n FROM threads WHERE pinned_at IS NOT NULL'
  ).get() as { n: number | null };
  const pinOrder = (max.n ?? 0) + 1;
  db.sqlite.prepare(
    'UPDATE threads SET pinned_at = ?, pin_order = ?, updated_at = ? WHERE id = ?'
  ).run(now, pinOrder, now, id);
  return getConversationThread(db, id);
}

export function unpinConversationThread(db: ZccDatabase, id: string): ConversationThreadRow | null {
  const now = Date.now();
  db.sqlite.prepare(
    'UPDATE threads SET pinned_at = NULL, pin_order = NULL, updated_at = ? WHERE id = ?'
  ).run(now, id);
  return getConversationThread(db, id);
}

export function reorderPinnedConversationThread(
  db: ZccDatabase,
  id: string,
  beforeId: string | null
): ConversationThreadRow | null {
  const thread = getConversationThread(db, id);
  if (!thread?.pinnedAt) return thread;
  const pinned = (db.sqlite.prepare(
    `SELECT id FROM threads
      WHERE pinned_at IS NOT NULL AND archived_at IS NULL
      ORDER BY pin_order ASC, id ASC`
  ).all() as Array<{ id: string }>).map((row) => row.id);
  const without = pinned.filter((rowId) => rowId !== id);
  const insertAt = beforeId ? without.indexOf(beforeId) : -1;
  const next = insertAt >= 0
    ? [...without.slice(0, insertAt), id, ...without.slice(insertAt)]
    : [...without, id];
  const now = Date.now();
  const update = db.sqlite.prepare('UPDATE threads SET pin_order = ?, updated_at = ? WHERE id = ?');
  next.forEach((rowId, index) => update.run(index + 1, now, rowId));
  return getConversationThread(db, id);
}

export function countLiveConversationThreadsForEnvironment(db: ZccDatabase, environmentId: string): number {
  const row = db.sqlite.prepare(
    `SELECT COUNT(*) AS n FROM threads
     WHERE environment_id = ? AND archived_at IS NULL AND status IN ('starting', 'active', 'stopping')`
  ).get(environmentId) as { n: number };
  return row.n;
}
