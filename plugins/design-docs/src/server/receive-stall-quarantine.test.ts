import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginDatabase, PluginPeerRequest, PluginSdkPeers, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { DesignDocPeerService } from './peer-service.js';
import { DesignDocSyncStore, isNonIntentRetryId } from './sync-store.js';
import { DesignDocStore } from './store.js';
import { transferQuery, type PeerTransfer } from './peer-protocol.js';
import { canonicalPeerHash, RECEIVER_PARKED_STAGE } from '../shared/peer-contract.js';
import { classifyDelivery, deliveryReasonCode, diagnoseFault, isOfflineSyncError, MAX_STALL_STRIKES, parseReceiverParked, parseStall, receiverParkedError } from '../shared/sync-classify.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3') as typeof import('better-sqlite3');
const user = { kind: 'user' as const, label: 'You', threadId: null };
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const members = ['a', 'b'].map((name) => ({ replicaId: `replica-${name}`, machineId: `machine-${name}`, sponsorReplicaId: null, joinedAt: 1 }));
const cleanup: Array<() => void> = [];
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: false }); vi.setSystemTime(1_800_000_000_000);
  for (const level of ['warn', 'info', 'debug'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => { cleanup.splice(0).reverse().forEach((fn) => fn()); vi.restoreAllMocks(); vi.useRealTimers(); });
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

function fixture(name: string) {
  const folder = mkdtempSync(join(tmpdir(), 'dd-recv-'));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'docs.sqlite');
  let raw: InstanceType<typeof Database>;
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
    return { db, store, sync, service: new DesignDocPeerService(sync) };
  }
  let state = open();
  cleanup.push(() => raw.close());
  return {
    get db() { return state.db; }, get store() { return state.store; }, get sync() { return state.sync; }, get service() { return state.service; },
    pair() { state.sync.setGroup('repo', 'group', members); },
    /** A new worker process: a new store instance (new boot id) over the same database file. */
    restart() { raw.close(); state = open(); }
  };
}
type Fx = ReturnType<typeof fixture>;
function pair() { const a = fixture('a'), b = fixture('b'); a.pair(); b.pair(); return { a, b }; }

type Commit = <T>(fn: () => T) => Promise<T>;
const direct: Commit = async (fn) => fn();
/** The worker was killed inside the fenced commit: the promise never settles, so no finally ever runs. */
const killed: Commit = () => new Promise<never>(() => {});
const fenceOf = (commitSync: Commit = direct, grantEpoch = 1) => ({ grantEpoch, scope: 'repo', signal: new AbortController().signal, commitSync });

const makeDoc = (f: Fx, title: string) => { advance(1000); return f.store.create({ title, status: 'approved', template: 'blank' }, user); };
const transferFor = (a: Fx, docId: string): PeerTransfer => a.service.createTransfer(a.sync.readyIntents('repo', 100, true, docId)[0]!, 1);
const runningRows = (f: Fx) => f.db.prepare("SELECT intent_id AS id, error FROM sync_retry WHERE intent_id LIKE 'recv:running:%' ORDER BY intent_id").all() as Array<{ id: string; error: string }>;
const running = (f: Fx) => runningRows(f)[0];
const strikeRows = (f: Fx) => f.db.prepare("SELECT intent_id AS id, attempts, next_at AS nextAt, error FROM sync_retry WHERE intent_id LIKE 'recv:%' AND intent_id NOT LIKE 'recv:running:%' ORDER BY intent_id").all() as
  Array<{ id: string; attempts: number; nextAt: number; error: string }>;
const keyOf = (transfer: PeerTransfer) => `recv:replica-a:${transfer.scopeHash}`;
const strikesOf = (f: Fx, transfer: PeerTransfer) => strikeRows(f).find((row) => row.id === keyOf(transfer))?.attempts ?? 0;
let epoch = 1;
beforeEach(() => { epoch = 1; });
const receive = (b: Fx, method: Parameters<DesignDocPeerService['receiveTransfer']>[0], body: unknown, commit: Commit = direct) =>
  b.service.receiveTransfer(method, 'machine-a', body, fenceOf(commit, epoch));
/** Starts a receive that will never finish and lets it reach the kill point. */
async function killReceive(b: Fx, method: Parameters<DesignDocPeerService['receiveTransfer']>[0], body: unknown) {
  void receive(b, method, body, killed).catch(() => {});
  await tick();
}
const stageAll = async (a: Fx, b: Fx, transfer: PeerTransfer) => {
  await receive(b, 'transfer', transfer);
  const missing = await receive(b, 'missing', transferQuery(transfer)) as { chunks: Array<{ blobHash: string; index: number }> };
  for (const chunk of missing.chunks) await receive(b, 'chunk', a.sync.outgoingChunk(transfer, chunk.blobHash, chunk.index));
};
/** One worker death while applying `transfer`, followed by the restart. */
async function killApply(a: Fx, b: Fx, transfer: PeerTransfer) {
  await killReceive(b, 'apply', transferQuery(transfer));
  b.restart();
}

