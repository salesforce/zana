import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  abandonApplyingThreadPermissionChange,
  ackThreadPermissionChange,
  beginThreadPermissionChange,
  createConversationThread,
  createEnvironment,
  createPendingInteraction,
  failApplyingThreadPermissionChanges,
  getPendingInteraction,
  getThreadPermissionPolicy,
  getThreadPermissionRevision,
  openDatabase,
  sanitizePolicyReason,
  setPendingInteractionResolving,
  settlePermissionInteractionsByRequestIds,
  upsertHost,
  type ZccDatabase
} from '../index.js';

let db: ZccDatabase | null = null;
let dir: string | null = null;
const path = () => join(dir!, 'zcc.sqlite');

afterEach(() => {
  db?.close();
  db = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

function setup() {
  dir = mkdtempSync(join(tmpdir(), 'zcc-perm-policy-'));
  db = openDatabase(path());
  const host = upsertHost(db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
  const environment = createEnvironment(db, { projectId: 'proj-1', hostId: host.id, path: '/tmp/proj' });
  const thread = createConversationThread(db, {
    projectId: 'proj-1', hostId: host.id, environmentId: environment.id, providerId: 'claude-code', status: 'active'
  });
  return thread.id;
}

describe('thread permission policy DAL', () => {
  it('treats a missing row as revision 0 and unknown', () => {
    const id = setup();
    expect(getThreadPermissionPolicy(db!, id)).toBeNull();
    expect(getThreadPermissionRevision(db!, id)).toBe(0);
  });

  it('begins at revision 1 applying, then promotes on a matching ack', () => {
    const id = setup();
    const begun = beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's1', knownAppliedMode: 'accept-edits' });
    expect(begun).toMatchObject({ ok: true, row: { revision: 1, status: 'applying', requestedMode: 'full', appliedMode: 'accept-edits' } });
    const acked = ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: 's1', status: 'applied' });
    expect(acked).toMatchObject({ status: 'applied', appliedMode: 'full', revision: 1 });
    expect(getThreadPermissionRevision(db!, id)).toBe(1);
  });

  it('ignores stale revision, wrong session, replayed and missing-row acks', () => {
    const id = setup();
    expect(ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: 's1', status: 'applied' })).toBeNull();
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'auto', sessionId: 's1' });
    expect(ackThreadPermissionChange(db!, { threadId: id, revision: 0, sessionId: 's1', status: 'applied' })).toBeNull();
    expect(ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: 'other', status: 'applied' })).toBeNull();
    expect(ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: null, status: 'applied' })).toBeNull();
    expect(getThreadPermissionPolicy(db!, id)).toMatchObject({ status: 'applying', appliedMode: null });
    expect(ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: 's1', status: 'applied' })?.appliedMode).toBe('auto');
    // second ack for the same revision is a no-op
    expect(ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: 's1', status: 'failed' })).toBeNull();
    expect(getThreadPermissionPolicy(db!, id)?.status).toBe('applied');
  });

  it('matches a null session on both sides', () => {
    const id = setup();
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'auto', sessionId: null });
    expect(ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: null, status: 'applied-next-turn' })).toMatchObject({ status: 'applied-next-turn', appliedMode: 'auto' });
  });

  it('keeps applied on failure, honors a fail-closed appliedMode, and sanitizes reason', () => {
    const id = setup();
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's', knownAppliedMode: 'auto' });
    const failed = ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: 's', status: 'failed', reason: `bad\n${'x'.repeat(500)}` });
    expect(failed).toMatchObject({ status: 'failed', appliedMode: 'auto' });
    expect(failed!.reason).not.toContain('\n');
    expect(failed!.reason!.length).toBe(200);
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'accept-edits', sessionId: 's' });
    expect(ackThreadPermissionChange(db!, { threadId: id, revision: 2, sessionId: 's', status: 'failed', appliedMode: 'accept-edits' })?.appliedMode).toBe('accept-edits');
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's' });
    expect(ackThreadPermissionChange(db!, { threadId: id, revision: 3, sessionId: 's', status: 'restart-required', appliedMode: null })?.appliedMode).toBeNull();
  });

  it('refuses a change while applying and on an expectedRevision mismatch', () => {
    const id = setup();
    expect(beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'auto', sessionId: 's', expectedRevision: 5 }))
      .toMatchObject({ ok: false, reason: 'stale-revision', row: null });
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'auto', sessionId: 's', expectedRevision: 0 });
    expect(beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's' }))
      .toMatchObject({ ok: false, reason: 'applying' });
    expect(beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's', expectedRevision: 0 }))
      .toMatchObject({ ok: false, reason: 'stale-revision' });
    ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: 's', status: 'applied' });
    const next = beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's2', expectedRevision: 1, knownAppliedMode: 'accept-edits' });
    expect(next).toMatchObject({ ok: true, row: { revision: 2, appliedMode: 'auto', sessionId: 's2' } });
  });

  it('persists across a database reopen and cascades with the thread', () => {
    const id = setup();
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's' });
    ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: 's', status: 'applied' });
    db!.close();
    db = openDatabase(path());
    expect(getThreadPermissionPolicy(db, id)).toMatchObject({ revision: 1, appliedMode: 'full', status: 'applied' });
    db.sqlite.prepare('DELETE FROM threads WHERE id = ?').run(id);
    expect(getThreadPermissionPolicy(db, id)).toBeNull();
  });

  it('migration is idempotent across reopen', () => {
    setup();
    db!.close();
    db = openDatabase(path());
    db.close();
    db = openDatabase(path());
    const row = db.sqlite.prepare("SELECT COUNT(*) AS n FROM runtime_schema_migrations WHERE version = 43").get() as { n: number };
    expect(row.n).toBe(1);
  });

  it('sweeps applying rows to failed, optionally per session, never touching settled rows', () => {
    const a = setup();
    beginThreadPermissionChange(db!, { threadId: a, requestedMode: 'full', sessionId: 's1', knownAppliedMode: 'auto' });
    expect(failApplyingThreadPermissionChanges(db!, { reason: 'x', sessionId: 'other' })).toEqual([]);
    const swept = failApplyingThreadPermissionChanges(db!, { reason: 'host-restarted', sessionId: 's1' });
    expect(swept).toHaveLength(1);
    expect(getThreadPermissionPolicy(db!, a)).toMatchObject({ status: 'failed', reason: 'host-restarted', appliedMode: 'auto' });
    expect(failApplyingThreadPermissionChanges(db!, { reason: 'again' })).toEqual([]);
    beginThreadPermissionChange(db!, { threadId: a, requestedMode: 'full', sessionId: 's2' });
    expect(failApplyingThreadPermissionChanges(db!, { reason: 'unknown-outcome' })).toHaveLength(1);
  });

  it('reports only permission changes that the recovery sweep actually updated', () => {
    const threadId = setup();
    const begun = beginThreadPermissionChange(db!, { threadId, requestedMode: 'full', sessionId: 's', knownAppliedMode: 'auto' });
    // Simulate a lost compare-and-set without racing another SQLite writer.
    db!.sqlite.exec(`CREATE TEMP TRIGGER skip_recovery BEFORE UPDATE ON thread_permission_policy
      WHEN NEW.status = 'failed' BEGIN SELECT RAISE(IGNORE); END`);
    expect(failApplyingThreadPermissionChanges(db!, { reason: 'host-restarted' })).toEqual([]);
    expect(begun).toEqual({ ok: true, row: getThreadPermissionPolicy(db!, threadId) });

    db!.sqlite.exec('DROP TRIGGER skip_recovery');
    const failed = failApplyingThreadPermissionChanges(db!, { reason: 'host-restarted', now: 42 });
    expect(failed).toEqual([{
      threadId, requestedMode: 'full', appliedMode: 'auto', sessionId: 's', revision: 1,
      status: 'failed', reason: 'host-restarted', updatedAt: 42
    }]);
    expect(getThreadPermissionPolicy(db!, threadId)).toEqual(failed[0]);
  });

  it('abandon deletes a row that had no prior, only while that revision is still applying', () => {
    const id = setup();
    const begun = beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's' });
    expect(begun.ok).toBe(true);
    expect(abandonApplyingThreadPermissionChange(db!, { threadId: id, revision: 2, prior: null })).toBe(false);
    expect(getThreadPermissionPolicy(db!, id)).not.toBeNull();
    expect(abandonApplyingThreadPermissionChange(db!, { threadId: id, revision: 1, prior: null })).toBe(true);
    expect(getThreadPermissionPolicy(db!, id)).toBeNull();
  });

  it('abandon restores the prior row verbatim and never touches a settled row', () => {
    const id = setup();
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'auto', sessionId: 's1' });
    const prior = ackThreadPermissionChange(db!, { threadId: id, revision: 1, sessionId: 's1', status: 'applied', now: 5 })!;
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's2' });
    expect(abandonApplyingThreadPermissionChange(db!, { threadId: id, revision: 2, prior })).toBe(true);
    expect(getThreadPermissionPolicy(db!, id)).toEqual(prior);
    // Already settled (not applying): a late abandon is a no-op.
    expect(abandonApplyingThreadPermissionChange(db!, { threadId: id, revision: 1, prior })).toBe(false);
    beginThreadPermissionChange(db!, { threadId: id, requestedMode: 'full', sessionId: 's3' });
    failApplyingThreadPermissionChanges(db!, { reason: 'host-restarted' });
    expect(abandonApplyingThreadPermissionChange(db!, { threadId: id, revision: 2, prior })).toBe(false);
    // Fail keeps the last applied mode: it stays the effective, unconfirmed mode.
    expect(getThreadPermissionPolicy(db!, id)).toMatchObject({ status: 'failed', reason: 'host-restarted', appliedMode: 'auto' });
  });

  it('sanitizePolicyReason bounds and nulls empties', () => {
    expect(sanitizePolicyReason(null)).toBeNull();
    expect(sanitizePolicyReason('  \n ')).toBeNull();
    expect(sanitizePolicyReason('a\u0000b')).toBe('a b');
  });
});

