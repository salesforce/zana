import { describe, expect, it } from 'vitest';
import { applyLedger, createLedger, ledgerItems, pruneLedger } from './continuity-ledger.mjs';

const hex = (n: number) => n.toString(16).padStart(64, '0');
const ID = hex(1);
const DIGEST = 'ab'.repeat(32);
const MAX_BLOB = 65536;
const MAX_BYTES = 4 * 1024 * 1024;
const STATUSES = ['queued', 'claimed', 'dispatched', 'completed', 'review', 'cancelled'];
const KINDS = ['assignment', 'routine', 'reminder', 'message', 'event', 'effect', 'job'];
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const clone = (value: any) => JSON.parse(JSON.stringify(value));

const enqueue = (id = ID, extra: Record<string, unknown> = {}) => ({ op: 'enqueue', id, kind: 'job', digest: DIGEST, payload: 'cipher', ...extra });
const complete = (id = ID) => ({ op: 'complete', id, receipt: 'receipt-1', result: 'encrypted-result' });
const resolve = (id = ID) => ({ op: 'resolve', id, receipt: 'receipt-2', result: 'encrypted-result-2' });

// Every command is applied to a JSON round-tripped ledger, as the coordinator does.
function session(initial: any = createLedger()) {
  const s = {
    ledger: clone(initial),
    run(command: any, epoch: number, now = 1000) {
      const item = applyLedger(s.ledger, command, epoch, now);
      s.ledger = clone(s.ledger);
      return item;
    },
    // Runs a command that must fail and asserts the state is unchanged.
    reject(command: any, epoch: number, now = 1000) {
      const before = clone(s.ledger);
      expect(() => applyLedger(s.ledger, command, epoch, now)).toThrow();
      expect(clone(s.ledger)).toEqual(before);
    },
    item(id = ID) { return ledgerItems(s.ledger).find((entry: any) => entry.id === id); }
  };
  return s;
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('continuity ledger', () => {
  it('creates JSON-serializable empty state', () => {
    const ledger = createLedger();
    expect(clone(ledger)).toEqual(ledger);
    expect(ledgerItems(ledger)).toEqual([]);
    expect(ledgerItems(clone(ledger))).toEqual([]);
  });

  it('runs the normal enqueue, claim, dispatch, complete flow and lists newest first', () => {
    const s = session();
    const queued = s.run(enqueue(), 1, 100);
    expect(queued).toMatchObject({ id: ID, kind: 'job', digest: DIGEST, payload: 'cipher', status: 'queued', createdAt: 100, updatedAt: 100 });
    expect(s.run({ op: 'claim', id: ID }, 1, 110)).toMatchObject({ status: 'claimed', epoch: 1, updatedAt: 110 });
    expect(s.run({ op: 'dispatch', id: ID }, 1, 120)).toMatchObject({ status: 'dispatched', epoch: 1, updatedAt: 120 });
    expect(s.run(complete(), 1, 130)).toEqual({
      id: ID, kind: 'job', digest: DIGEST, payload: 'cipher', status: 'completed',
      createdAt: 100, updatedAt: 130, epoch: 1, receipt: 'receipt-1', result: 'encrypted-result'
    });
    s.run(enqueue(hex(2), { kind: 'reminder' }), 1, 140);
    s.run(enqueue(hex(3), { kind: 'message' }), 1, 150);
    expect(ledgerItems(s.ledger).map((item: any) => item.id)).toEqual([hex(3), hex(2), ID]);
    for (const kind of KINDS) expect(s.run(enqueue(hex(10 + KINDS.indexOf(kind)), { kind }), 1).kind).toBe(kind);
  });

  it('holds uncertain dispatched work for review and resolves it explicitly', () => {
    const s = session();
    s.run(enqueue(), 1); s.run({ op: 'claim', id: ID }, 1); s.run({ op: 'dispatch', id: ID }, 1);
    expect(s.run({ op: 'hold', id: ID, reason: 'gateway timed out' }, 1, 200)).toMatchObject({ status: 'review', reason: 'gateway timed out', updatedAt: 200 });
    s.reject(complete(), 1);
    s.reject({ op: 'dispatch', id: ID }, 1);
    expect(s.run(resolve(), 1, 300)).toMatchObject({ status: 'completed', receipt: 'receipt-2', result: 'encrypted-result-2', updatedAt: 300 });
  });

  it('cancels only queued or reviewed work', () => {
    const s = session();
    s.run(enqueue(hex(1)), 1);
    expect(s.run({ op: 'cancel', id: hex(1) }, 1)).toMatchObject({ status: 'cancelled' });
    s.run(enqueue(hex(2)), 1); s.run({ op: 'claim', id: hex(2) }, 1); s.run({ op: 'dispatch', id: hex(2) }, 1);
    s.run({ op: 'hold', id: hex(2), reason: 'unsure' }, 1);
    expect(s.run({ op: 'cancel', id: hex(2) }, 1)).toMatchObject({ status: 'cancelled' });

    s.run(enqueue(hex(3)), 1); s.run({ op: 'claim', id: hex(3) }, 1);
    s.reject({ op: 'cancel', id: hex(3) }, 1);
    s.run({ op: 'dispatch', id: hex(3) }, 1);
    s.reject({ op: 'cancel', id: hex(3) }, 1);
    s.run(complete(hex(3)), 1);
    s.reject({ op: 'cancel', id: hex(3) }, 1);
    s.reject({ op: 'cancel', id: hex(1) }, 1);
    // A cancelled item cannot be claimed again.
    s.reject({ op: 'claim', id: hex(1) }, 1);
  });

  it('re-enqueue keeps the original item; a different kind or digest conflicts', () => {
    const s = session();
    const original = s.run(enqueue(ID, { payload: 'first-ciphertext' }), 1, 100);
    expect(s.run(enqueue(ID, { payload: 'second-ciphertext' }), 1, 200)).toEqual(original);
    expect(s.item()).toEqual(original);
    s.reject(enqueue(ID, { kind: 'routine' }), 1);
    s.reject(enqueue(ID, { digest: 'cd'.repeat(32) }), 1);
    expect(ledgerItems(s.ledger)).toHaveLength(1);
  });

  it('rejects repeated transitions without changing state', () => {
    const s = session();
    s.run(enqueue(), 1);
    s.run({ op: 'claim', id: ID }, 1); s.reject({ op: 'claim', id: ID }, 1);
    s.run({ op: 'dispatch', id: ID }, 1); s.reject({ op: 'dispatch', id: ID }, 1); s.reject({ op: 'claim', id: ID }, 1);
    s.run({ op: 'hold', id: ID, reason: 'unsure' }, 1); s.reject({ op: 'hold', id: ID, reason: 'unsure' }, 1);
    s.run(resolve(), 1); s.reject(resolve(), 1); s.reject(complete(), 1);

    s.run(enqueue(hex(2)), 1); s.run({ op: 'claim', id: hex(2) }, 1); s.run({ op: 'dispatch', id: hex(2) }, 1);
    s.run(complete(hex(2)), 1); s.reject(complete(hex(2)), 1); s.reject({ op: 'hold', id: hex(2), reason: 'late' }, 1);

    s.run(enqueue(hex(3)), 1); s.run({ op: 'cancel', id: hex(3) }, 1); s.reject({ op: 'cancel', id: hex(3) }, 1);
    for (const op of ['claim', 'dispatch', 'cancel']) s.reject({ op, id: hex(99) }, 1);
    s.reject(complete(hex(99)), 1);
    s.reject({ op: 'recover', id: hex(99) }, 2);
  });

  it('rejects every operation at an epoch below the highest accepted epoch', () => {
    const s = session();
    s.run(enqueue(hex(1)), 1);
    s.run(enqueue(hex(2)), 1); s.run({ op: 'claim', id: hex(2) }, 1);
    s.run(enqueue(hex(3)), 1); s.run({ op: 'claim', id: hex(3) }, 1); s.run({ op: 'dispatch', id: hex(3) }, 1);
    s.run(enqueue(hex(9)), 5);
    for (const stale of [1, 4]) {
      s.reject(enqueue(hex(1)), stale); // idempotent re-enqueue is still stale
      s.reject(enqueue(hex(4)), stale);
      s.reject({ op: 'claim', id: hex(1) }, stale);
      s.reject({ op: 'dispatch', id: hex(2) }, stale);
      s.reject(complete(hex(3)), stale);
      s.reject({ op: 'hold', id: hex(3), reason: 'x' }, stale);
      s.reject({ op: 'cancel', id: hex(1) }, stale);
      s.reject({ op: 'recover', id: hex(1) }, stale);
      s.reject({ op: 'recover', id: hex(2) }, stale);
    }
  });

  it('recovers claimed work to the queue and dispatched work to review on takeover', () => {
    const s = session();
    for (const n of [1, 2, 3, 4, 5, 6]) s.run(enqueue(hex(n)), 1);
    s.run({ op: 'claim', id: hex(1) }, 1);
    s.run({ op: 'claim', id: hex(2) }, 1); s.run({ op: 'dispatch', id: hex(2) }, 1);
    s.run({ op: 'claim', id: hex(3) }, 1); s.run({ op: 'dispatch', id: hex(3) }, 1); s.run(complete(hex(3)), 1);
    s.run({ op: 'cancel', id: hex(4) }, 1);
    s.run({ op: 'claim', id: hex(5) }, 1); s.run({ op: 'dispatch', id: hex(5) }, 1); s.run({ op: 'hold', id: hex(5), reason: 'unsure' }, 1);

    const requeued = s.run({ op: 'recover', id: hex(1) }, 2, 500);
    expect(requeued).toMatchObject({ status: 'queued' });
    expect(requeued.epoch).toBeUndefined();
    expect(s.run({ op: 'recover', id: hex(2) }, 2, 500)).toMatchObject({ status: 'review' });
    for (const n of [3, 4, 5, 6]) {
      const before = s.item(hex(n));
      expect(s.run({ op: 'recover', id: hex(n) }, 2)).toEqual(before);
    }
    // The new owner continues queued work but cannot replay reviewed work.
    s.run({ op: 'claim', id: hex(1) }, 2);
    expect(s.run({ op: 'dispatch', id: hex(1) }, 2)).toMatchObject({ status: 'dispatched', epoch: 2 });
    s.reject({ op: 'dispatch', id: hex(2) }, 2);
    s.reject({ op: 'claim', id: hex(2) }, 2);
    // Recover at the claim's own epoch is not a takeover.
    s.run({ op: 'claim', id: hex(6) }, 2);
    s.reject({ op: 'recover', id: hex(6) }, 2);
  });

  it('fences the old owner and requires the new owner to recover first', () => {
    const s = session();
    s.run(enqueue(hex(1)), 1); s.run({ op: 'claim', id: hex(1) }, 1);
    s.run(enqueue(hex(2)), 1); s.run({ op: 'claim', id: hex(2) }, 1); s.run({ op: 'dispatch', id: hex(2) }, 1);
    s.run(enqueue(hex(3)), 2); // the new owner's first accepted command
    s.reject({ op: 'dispatch', id: hex(1) }, 1);
    s.reject(complete(hex(2)), 1);
    s.reject({ op: 'hold', id: hex(2), reason: 'x' }, 1);
    s.reject({ op: 'dispatch', id: hex(1) }, 2);
    s.reject(complete(hex(2)), 2);
    s.reject({ op: 'hold', id: hex(2), reason: 'x' }, 2);
    s.run({ op: 'recover', id: hex(1) }, 2);
    s.run({ op: 'claim', id: hex(1) }, 2);
    expect(s.run({ op: 'dispatch', id: hex(1) }, 2)).toMatchObject({ status: 'dispatched', epoch: 2 });
  });

  it('never dispatches again after death between dispatch and receipt', () => {
    const s = session();
    s.run(enqueue(), 1); s.run({ op: 'claim', id: ID }, 1); s.run({ op: 'dispatch', id: ID }, 1);
    // Owner dies; standby takes over.
    expect(s.run({ op: 'recover', id: ID }, 2)).toMatchObject({ status: 'review' });
    for (let epoch = 2; epoch <= 4; epoch++) {
      s.reject({ op: 'claim', id: ID }, epoch);
      s.reject({ op: 'dispatch', id: ID }, epoch);
      s.reject(complete(), epoch);
      expect(s.run({ op: 'recover', id: ID }, epoch + 1)).toMatchObject({ status: 'review' });
      s.reject({ op: 'recover', id: ID }, epoch);
    }
    s.run(enqueue(), 5);
    expect(s.item()).toMatchObject({ status: 'review' });
    expect(s.run(resolve(), 5)).toMatchObject({ status: 'completed' });
    s.reject({ op: 'dispatch', id: ID }, 5);
  });

  it('rejects invalid commands with generic errors that leak no secrets', () => {
    const s = session();
    s.run(enqueue(), 1); s.run({ op: 'claim', id: ID }, 1); s.run({ op: 'dispatch', id: ID }, 1);
    const secret = 'SECRET-DATA';
    const bad: any[] = [
      enqueue(ID.toUpperCase().replace(/0/g, 'A'), { payload: secret }),
      enqueue(hex(2).slice(1), { payload: secret }),
      enqueue(hex(2), { digest: DIGEST.toUpperCase(), payload: secret }),
      enqueue(hex(2), { digest: DIGEST + 'a', payload: secret }),
      enqueue(hex(2), { kind: 'secret-kind', payload: secret }),
      enqueue(hex(2), { payload: '' }),
      enqueue(hex(2), { payload: secret + 'x'.repeat(MAX_BLOB) }),
      enqueue(hex(2), { payload: 42 }),
      enqueue(hex(2), { payload: secret, extra: secret }),
      { op: 'explode', id: ID, payload: secret },
      { op: 'complete', id: ID, receipt: '', result: secret },
      { op: 'complete', id: ID, receipt: secret, result: '' },
      { op: 'complete', id: ID, receipt: secret + 'r'.repeat(70_000), result: 'ok' },
      { op: 'complete', id: ID, receipt: 'ok', result: secret + 'x'.repeat(MAX_BLOB) },
      { op: 'complete', id: ID, receipt: 'ok' },
      { op: 'hold', id: ID, reason: `${secret}\u0007` },
      { op: 'hold', id: ID, reason: `${secret}\nline` },
      { op: 'hold', id: ID, reason: secret + 'r'.repeat(10_000) },
      { op: 'hold', id: ID, reason: '' },
      { op: 'claim', id: ID, reason: secret },
      JSON.parse(`{"op":"claim","id":"${ID}","__proto__":{"payload":"${secret}"}}`),
      JSON.parse(`{"op":"claim","id":"${ID}","constructor":"${secret}"}`),
      Object.assign(Object.create({ op: 'claim' }), { id: ID }),
      Object.assign(new (class Command {})(), { op: 'claim', id: ID }),
      [ID], null, undefined, 'claim', { id: ID }
    ];
    for (const command of bad) {
      const before = clone(s.ledger);
      let error: any;
      try { applyLedger(s.ledger, command, 1, 1000); } catch (caught) { error = caught; }
      expect(error).toBeInstanceOf(Error);
      expect(String(error.message)).not.toContain(secret);
      expect(clone(s.ledger)).toEqual(before);
    }
    // The valid enqueue control case proves the bad payload, not the id, was rejected above.
    expect(s.run(enqueue(hex(2), { payload: 'x'.repeat(MAX_BLOB) }), 1).payload).toHaveLength(MAX_BLOB);
    for (const epoch of [0, -1, 1.5, Number.NaN, Infinity, 2 ** 53, '2', null]) s.reject(enqueue(hex(3)), epoch as any);
    for (const now of [-1, 1.5, Number.NaN, 2 ** 53, '0', null]) s.reject(enqueue(hex(3)), 1, now as any);
    expect(s.run(enqueue(hex(3)), 1, 0)).toMatchObject({ createdAt: 0 });
  });

  it('rejects hostile ledger state in applyLedger and ledgerItems', () => {
    const s = session();
    s.run(enqueue(hex(1)), 2); s.run({ op: 'claim', id: hex(1) }, 2);
    s.run(enqueue(hex(2)), 2);
    const good = s.ledger;
    const mutate = (fn: (l: any) => void) => { const copy = clone(good); fn(copy); return copy; };
    const hostile: any[] = [
      null, [], 'ledger', {},
      mutate(l => { l.v = 2; }),
      mutate(l => { l.epoch = -1; }),
      mutate(l => { l.epoch = 1.5; }),
      mutate(l => { l.items = {}; }),
      mutate(l => { l.extra = true; }),
      mutate(l => { l.items.push(clone(l.items[0])); }),
      mutate(l => { l.items[0].secret = 'x'; }),
      mutate(l => { l.items[0].status = 'running'; }),
      mutate(l => { l.items[0].epoch = 3; }),
      mutate(l => { delete l.items[0].epoch; }),
      mutate(l => { l.items[1].epoch = 1; }),
      mutate(l => { l.items[1].status = 'completed'; }),
      mutate(l => { l.items[1].id = 'not-hex'; }),
      mutate(l => { l.items[1].kind = 'other'; }),
      mutate(l => { l.items[1].payload = ''; }),
      mutate(l => { l.items[1] = null; }),
      mutate(l => { l.items = Array.from({ length: 257 }, (_, n) => ({ ...l.items[1], id: hex(n + 100) })); }),
      JSON.parse(`{"v":1,"epoch":0,"items":[],"__proto__":{"items":[]}}`),
      JSON.parse(JSON.stringify(good).replace('"status":"queued"', '"status":"queued","__proto__":{"status":"completed"}')),
      Object.assign(Object.create({ v: 1 }), { epoch: 0, items: [] })
    ];
    for (const ledger of hostile) {
      expect(() => ledgerItems(ledger)).toThrow();
      expect(() => applyLedger(ledger, enqueue(hex(50)), 5, 1000)).toThrow();
    }
    expect(ledgerItems(good)).toHaveLength(2);
  });

  it('returns copies that cannot mutate ledger state', () => {
    const s = session();
    const item = s.run(enqueue(), 1);
    item.status = 'completed'; item.payload = 'tampered';
    const listed = ledgerItems(s.ledger)[0];
    listed.status = 'completed';
    expect(s.item()).toMatchObject({ status: 'queued', payload: 'cipher' });
    expect(s.run({ op: 'claim', id: ID }, 1)).toMatchObject({ status: 'claimed' });
  });

  it('bounds the entry count without evicting consumed ids', () => {
    const s = session();
    // The per-open-item settle reserve limits open work, so settle most items to reach the count cap.
    for (let n = 0; n < 256; n++) {
      s.run(enqueue(hex(n), { payload: 'p' }), 1);
      if (n >= 2) s.run({ op: 'cancel', id: hex(n) }, 1);
    }
    s.reject(enqueue(hex(256), { payload: 'p' }), 1);
    s.run({ op: 'claim', id: hex(0) }, 1); s.run({ op: 'dispatch', id: hex(0) }, 1); s.run(complete(hex(0)), 1);
    s.run({ op: 'cancel', id: hex(1) }, 1);
    s.reject(enqueue(hex(256), { payload: 'p' }), 1);
    // Consumed ids stay present, so re-enqueueing them never revives the work.
    expect(s.run(enqueue(hex(0), { payload: 'p' }), 1)).toMatchObject({ status: 'completed' });
    expect(s.run(enqueue(hex(1), { payload: 'p' }), 1)).toMatchObject({ status: 'cancelled' });
    expect(ledgerItems(s.ledger)).toHaveLength(256);
  });

  it('bounds serialized size while still allowing claims and settlement', () => {
    const s = session();
    const big = 'x'.repeat(MAX_BLOB);
    const ids: string[] = [];
    for (let n = 0; n < 256; n++) {
      try { s.run(enqueue(hex(n), { payload: big }), 1); ids.push(hex(n)); } catch { break; }
    }
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThan(64);
    s.reject(enqueue(hex(500), { payload: big }), 1);
    ids.forEach((id, n) => {
      s.run({ op: 'claim', id }, 1);
      s.run({ op: 'dispatch', id }, 1);
      if (n % 2) {
        s.run({ op: 'complete', id, receipt: 'r'.repeat(1024), result: big }, 1);
      } else {
        s.run({ op: 'hold', id, reason: 'r'.repeat(200) }, 1);
        s.run({ op: 'resolve', id, receipt: 'r'.repeat(1024), result: big }, 1);
      }
      expect(bytes(s.ledger)).toBeLessThanOrEqual(MAX_BYTES);
    });
    expect(ledgerItems(s.ledger).every((item: any) => item.status === 'completed')).toBe(true);
    for (const id of ids) expect(s.run(enqueue(id, { payload: 'p' }), 1)).toMatchObject({ status: 'completed' });
    expect(ledgerItems(s.ledger)).toHaveLength(ids.length);
  });

  it('allows at most one dispatch under every interleaving of two owners', () => {
    const oldOwner = [{ op: 'dispatch', id: ID }, complete()].map(command => ({ command, epoch: 1 }));
    const newOwner = [{ op: 'recover', id: ID }, { op: 'claim', id: ID }, { op: 'dispatch', id: ID }].map(command => ({ command, epoch: 2 }));
    const interleavings: any[][] = [];
    const weave = (a: any[], b: any[], acc: any[]) => {
      if (!a.length && !b.length) return interleavings.push(acc);
      if (a.length) weave(a.slice(1), b, [...acc, a[0]]);
      if (b.length) weave(a, b.slice(1), [...acc, b[0]]);
    };
    weave(oldOwner, newOwner, []);
    expect(interleavings).toHaveLength(10);
    for (const order of interleavings) {
      const s = session();
      s.run(enqueue(), 1); s.run({ op: 'claim', id: ID }, 1);
      let dispatches = 0; let newEpochSeen = false;
      for (const { command, epoch } of order) {
        let ok = false;
        try { s.run(command, epoch); ok = true; } catch { /* rejected */ }
        if (ok && epoch === 2) newEpochSeen = true;
        if (ok && epoch === 1) expect(newEpochSeen).toBe(false);
        if (ok && command.op === 'dispatch') dispatches++;
      }
      expect(dispatches).toBe(1);
      const final = s.item();
      expect(['completed', 'review', 'dispatched']).toContain(final.status);
      if (final.status === 'completed') expect(final.epoch).toBe(1);
    }
  });

  it('survives 1,000 seeded randomized takeover and claim races without duplicate dispatch', () => {
    const random = mulberry32(0x5eed);
    const pick = <T,>(list: T[]) => list[Math.floor(random() * list.length)];
    let totalDispatches = 0; let staleAttempts = 0;
    for (let trial = 0; trial < 1000; trial++) {
      const s = session();
      const ids = Array.from({ length: 4 }, (_, n) => hex(trial * 16 + n + 1));
      const dispatched = new Map<string, number>();
      let current = 1; let accepted = 0; let now = 0;
      for (let step = 0; step < 40; step++) {
        now += 1 + Math.floor(random() * 5);
        const id = pick(ids);
        if (random() < 0.12) {
          // Takeover (or crash after dispatch): a standby fences the old owner and recovers every id.
          current++;
          for (const target of ids) {
            const before = s.item(target);
            if (!before) { s.reject({ op: 'recover', id: target }, current, now); continue; }
            const after = s.run({ op: 'recover', id: target }, current, now);
            accepted = current;
            if (before.status === 'claimed') expect(after.status).toBe('queued');
            else if (before.status === 'dispatched') expect(after.status).toBe('review');
            else expect(after).toEqual(before);
          }
          continue;
        }
        const epoch = random() < 0.25 && current > 1 ? current - 1 - Math.floor(random() * (current - 1)) : current;
        const command = pick<any>([
          enqueue(id), { op: 'claim', id }, { op: 'dispatch', id }, { op: 'dispatch', id }, complete(id),
          { op: 'hold', id, reason: 'uncertain' }, resolve(id), { op: 'cancel', id }
        ]);
        const before = clone(s.ledger);
        let item: any;
        try { item = s.run(command, epoch, now); } catch { expect(s.ledger).toEqual(before); }
        if (epoch < accepted) { staleAttempts++; expect(item).toBeUndefined(); }
        if (!item) continue;
        accepted = Math.max(accepted, epoch);
        expect(epoch).toBe(accepted);
        if (command.op === 'dispatch') {
          dispatched.set(id, (dispatched.get(id) ?? 0) + 1);
          expect(dispatched.get(id)).toBe(1);
          totalDispatches++;
        }
      }
      for (const item of ledgerItems(s.ledger)) {
        expect(STATUSES).toContain(item.status);
        if (item.status === 'dispatched') expect(dispatched.get(item.id)).toBe(1);
        if (item.status === 'queued' || item.status === 'claimed') expect(dispatched.has(item.id)).toBe(false);
      }
      expect(bytes(s.ledger)).toBeLessThanOrEqual(MAX_BYTES);
    }
    expect(totalDispatches).toBeGreaterThan(100);
    expect(staleAttempts).toBeGreaterThan(500);
  });
});

it('archives only terminal work and retains the epoch and all other records', () => {
  const s = session();
  s.run(enqueue(), 4);
  s.run(enqueue(hex(2)), 4);
  s.run({ op: 'cancel', id: ID }, 4);
  const saved = clone(s.ledger);
  for (const ids of [[ID, hex(2)], [ID, ID], [hex(3)], null, Array(257).fill(ID)]) {
    expect(() => pruneLedger(s.ledger, ids)).toThrow();
    expect(s.ledger).toEqual(saved);
  }
  pruneLedger(s.ledger, [ID]);
  expect(ledgerItems(s.ledger)).toEqual([saved.items[1]]);
  s.reject({ op: 'claim', id: hex(2) }, 3);
});