describe('receive-side write-ahead marker', () => {
  it('is present while the fenced step runs, with the step and key, and is cleared after it', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Marker').id);
    let seen: any;
    await receive(b, 'transfer', transfer, async (fn) => { seen = JSON.parse(running(b)!.error); return fn(); });
    expect(seen).toMatchObject({ key: keyOf(transfer), step: 'stage-transfer', docId: expect.any(String) });
    expect(typeof seen.boot).toBe('string'); expect(typeof seen.started_at).toBe('number');
    expect(running(b)).toBeUndefined();
  });

  it('is written outside the fenced transaction: a rollback of the commit does not remove it', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Autocommit').id);
    await expect(receive(b, 'transfer', transfer, async (fn) => {
      expect(running(b)).toBeDefined();
      return b.db.transaction(() => { fn(); throw new Error('rolled back'); });
    })).rejects.toThrow('rolled back');
    // The failure ran its finally (a normal error, not a kill), so no strike and no leftover marker.
    expect(running(b)).toBeUndefined(); expect(strikeRows(b)).toEqual([]);
  });

  it('brackets the synchronous pre-fence steps too: validation and preparation', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Prepare').id);
    await stageAll(a, b, transfer);
    const steps: string[] = [];
    const real = b.sync.prepareTransfer.bind(b.sync);
    vi.spyOn(b.sync, 'prepareTransfer').mockImplementation((query) => { steps.push(JSON.parse(running(b)!.error).step); return real(query); });
    await receive(b, 'apply', transferQuery(transfer), async (fn) => { steps.push(JSON.parse(running(b)!.error).step); return fn(); });
    expect(steps).toEqual(['prepare-transfer', 'apply-transfer']);
    expect(running(b)).toBeUndefined();
  });

  it('is cleared when the step throws an ordinary error, and that earns no strike', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Throws').id);
    vi.spyOn(b.sync, 'stageTransfer').mockImplementation(() => { throw new Error('disk full'); });
    await expect(receive(b, 'transfer', transfer)).rejects.toThrow('disk full');
    b.restart();
    await receive(b, 'transfer', transfer);
    expect(strikeRows(b)).toEqual([]);
  });

  it('a marker that cannot be written or released never blocks the request', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Fail open').id);
    vi.spyOn(b.sync, 'recvBegin').mockImplementation(() => { throw new Error('database is locked'); });
    await expect(receive(b, 'transfer', transfer)).resolves.toMatchObject({ stage: 'received' });
    vi.spyOn(b.sync, 'recvBegin').mockRestore();
    vi.spyOn(b.sync, 'recvEnd').mockImplementation(() => { throw new Error('database is locked'); });
    await expect(receive(b, 'missing', transferQuery(transfer))).resolves.toMatchObject({ chunks: expect.any(Array) });
  });

  it('a marker from the live boot is a request in flight and is never promoted; a second step releases only its own marker', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Live').id);
    const scope = b.sync.receiveScope('replica-a', transfer.scopeHash)!;
    const first = b.sync.recvBegin(scope, 'stage-chunk');
    b.sync.recvPromote();
    expect(running(b)).toBeDefined(); expect(strikeRows(b)).toEqual([]);
    const second = b.sync.recvBegin(scope, 'apply-transfer');
    expect(runningRows(b)).toHaveLength(2);
    b.sync.recvEnd(first);
    expect(runningRows(b).map((row) => JSON.parse(row.error).nonce)).toEqual([second]);
    b.sync.recvEnd(second);
    expect(running(b)).toBeUndefined();
  });

  it('concurrent requests each keep their own row: X in flight, Y starts and finishes, then a kill strikes X only', async () => {
    const { a, b } = pair();
    const x = transferFor(a, makeDoc(a, 'X').id), y = transferFor(a, makeDoc(a, 'Y').id);
    void receive(b, 'transfer', x, killed).catch(() => {});
    await tick();
    expect(runningRows(b)).toHaveLength(1);
    await receive(b, 'transfer', y);
    // Y started while X was in flight and finished: only X's row remains.
    expect(runningRows(b)).toHaveLength(1);
    expect(JSON.parse(running(b)!.error).key).toBe(keyOf(x));
    b.restart();
    await receive(b, 'missing', transferQuery(y));
    expect(strikesOf(b, x)).toBe(1); expect(strikesOf(b, y)).toBe(0);
    expect(runningRows(b)).toEqual([]);
  });

  it('two killed requests promote two keys, each on its own row', async () => {
    const { a, b } = pair();
    const x = transferFor(a, makeDoc(a, 'X2').id), y = transferFor(a, makeDoc(a, 'Y2').id);
    void receive(b, 'transfer', x, killed).catch(() => {});
    void receive(b, 'transfer', y, killed).catch(() => {});
    await tick();
    expect(runningRows(b)).toHaveLength(2);
    b.restart();
    b.sync.recvPromote();
    expect(strikesOf(b, x)).toBe(1); expect(strikesOf(b, y)).toBe(1);
    expect(runningRows(b)).toEqual([]);
  });

  it('keeps the running rows bounded, dropping the oldest', () => {
    const { a, b } = pair();
    const scope = b.sync.receiveScope('replica-a', transferFor(a, makeDoc(a, 'Cap').id).scopeHash)!;
    for (let i = 0; i < 130; i++) { advance(1); b.sync.recvBegin(scope, 'stage-chunk'); }
    expect(runningRows(b).length).toBe(100);
  });

  it('clearing a scope with no known doc drops only its own key', () => {
    const { b } = pair();
    const scope = b.sync.receiveScope('replica-a', 'c'.repeat(64))!;
    expect(scope.docId).toBeNull();
    b.db.prepare("INSERT INTO sync_retry VALUES (?, 2, 0, 1, ?)").run(scope.key, JSON.stringify({ step: 'x', senderReplicaId: 'replica-a' }));
    b.sync.recvClearScope(scope);
    expect(strikeRows(b)).toEqual([]);
    // With a known doc, older versions of the same doc from the same sender go too; other docs stay.
    const known = { ...scope, docId: 'doc-1' };
    const put = (key: string, docId: string) => b.db.prepare('INSERT INTO sync_retry VALUES (?, 2, 0, 1, ?)').run(key, JSON.stringify({ step: 'x', senderReplicaId: 'replica-a', docId }));
    put('recv:replica-a:old', 'doc-1'); put('recv:replica-a:other', 'doc-2');
    b.sync.recvClearScope(known);
    expect(strikeRows(b).map((row) => row.id)).toEqual(['recv:replica-a:other']);
  });

  it('refuses a sender id that would collide with the running-row key range', () => {
    const { b } = pair();
    expect(b.sync.receiveScope('running', 'a'.repeat(64))).toBeNull();
    expect(isNonIntentRetryId('recv:running:x') && isNonIntentRetryId('phase:manual') && isNonIntentRetryId('bgphase:x') && isNonIntentRetryId('auto-wait:x')).toBe(true);
    expect(isNonIntentRetryId('0123-intent')).toBe(false);
  });

  it('a garbage marker is dropped without a strike', () => {
    const { b } = pair();
    b.db.prepare("INSERT INTO sync_retry VALUES ('recv:running:g1', 0, 0, 1, 'not json')").run();
    b.sync.recvPromote();
    expect(running(b)).toBeUndefined(); expect(strikeRows(b)).toEqual([]);
    b.db.prepare("INSERT INTO sync_retry VALUES ('recv:running:g2', 0, 0, 1, ?)").run(JSON.stringify({ key: 'recv:x:y', boot: 'dead', senderReplicaId: 'x', scopeHash: 'nope' }));
    b.sync.recvPromote();
    expect(running(b)).toBeUndefined(); expect(strikeRows(b)).toEqual([]);
  });
});

