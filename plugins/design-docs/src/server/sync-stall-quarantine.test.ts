import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginDatabase, PluginPeerRequest, PluginSdkPeers, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { DesignDocPeerService } from './peer-service.js';
import { DesignDocSyncStore } from './sync-store.js';
import { DesignDocStore } from './store.js';
import { createTestDatabase } from './test-db.js';
import { canonicalPeerHash } from '../shared/peer-contract.js';
import { createRoster, requestRetirement } from './peer-slots.js';
import { MAX_PEER_PAGE_OPERATIONS } from '../shared/peer-limits.js';
import { classifyDelivery, diagnoseFault, MAX_STALL_STRIKES, parkedStallError, parseStall, stallError } from '../shared/sync-classify.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3') as typeof import('better-sqlite3');
const user = { kind: 'user' as const, label: 'You', threadId: null };
const MINUTE = 60_000;
const members = ['a', 'b'].map((name) => ({ replicaId: `replica-${name}`, machineId: `machine-${name}`, sponsorReplicaId: null, joinedAt: 1 }));
const cleanup: Array<() => void> = [];
// Only Date is faked: the store clock, backoff and pass budget follow it, while real timers keep the worker's yields working.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: false }); vi.setSystemTime(1_800_000_000_000); });
afterEach(() => { cleanup.splice(0).reverse().forEach((fn) => fn()); vi.restoreAllMocks(); vi.useRealTimers(); });
/** Polls on real timers until `check` stops throwing. Not `vi.waitFor`: with fake timers active that advances the faked Date on every poll. */
async function until(check: () => void, timeoutMs = 10_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    try { return check(); } catch (error) { if (performance.now() > deadline) throw error; }
    await new Promise<void>((resolve) => setTimeout(resolve, 2));
  }
}
/**
 * Waits (real time, bounded) until a peer method has been called. A pass yields to the heartbeat with a REAL setTimeout(0)
 * between intents, so counting setImmediate turns is load-sensitive: they can all run before one 1 ms timer fires.
 */
const called = (counts: Map<string, number>, method: string) => until(() => expect(counts.get(method) ?? 0).toBeGreaterThanOrEqual(1));
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

// ---------------------------------------------------------------- store level (in-memory, injected clock)

function storeFixture() {
  const state = { clock: 1_000_000 };
  const db = createTestDatabase();
  let sync!: DesignDocSyncStore;
  const store = new DesignDocStore(db, { onMutation: (mutation) => sync.recordLocalMutation(mutation) });
  sync = new DesignDocSyncStore(db, { now: () => state.clock });
  sync.initialize('repo-a', 'replica-a');
  sync.setGroup('repo-a', 'group-a', [
    { replicaId: 'replica-a', machineId: 'machine-a', sponsorReplicaId: null, joinedAt: 1 },
    { replicaId: 'replica-b', machineId: 'machine-b', sponsorReplicaId: 'replica-a', joinedAt: 2 }
  ]);
  const doc = (title: string) => { state.clock += 1000; return store.create({ title, status: 'approved', template: 'blank' }, user); };
  const retry = (id: string) => db.prepare('SELECT attempts, next_at AS nextAt, last_attempt AS lastAttempt, error FROM sync_retry WHERE intent_id = ?').get(id) as
    { attempts: number; nextAt: number; lastAttempt: number; error: string } | undefined;
  const stateOf = (id: string) => (db.prepare('SELECT state FROM sync_intents WHERE id = ?').get(id) as { state: string }).state;
  const intentFor = (docId: string) => sync.readyIntents('repo-a', 100, true, docId)[0]!;
  const govern = (roster: ReturnType<typeof createRoster>) => {
    db.prepare('UPDATE sync_group_control SET roster_json = ?').run(JSON.stringify(roster));
    db.prepare('UPDATE sync_repositories SET roster_epoch = ?').run(roster.rosterEpoch);
  };
  const root = () => createRoster('repo-a', 'group-a', sync.members('repo-a'), 'genesis', 'replica-a');
  return { state, db, store, sync, doc, retry, stateOf, intentFor, govern, root };
}

describe('beginAttempt write-ahead marker', () => {
  it('records the attempt before any work and counts strikes until the delivery is parked', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Stalls').id);
    const t0 = f.state.clock;
    expect(f.sync.beginAttempt(intent, 'peer-lookup')).toEqual({ run: true, strikes: 1, stalledStep: null });
    expect(f.retry(intent.id)).toMatchObject({ attempts: 1, nextAt: t0 + 5 * MINUTE, lastAttempt: t0 });
    expect(parseStall(f.retry(intent.id)!.error)).toEqual({ step: 'peer-lookup', strikes: 1, parked: false });

    f.sync.noteAttemptStep(intent, 1, 'transfer');
    expect(parseStall(f.retry(intent.id)!.error)).toEqual({ step: 'transfer', strikes: 1, parked: false });
    expect(f.retry(intent.id)!.nextAt).toBe(t0 + 5 * MINUTE);

    // The worker was killed here: nothing settled the attempt, so the next one is strike 2 and still runs.
    f.state.clock += 5 * MINUTE + 1;
    const t1 = f.state.clock;
    expect(f.sync.beginAttempt(intent, 'peer-lookup')).toEqual({ run: true, strikes: 2, stalledStep: 'transfer' });
    expect(f.retry(intent.id)).toMatchObject({ attempts: 2, nextAt: t1 + 10 * MINUTE });

    // Killed again: the third try is refused, parked as blocked, and no attempt is counted for it.
    f.state.clock += 10 * MINUTE + 1;
    expect(f.sync.beginAttempt(intent, 'peer-lookup')).toEqual({ run: false, strikes: 2, stalledStep: 'peer-lookup' });
    expect(f.stateOf(intent.id)).toBe('blocked');
    expect(f.retry(intent.id)!.attempts).toBe(2);
    // The marker is rewritten to the parked form, which keeps the step and the strike count.
    expect(f.retry(intent.id)!.error).toBe(parkedStallError('peer-lookup', 2));
    expect(f.sync.readyIntents('repo-a', 100, true)).toEqual([]);
    // Parking is idempotent.
    expect(f.sync.beginAttempt(intent, 'peer-lookup')).toEqual({ run: false, strikes: 2, stalledStep: 'peer-lookup' });
    expect(f.stateOf(intent.id)).toBe('blocked');
    expect(f.retry(intent.id)!.error).toBe(parkedStallError('peer-lookup', 2));
  });

  it('adds a strike on top of an ordinary failure history without losing its attempt count', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('After offline').id);
    expect(f.sync.deferIntent(intent, 'not connected')).toBe(1);
    expect(f.sync.deferIntent(intent, 'not connected')).toBe(2);
    expect(f.sync.beginAttempt(intent, 'handshake')).toEqual({ run: true, strikes: 1, stalledStep: null });
    expect(f.retry(intent.id)!.attempts).toBe(3);
  });

  it('noteAttemptStep is a no-op once the attempt settled and never touches other errors', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Settled').id);
    f.sync.noteAttemptStep(intent, 1, 'transfer');
    expect(f.retry(intent.id)).toBeUndefined();
    f.sync.beginAttempt(intent, 'peer-lookup');
    f.sync.deferIntent(intent, 'not connected', true);
    f.sync.noteAttemptStep(intent, 1, 'transfer');
    expect(f.retry(intent.id)!.error).toBe('not connected');
  });
});

