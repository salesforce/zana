import type { ZccDatabase } from '../connection.js';

export type ThreadPermissionMode = 'accept-edits' | 'auto' | 'full';
export type ThreadPermissionPolicyStatus =
  | 'applying'
  | 'applied'
  | 'applied-next-turn'
  | 'restart-required'
  | 'failed'
  | 'blocked-by-ceiling'
  | 'offline';

export interface ThreadPermissionPolicyRow {
  threadId: string;
  requestedMode: ThreadPermissionMode;
  /** Null until the first acknowledged apply; unknown, not "accept-edits". */
  appliedMode: ThreadPermissionMode | null;
  revision: number;
  status: ThreadPermissionPolicyStatus;
  reason: string | null;
  sessionId: string | null;
  updatedAt: number;
}

interface SqlRow {
  thread_id: string;
  requested_mode: ThreadPermissionMode;
  applied_mode: ThreadPermissionMode | null;
  revision: number;
  status: ThreadPermissionPolicyStatus;
  reason: string | null;
  session_id: string | null;
  updated_at: number;
}

const REASON_MAX = 200;

export function toThreadPermissionPolicy(row: SqlRow): ThreadPermissionPolicyRow {
  return {
    threadId: row.thread_id,
    requestedMode: row.requested_mode,
    appliedMode: row.applied_mode,
    revision: row.revision,
    status: row.status,
    reason: row.reason,
    sessionId: row.session_id,
    updatedAt: row.updated_at
  };
}

/** Bounded, single-line, control-free reason; never argv or env. */
export function sanitizePolicyReason(reason: string | null | undefined): string | null {
  if (!reason) return null;
  // eslint-disable-next-line no-control-regex
  const clean = reason.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, REASON_MAX);
  return clean.length > 0 ? clean : null;
}

export function getThreadPermissionPolicy(db: ZccDatabase, threadId: string): ThreadPermissionPolicyRow | null {
  const row = db.sqlite.prepare('SELECT * FROM thread_permission_policy WHERE thread_id = ?').get(threadId) as
    | SqlRow
    | undefined;
  return row ? toThreadPermissionPolicy(row) : null;
}

/** A missing row is revision 0. */
export function getThreadPermissionRevision(db: ZccDatabase, threadId: string): number {
  return getThreadPermissionPolicy(db, threadId)?.revision ?? 0;
}

export type BeginThreadPermissionChangeResult =
  | { ok: true; row: ThreadPermissionPolicyRow }
  | { ok: false; reason: 'stale-revision' | 'applying'; row: ThreadPermissionPolicyRow | null };

/**
 * Record a new requested mode as revision N+1 with status `applying`. Refuses
 * while another change is applying (G9) and when `expectedRevision` does not
 * match the stored revision (missing row = 0). The previous applied mode is kept.
 * Atomic: one write transaction.
 */
export function beginThreadPermissionChange(
  db: ZccDatabase,
  args: {
    threadId: string;
    requestedMode: ThreadPermissionMode;
    sessionId: string | null;
    expectedRevision?: number;
    /** Seeds applied_mode when no row exists yet and the caller knows it (e.g. from the last recorded turn). */
    knownAppliedMode?: ThreadPermissionMode | null;
    now?: number;
  }
): BeginThreadPermissionChangeResult {
  const now = args.now ?? Date.now();
  return db.sqlite.transaction((): BeginThreadPermissionChangeResult => {
    const current = getThreadPermissionPolicy(db, args.threadId);
    const revision = current?.revision ?? 0;
    if (args.expectedRevision !== undefined && args.expectedRevision !== revision) {
      return { ok: false, reason: 'stale-revision', row: current };
    }
    if (current?.status === 'applying') return { ok: false, reason: 'applying', row: current };
    const appliedMode = current ? current.appliedMode : (args.knownAppliedMode ?? null);
    db.sqlite.prepare(
      `INSERT INTO thread_permission_policy
         (thread_id, requested_mode, applied_mode, revision, status, reason, session_id, updated_at)
       VALUES (?, ?, ?, ?, 'applying', NULL, ?, ?)
       ON CONFLICT (thread_id) DO UPDATE SET
         requested_mode = excluded.requested_mode, applied_mode = excluded.applied_mode,
         revision = excluded.revision, status = 'applying', reason = NULL,
         session_id = excluded.session_id, updated_at = excluded.updated_at`
    ).run(args.threadId, args.requestedMode, appliedMode, revision + 1, args.sessionId, now);
    return { ok: true, row: getThreadPermissionPolicy(db, args.threadId)! };
  }).immediate();
}