describe('a receiver worker killed mid-step', () => {
  it('leaves the marker, then the next worker turns it into one strike on that transfer', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Kill').id);
    await killReceive(b, 'transfer', transfer);
    expect(JSON.parse(running(b)!.error).step).toBe('stage-transfer');
    expect(strikeRows(b)).toEqual([]);
    b.restart();
    await receive(b, 'missing', transferQuery(transfer)).catch(() => {});
    expect(running(b)).toBeUndefined();
    expect(strikeRows(b)).toHaveLength(1);
    expect(strikeRows(b)[0]).toMatchObject({ id: keyOf(transfer), attempts: 1, nextAt: Date.now() + 24 * HOUR });
    expect(JSON.parse(strikeRows(b)[0]!.error)).toMatchObject({ step: 'stage-transfer', senderReplicaId: 'replica-a', scopeHash: transfer.scopeHash });
  });

  it('parks at MAX strikes: answers receiver-parked through the fence without running any work', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Parked').id);
    await stageAll(a, b, transfer);
    for (let i = 0; i < MAX_STALL_STRIKES; i++) await killApply(a, b, transfer);
    const stage = vi.spyOn(b.sync, 'stageTransfer'), prepare = vi.spyOn(b.sync, 'prepareTransfer'), apply = vi.spyOn(b.sync, 'applyTransfer'), missing = vi.spyOn(b.sync, 'missingChunks');
    const inCommit = vi.fn();
    const answer = await receive(b, 'transfer', transfer, async (fn) => { inCommit(); return fn(); });
    expect(answer).toEqual({ stage: RECEIVER_PARKED_STAGE, step: 'apply-transfer', strikes: MAX_STALL_STRIKES });
    expect(inCommit).toHaveBeenCalledTimes(1);
    for (const method of ['missing', 'apply'] as const) {
      expect(await receive(b, method, transferQuery(transfer))).toMatchObject({ stage: RECEIVER_PARKED_STAGE });
    }
    expect(await receive(b, 'chunk', { ...transferQuery(transfer), blobHash: 'a'.repeat(64), index: 0, chunkHash: 'b'.repeat(64), content: '' })).toMatchObject({ stage: RECEIVER_PARKED_STAGE });
    for (const spy of [stage, prepare, apply, missing]) expect(spy).not.toHaveBeenCalled();
    expect(b.sync.head('repo', Object.keys(transfer.heads)[0]!)).toBeNull();
    // Staged chunks stay in place while parked.
    expect(b.db.prepare("SELECT COUNT(*) AS n FROM sync_transfer_chunks WHERE direction = 'in'").get()).not.toEqual({ n: 0 });
  });

  it('a refusal still re-checks authorization: a wrong grant fence is an error, not an answer', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Fence').id);
    for (let i = 0; i < MAX_STALL_STRIKES; i++) { await killReceive(b, 'transfer', transfer); b.restart(); }
    await expect(b.service.receiveTransfer('transfer', 'machine-a', transfer, { ...fenceOf(), scope: 'other' })).rejects.toThrow('matching');
    await expect(b.service.receiveTransfer('transfer', 'machine-x', transfer, fenceOf())).rejects.toThrow('roster member');
  });

  it('never parks applied work: an existing receipt is returned even with parked strikes', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Applied').id);
    await stageAll(a, b, transfer);
    expect(await receive(b, 'apply', transferQuery(transfer))).toMatchObject({ stage: 'synced' });
    b.db.prepare("INSERT INTO sync_retry VALUES (?, ?, ?, ?, ?)").run(keyOf(transfer), MAX_STALL_STRIKES, Date.now() + HOUR, Date.now(),
      JSON.stringify({ senderReplicaId: 'replica-a', scopeHash: transfer.scopeHash, docId: null, step: 'apply-transfer' }));
    expect(await receive(b, 'apply', transferQuery(transfer))).toMatchObject({ stage: 'synced', appliedHeads: transfer.heads });
  });

  it('looks up the applied checkpoint only for a key that is actually parked', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Cheap').id);
    const checkpoint = vi.spyOn(b.sync, 'checkpoint');
    await receive(b, 'transfer', transfer);
    expect(checkpoint).not.toHaveBeenCalled();
    b.db.prepare("INSERT INTO sync_retry VALUES (?, ?, ?, ?, ?)").run(keyOf(transfer), MAX_STALL_STRIKES, Date.now() + HOUR, Date.now(),
      JSON.stringify({ senderReplicaId: 'replica-a', scopeHash: transfer.scopeHash, docId: null, step: 'x' }));
    await receive(b, 'transfer', transfer);
    expect(checkpoint).toHaveBeenCalledOnce();
  });

  it('a stale or unreadable checkpoint check never decides for or against parking', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Checkpoint').id);
    b.db.prepare("INSERT INTO sync_retry VALUES (?, ?, ?, ?, ?)").run(keyOf(transfer), MAX_STALL_STRIKES, Date.now() + HOUR, Date.now(),
      JSON.stringify({ senderReplicaId: 'replica-a', scopeHash: transfer.scopeHash, docId: null, step: 'x' }));
    vi.spyOn(b.sync, 'checkpoint').mockImplementation(() => { throw new Error('mismatch'); });
    expect(await receive(b, 'transfer', transfer)).toMatchObject({ stage: RECEIVER_PARKED_STAGE });
  });

  it('a new scope hash for the same sender and doc gets one more try, then parks on its first kill', async () => {
    const { a, b } = pair();
    const doc = makeDoc(a, 'Edited');
    const first = transferFor(a, doc.id);
    for (let i = 0; i < MAX_STALL_STRIKES; i++) { await killReceive(b, 'transfer', first); b.restart(); }
    await receive(b, 'missing', transferQuery(first)).catch(() => {});
    expect(strikesOf(b, first)).toBe(MAX_STALL_STRIKES);

    const intents = a.sync.readyIntents('repo', 100, true, doc.id);
    // The sender rotates the transfer (new scope hash) when the grant changes underneath a pending intent.
    const second = a.service.createTransfer(intents.pop()!, 2);
    epoch = 2;
    expect(second.scopeHash).not.toBe(first.scopeHash);
    // Not parked on arrival: the new version is allowed to run.
    expect(await receive(b, 'transfer', second, async (fn) => fn())).toMatchObject({ stage: 'received' });
    // It kills the worker once: it inherits MAX-1 strikes, gets one more, and the old key is gone.
    b.restart();
    await killReceive(b, 'missing', transferQuery(second));
    b.restart();
    await receive(b, 'missing', transferQuery(second)).catch(() => {});
    expect(strikesOf(b, second)).toBe(MAX_STALL_STRIKES);
    expect(strikeRows(b).map((row) => row.id)).toEqual([keyOf(second)]);
    expect(await receive(b, 'transfer', second)).toMatchObject({ stage: RECEIVER_PARKED_STAGE });
  });

  it('a successful apply and a cancel each clear that transfer\'s strikes, including older versions of the doc', async () => {
    const { a, b } = pair();
    const doc = makeDoc(a, 'Clears');
    const first = transferFor(a, doc.id);
    await stageAll(a, b, first);
    await killApply(a, b, first);
    await receive(b, 'missing', transferQuery(first));
    expect(strikesOf(b, first)).toBe(1);
    expect(await receive(b, 'apply', transferQuery(first))).toMatchObject({ stage: 'synced' });
    expect(strikeRows(b)).toEqual([]);
    expect(b.sync.head('repo', doc.id)).toBe(first.heads[doc.id]);

    const other = makeDoc(a, 'Cancelled');
    const transfer = transferFor(a, other.id);
    await receive(b, 'transfer', transfer);
    await killReceive(b, 'missing', transferQuery(transfer));
    b.restart();
    await receive(b, 'missing', transferQuery(transfer));
    expect(strikesOf(b, transfer)).toBe(1);
    expect(await receive(b, 'cancel', transferQuery(transfer))).toEqual({ stage: 'cancelled' });
    expect(strikeRows(b)).toEqual([]);
  });

  it('cancel is still allowed for a parked key', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Cancel parked').id);
    await receive(b, 'transfer', transfer);
    for (let i = 0; i < MAX_STALL_STRIKES; i++) { await killReceive(b, 'missing', transferQuery(transfer)); b.restart(); }
    await receive(b, 'transfer', transfer);
    expect(await receive(b, 'cancel', transferQuery(transfer))).toEqual({ stage: 'cancelled' });
    expect(strikeRows(b)).toEqual([]);
  });

  it('a kill in the chunk step is recorded against the chunk\'s transfer', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Chunk').id);
    await receive(b, 'transfer', transfer);
    const missing = await receive(b, 'missing', transferQuery(transfer)) as { chunks: Array<{ blobHash: string; index: number }> };
    const chunk = a.sync.outgoingChunk(transfer, missing.chunks[0]!.blobHash, missing.chunks[0]!.index);
    await killReceive(b, 'chunk', chunk);
    expect(JSON.parse(running(b)!.error).step).toBe('stage-chunk');
    b.restart();
    await receive(b, 'missing', transferQuery(transfer));
    expect(strikesOf(b, transfer)).toBe(1);
    // The doc was learned from the staged header, so a per-doc Sync can find it.
    expect(JSON.parse(strikeRows(b)[0]!.error).docId).toBe(Object.keys(transfer.heads)[0]);
  });

  it('a kill while validating (before the fence) is recorded as a strike too', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Validate').id);
    await receive(b, 'transfer', transfer);
    await stageAll(a, b, transfer);
    // prepareTransfer blocks the event loop and the process dies: the marker is all that is left.
    vi.spyOn(b.sync, 'prepareTransfer').mockImplementation(() => { throw Object.assign(new Error('killed'), { kill: true }); });
    const nonce = b.sync.recvBegin(b.sync.receiveScope('replica-a', transfer.scopeHash)!, 'prepare-transfer');
    expect(nonce).toBeTruthy();
    b.restart();
    b.sync.recvPromote();
    expect(JSON.parse(strikeRows(b)[0]!.error).step).toBe('prepare-transfer');
  });
});