describe('await steps earn no strike', () => {
  it('noteAttemptStep sets next_at from the step: await-* waits 15 minutes, any other step 5 minutes per strike', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Backoff').id);
    f.sync.beginAttempt(intent, 'peer-lookup');
    const t0 = f.state.clock;
    f.sync.noteAttemptStep(intent, 1, 'await-handshake');
    expect(f.retry(intent.id)).toMatchObject({ nextAt: t0 + 15 * MINUTE });
    expect(parseStall(f.retry(intent.id)!.error)).toEqual({ step: 'await-handshake', strikes: 1, parked: false });
    f.sync.noteAttemptStep(intent, 2, 'chunks');
    expect(f.retry(intent.id)).toMatchObject({ nextAt: t0 + 10 * MINUTE });
    expect(parseStall(f.retry(intent.id)!.error)).toEqual({ step: 'chunks', strikes: 2, parked: false });
  });

  it('noteAttemptStep leaves a parked marker alone', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Parked stays').id);
    f.db.prepare("UPDATE sync_intents SET state = 'blocked' WHERE id = ?").run(intent.id);
    f.db.prepare("INSERT INTO sync_retry VALUES (?, 2, 0, 0, ?)").run(intent.id, parkedStallError('chunks', 2));
    f.sync.noteAttemptStep(intent, 1, 'await-transfer');
    expect(f.retry(intent.id)).toMatchObject({ nextAt: 0, error: parkedStallError('chunks', 2) });
  });

  it('a kill found in an await-* step adds no strike, so repeated await stalls never park the doc', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Slow peer').id);
    for (let round = 0; round < 6; round++) {
      expect(f.sync.beginAttempt(intent, 'peer-lookup')).toMatchObject({ run: true, strikes: 1 });
      f.sync.noteAttemptStep(intent, 1, 'await-transfer');
      const stalledAt = f.state.clock;
      expect(f.retry(intent.id)!.nextAt).toBe(stalledAt + 15 * MINUTE);
      // Killed while waiting: backs off 15 minutes, and the next try is again strike 1.
      expect(f.sync.readyIntents('repo-a')).toEqual([]);
      f.state.clock += 15 * MINUTE + 1;
      expect(f.sync.readyIntents('repo-a').map((i) => i.id)).toEqual([intent.id]);
    }
    expect(f.stateOf(intent.id)).toBe('pending');
    // The next attempt reports where the previous one stopped.
    expect(f.sync.beginAttempt(intent, 'peer-lookup')).toEqual({ run: true, strikes: 1, stalledStep: 'await-transfer' });
    expect(f.retry(intent.id)!.attempts).toBe(7);
  });

  it('a non-await stall parks after MAX_STALL_STRIKES, and an await stall on top keeps the strikes already earned', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Chunk stall').id);
    expect(f.sync.beginAttempt(intent, 'peer-lookup').strikes).toBe(1);
    f.sync.noteAttemptStep(intent, 1, 'chunks');
    f.state.clock += 5 * MINUTE + 1;
    expect(f.sync.beginAttempt(intent, 'peer-lookup')).toMatchObject({ run: true, strikes: 2, stalledStep: 'chunks' });
    f.sync.noteAttemptStep(intent, 2, 'chunks');
    f.state.clock += 10 * MINUTE + 1;
    expect(MAX_STALL_STRIKES).toBe(2);
    expect(f.sync.beginAttempt(intent, 'peer-lookup')).toEqual({ run: false, strikes: 2, stalledStep: 'chunks' });
    expect(f.stateOf(intent.id)).toBe('blocked');

    const other = f.intentFor(f.doc('Mixed stalls').id);
    f.sync.beginAttempt(other, 'peer-lookup');
    f.sync.noteAttemptStep(other, 1, 'chunks');
    f.state.clock += 5 * MINUTE + 1;
    expect(f.sync.beginAttempt(other, 'peer-lookup').strikes).toBe(2);
    f.sync.noteAttemptStep(other, 2, 'await-apply');
    f.state.clock += 15 * MINUTE + 1;
    // The await stall is forgiven (effective prior is 1), so the doc is tried again as strike 2 rather than parked.
    expect(f.sync.beginAttempt(other, 'peer-lookup')).toEqual({ run: true, strikes: 2, stalledStep: 'await-apply' });
    expect(f.stateOf(other.id)).toBe('pending');
  });
});

describe('in-flight and parked markers are shown differently', () => {
  function status(f: ReturnType<typeof storeFixture>, docId: string) { return f.sync.docSyncStatuses(docId)[0]!; }

  it('an in-flight marker is waiting, has no fault and is hidden from lastError in both read models', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Sending').id);
    f.sync.beginAttempt(intent, 'peer-lookup');
    f.sync.noteAttemptStep(intent, 1, 'await-transfer');
    const error = f.retry(intent.id)!.error;
    expect(classifyDelivery(error)).toBe('waiting');
    expect(diagnoseFault(error)).toBeNull();
    expect(f.sync.queuedDeliveries(intent.docId)[0]).toMatchObject({ state: 'waiting', lastError: null, lastErrorAt: null, parked: false });
    expect(status(f, intent.docId)).toMatchObject({ state: 'waiting', lastError: null, lastErrorAt: null });
  });

  it('a parked marker is failed, carries the stall fault and is visible in both read models', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Parked').id);
    for (let i = 0; i < 3; i++) { f.sync.beginAttempt(intent, 'chunks'); f.state.clock += 10 * MINUTE + 1; }
    const error = f.retry(intent.id)!.error;
    expect(parseStall(error)).toEqual({ step: 'chunks', strikes: 2, parked: true });
    expect(classifyDelivery(error)).toBe('failed');
    expect(diagnoseFault(error)).toMatchObject({ code: 'stall' });
    expect(f.sync.queuedDeliveries(intent.docId)[0]).toMatchObject({ state: 'failed', lastError: expect.stringContaining('parked after 2 strikes'), parked: true });
    expect(status(f, intent.docId)).toMatchObject({ state: 'failed', lastError: expect.stringContaining('parked after 2 strikes') });
  });

  it('an ordinary error still shows through both read models', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Plain failure').id);
    f.sync.deferIntent(intent, 'peer request failed: 400');
    expect(f.sync.queuedDeliveries(intent.docId)[0]).toMatchObject({ state: 'failed', lastError: 'peer request failed: 400' });
    expect(status(f, intent.docId)).toMatchObject({ state: 'failed', lastError: 'peer request failed: 400' });
  });
});

describe('releaseAttempt', () => {
  it('swaps an in-flight marker for the real error without counting an attempt, and never creates a row', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Released').id);
    f.sync.releaseAttempt(intent, 'no row yet');
    expect(f.retry(intent.id)).toBeUndefined();
    f.sync.beginAttempt(intent, 'peer-lookup');
    f.sync.releaseAttempt(intent, 'database is locked');
    expect(f.retry(intent.id)).toMatchObject({ attempts: 1, error: 'database is locked' });
    // A settled (non-marker) error is left alone.
    f.sync.releaseAttempt(intent, 'something else');
    expect(f.retry(intent.id)!.error).toBe('database is locked');
  });

  it('bounds and redacts the error text it stores', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Redacted').id);
    f.sync.beginAttempt(intent, 'peer-lookup');
    f.sync.releaseAttempt(intent, `failed token=SECRET123 ${'z'.repeat(1000)}`);
    const text = f.retry(intent.id)!.error;
    expect(text).not.toContain('SECRET123');
    expect(text.length).toBeLessThan(400);
  });
});