describe('settlePermissionInteractionsByRequestIds', () => {
  const create = (threadId: string, requestId: string, payload: unknown) => createPendingInteraction(db!, {
    threadId, turnId: 't', providerId: 'claude-code', providerThreadId: 'pt', providerRequestId: requestId,
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload)
  });

  it('settles only listed permission approvals; questions, plans, others stay pending', () => {
    const id = setup();
    const perm = create(id, 'perm', { kind: 'approval', subject: { kind: 'command' } });
    const perm2 = create(id, 'perm2', { kind: 'approval', subject: { kind: 'file_change' } });
    const unlisted = create(id, 'unlisted', { kind: 'approval', subject: { kind: 'command' } });
    const question = create(id, 'question', { kind: 'user_question', questions: [] });
    const plan = create(id, 'plan', { kind: 'approval', subject: { kind: 'plan' } });
    const junk = create(id, 'junk', 'not json');
    const settled = settlePermissionInteractionsByRequestIds(db!, {
      threadId: id,
      providerRequestIds: ['perm', 'perm', 'perm2', 'question', 'plan', 'junk', 'missing'],
      statusReason: 'permission-policy-changed'
    });
    expect(settled.map((r) => r.id).sort()).toEqual([perm.id, perm2.id].sort());
    expect(getPendingInteraction(db!, perm.id)).toMatchObject({ status: 'interrupted', statusReason: 'permission-policy-changed' });
    for (const row of [unlisted, question, plan, junk]) expect(getPendingInteraction(db!, row.id)?.status).toBe('pending');
  });

  it('is exactly-once and skips resolving rows and other threads', () => {
    const id = setup();
    const resolving = create(id, 'r1', { kind: 'approval', subject: { kind: 'command' } });
    setPendingInteractionResolving(db!, { id: resolving.id, resolution: '{}' });
    const live = create(id, 'r2', { kind: 'approval', subject: { kind: 'command' } });
    const args = { threadId: id, providerRequestIds: ['r1', 'r2'], statusReason: 'x' };
    expect(settlePermissionInteractionsByRequestIds(db!, args).map((r) => r.id)).toEqual([live.id]);
    expect(settlePermissionInteractionsByRequestIds(db!, args)).toEqual([]);
    expect(getPendingInteraction(db!, resolving.id)?.status).toBe('resolving');
    expect(settlePermissionInteractionsByRequestIds(db!, { ...args, threadId: 'someone-else' })).toEqual([]);
    expect(settlePermissionInteractionsByRequestIds(db!, { ...args, providerRequestIds: [] })).toEqual([]);
  });

  it('skips rows raised after the cutoff', () => {
    const id = setup();
    const row = create(id, 'late', { kind: 'approval', subject: { kind: 'command' } });
    const args = { threadId: id, providerRequestIds: ['late'], statusReason: 'x' };
    expect(settlePermissionInteractionsByRequestIds(db!, { ...args, createdAtOrBefore: row.createdAt - 1 })).toEqual([]);
    expect(settlePermissionInteractionsByRequestIds(db!, { ...args, createdAtOrBefore: row.createdAt })).toHaveLength(1);
  });
});