describe('ancestry pages', () => {
  const page = (first: string) => ({ protocolVersion: 3, repoId: 'repo', senderReplicaId: 'replica-a', recipientReplicaId: 'replica-b', grantEpoch: 1, groupId: 'group',
    rosterEpoch: 1, docId: 'doc-1', stubs: [{ id: first }] });

  it('are keyed on sender, doc and page cursor: parking one page does not park another page or the sender', async () => {
    const { b } = pair();
    const service = b.service as unknown as { receiveScopeOf: (method: string, packet: Record<string, unknown>) => { key: string; docId: string | null; tag: string } | null };
    const one = service.receiveScopeOf('ancestry', page('op-1'))!, two = service.receiveScopeOf('ancestry', page('op-2'))!;
    expect(one.key).not.toBe(two.key);
    expect(one).toMatchObject({ docId: 'doc-1', tag: 'anc-' });
    expect(one.key.startsWith('recv:replica-a:anc-')).toBe(true);
    expect(service.receiveScopeOf('ancestry', { ...page('op-1'), stubs: [] })).toBeNull();
    expect(service.receiveScopeOf('ancestry', { ...page('op-1'), docId: 5 })).toBeNull();

    b.db.prepare('INSERT INTO sync_retry VALUES (?, ?, ?, ?, ?)').run(one.key, MAX_STALL_STRIKES, Date.now() + HOUR, Date.now(),
      JSON.stringify({ senderReplicaId: 'replica-a', docId: 'doc-1', step: 'record-stubs', scopeHash: one.key.slice(-64) }));
    expect(await receive(b, 'ancestry', page('op-1'))).toEqual({ stage: RECEIVER_PARKED_STAGE, step: 'record-stubs', strikes: MAX_STALL_STRIKES });
    // Another page of the same sender is not refused: it reaches validation (which rejects this fake page).
    await expect(receive(b, 'ancestry', page('op-2'))).rejects.toThrow();
    expect(running(b)).toBeUndefined();
  });

  it('a kill in record-stubs keeps its tag when promoted', () => {
    const { b } = pair();
    const service = b.service as unknown as { receiveScopeOf: (method: string, packet: Record<string, unknown>) => any };
    const scope = service.receiveScopeOf('ancestry', page('op-9'))!;
    b.sync.recvBegin(scope, 'record-stubs');
    b.restart();
    b.sync.recvPromote();
    expect(strikeRows(b).map((row) => row.id)).toEqual([scope.key]);
    function page(first: string) { return { senderReplicaId: 'replica-a', docId: 'doc-9', stubs: [{ id: first }] }; }
  });

  it('a malformed header gets no key and no marker, so validation rejects it as before', async () => {
    const { b } = pair();
    await expect(receive(b, 'transfer', { senderReplicaId: 'replica-a', scopeHash: 'nope' })).rejects.toThrow();
    await expect(b.service.receiveTransfer('transfer', 'machine-a', null, fenceOf())).rejects.toThrow();
    expect(running(b)).toBeUndefined();
  });
});