describe('background phase guard', () => {
  const phaseRow = (f: ReturnType<typeof storeFixture>, name: string) =>
    f.db.prepare('SELECT attempts, error FROM sync_retry WHERE intent_id = ?').get(`bgphase:${name}`) as { attempts: number; error: string } | undefined;

  it('a clean enter/leave cycle runs every time and leaves no row', () => {
    const f = storeFixture();
    for (let i = 0; i < 25; i++) {
      expect(f.sync.enterBackgroundPhase('sweep')).toBe(true);
      expect(phaseRow(f, 'sweep')).toMatchObject({ error: 'running' });
      f.sync.leaveBackgroundPhase('sweep');
      expect(phaseRow(f, 'sweep')).toBeUndefined();
    }
  });

  it('an unfinished run is skipped for the configured number of passes, then runs again', () => {
    const f = storeFixture();
    expect(f.sync.enterBackgroundPhase('compact')).toBe(true);
    // The worker was killed here: no leave. The next enter notices and starts skipping.
    expect(f.sync.enterBackgroundPhase('compact')).toBe(false);
    expect(phaseRow(f, 'compact')).toEqual({ attempts: 10, error: 'skipping' });
    // leave must not clear a skip countdown.
    f.sync.leaveBackgroundPhase('compact');
    expect(phaseRow(f, 'compact')).toMatchObject({ error: 'skipping' });
    let skipped = 1;
    while (!f.sync.enterBackgroundPhase('compact')) { skipped++; expect(skipped).toBeLessThan(30); }
    // The detecting pass plus the ten countdown passes are skipped, then the phase runs again.
    expect(skipped).toBe(11);
    expect(phaseRow(f, 'compact')).toMatchObject({ error: 'running' });
    f.sync.leaveBackgroundPhase('compact');
    expect(phaseRow(f, 'compact')).toBeUndefined();
  });

  it('names are independent and leaving an unknown phase is a no-op', () => {
    const f = storeFixture();
    expect(f.sync.enterBackgroundPhase('sweep')).toBe(true);
    expect(f.sync.enterBackgroundPhase('compact')).toBe(true);
    f.sync.leaveBackgroundPhase('never-entered');
    f.sync.leaveBackgroundPhase('sweep');
    expect(phaseRow(f, 'sweep')).toBeUndefined();
    expect(phaseRow(f, 'compact')).toMatchObject({ error: 'running' });
  });

  it('phase rows are not deliveries and do not disturb the ready queue', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Alongside').id);
    f.sync.enterBackgroundPhase('sweep'); f.sync.enterBackgroundPhase('sweep');
    expect(f.sync.readyIntents('repo-a', 100, true).map((i) => i.id)).toEqual([intent.id]);
    expect(f.sync.queuedDeliveries().map((entry) => entry.docId)).toEqual([intent.docId]);
  });
});

describe('deferIntent counted flag', () => {
  it('a settled failure after beginAttempt is attempt 1, not 2, and replaces the marker', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Counted once').id);
    f.sync.beginAttempt(intent, 'peer-lookup');
    expect(f.sync.deferIntent(intent, 'not connected', true)).toBe(1);
    expect(f.retry(intent.id)).toMatchObject({ attempts: 1, error: 'not connected', nextAt: f.state.clock + 1000 });
    expect(parseStall(f.retry(intent.id)!.error)).toBeNull();
    // Uncounted callers keep their old behaviour: one more attempt.
    expect(f.sync.deferIntent(intent, 'not connected')).toBe(2);
  });

  it('counted still records one attempt when no marker row exists', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('No marker').id);
    expect(f.sync.deferIntent(intent, 'not connected', true)).toBe(1);
    expect(f.retry(intent.id)!.attempts).toBe(1);
  });

  it('a counted failure on the tenth recorded attempt parks the intent', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Tenth').id);
    f.db.prepare("INSERT INTO sync_retry VALUES (?, 9, 0, 0, 'not connected')").run(intent.id);
    f.sync.beginAttempt(intent, 'peer-lookup');
    expect(f.sync.deferIntent(intent, 'still failing', true)).toBe(10);
    expect(f.stateOf(intent.id)).toBe('blocked');
  });

  it('clears the marker on every early return so a stale strike cannot park a doc that is gone', () => {
    const f = storeFixture();
    const gone = f.intentFor(f.doc('Not pending').id);
    f.sync.beginAttempt(gone, 'peer-lookup');
    f.db.prepare("UPDATE sync_intents SET state = 'synced' WHERE id = ?").run(gone.id);
    expect(f.sync.deferIntent(gone, 'late', true)).toBe(0);
    expect(f.retry(gone.id)).toBeUndefined();

    const toRetiringPeer = f.intentFor(f.doc('Recipient retiring').id);
    f.sync.beginAttempt(toRetiringPeer, 'peer-lookup');
    f.govern(requestRetirement(f.root(), 'replica-a', 'replica-b'));
    expect(f.sync.deferIntent(toRetiringPeer, 'late', true)).toBe(0);
    expect(f.stateOf(toRetiringPeer.id)).toBe('blocked');
    expect(f.retry(toRetiringPeer.id)).toBeUndefined();

    // A non-stall row is not a marker and survives the same early return.
    f.db.prepare("INSERT INTO sync_retry VALUES ('keep', 3, 0, 0, 'not connected')").run();
    f.db.prepare("UPDATE sync_intents SET state = 'synced'").run();
    const other = { ...toRetiringPeer, id: 'keep' };
    expect(f.sync.deferIntent(other, 'x', true)).toBe(0);
    expect(f.retry('keep')).toMatchObject({ attempts: 3, error: 'not connected' });
  });

  it('clears the marker when the local replica itself is retiring', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Self retiring').id);
    f.sync.beginAttempt(intent, 'peer-lookup');
    f.govern(requestRetirement(f.root(), 'replica-b', 'replica-a'));
    expect(f.sync.deferIntent(intent, 'late', true)).toBe(0);
    expect(f.retry(intent.id)).toBeUndefined();
  });
});