/**
 * Acknowledge a change. Compare-and-set on revision AND session id while the row
 * is still `applying`: an older revision, a different session, a row already
 * settled, or a missing row is ignored and returns null (stale ack).
 * `applied` and `applied-next-turn` promote requested to applied; other
 * outcomes keep applied unless `appliedMode` is given (fail-closed narrowing).
 */
export function ackThreadPermissionChange(
  db: ZccDatabase,
  args: {
    threadId: string;
    revision: number;
    sessionId: string | null;
    status: Exclude<ThreadPermissionPolicyStatus, 'applying'>;
    appliedMode?: ThreadPermissionMode | null;
    reason?: string | null;
    now?: number;
  }
): ThreadPermissionPolicyRow | null {
  const now = args.now ?? Date.now();
  const promotes = args.status === 'applied' || args.status === 'applied-next-turn';
  const overrideApplied = args.appliedMode !== undefined;
  const result = db.sqlite.prepare(
    `UPDATE thread_permission_policy
        SET status = ?,
            applied_mode = CASE WHEN ? THEN requested_mode WHEN ? THEN ? ELSE applied_mode END,
            reason = ?, updated_at = ?
      WHERE thread_id = ? AND revision = ? AND status = 'applying' AND session_id IS ?`
  ).run(
    args.status,
    promotes ? 1 : 0,
    overrideApplied ? 1 : 0,
    args.appliedMode ?? null,
    sanitizePolicyReason(args.reason),
    now,
    args.threadId,
    args.revision,
    args.sessionId
  );
  return result.changes === 0 ? null : getThreadPermissionPolicy(db, args.threadId);
}

/**
 * Recovery sweep (server start, host detach, new daemon instance): every
 * `applying` row (optionally limited to one session) becomes `failed`; the last
 * known applied mode is kept. Never replays.
 */
export function failApplyingThreadPermissionChanges(
  db: ZccDatabase,
  args: { reason: string; sessionId?: string | null; now?: number }
): ThreadPermissionPolicyRow[] {
  const now = args.now ?? Date.now();
  const reason = sanitizePolicyReason(args.reason);
  return db.sqlite.transaction(() => {
    const scoped = args.sessionId !== undefined;
    const rows = db.sqlite.prepare(
      `SELECT * FROM thread_permission_policy WHERE status = 'applying'${scoped ? ' AND session_id IS ?' : ''}`
    ).all(...(scoped ? [args.sessionId] : [])) as SqlRow[];
    const update = db.sqlite.prepare(
      `UPDATE thread_permission_policy SET status = 'failed', reason = ?, updated_at = ?
        WHERE thread_id = ? AND revision = ? AND status = 'applying'`
    );
    const failed: ThreadPermissionPolicyRow[] = [];
    for (const row of rows) {
      if (update.run(reason, now, row.thread_id, row.revision).changes > 0) {
        failed.push({ ...toThreadPermissionPolicy(row), status: 'failed', reason, updatedAt: now });
      }
    }
    return failed;
  }).immediate();
}

/**
 * Undo `beginThreadPermissionChange` when nothing was actually changed (unsupported or
 * unreachable host): restore `prior`, or delete the row when there was none (G2: no policy
 * row is written for these). CAS on revision AND `applying`, so a row already settled by an
 * ack, sweep or TTL is never touched. Returns whether the row was restored or removed.
 */
export function abandonApplyingThreadPermissionChange(
  db: ZccDatabase,
  args: { threadId: string; revision: number; prior: ThreadPermissionPolicyRow | null }
): boolean {
  const { threadId, revision, prior } = args;
  if (!prior) {
    return db.sqlite.prepare(
      `DELETE FROM thread_permission_policy WHERE thread_id = ? AND revision = ? AND status = 'applying'`
    ).run(threadId, revision).changes > 0;
  }
  return db.sqlite.prepare(
    `UPDATE thread_permission_policy
        SET requested_mode = ?, applied_mode = ?, revision = ?, status = ?, reason = ?, session_id = ?, updated_at = ?
      WHERE thread_id = ? AND revision = ? AND status = 'applying'`
  ).run(
    prior.requestedMode, prior.appliedMode, prior.revision, prior.status, prior.reason,
    prior.sessionId, prior.updatedAt, threadId, revision
  ).changes > 0;
}