describe('strike expiry and retention', () => {
  const seed = (f: Fx, count: number, nextAt: number, prefix = 'old') => {
    for (let i = 0; i < count; i++) f.db.prepare('INSERT INTO sync_retry VALUES (?, 1, ?, ?, ?)').run(`recv:replica-a:${prefix}${String(i).padStart(4, '0')}`, nextAt, i + 1,
      JSON.stringify({ senderReplicaId: 'replica-a', docId: `doc-${prefix}-${i}`, step: 'x' }));
  };

  it('strikes expire after 24 hours: the doc runs again', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Ttl').id);
    for (let i = 0; i < MAX_STALL_STRIKES; i++) { await killReceive(b, 'transfer', transfer); b.restart(); }
    expect(await receive(b, 'transfer', transfer)).toMatchObject({ stage: RECEIVER_PARKED_STAGE });
    advance(24 * HOUR + 1);
    expect(b.sync.recvStrikes(b.sync.receiveScope('replica-a', transfer.scopeHash)!)).toEqual({ strikes: 0, step: '' });
    expect(await receive(b, 'transfer', transfer)).toMatchObject({ stage: 'received' });
    expect(b.sync.receiverParked()).toEqual([]);
  });

  it('the expiry sweep removes at most one bounded batch, at most once a minute, and keeps live rows', async () => {
    const { a, b } = pair();
    seed(b, 70, Date.now() - 1); seed(b, 3, Date.now() + HOUR, 'live');
    const transfer = transferFor(a, makeDoc(a, 'Sweep').id);
    await receive(b, 'transfer', transfer);
    expect(strikeRows(b).filter((row) => row.id.includes('old'))).toHaveLength(20);
    await receive(b, 'missing', transferQuery(transfer));
    expect(strikeRows(b).filter((row) => row.id.includes('old'))).toHaveLength(20);
    advance(MINUTE + 1);
    await receive(b, 'missing', transferQuery(transfer));
    expect(strikeRows(b).filter((row) => row.id.includes('old'))).toHaveLength(0);
    expect(strikeRows(b).filter((row) => row.id.includes('live'))).toHaveLength(3);
  });

  it('caps the number of strike rows, dropping the oldest', async () => {
    const { a, b } = pair();
    seed(b, 500, Date.now() + HOUR);
    const transfer = transferFor(a, makeDoc(a, 'Cap').id);
    await killReceive(b, 'transfer', transfer);
    b.restart();
    b.sync.recvPromote();
    const rows = strikeRows(b);
    expect(rows).toHaveLength(500);
    expect(rows.some((row) => row.id === keyOf(transfer))).toBe(true);
    expect(rows.some((row) => row.id.endsWith('old0000'))).toBe(false);
  });
});