describe('retryBlockedIntents and stall-parked deliveries', () => {
  function parked(f: ReturnType<typeof storeFixture>, title: string) {
    const intent = f.intentFor(f.doc(title).id);
    for (let i = 0; i < 3; i++) { f.sync.beginAttempt(intent, 'transfer'); f.state.clock += 10 * MINUTE + 1; }
    expect(f.stateOf(intent.id)).toBe('blocked');
    return intent;
  }

  it('global retry revives a stall-parked row at strike 1 behind every untried doc, and one more stall parks it again', () => {
    const f = storeFixture();
    const stalled = parked(f, 'Stalled');
    const offline = f.intentFor(f.doc('Offline').id);
    f.db.prepare("UPDATE sync_intents SET state = 'blocked' WHERE id = ?").run(offline.id);
    f.db.prepare("INSERT INTO sync_retry VALUES (?, 10, 0, 0, 'not connected')").run(offline.id);
    const fresh = f.intentFor(f.doc('Fresh').id);
    f.sync.retryBlockedIntents();
    expect(f.stateOf(offline.id)).toBe('pending');
    expect(f.stateOf(stalled.id)).toBe('pending');
    expect(f.retry(stalled.id)).toMatchObject({ nextAt: 0, lastAttempt: f.state.clock, error: stallError('transfer', MAX_STALL_STRIKES - 1) });
    expect(parseStall(f.retry(stalled.id)!.error)).toEqual({ step: 'transfer', strikes: 1, parked: false });
    // It is ready at once, but sorts after the docs that were not tried this round.
    f.state.clock += 1000;
    const order = f.sync.readyIntents('repo-a').map((i) => i.id);
    expect(order).toContain(stalled.id);
    expect(order.indexOf(stalled.id)).toBeGreaterThan(order.indexOf(fresh.id));
    expect(order.at(-1)).toBe(stalled.id);
    // One more stall and the doc is parked again, without running.
    expect(f.sync.beginAttempt(stalled, 'peer-lookup')).toMatchObject({ run: true, strikes: 2, stalledStep: 'transfer' });
    f.state.clock += 10 * MINUTE + 1;
    expect(f.sync.beginAttempt(stalled, 'peer-lookup')).toMatchObject({ run: false, strikes: 2 });
    expect(f.stateOf(stalled.id)).toBe('blocked');
    expect(parseStall(f.retry(stalled.id)!.error)).toMatchObject({ parked: true });
  });

  it('global retry leaves an in-flight stall row untouched, while a per-doc retry resets it', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('In flight').id);
    f.sync.beginAttempt(intent, 'peer-lookup');
    f.sync.noteAttemptStep(intent, 1, 'chunks');
    const before = f.retry(intent.id);
    f.state.clock += 1000;
    f.sync.retryBlockedIntents();
    expect(f.retry(intent.id)).toEqual(before);
    expect(f.stateOf(intent.id)).toBe('pending');
    f.sync.retryBlockedIntents(intent.docId);
    expect(f.retry(intent.id)).toBeUndefined();
    expect(f.sync.beginAttempt(intent, 'peer-lookup')).toEqual({ run: true, strikes: 1, stalledStep: null });
  });

  it('retry for one doc revives that stall-parked row only and resets its history', () => {
    const f = storeFixture();
    const stalled = parked(f, 'Stalled');
    const other = parked(f, 'Other stalled');
    const offlineOther = f.intentFor(f.doc('Offline other').id);
    f.db.prepare("UPDATE sync_intents SET state = 'blocked' WHERE id = ?").run(offlineOther.id);
    f.db.prepare("INSERT INTO sync_retry VALUES (?, 10, 0, 0, 'not connected')").run(offlineOther.id);
    f.sync.retryBlockedIntents(stalled.docId);
    expect(f.stateOf(stalled.id)).toBe('pending');
    expect(f.retry(stalled.id)).toBeUndefined();
    expect(f.stateOf(other.id)).toBe('blocked');
    expect(f.stateOf(offlineOther.id)).toBe('blocked');
    // The revived delivery starts again at strike 1.
    expect(f.sync.beginAttempt(stalled, 'peer-lookup')).toEqual({ run: true, strikes: 1, stalledStep: null });
  });

  it('retry for one doc keeps a stall-parked row blocked when its recipient was removed or it holds a conflict receipt', () => {
    const f = storeFixture();
    const stalled = parked(f, 'Stalled');
    f.db.prepare("UPDATE sync_group_members SET removed_at = 1 WHERE replica_id = 'replica-b'").run();
    f.sync.retryBlockedIntents(stalled.docId);
    expect(f.stateOf(stalled.id)).toBe('blocked');
    f.db.prepare("UPDATE sync_group_members SET removed_at = NULL WHERE replica_id = 'replica-b'").run();
    f.db.prepare("INSERT INTO sync_receipts VALUES ('repo-a', 'replica-b', ?, ?, 'conflict', 1)").run(stalled.frozenHead, stalled.scopeHash);
    f.sync.retryBlockedIntents(stalled.docId);
    expect(f.stateOf(stalled.id)).toBe('blocked');
  });

  it('retry ignores a failed row with a non-retryable error even when scoped to its doc', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Hard failure').id);
    f.db.prepare("UPDATE sync_intents SET state = 'blocked' WHERE id = ?").run(intent.id);
    f.db.prepare("INSERT INTO sync_retry VALUES (?, 10, 0, 0, 'immutable version payload hash mismatch')").run(intent.id);
    f.sync.retryBlockedIntents(intent.docId);
    expect(f.stateOf(intent.id)).toBe('blocked');
  });
});

describe('readyIntents ordering and scoping', () => {
  it('puts a stalled doc behind never-attempted ones and hides it while its backoff runs', () => {
    const f = storeFixture();
    const stalled = f.intentFor(f.doc('Stalled first').id);
    const second = f.intentFor(f.doc('Second').id), third = f.intentFor(f.doc('Third').id);
    f.sync.beginAttempt(stalled, 'transfer');
    expect(f.sync.readyIntents('repo-a').map((i) => i.id)).toEqual([second.id, third.id]);
    expect(f.sync.readyIntents('repo-a', 100, true).map((i) => i.id)).toEqual([second.id, third.id, stalled.id]);
    f.state.clock += 5 * MINUTE + 1;
    expect(f.sync.readyIntents('repo-a').map((i) => i.id)).toEqual([second.id, third.id, stalled.id]);
  });

  it('scopes to one doc and honours the backoff only when deferred rows are excluded', () => {
    const f = storeFixture();
    const one = f.intentFor(f.doc('One').id), two = f.intentFor(f.doc('Two').id);
    f.sync.deferIntent(one, 'not connected');
    expect(f.sync.readyIntents('repo-a', 100, false, one.docId)).toEqual([]);
    expect(f.sync.readyIntents('repo-a', 100, true, one.docId).map((i) => i.id)).toEqual([one.id]);
    expect(f.sync.readyIntents('repo-a', 100, true, two.docId).map((i) => i.id)).toEqual([two.id]);
    expect(f.sync.readyIntents('repo-a', 100, true, 'unknown-doc')).toEqual([]);
  });
});

describe('manual freeze paging and doc scope', () => {
  const heads = (f: ReturnType<typeof storeFixture>) => f.sync.manualConsents().flatMap((consent) => Object.keys(consent.heads)).sort();

  it('pages by cursor with a bounded limit and covers every doc exactly once', () => {
    const f = storeFixture();
    const ids = Array.from({ length: 5 }, (_, i) => f.doc(`Doc ${i}`).id).sort();
    f.db.prepare('DELETE FROM sync_intents').run();
    const c1 = f.sync.prepareManual('', { limit: 2 });
    expect(c1).toBe(ids[1]);
    const c2 = f.sync.prepareManual(c1!, { limit: 2 });
    expect(c2).toBe(ids[3]);
    expect(f.sync.prepareManual(c2!, { limit: 2 })).toBeNull();
    expect(heads(f)).toEqual(ids);
  });

  it('clamps the limit between one doc and a protocol page, and floors fractions', () => {
    const f = storeFixture();
    const ids = Array.from({ length: 3 }, (_, i) => f.doc(`Doc ${i}`).id).sort();
    expect(f.sync.prepareManual('', { limit: 0 })).toBe(ids[0]);
    expect(f.sync.prepareManual('', { limit: -5 })).toBe(ids[0]);
    expect(f.sync.prepareManual('', { limit: 2.9 })).toBe(ids[1]);
    expect(f.sync.prepareManual('', { limit: MAX_PEER_PAGE_OPERATIONS * 10 })).toBeNull();
    expect(f.sync.prepareManual('')).toBeNull();
  });

  it('freezeManual honours the cursor, the limit and the doc scope', () => {
    const f = storeFixture();
    const ids = Array.from({ length: 4 }, (_, i) => f.doc(`Doc ${i}`).id).sort();
    expect(new Set(f.sync.freezeManual('', { limit: 2 }).map((i) => i.docId))).toEqual(new Set(ids.slice(0, 2)));
    expect(new Set(f.sync.freezeManual(ids[1]!, { limit: 5 }).map((i) => i.docId))).toEqual(new Set(ids.slice(2)));
    expect(new Set(f.sync.freezeManual('', { docId: ids[2]! }).map((i) => i.docId))).toEqual(new Set([ids[2]]));
  });

  it('a doc-scoped prepare freezes only that doc, ignores the cursor and returns no continuation', () => {
    const f = storeFixture();
    const ids = Array.from({ length: 3 }, (_, i) => f.doc(`Doc ${i}`).id).sort();
    f.db.prepare('DELETE FROM sync_intents').run();
    expect(f.sync.prepareManual(ids[2]!, { docId: ids[0]!, limit: 1 })).toBeNull();
    expect(heads(f)).toEqual([ids[0]]);
  });

  it('a doc-scoped prepare skips an unknown id and a template', () => {
    const f = storeFixture();
    const template = f.doc('Template');
    f.db.prepare("UPDATE docs SET kind = 'template', template_key = 'private' WHERE id = ?").run(template.id);
    expect(f.sync.prepareManual('', { docId: 'missing' })).toBeNull();
    expect(f.sync.prepareManual('', { docId: template.id })).toBeNull();
    expect(heads(f)).toEqual([]);
  });
});