describe('owner Sync on the receiving computer', () => {
  const idle = { list: async () => [], call: vi.fn(), handle: () => {} } as unknown as PluginSdkPeers;
  const strike = (f: Fx, key: string, docId: string | null, strikes = MAX_STALL_STRIKES) => f.db.prepare('INSERT INTO sync_retry VALUES (?, ?, ?, ?, ?)')
    .run(key, strikes, Date.now() + HOUR, Date.now(), JSON.stringify({ senderReplicaId: 'replica-a', docId, step: 'apply-transfer' }));

  it('Sync on one doc clears that doc\'s receiver strikes (and unknown-doc ones), leaving other docs parked', async () => {
    const { b } = pair();
    strike(b, 'recv:replica-a:' + 'a'.repeat(64), 'doc-1'); strike(b, 'recv:replica-a:' + 'b'.repeat(64), 'doc-2'); strike(b, 'recv:replica-a:' + 'c'.repeat(64), null);
    await b.service.syncNow(idle, 'doc-1');
    expect(strikeRows(b).map((row) => JSON.parse(row.error).docId)).toEqual(['doc-2']);
  });

  it('Sync on all docs re-arms parked keys with one strike left, not a clean slate', async () => {
    const { b } = pair();
    strike(b, 'recv:replica-a:' + 'a'.repeat(64), 'doc-1'); strike(b, 'recv:replica-a:' + 'b'.repeat(64), 'doc-2', 1);
    await b.service.syncNow(idle);
    expect(strikeRows(b).map((row) => row.attempts)).toEqual([MAX_STALL_STRIKES - 1, 1]);
    expect(b.sync.receiverParked()).toEqual([]);
  });

  it('a parked doc runs again after Sync: one more try, which parks it on its next kill', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Revive').id);
    for (let i = 0; i < MAX_STALL_STRIKES; i++) { await killReceive(b, 'transfer', transfer); b.restart(); }
    await b.service.syncNow(idle);
    expect(await receive(b, 'transfer', transfer)).toMatchObject({ stage: 'received' });
    await killReceive(b, 'missing', transferQuery(transfer));
    b.restart();
    expect(await receive(b, 'missing', transferQuery(transfer))).toMatchObject({ stage: RECEIVER_PARKED_STAGE });
  });
});

describe('status and diagnostics on the receiving computer', () => {
  it('promotes a leftover marker on the status read paths and lists parked docs per computer', async () => {
    const { a, b } = pair();
    const doc = makeDoc(a, 'Visible');
    const transfer = transferFor(a, doc.id);
    await receive(b, 'transfer', transfer);
    for (let i = 0; i < MAX_STALL_STRIKES; i++) { await killReceive(b, 'missing', transferQuery(transfer)); b.restart(); }
    // The last marker is promoted by the status read, with no receive call.
    const [diagnostics] = b.service.peerDiagnostics();
    expect(diagnostics!.receiverParked).toEqual([{ senderReplicaId: 'replica-a', docId: doc.id, step: 'missing-chunks', strikes: MAX_STALL_STRIKES }]);
    expect(b.sync.receiverParked('replica-other')).toEqual([]);
    expect(b.sync.receiverParked('replica-a', 0)).toHaveLength(1);
  });

  it('docSyncStatuses and queuedDeliveries also promote a leftover marker', async () => {
    const { a, b } = pair();
    const transfer = transferFor(a, makeDoc(a, 'Promote on read').id);
    await killReceive(b, 'transfer', transfer);
    b.restart();
    b.service.docSyncStatuses();
    expect(strikesOf(b, transfer)).toBe(1);
    await killReceive(b, 'transfer', transfer);
    b.restart();
    b.service.queuedDeliveries();
    expect(strikesOf(b, transfer)).toBe(2);
  });

  it('a database error while promoting never fails the status read', () => {
    const { b } = pair();
    vi.spyOn(b.sync, 'recvPromote').mockImplementation(() => { throw new Error('database is locked'); });
    expect(() => b.service.docSyncStatuses()).not.toThrow();
  });
});

describe('the sender side of a receiver-parked answer', () => {
  type Handler = (request: PluginPeerRequest) => unknown;
  /** Sender peers that route to a real receiving service; `reply` overrides what one method answers, `die` abandons the receiver's commit. */
  function transport(from: Fx, to: Fx, options: { reply?: (method: string) => unknown; die?: (method: string, nth: number) => boolean } = {}) {
    const handlers = new Map<string, Handler>();
    to.service.register({ sdk: { peers: { handle: (method: string, handler: Handler) => handlers.set(method, handler) } }, onDispose: (dispose: () => void) => cleanup.push(dispose) } as unknown as ZccPluginApi);
    const counts = new Map<string, number>(), sent: string[] = [];
    const peers = {
      list: async () => [{ id: 'machine-b', name: 'Peer app', scope: 'repo', grantEpoch: 1, connected: true }], handle: () => {},
      call: vi.fn(async (_peer: string, method: string, body: unknown) => {
        sent.push(method);
        const nth = (counts.get(method) ?? 0) + 1; counts.set(method, nth);
        const override = options.reply?.(method);
        if (override !== undefined) return override;
        if (options.die?.(method, nth)) {
          // The receiver's worker dies inside the fenced step; the sender just sees the request fail.
          void Promise.resolve(handlers.get(method)!({ peerId: 'machine-a', body, ...fenceOf(killed) })).catch(() => {});
          await tick();
          throw new Error('peer request failed: 502');
        }
        return handlers.get(method)!({ peerId: 'machine-a', body, ...fenceOf() });
      })
    };
    return { peers: peers as unknown as PluginSdkPeers, sent };
  }
  const intentRow = (f: Fx, docId: string) => f.db.prepare('SELECT state FROM sync_intents WHERE doc_id = ?').get(docId) as { state: string };
  const retryRow = (f: Fx, docId: string) => f.db.prepare('SELECT r.attempts, r.next_at AS nextAt, r.error FROM sync_retry r JOIN sync_intents i ON i.id = r.intent_id WHERE i.doc_id = ?').get(docId) as
    { attempts: number; nextAt: number; error: string } | undefined;

  it('parks only that delivery as blocked, with no sender strike, a text no offline pattern matches, and other docs keep syncing', async () => {
    const { a, b } = pair();
    const poison = makeDoc(a, 'Poison'), fine = makeDoc(a, 'Fine');
    const parked = { stage: RECEIVER_PARKED_STAGE, step: 'apply-transfer', strikes: 2 };
    const t = transport(a, b, { reply: (method) => (method === 'transfer' && !t.sent.includes('x') ? (t.sent.push('x'), parked) : undefined) });
    // The first transfer attempted is parked; the rest go to the real receiver.
    const summary = await a.service.deliverPending(t.peers);
    expect(summary).toMatchObject({ attempted: 2, synced: 1, failed: 1, blocked: 1 });
    const blockedDoc = [poison, fine].find((doc) => intentRow(a, doc.id).state === 'blocked')!;
    const okDoc = blockedDoc === poison ? fine : poison;
    expect(intentRow(a, okDoc.id).state).not.toBe('blocked');
    expect(b.store.find(okDoc.id)).not.toBeNull();
    const row = retryRow(a, blockedDoc.id)!;
    expect(row.attempts).toBe(0);
    expect(row.error).toBe(receiverParkedError('apply-transfer', 2));
    expect(parseStall(row.error)).toBeNull();
    expect(parseReceiverParked(row.error)).toEqual({ step: 'apply-transfer', strikes: 2 });
    expect(isOfflineSyncError(row.error)).toBe(false);
    expect(classifyDelivery(row.error)).toBe('failed');
    expect(a.sync.docSyncStatuses(blockedDoc.id)[0]).toMatchObject({ state: 'failed', lastError: row.error });
    expect(a.service.peerDiagnostics()[0]!.fault).toMatchObject({ code: 'stall', side: 'receiver' });
  });

  it('a reconnect or general Sync never unparks it; Sync on that doc does, and then asks the receiver again', async () => {
    const { a, b } = pair();
    const doc = makeDoc(a, 'Stays parked');
    const parked = { stage: RECEIVER_PARKED_STAGE, step: 'stage-transfer', strikes: 2 };
    await a.service.deliverPending(transport(a, b, { reply: (method) => (method === 'transfer' ? parked : undefined) }).peers);
    expect(intentRow(a, doc.id).state).toBe('blocked');
    for (let i = 0; i < 3; i++) { a.sync.retryBlockedIntents(); advance(HOUR); }
    expect(intentRow(a, doc.id).state).toBe('blocked');
    expect(retryRow(a, doc.id)!.error).toBe(receiverParkedError('stage-transfer', 2));
    expect(await a.service.deliverPending(transport(a, b).peers)).toMatchObject({ attempted: 0 });
    a.sync.retryBlockedIntents(doc.id);
    expect(intentRow(a, doc.id).state).toBe('pending');
    expect(retryRow(a, doc.id)).toBeUndefined();
    expect(await a.service.deliverPending(transport(a, b).peers, doc.id)).toMatchObject({ synced: 1 });
  });

  it('every request type\'s parked answer stops the send: ancestry, chunk, missing and apply', async () => {
    for (const parkedMethod of ['ancestry', 'missing', 'chunk', 'apply'] as const) {
      const { a, b } = pair();
      const doc = makeDoc(a, `Parked at ${parkedMethod}`);
      if (parkedMethod === 'ancestry') {
        const real = a.sync.outgoingAncestry.bind(a.sync);
        vi.spyOn(a.sync, 'outgoingAncestry').mockImplementation((intent, carrier) => [{ ...carrier, docId: intent.docId, stubs: [] } as never, ...real(intent, carrier)]);
      }
      const t = transport(a, b, { reply: (method) => (method === parkedMethod ? { stage: RECEIVER_PARKED_STAGE, step: parkedMethod, strikes: 2 } : undefined) });
      await a.service.deliverPending(t.peers);
      expect(intentRow(a, doc.id).state, parkedMethod).toBe('blocked');
      expect(parseReceiverParked(retryRow(a, doc.id)!.error), parkedMethod).toMatchObject({ step: parkedMethod });
    }
  });

  it('falls back to an ordinary deferral if the parked state cannot be recorded', async () => {
    const { a, b } = pair();
    const doc = makeDoc(a, 'Cannot record');
    vi.spyOn(a.sync, 'parkForReceiver').mockImplementation(() => { throw new Error('database is locked'); });
    await a.service.deliverPending(transport(a, b, { reply: (method) => (method === 'transfer' ? { stage: RECEIVER_PARKED_STAGE, step: 'x', strikes: 2 } : undefined) }).peers);
    expect(retryRow(a, doc.id)!.error).toBe(receiverParkedError('x', 2));
  });

  it('parkForReceiver ignores a delivery that is no longer pending', () => {
    const { a } = pair();
    const intent = a.sync.readyIntents('repo', 100, true)[0] ?? (makeDoc(a, 'Gone'), a.sync.readyIntents('repo', 100, true)[0]!);
    a.db.prepare("UPDATE sync_intents SET state = 'delivered' WHERE id = ?").run(intent.id);
    a.sync.parkForReceiver(intent, receiverParkedError('x', 2));
    expect(retryRow(a, intent.docId)).toBeUndefined();
  });

  it('end to end: a real receiver killed in apply parks that doc, and the sender then parks only that one delivery', async () => {
    const { a, b } = pair();
    const docs = [makeDoc(a, 'Killer'), makeDoc(a, 'Bystander')];
    // Passes 1 and 2: the receiver's worker dies inside the fenced apply of whichever doc is sent first.
    for (let pass = 0; pass < MAX_STALL_STRIKES; pass++) {
      await a.service.deliverPending(transport(a, b, { die: (method, nth) => method === 'apply' && nth === 1 }).peers);
      b.restart();
      advance(10 * MINUTE);
    }
    const stage = vi.spyOn(b.sync, 'stageTransfer');
    // Pass 3: the poisoned doc is refused before any work; the other doc is not held back.
    await a.service.deliverPending(transport(a, b).peers);
    const states = docs.map((d) => intentRow(a, d.id).state);
    expect(states.filter((state) => state === 'blocked')).toHaveLength(1);
    const poisoned = docs[states.indexOf('blocked')]!, other = docs[states.indexOf('blocked') === 0 ? 1 : 0]!;
    expect(parseReceiverParked(retryRow(a, poisoned.id)!.error)).toMatchObject({ step: 'apply-transfer', strikes: MAX_STALL_STRIKES });
    expect(b.store.find(poisoned.id)).toBeNull();
    expect(b.store.find(other.id)).not.toBeNull();
    expect(stage).not.toHaveBeenCalledWith(expect.objectContaining({ heads: expect.objectContaining({ [poisoned.id]: expect.any(String) }) }));
  });
});