describe('beginPhase and endPhase', () => {
  it('reports the phase left over by a call that never finished, and nothing after a clean end', () => {
    const f = storeFixture();
    const intent = f.intentFor(f.doc('Phase row is not a delivery').id);
    expect(f.sync.beginPhase('sync-all')).toBeNull();
    expect(f.sync.beginPhase('sync-doc')).toBe('sync-all');
    expect(f.sync.beginPhase('sync-doc')).toBe('sync-doc');
    expect(f.sync.readyIntents('repo-a', 100, true).map((i) => i.id)).toEqual([intent.id]);
    f.sync.endPhase();
    expect(f.sync.beginPhase('sync-all')).toBeNull();
    f.sync.endPhase(); f.sync.endPhase();
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM sync_retry WHERE intent_id = 'phase:manual'").get()).toEqual({ n: 0 });
  });
});

// ---------------------------------------------------------------- service level (two file-backed stores)

function fixture(name: string) {
  const folder = mkdtempSync(join(tmpdir(), 'dd-stall-'));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'docs.sqlite');
  let raw: InstanceType<typeof Database>;
  const changed = vi.fn();
  function open() {
    raw = new Database(path);
    raw.exec('CREATE TABLE IF NOT EXISTS migrations (idx INTEGER PRIMARY KEY, hash TEXT NOT NULL)');
    const db: PluginDatabase = {
      prepare: (sql) => raw.prepare(sql), runScript: (sql) => { raw.exec(sql); },
      transaction: (fn) => raw.transaction(fn)(),
      migrate: (statements) => {
        raw.transaction(() => statements.forEach((statement, index) => {
          const hash = canonicalPeerHash(statement);
          if (raw.prepare('SELECT hash FROM migrations WHERE idx = ?').get(index)) return;
          raw.exec(statement);
          raw.prepare('INSERT INTO migrations VALUES (?, ?)').run(index, hash);
        }))();
      }
    };
    let sync!: DesignDocSyncStore;
    const store = new DesignDocStore(db, { onMutation: (mutation) => sync.recordLocalMutation(mutation) });
    sync = new DesignDocSyncStore(db);
    sync.initialize('repo', `replica-${name}`);
    return { db, store, sync, service: new DesignDocPeerService(sync, changed) };
  }
  let state = open();
  cleanup.push(() => raw.close());
  return {
    get db() { return state.db; }, get store() { return state.store; }, get sync() { return state.sync; }, get service() { return state.service; },
    pair() { state.sync.setGroup('repo', 'group', members); },
    restart() { raw.close(); state = open(); }
  };
}
type Fx = ReturnType<typeof fixture>;

const fence = (grantEpoch = 1) => ({ grantEpoch, scope: 'repo', signal: new AbortController().signal, commitSync: async <T>(fn: () => T): Promise<T> => fn() });

/** Sender-side peers that route to a real receiving service. `hang` makes one call never answer, like a blocked worker. */
function transport(from: Fx, to: Fx, hang?: (method: string, nth: number) => boolean, fake?: (method: string) => unknown) {
  const handlers = new Map<string, (request: PluginPeerRequest) => unknown | Promise<unknown>>();
  to.service.register({ sdk: { peers: { handle: (method: string, handler: (request: PluginPeerRequest) => unknown | Promise<unknown>) => handlers.set(method, handler) } },
    onDispose: (dispose: () => void) => cleanup.push(dispose) } as unknown as ZccPluginApi);
  const counts = new Map<string, number>();
  const peers = {
    list: async () => [{ id: 'machine-b', name: 'Peer app', scope: 'repo', grantEpoch: 1, connected: true }], handle: () => {},
    call: vi.fn(async (_peerId: string, method: string, body: unknown) => {
      const nth = (counts.get(method) ?? 0) + 1; counts.set(method, nth);
      if (hang?.(method, nth)) return new Promise<never>(() => {});
      if (fake?.(method) !== undefined) return fake(method);
      const handler = handlers.get(method);
      if (!handler) throw new Error(`unknown method ${method}`);
      return handler({ peerId: `machine-${from.sync.localRepository()!.replicaId.slice(-1)}`, body, ...fence() });
    })
  };
  return { peers: peers as unknown as PluginSdkPeers, counts, calls: peers.call };
}

function pair() { const a = fixture('a'), b = fixture('b'); a.pair(); b.pair(); return { a, b }; }
const makeDoc = (f: Fx, title: string) => { advance(1000); return f.store.create({ title, status: 'approved', template: 'blank' }, user); };
const stateOf = (f: Fx, docId: string) => (f.db.prepare('SELECT state FROM sync_intents WHERE doc_id = ?').get(docId) as { state: string }).state;
const retryOf = (f: Fx, docId: string) => f.db.prepare('SELECT r.attempts, r.error FROM sync_retry r JOIN sync_intents i ON i.id = r.intent_id WHERE i.doc_id = ?').get(docId) as
  { attempts: number; error: string } | undefined;
const warnings = (warn: { mock: { calls: unknown[][] } }) => warn.mock.calls.map((call) => String(call[0]));

/** Makes the ancestry step run for one doc (a fresh doc has no ancestry pages), so a hung `ancestry` call is a stall in a step that is not an await-* wait. */
function stallAncestryFor(f: Fx, docId: string) {
  const real = f.sync.outgoingAncestry.bind(f.sync);
  vi.spyOn(f.sync, 'outgoingAncestry').mockImplementation((intent, carrier) => intent.docId === docId ? [{ ...carrier, docId, stubs: [] } as never] : real(intent, carrier));
}

/** Local work after an ancestry answer (the heartbeat yield) never finishes, like a worker blocked after the other computer already replied. */
function stallAfterAncestryAnswer(f: Fx, counts: Map<string, number>) {
  const service = f.service as unknown as { yieldToHeartbeat: () => Promise<void> };
  const real = service.yieldToHeartbeat.bind(service);
  vi.spyOn(service, 'yieldToHeartbeat').mockImplementation(() => ((counts.get('ancestry') ?? 0) >= 1 ? new Promise<void>(() => {}) : real()));
}
/** The faked Date still follows real time, so a stored `next_at` is `delay` after some instant inside the pass, not exactly after `Date.now()`. */
const expectBackoff = (nextAt: number, passStart: number, delay: number) => { expect(nextAt).toBeGreaterThanOrEqual(passStart + delay); expect(nextAt).toBeLessThanOrEqual(Date.now() + delay); };
const stepOf = (f: Fx, docId: string) => parseStall(retryOf(f, docId)!.error);
const reachedStep = (f: Fx, docId: string, step: string, strikes: number) => until(() => expect(stepOf(f, docId)).toEqual({ step, strikes, parked: false }));