describe('classification', () => {
  it('formats and parses the receiver-parked error, sanitising the step', () => {
    const message = receiverParkedError('Apply Transfer!', 3.7);
    expect(parseReceiverParked(message)).toEqual({ step: 'apply-transfer-', strikes: 3 });
    expect(parseReceiverParked(receiverParkedError('x', 0))).toEqual({ step: 'x', strikes: 1 });
    expect(parseReceiverParked('worker stalled in x (parked after 2 strikes): y')).toBeNull();
    expect(parseReceiverParked(null)).toBeNull(); expect(parseReceiverParked('boom')).toBeNull();
    expect(message.length).toBeLessThan(300);
  });

  it('reads as failed, never offline, with the other-computer hint and a fixed reason code', () => {
    const message = receiverParkedError('apply-transfer', 2);
    expect(isOfflineSyncError(message)).toBe(false);
    expect(classifyDelivery(message)).toBe('failed');
    expect(deliveryReasonCode(message)).toBe('receiver-stalled');
    const fault = diagnoseFault(message)!;
    expect(fault).toMatchObject({ code: 'stall', side: 'receiver' });
    expect(fault.hint).toMatch(/other computer stopped responding/);
    expect(fault.hint).toMatch(/Sync this doc/);
    expect(fault.hint).toMatch(/step name/);
    expect(fault.hint).toContain('apply-transfer');
  });
});