describe('a worker killed mid-delivery', () => {
  it('skips, then parks the stalled doc without a third attempt while other docs keep syncing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a, b } = pair();
    const d1 = makeDoc(a, 'Poison');

    // Pass 1: the ancestry call never answers and the worker is "killed": the promise is abandoned, no catch ever runs.
    stallAncestryFor(a, d1.id);
    const first = transport(a, b, undefined, (method) => (method === 'ancestry' ? { ok: true } : undefined));
    stallAfterAncestryAnswer(a, first.counts);
    void a.service.deliverPending(first.peers);
    await reachedStep(a, d1.id, 'ancestry', 1);
    expect(first.counts.get('ancestry')).toBe(1);
    expect(parseStall(retryOf(a, d1.id)!.error)).toEqual({ step: 'ancestry', strikes: 1, parked: false });
    expect(retryOf(a, d1.id)!.attempts).toBe(1);
    // Mid-flight the marker is bookkeeping, not an error to show.
    expect(a.sync.docSyncStatuses(d1.id)[0]).toMatchObject({ state: 'waiting', lastError: null });

    // Restart. New docs arrive; the stalled one waits out its backoff, then goes behind them.
    a.restart();
    const d2 = makeDoc(a, 'Second'), d3 = makeDoc(a, 'Third');
    expect(a.sync.readyIntents('repo').map((intent) => intent.docId).sort()).toEqual([d2.id, d3.id].sort());
    advance(5 * MINUTE + 1000);
    expect(a.sync.readyIntents('repo').pop()!.docId).toBe(d1.id);

    // Pass 2: d2 and d3 deliver first; then d1 is strike 2 and hangs again at the same step.
    stallAncestryFor(a, d1.id);
    const second = transport(a, b, undefined, (method) => (method === 'ancestry' ? { ok: true } : undefined));
    stallAfterAncestryAnswer(a, second.counts);
    void a.service.deliverPending(second.peers);
    await reachedStep(a, d1.id, 'ancestry', 2);
    expect(second.counts.get('ancestry')).toBe(1);
    expect(b.store.find(d2.id)).not.toBeNull(); expect(b.store.find(d3.id)).not.toBeNull();
    expect(b.store.find(d1.id)).toBeNull();
    expect(parseStall(retryOf(a, d1.id)!.error)).toEqual({ step: 'ancestry', strikes: 2, parked: false });
    expect(warnings(warn).some((line) => line.includes('previous delivery attempt stalled') && line.includes('step=ancestry') && line.includes('strike=2'))).toBe(true);

    // Pass 3: a new doc is delivered, the stalled one is parked without any call for it.
    a.restart();
    const d4 = makeDoc(a, 'Fourth');
    advance(10 * MINUTE + 1000);
    const third = transport(a, b);
    expect(await a.service.deliverPending(third.peers)).toEqual({ attempted: 1, synced: 1, blocked: 1, waiting: 0, needsChoice: 0, failed: 1 });
    expect(third.counts.get('handshake')).toBe(1);
    expect(b.store.find(d4.id)).not.toBeNull(); expect(b.store.find(d1.id)).toBeNull();
    expect(stateOf(a, d1.id)).toBe('blocked');
    expect(retryOf(a, d1.id)!.attempts).toBe(2);
    expect(parseStall(retryOf(a, d1.id)!.error)).toEqual({ step: 'ancestry', strikes: 2, parked: true });
    expect(warnings(warn).some((line) => line.includes('parked after repeated stalls') && line.includes(`doc=${d1.id}`) && line.includes('step=ancestry'))).toBe(true);

    // Later passes leave it parked and the owner sees it as failed with the stall text.
    advance(60 * MINUTE);
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 0 });
    expect(stateOf(a, d1.id)).toBe('blocked');
    expect(a.sync.docSyncStatuses(d1.id)[0]).toMatchObject({ state: 'failed', lastError: expect.stringContaining('parked after 2 strikes') });

    // A general retry (no doc) revives it at strike 1 as an in-flight marker; it is not a fresh start.
    a.sync.retryBlockedIntents();
    expect(stateOf(a, d1.id)).toBe('pending');
    expect(parseStall(retryOf(a, d1.id)!.error)).toEqual({ step: 'ancestry', strikes: 1, parked: false });

    // An owner Sync on that doc delivers just that doc, even one still inside its backoff, and fully resets it.
    const d5 = makeDoc(a, 'Waiting'), d6 = makeDoc(a, 'Hidden by backoff');
    a.sync.deferIntent(a.sync.readyIntents('repo', 100, true, d6.id)[0]!, 'not connected');
    b.sync.prepareManual();
    const scoped = transport(a, b);
    const summary = await a.service.syncNow(scoped.peers, d1.id);
    expect(summary).toMatchObject({ attempted: 1, synced: 1 });
    expect(b.store.find(d1.id)).not.toBeNull();
    expect(b.store.find(d5.id)).toBeNull();
    expect(b.store.find(d6.id)).toBeNull();
    expect(retryOf(a, d1.id)).toBeUndefined();
    expect(stateOf(a, d1.id)).toBe('synced');

    // A scoped Sync ignores backoff for its own doc.
    expect(await a.service.syncNow(transport(a, b).peers, d6.id)).toMatchObject({ attempted: 1, synced: 1 });
    expect(b.store.find(d6.id)).not.toBeNull(); expect(b.store.find(d5.id)).toBeNull();
    // d5 was never touched and is delivered by the next ordinary pass.
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 1, synced: 1 });
    expect(b.store.find(d5.id)).not.toBeNull();
  });

  it('a kill found while waiting on the other computer earns no strike, so the doc is never parked by it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a, b } = pair();
    const d1 = makeDoc(a, 'Slow receiver');

    const passStart = Date.now();
    const first = transport(a, b, (method) => method === 'transfer');
    void a.service.deliverPending(first.peers);
    await called(first.counts, 'transfer');
    expect(first.counts.get('transfer')).toBe(1);
    expect(parseStall(retryOf(a, d1.id)!.error)).toEqual({ step: 'await-transfer', strikes: 1, parked: false });
    const nextAt = () => (a.db.prepare('SELECT r.next_at AS n FROM sync_retry r JOIN sync_intents i ON i.id = r.intent_id WHERE i.doc_id = ?').get(d1.id) as { n: number }).n;
    expectBackoff(nextAt(), passStart, 15 * MINUTE);

    for (let round = 0; round < 4; round++) {
      a.restart();
      // Still inside the 15-minute backoff after 5 minutes: not retried yet.
      advance(5 * MINUTE + 1000);
      expect(a.sync.readyIntents('repo')).toEqual([]);
      advance(10 * MINUTE);
      const again = transport(a, b, (method) => method === 'transfer');
      void a.service.deliverPending(again.peers);
      await called(again.counts, 'transfer');
      expect(again.counts.get('transfer')).toBe(1);
      expect(parseStall(retryOf(a, d1.id)!.error)).toEqual({ step: 'await-transfer', strikes: 1, parked: false });
      expect(stateOf(a, d1.id)).toBe('pending');
    }
    expect(warnings(warn).some((line) => line.includes('parked after repeated stalls'))).toBe(false);

    // Once the receiver answers, the doc simply delivers.
    a.restart();
    advance(15 * MINUTE + 1000);
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 1, synced: 1 });
    expect(b.store.find(d1.id)).not.toBeNull();
    expect(retryOf(a, d1.id)).toBeUndefined();
  });
});

describe('settled attempts', () => {
  it.each([['ancestry', 'await-ancestry'], ['chunk', 'await-chunk']])('a kill while waiting on the %s answer earns no strike and backs off 15 minutes', async (method, awaitStep) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'debug').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a, b } = pair();
    const d1 = makeDoc(a, 'Waits on the peer');
    if (method === 'ancestry') stallAncestryFor(a, d1.id);
    const passStart = Date.now();
    const t = transport(a, b, (name) => name === method);
    void a.service.deliverPending(t.peers);
    await called(t.counts, method);
    await reachedStep(a, d1.id, awaitStep, 1);
    const nextAt = (a.db.prepare('SELECT r.next_at AS n FROM sync_retry r JOIN sync_intents i ON i.id = r.intent_id WHERE i.doc_id = ?').get(d1.id) as { n: number }).n;
    expectBackoff(nextAt, passStart, 15 * MINUTE);
  });

  it('a kill in local ancestry or chunk preparation still earns a strike', () => {
    expect(parseStall(stallError('chunks', 1))).toEqual({ step: 'chunks', strikes: 1, parked: false });
  });

  it('a successful delivery leaves no marker behind', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a, b } = pair();
    const doc = makeDoc(a, 'Fine');
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 1, synced: 1, failed: 0 });
    expect(retryOf(a, doc.id)).toBeUndefined();
    expect(stateOf(a, doc.id)).toBe('synced');
  });

  it('a failed delivery is counted once per pass and carries its own error, not the marker', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a } = pair();
    const doc = makeDoc(a, 'No grant');
    const peers = { list: async () => [], call: vi.fn(), handle: () => {} } as unknown as PluginSdkPeers;
    expect(await a.service.deliverPending(peers)).toMatchObject({ attempted: 1, blocked: 1, waiting: 1, failed: 0 });
    expect(retryOf(a, doc.id)).toEqual({ attempts: 1, error: 'peer grant unavailable' });
    advance(10_000);
    await a.service.deliverPending(peers);
    expect(retryOf(a, doc.id)!.attempts).toBe(2);
    expect(peers.call).not.toHaveBeenCalled();
  });

  it('a recipient dropped from the roster is a counted failure that settles the marker', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a } = pair();
    const doc = makeDoc(a, 'Removed recipient');
    a.db.prepare("UPDATE sync_group_members SET removed_at = 1 WHERE replica_id = 'replica-b'").run();
    const summary = await a.service.deliverPending({ list: async () => [], call: vi.fn(), handle: () => {} } as unknown as PluginSdkPeers);
    expect(summary.attempted).toBe(1);
    expect(retryOf(a, doc.id)).toMatchObject({ attempts: 1, error: 'intent recipient removed from roster' });
  });
});

describe('marker write failure', () => {
  it('falls back to an ordinary counted failure when the write-ahead marker itself cannot be written', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a } = pair();
    const doc = makeDoc(a, 'Marker fails');
    vi.spyOn(a.sync, 'beginAttempt').mockImplementationOnce(() => { throw new Error('disk full'); });
    const peers = { list: async () => [], call: vi.fn(), handle: () => {} } as unknown as PluginSdkPeers;
    expect(await a.service.deliverPending(peers)).toMatchObject({ attempted: 1, blocked: 1, failed: 1 });
    expect(retryOf(a, doc.id)).toEqual({ attempts: 1, error: 'disk full' });
    expect(peers.call).not.toHaveBeenCalled();
  });
});

describe('settling an attempt fails', () => {
  const noGrant = () => ({ list: async () => [], call: vi.fn(), handle: () => {} }) as unknown as PluginSdkPeers;
  const quiet = () => { vi.spyOn(console, 'debug').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {}); return vi.spyOn(console, 'warn').mockImplementation(() => {}); };

  it('carries on with the next doc and releases the in-flight marker with the real error, so no false strike is left', async () => {
    const warn = quiet();
    const { a } = pair();
    const one = makeDoc(a, 'First'), two = makeDoc(a, 'Second');
    vi.spyOn(a.sync, 'deferIntent').mockImplementationOnce(() => { throw new Error('database is locked'); });
    const summary = await a.service.deliverPending(noGrant());
    expect(summary).toMatchObject({ attempted: 2, blocked: 2 });
    for (const doc of [one, two]) {
      expect(parseStall(retryOf(a, doc.id)!.error)).toBeNull();
      expect(retryOf(a, doc.id)).toEqual({ attempts: 1, error: 'peer grant unavailable' });
    }
    expect(warnings(warn).some((line) => line.includes('recording a delivery result failed') && line.includes('database is locked'))).toBe(true);
    // Neither doc carries a strike: a later stall of either starts at strike 1.
    for (const doc of [one, two]) expect(a.sync.beginAttempt(a.sync.readyIntents('repo', 100, true, doc.id)[0]!, 'peer-lookup')).toMatchObject({ run: true, strikes: 1 });
  });

  it('survives the release failing too, and a failure before the marker was written releases nothing', async () => {
    const warn = quiet();
    const { a } = pair();
    const one = makeDoc(a, 'First'), two = makeDoc(a, 'Second');
    const defer = vi.spyOn(a.sync, 'deferIntent').mockImplementation(() => { throw new Error('disk gone'); });
    const release = vi.spyOn(a.sync, 'releaseAttempt').mockImplementation(() => { throw new Error('still gone'); });
    expect(await a.service.deliverPending(noGrant())).toMatchObject({ attempted: 2, blocked: 2 });
    expect(defer).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
    expect(warnings(warn).some((line) => line.includes('recording a delivery result failed'))).toBe(true);
    release.mockClear();

    // beginAttempt itself fails: nothing is marked, so there is nothing to release.
    advance(60 * MINUTE);
    vi.spyOn(a.sync, 'beginAttempt').mockImplementation(() => { throw new Error('disk full'); });
    expect(await a.service.deliverPending(noGrant())).toMatchObject({ attempted: 2, blocked: 2 });
    expect(release).not.toHaveBeenCalled();
    expect([one, two].every((doc) => retryOf(a, doc.id) !== undefined)).toBe(true);
  });
});

describe('background phases inside a pass', () => {
  const quiet = () => { vi.spyOn(console, 'debug').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {}); return vi.spyOn(console, 'warn').mockImplementation(() => {}); };
  const phaseRows = (f: Fx) => f.db.prepare("SELECT intent_id AS id, error FROM sync_retry WHERE intent_id LIKE 'bgphase:%' ORDER BY id").all() as Array<{ id: string; error: string }>;

  it('a clean pass leaves no phase rows behind', async () => {
    quiet();
    const { a, b } = pair();
    makeDoc(a, 'Fine');
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 1, synced: 1 });
    expect(phaseRows(a)).toEqual([]);
  });

  it('a settlement sweep that never finished is skipped, and the pass still delivers its docs', async () => {
    const warn = quiet();
    const { a, b } = pair();
    const doc = makeDoc(a, 'Delivered anyway');
    const sweep = vi.spyOn(a.sync, 'sweepAutoSettlements');
    expect(a.sync.enterBackgroundPhase('sweep')).toBe(true); // the previous run was killed inside it
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 1, synced: 1 });
    expect(sweep).not.toHaveBeenCalled();
    expect(b.store.find(doc.id)).not.toBeNull();
    expect(warnings(warn).some((line) => line.includes('sweep step skipped'))).toBe(true);
    expect(phaseRows(a).find((row) => row.id === 'bgphase:sweep')).toMatchObject({ error: 'skipping' });

    // After the countdown the sweep runs again.
    let passes = 0;
    while (sweep.mock.calls.length === 0 && passes++ < 20) await a.service.deliverPending(transport(a, b).peers);
    expect(sweep).toHaveBeenCalledOnce();
    // The pass that found the unfinished run plus the ten countdown passes were skipped (one more than the constant suggests).
    expect(passes).toBe(10 + 1);
    expect(phaseRows(a)).toEqual([]);
  });

  it('a compaction that never finished is skipped, and the pass still delivers its docs', async () => {
    const warn = quiet();
    const { a, b } = pair();
    const doc = makeDoc(a, 'Delivered anyway');
    const compact = vi.spyOn(a.sync, 'compact');
    expect(a.sync.enterBackgroundPhase('compact')).toBe(true);
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 1, synced: 1 });
    expect(compact).not.toHaveBeenCalled();
    expect(b.store.find(doc.id)).not.toBeNull();
    expect(warnings(warn).some((line) => line.includes('compact step skipped'))).toBe(true);
    expect(phaseRows(a).map((row) => row.id)).toEqual(['bgphase:compact']);

    // With the guard clear, compaction runs after a synced pass and leaves no row.
    a.db.prepare("DELETE FROM sync_retry WHERE intent_id LIKE 'bgphase:%'").run();
    makeDoc(a, 'Second');
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 1, synced: 1 });
    expect(compact).toHaveBeenCalledOnce();
    expect(phaseRows(a)).toEqual([]);
  });

  it('a phase that throws still leaves the guard clear, so it is not skipped next time', async () => {
    quiet();
    const { a, b } = pair();
    makeDoc(a, 'Survivor');
    vi.spyOn(a.sync, 'sweepAutoSettlements').mockImplementationOnce(() => { throw new Error('sweep failed'); });
    await expect(a.service.deliverPending(transport(a, b).peers)).rejects.toThrow('sweep failed');
    expect(phaseRows(a)).toEqual([]);
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 1, synced: 1 });
  });
});

describe('one pass at a time, owner doc first', () => {
  it('a doc-scoped request asks the running pass to stop after its current doc, then runs alone', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a, b } = pair();
    for (const title of ['One', 'Two', 'Three']) makeDoc(a, title);
    const [first, second, third] = a.sync.readyIntents('repo').map((intent) => intent.docId);
    const t = transport(a, b);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const inner = t.calls.getMockImplementation()!;
    let gated = false;
    t.calls.mockImplementation(async (peerId, method, body) => {
      if (method === 'handshake' && !gated) { gated = true; await gate; }
      return inner(peerId, method, body);
    });

    const backlog = a.service.deliverPending(t.peers);
    await until(() => expect(gated).toBe(true));
    expect(a.service.deliverPending(t.peers)).toBe(backlog);
    const scoped = a.service.deliverPending(t.peers, second);
    release();
    const [backlogResult, scopedResult] = await Promise.all([backlog, scoped]);
    expect(backlogResult).toMatchObject({ attempted: 1, synced: 1 });
    expect(scopedResult).toMatchObject({ attempted: 1, synced: 1 });
    expect(b.store.find(first!)).not.toBeNull(); expect(b.store.find(second!)).not.toBeNull();
    expect(b.store.find(third!)).toBeNull();
    expect(stateOf(a, third!)).toBe('pending');
    // The pause request does not leak into the next backlog pass.
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 1, synced: 1 });
    expect(b.store.find(third!)).not.toBeNull();
  });

  it('a scoped request still runs after the pass it waited for failed', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a, b } = pair();
    const doc = makeDoc(a, 'Survivor');
    vi.spyOn(a.sync, 'sweepAutoSettlements').mockImplementationOnce(() => { throw new Error('sweep failed'); });
    const peers = transport(a, b).peers;
    const broken = a.service.deliverPending(peers);
    const scoped = a.service.deliverPending(peers, doc.id);
    await expect(broken).rejects.toThrow('sweep failed');
    expect(await scoped).toMatchObject({ attempted: 1, synced: 1 });
  });

  it('stops starting new docs once the pass budget is spent, and the next pass resumes', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a, b } = pair();
    const ids = ['One', 'Two', 'Three'].map((title) => makeDoc(a, title).id);
    const t = transport(a, b);
    const inner = t.calls.getMockImplementation()!;
    let spent = false;
    t.calls.mockImplementation(async (peerId, method, body) => {
      if (!spent) { spent = true; advance(61_000); }
      return inner(peerId, method, body);
    });
    expect(await a.service.deliverPending(t.peers)).toMatchObject({ attempted: 1, synced: 1 });
    expect(ids.filter((id) => b.store.find(id))).toHaveLength(1);
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 2, synced: 2 });
    expect(ids.every((id) => b.store.find(id))).toBe(true);
  });

  it('a pass inside its budget runs every ready doc', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { a, b } = pair();
    for (const title of ['One', 'Two']) makeDoc(a, title);
    advance(59_000);
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 2, synced: 2 });
  });
});

describe('syncNow phases', () => {
  const idle = () => ({ list: async () => [], call: vi.fn(), handle: () => {} }) as unknown as PluginSdkPeers;
  const quiet = () => { vi.spyOn(console, 'debug').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {}); };

  it('freezes a large database in small pages with a continuation cursor', async () => {
    quiet();
    const { a } = pair();
    const total = 66;
    for (let i = 0; i < total; i++) a.store.create({ title: `Doc ${i}`, status: 'approved', template: 'blank' }, user);
    const prepare = vi.spyOn(a.sync, 'prepareManual');
    await a.service.syncNow(idle());
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(prepare.mock.calls[0]).toEqual(['', { limit: 32 }]);
    expect(prepare.mock.calls[1]![0]).not.toBe('');
    expect(prepare.mock.calls[1]![1]).toEqual({ limit: 32 });
    const covered = new Set(a.sync.manualConsents().flatMap((consent) => Object.keys(consent.heads)));
    expect(covered.size).toBe(total);
  });

  it('stops paging after a hard page cap even if the store keeps returning a cursor', async () => {
    quiet();
    const { a } = pair();
    const prepare = vi.spyOn(a.sync, 'prepareManual').mockReturnValue('more');
    (a.service as unknown as { yieldToHeartbeat: () => Promise<void> }).yieldToHeartbeat = async () => {};
    await a.service.syncNow(idle());
    expect(prepare).toHaveBeenCalledTimes(1000);
  });

  it('syncNow for one doc freezes just that doc and delivers only it', async () => {
    quiet();
    const { a } = pair();
    const one = makeDoc(a, 'One'), two = makeDoc(a, 'Two');
    const prepare = vi.spyOn(a.sync, 'prepareManual');
    const retry = vi.spyOn(a.sync, 'retryBlockedIntents');
    const ready = vi.spyOn(a.sync, 'readyIntents');
    await a.service.syncNow(idle(), two.id);
    expect(prepare).toHaveBeenCalledExactlyOnceWith('', { docId: two.id });
    expect(retry).toHaveBeenCalledExactlyOnceWith(two.id);
    expect(ready).toHaveBeenCalledWith('repo', 100, true, two.id);
    expect(retryOf(a, two.id)).toBeDefined();
    expect(retryOf(a, one.id)).toBeUndefined();
  });

  it('reports a phase that never finished, then clears the phase marker', async () => {
    quiet();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { a } = pair();
    a.sync.beginPhase('sync-all');
    await a.service.syncNow(idle());
    expect(warnings(warn).some((line) => line.includes('previous Sync did not finish') && line.includes('"sync-all"'))).toBe(true);
    expect(a.sync.beginPhase('probe')).toBeNull();
    a.sync.endPhase();
    warn.mockClear();
    await a.service.syncNow(idle(), undefined);
    expect(warnings(warn).some((line) => line.includes('did not finish'))).toBe(false);
  });

  it('a failing freeze still ends the phase and does not block the next Sync', async () => {
    quiet();
    const { a } = pair();
    vi.spyOn(a.sync, 'prepareManual').mockImplementationOnce(() => { throw new Error('freeze failed'); });
    await expect(a.service.syncNow(idle())).rejects.toThrow('freeze failed');
    expect(a.sync.beginPhase('probe')).toBeNull();
    a.sync.endPhase();
    await expect(a.service.syncNow(idle())).resolves.toBeDefined();
  });

  it('runs concurrent Syncs one after another', async () => {
    quiet();
    const { a } = pair();
    const doc = makeDoc(a, 'Serial');
    const events: string[] = [];
    const begin = a.sync.beginPhase.bind(a.sync), end = a.sync.endPhase.bind(a.sync);
    a.sync.beginPhase = (phase) => { events.push(`begin ${phase}`); return begin(phase); };
    a.sync.endPhase = () => { events.push('end'); end(); };
    await Promise.all([a.service.syncNow(idle()), a.service.syncNow(idle(), doc.id)]);
    expect(events).toEqual(['begin sync-all', 'end', 'begin sync-doc', 'end']);
  });

  it('refuses without a group', async () => {
    const solo = fixture('a');
    await expect(solo.service.syncNow(idle())).rejects.toThrow();
    await expect(solo.service.syncNow(idle(), 'doc')).rejects.toThrow();
  });
});
