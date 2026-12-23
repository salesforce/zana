import { afterEach, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, realpath, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { request as httpRequest } from 'node:http';
import { main, runCli } from '../../scripts/continuity-coordinator.mjs';
import { openContinuityCoordinator } from './continuity-service.mjs';
import { openConnectDatabase } from './database.mjs';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const work = (op: string, id = 'daily', payload: object = {}) => ({
  command: { op, id: digest(id),
    ...(op === 'enqueue' ? { kind: 'routine', digest: digest(id + ' content'), payload: 'encrypted ' + id } : {}),
    ...payload }
});
const result = { receipt: 'confirmed-id', result: 'encrypted-answer' };
const endpoint = 'http://127.0.0.1:8491/v1/continuity';
const membership = () => ({ accountId: randomUUID(), url: endpoint, names: ['Laptop', 'Workspace', 'Linux'] });
async function temporary() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'cont-test-')));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  return home;
}
async function coordinator(options: object = {}) {
  const c = await openContinuityCoordinator({ databaseUrl: ':memory:', production: false, ...options });
  cleanups.push(() => c.close());
  return c;
}
async function group() {
  let time = 1000;
  const c = await coordinator({ now: () => time, leaseMs: 30, returnMs: 120 });
  const devices = (await c.provision(membership())).map((d: any) => ({ ...d, sessionId: randomUUID() }));
  const call = (n: number, op: string, args: object = {}) => {
    const { token, assistantId, deviceId, sessionId } = devices[n];
    return c.request(token, { assistantId, deviceId, sessionId, op, ...args });
  };
  const beat = (n: number, revision = 1, ready = true) => call(n, 'beat', { revision, ready });
  const submit = (n: number, epoch: number, op: string, id?: string, payload?: object) =>
    call(n, 'work', { epoch, ...work(op, id, payload) });
  const activate = () => call(0, 'activate', { snapshot: 'opaque' });
  return { c, devices, call, beat, submit, activate, advance: (ms: number) => { time += ms; } };
}

describe('Super Zana authority', () => {
  it('elects only healthy, caught-up machines in preference order and fences the previous process', async () => {
    const { devices, call, beat, submit, activate, advance } = await group();
    expect(await beat(1, 0)).toMatchObject({ activated: false, ownerId: null, epoch: 0 });
    await expect(call(1, 'activate', { snapshot: 'malicious' })).rejects.toThrow('controller_required');
    await expect(call(0, 'pause', { epoch: 0 })).rejects.toThrow('not_activated');
    const first = await activate();
    expect(first).toMatchObject({ ownerId: devices[0].deviceId, active: true, epoch: 1, expiresAt: 1030, revision: 1 });
    await expect(activate()).rejects.toThrow('already_activated');
    await expect(call(0, 'beat', { sessionId: randomUUID(), ready: true, revision: 1 })).rejects.toThrow('session_in_use');
    await expect(call(0, 'pause', { sessionId: randomUUID(), epoch: 1 })).rejects.toThrow('session_in_use');
    await expect(beat(2, 2)).rejects.toThrow('stale_revision');
    await expect(call(0, 'checkpoint', { epoch: 1, revision: 0, snapshot: 'wrong' })).rejects.toThrow('stale_revision');
    await expect(call(2, 'checkpoint', { epoch: 1, revision: 1, snapshot: 'untrusted' })).rejects.toThrow('not_owner');
    expect(await call(0, 'checkpoint', { epoch: 1, revision: 1, snapshot: 'checkpoint' })).toMatchObject({ revision: 2 });
    advance(15);
    expect((await beat(0, 1)).expiresAt).toBe(1030);
    expect((await beat(2, 2)).active).toBe(false);
    expect((await beat(1, 2)).active).toBe(false);
    advance(15);
    expect(await call(0, 'status')).toMatchObject({ ownerId: null, active: false });
    await expect(submit(0, 1, 'claim')).rejects.toThrow('not_owner');
    expect((await beat(2, 2)).ownerId).toBeNull();
    expect(await beat(1, 2)).toMatchObject({ epoch: 2, active: true, snapshot: 'checkpoint' });
    await expect(submit(0, 1, 'enqueue')).rejects.toThrow('stale_epoch');
    await expect(submit(0, 2, 'claim')).rejects.toThrow('not_owner');
    await expect(submit(2, 2, 'enqueue')).rejects.toThrow('not_owner');
    await submit(0, 2, 'enqueue');
    expect((await submit(1, 2, 'claim')).item.status).toBe('claimed');
    advance(24);
    expect(await beat(1, 2, false)).toMatchObject({ expiresAt: 1060 });
    await expect(submit(1, 2, 'dispatch')).rejects.toThrow('not_ready');
    advance(7);
    expect(await beat(2, 2)).toMatchObject({ active: true, epoch: 3, items: [{ status: 'queued' }] });
    await expect(submit(1, 2, 'dispatch')).rejects.toThrow('stale_epoch');
    advance(-2);
    await expect(beat(2, 2)).rejects.toThrow('clock_unavailable');
  });

  it('lets an independent operator session enqueue only display events on a healthy controller or owner', async () => {
    const { call, beat, submit, activate, advance, devices } = await group();
    const sessionId = randomUUID();
    const report = (n: number, epoch: number, id = 'status', extra: object = {}) =>
      call(n, 'work', { sessionId, epoch, ...work('enqueue', id, { kind: 'event', ...extra }) });
    await expect(report(0, 0)).rejects.toThrow('not_activated');
    const starting = await activate();
    advance(7);
    const receipt = await report(0, 1);
    expect(receipt).toMatchObject({ active: false, epoch: 1, expiresAt: starting.expiresAt,
      ownerId: devices[0].deviceId, item: { kind: 'event', status: 'queued' } });
    expect(receipt.devices).toEqual(starting.devices);
    expect((await report(0, 1, 'status', { payload: 'second ciphertext' })).items).toHaveLength(1);
    await expect(report(1, 1)).rejects.toThrow('not_owner');
    await expect(report(0, 1, 'other', { receipt: 'unexpected' })).rejects.toThrow('work_rejected');
    for (const kind of ['routine', 'message', 'assignment', 'reminder', 'job', 'effect']) {
      await expect(report(0, 1, 'other', { kind })).rejects.toThrow('not_owner');
    }
    for (const op of ['claim', 'dispatch', 'complete', 'cancel', 'recover']) {
      await expect(call(0, 'work', { sessionId, epoch: 1, ...work(op, 'status', { kind: 'event' }) })).rejects.toThrow('not_owner');
    }
    await expect(call(0, 'beat', { sessionId, revision: 1, ready: true })).rejects.toThrow('session_in_use');
    await beat(1);
    await call(0, 'transfer', { targetId: devices[1].deviceId, epoch: 1 });
    await expect(report(0, 1)).rejects.toThrow('draining');
    const handoff = await call(0, 'release', { epoch: 1, revision: 1 });
    await expect(report(1, 1)).rejects.toThrow('stale_epoch');
    await expect(report(2, 2)).rejects.toThrow('not_owner');
    expect((await report(0, 2, 'laptop')).items).toHaveLength(2);
    expect(await report(1, 2, 'workspace')).toMatchObject({ active: false, expiresAt: handoff.expiresAt, epoch: 2 });
    await expect(report(1, 2, 'bad', { kind: 'message' })).rejects.toThrow('not_owner');
    await expect(call(1, 'work', { sessionId, epoch: 2, ...work('claim', 'status') })).rejects.toThrow('not_owner');
    expect((await submit(1, 2, 'claim', 'status')).item.status).toBe('claimed');
    await beat(1, 1, false);
    await expect(report(0, 2)).rejects.toThrow('not_ready');
    await expect(report(1, 2)).rejects.toThrow('not_ready');
    advance(31);
    await expect(report(1, 2)).rejects.toThrow('not_ready');
    await beat(2);
    await call(0, 'revoke', { targetId: devices[1].deviceId, epoch: 3 });
    await expect(report(1, 3)).rejects.toThrow('forbidden');
    await call(0, 'pause', { epoch: 3 });
    await expect(report(0, 4)).rejects.toThrow('paused');
  });

  it('drains work before transfer and waits for the final checkpoint to reach the next worker', async () => {
    const { devices, call, beat, submit, activate } = await group();
    await activate();
    const targetId = devices[1].deviceId;
    await expect(call(0, 'transfer', { epoch: 1, targetId })).rejects.toThrow('target_unavailable');
    await beat(1);
    await submit(0, 1, 'enqueue');
    await submit(0, 1, 'claim');
    await submit(0, 1, 'dispatch');
    expect(await call(0, 'transfer', { epoch: 1, targetId })).toMatchObject({ drainingTo: targetId });
    await expect(submit(0, 1, 'claim')).rejects.toThrow('draining');
    await expect(call(0, 'release', { epoch: 1, revision: 1 })).rejects.toThrow('work_in_flight');
    await expect(submit(0, 1, 'complete', 'daily', { ...result, receipt: 'x'.repeat(129) })).rejects.toThrow('work_rejected');
    await submit(0, 1, 'complete', 'daily', result);
    await call(0, 'checkpoint', { epoch: 1, revision: 1, snapshot: 'final' });
    await expect(call(0, 'release', { epoch: 1, revision: 2 })).rejects.toThrow('target_unavailable');
    await beat(1, 2);
    const handoff = await call(0, 'release', { epoch: 1, revision: 2 });
    expect(handoff).toMatchObject({ ownerId: targetId, active: false, epoch: 2, drainingTo: null });
    expect((await submit(1, 2, 'enqueue', 'daily', { payload: 'new ciphertext' })).item).toMatchObject({
      payload: 'encrypted daily', status: 'completed', ...result
    });
    await expect(submit(1, 2, 'dispatch')).rejects.toThrow('work_rejected');
    await expect(submit(1, 2, 'recover')).rejects.toThrow('forbidden');
    await expect(call(0, 'release', { epoch: 1, revision: 2 })).rejects.toThrow('stale_epoch');
    await expect(call(0, 'checkpoint', { epoch: 2, revision: 2, snapshot: 'stale' })).rejects.toThrow('not_owner');
  });

  it('abandons an indefinitely lagging transfer instead of wedging the healthy owner', async () => {
    const { devices, call, beat, submit, activate, advance } = await group();
    await activate();
    await beat(1);
    await call(0, 'transfer', { epoch: 1, targetId: devices[1].deviceId });
    await call(0, 'checkpoint', { epoch: 1, revision: 1, snapshot: 'new checkpoint' });
    for (let i = 0; i < 3; i++) {
      advance(12);
      await beat(1, 1);
      await beat(0, 2);
    }
    expect(await call(0, 'status')).toMatchObject({ active: true, drainingTo: null });
    await submit(0, 1, 'enqueue');
    expect((await submit(0, 1, 'claim')).item.status).toBe('claimed');
  });

  it('requires sustained laptop health, cancels abandoned transfers, and respects manual return', async () => {
    const { devices, call, beat, activate, advance } = await group();
    await activate();
    advance(31);
    await beat(1);
    const laptop = devices[0].deviceId;
    for (let i = 0; i < 7; i++) {
      advance(20);
      await beat(1);
      expect((await beat(0)).drainingTo).toBe(i === 6 ? laptop : null);
    }
    expect((await call(0, 'policy', { epoch: 2, returnMode: 'manual' })).drainingTo).toBeNull();
    advance(20);
    expect((await beat(1)).drainingTo).toBeNull();
    await beat(0);
    await call(0, 'transfer', { epoch: 2, targetId: laptop });
    advance(12);
    await beat(1);
    advance(20);
    const cancelled = await beat(1);
    expect(cancelled.drainingTo).toBeNull();
    expect(cancelled.events[0]).toMatchObject({ kind: 'transfer_cancelled' });
    await beat(0);
    await call(0, 'transfer', { epoch: 2, targetId: laptop });
    expect(await call(1, 'release', { epoch: 2, revision: 1 })).toMatchObject({ ownerId: laptop, epoch: 3 });
  });

  it('retires only after pause and deliberate resolution, never replaying unknown dispatches', async () => {
    const { call, beat, submit, activate } = await group();
    await activate();
    await expect(call(0, 'retire', { epoch: 1, revision: 1 })).rejects.toThrow('pause_required');
    await submit(0, 1, 'enqueue', 'unsent');
    for (const op of ['enqueue', 'claim', 'dispatch']) await submit(0, 1, op);
    expect((await call(0, 'pause', { epoch: 1 })).items.map((x: any) => x.status).sort()).toEqual(['queued', 'review']);
    expect((await beat(1)).active).toBe(false);
    await expect(submit(0, 2, 'enqueue')).rejects.toThrow('paused');
    await expect(submit(0, 2, 'complete', 'daily', result)).rejects.toThrow('paused');
    await expect(submit(1, 2, 'resolve', 'daily', result)).rejects.toThrow('controller_required');
    await expect(call(0, 'retire', { epoch: 2, revision: 1 })).rejects.toThrow('pending_work');
    await submit(0, 2, 'resolve', 'daily', result);
    await submit(0, 2, 'cancel', 'unsent');
    await call(0, 'resume', { epoch: 2 });
    expect((await beat(0)).epoch).toBe(4);
    await call(0, 'pause', { epoch: 4 });
    expect(await call(0, 'retire', { epoch: 5, revision: 1 })).toMatchObject({ activated: false, retired: true });
    await expect(activate()).rejects.toThrow('retired');
    await expect(call(1, 'status')).rejects.toThrow('forbidden');
    expect(await call(0, 'status')).toMatchObject({ ownerId: null, events: expect.arrayContaining([expect.objectContaining({kind:'retired'})]) });
  });

  it('revokes immediately, clears a revoked standby and denies cross-account or cross-session dispatch', async () => {
    const { c, call, submit, devices, beat, activate } = await group();
    await activate();
    const other = await c.provision(membership());
    const impersonate = { assistantId: other[0].assistantId, deviceId: other[0].deviceId, op: 'status', sessionId: randomUUID() };
    await expect(c.request(devices[0].token, impersonate)).rejects.toThrow('forbidden');
    await expect(call(1, 'revoke', { epoch: 1, targetId: devices[0].deviceId })).rejects.toThrow('controller_required');
    await expect(call(0, 'revoke', { epoch: 1, targetId: devices[0].deviceId })).rejects.toThrow('cannot_revoke');
    const targetId = devices[1].deviceId;
    await beat(1);
    await beat(2);
    await call(0, 'transfer', { epoch: 1, targetId: devices[2].deviceId });
    expect((await call(0, 'revoke', { epoch: 1, targetId: devices[2].deviceId })).drainingTo).toBeNull();
    await call(0, 'transfer', { epoch: 1, targetId });
    await call(0, 'release', { epoch: 1, revision: 1 });
    await expect(call(1, 'work', { epoch: 2, sessionId: randomUUID(), ...work('enqueue') })).rejects.toThrow('not_owner');
    for (const op of ['enqueue', 'claim', 'dispatch']) await submit(1, 2, op);
    const revoked = await call(0, 'revoke', { epoch: 2, targetId });
    expect(revoked).toMatchObject({ epoch: 3, ownerId: null, items: [{ status: 'review' }] });
    await expect(submit(1, 3, 'complete', 'daily', result)).rejects.toThrow('forbidden');
    await expect(call(1, 'status')).rejects.toThrow('forbidden');
    expect((await beat(0)).active).toBe(true);
  });

  it('serializes 1,000 seeded, randomized three-way takeover and claim races with zero duplicate dispatches', async () => {
    const { call, beat, submit, activate, advance } = await group();
    await activate();
    await submit(0, 1, 'enqueue', 'pending');
    for (const op of ['enqueue', 'claim', 'dispatch']) await submit(0, 1, op, 'started');
    let seed = 0x5f3759df;
    const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const winners = new Set();
    for (let i = 0; i < 1000; i++) {
      advance(31 + rand() % 60);
      const ids = [0, 1, 2];
      const pick = rand() % 3;
      [ids[0], ids[pick]] = [ids[pick], ids[0]];
      const replies = await Promise.all(ids.map(n => beat(n)));
      const holder = replies.filter(r => r.active);
      expect(holder).toHaveLength(1);
      winners.add(holder[0].ownerId);
      const epoch = holder[0].epoch;
      expect(epoch).toBe(i + 2);
      const claims = await Promise.allSettled(ids.map(n => submit(n, epoch, 'claim', 'pending')));
      expect(claims.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      await expect(submit(ids[0], epoch, 'dispatch', 'started')).rejects.toThrow('work_rejected');
      await expect(submit(ids[0], epoch - 1, 'dispatch', 'pending')).rejects.toThrow('stale_epoch');
    }
    expect(winners.size).toBe(3);
    const state = await call(0, 'status');
    expect(state.events.length).toBe(100);
    expect(state.items.find((i: any) => i.id === digest('started')).status).toBe('review');
  }, 60_000);
});

describe('Coordinator sync and enrollment', () => {
  it('serializes profile changes with checkpoints and requires fresh acknowledgment before launch', async () => {
    const { call, submit, beat, activate, advance } = await group();
    await activate();
    advance(31);
    expect((await beat(1)).active).toBe(true);
    await submit(0, 2, 'enqueue');
    const update = { epoch: 2, revision: 1, snapshot: 'encrypted profile revision 2' };
    await expect(call(1, 'profile', update)).rejects.toThrow('controller_required');
    const writing = await Promise.allSettled([
      call(0, 'profile', update),
      call(1, 'checkpoint', { ...update, snapshot: 'old snapshot' }),
      submit(1, 2, 'claim')
    ]);
    expect(writing.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    const stale = await beat(1, 1);
    expect(stale.devices[1].ready).toBe(false);
    expect(stale.snapshot).toBe(update.snapshot);
    await expect(submit(1, 2, 'claim')).rejects.toThrow('not_ready');
    await beat(1, 2);
    await submit(1, 2, 'claim');
    await call(0, 'profile', { ...update, revision: 2, snapshot: 'memory tombstone' });
    await expect(submit(1, 2, 'dispatch')).rejects.toThrow('not_ready');
    await beat(1, 3);
    await submit(1, 2, 'dispatch');
    await submit(1, 2, 'hold', 'daily', { reason: 'lost receipt' });
    await submit(0, 2, 'resolve', 'daily', result);
    await call(0, 'pause', { epoch: 2 });
    await expect(call(0, 'profile', { ...update, epoch: 3, revision: 3 })).rejects.toThrow('paused');
    await expect(call(0, 'pause', { epoch: 3 })).rejects.toThrow('paused');
    await call(0, 'resume', { epoch: 3 });
    await expect(call(0, 'resume', { epoch: 4 })).rejects.toThrow('not_paused');
  });

  it('refuses unsupported transports, hostile envelopes and unsafe test timing in production', async () => {
    await expect(openContinuityCoordinator()).rejects.toThrow('database_required');
    await expect(openContinuityCoordinator({ databaseUrl: ':memory:', leaseMs: 0 })).rejects.toThrow('invalid_timing');
    await expect(openContinuityCoordinator({ databaseUrl: ':memory:', production: true, now: Date.now })).rejects.toThrow('test_clock_forbidden');
    await expect(openContinuityCoordinator({ databaseUrl: ':memory:', production: true })).rejects.toThrow('Postgres');
    const { c, devices, call } = await group();
    for (const url of ['bad', 'http://remote.example', 'https://user@host', 'ftp://127.0.0.1',
      'https://host?secret=true', 'https://host/other', 'https://host/#fragment']) {
      await expect(c.provision({ ...membership(), url })).rejects.toThrow('invalid_url');
    }
    for (const names of [[], ['one'], ['a', 'b', 'c', 'd'], ['a', ' A'], ['one', 'two\n']]) {
      await expect(c.provision({ ...membership(), names })).rejects.toThrow('invalid_membership');
    }
    const h = devices[0];
    const req = { assistantId: h.assistantId, deviceId: h.deviceId, sessionId: h.sessionId, op: 'status' };
    await expect(c.request('', req)).rejects.toThrow('forbidden');
    for (const invalid of [null, [], { ...req, op: '__proto__' }, { ...req, op: 'role' },
      { ...req, sessionId: 'bad' }, { ...req, accountId: 'other' }, { ...req, deviceId: {} }]) {
      await expect(c.request(h.token, invalid)).rejects.toThrow('invalid_request');
    }
    for (const [op, args] of [['beat', { ready: true, revision: -1 }], ['beat', { ready: 1, revision: 0 }],
      ['activate', { snapshot: '  ' }], ['activate', { snapshot: 'á'.repeat(524289) }],
      ['work', { epoch: 1, command: null }], ['policy', { epoch: 2, returnMode: 'unknown' }],
      ['revoke', { epoch: -1, targetId: h.deviceId }], ['revoke', { epoch: 1, targetId: 'none' }]] as const) {
      await expect(call(0, op, args)).rejects.toThrow('invalid_request');
    }
  });

  it('enforces exact private HTTP scope and non-disclosing bounded failures', async () => {
    const c = await coordinator();
    const url = await c.listen({ port: 0 });
    await expect(c.listen()).rejects.toThrow('already_listening');
    const devices = await c.provision({ ...membership(), url });
    const { token, key, deviceId, assistantId } = devices[0];
    const input = { deviceId, assistantId, sessionId: randomUUID(), op: 'activate', snapshot: 'client-encrypted' };
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
    const post = (body: string, replace: Record<string, string> = {}, path = url) =>
      fetch(path, { method: 'POST', headers: { ...headers, ...replace }, body });
    expect((await fetch(url)).status).toBe(404);
    expect((await post('{}', {}, url + '?other')).status).toBe(404);
    expect((await post('{}', { origin: 'https://untrusted' })).status).toBe(403);
    expect((await post('{}', { authorization: 'Basic not-a-key' })).status).toBe(403);
    expect((await post('{}', { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post('{')).status).toBe(400);
    // The server refuses an oversized Content-Length before accepting a body.
    // Sending megabytes concurrently with that refusal races TCP teardown.
    const tooLarge = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(url, {
        method: 'POST', headers: { ...headers, 'content-length': 2 * 1024 * 1024 + 1 }
      }, response => { response.resume(); resolve(response.statusCode); });
      request.once('error', reject);
      request.end();
    });
    expect(tooLarge).toBe(413);
    const response = await post(JSON.stringify(input));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const data = await response.text();
    for (const privateField of [key, token, input.sessionId, 'proof_hash', 'account_id']) expect(data).not.toContain(privateField);
    expect(JSON.parse(data)).toMatchObject({ active: true, activated: true, devices: expect.any(Array) });
    const fail = await post(JSON.stringify(input));
    expect(fail.status).toBe(409);
    expect(await fail.json()).toEqual({ error: 'already_activated' });
  });

  it('persists the lease in SQLite and stores only digests, rolling back failed enrollment output', async () => {
    const home = await temporary();
    const databaseUrl = join(home, 'authority.db');
    const group = membership();
    const first = await openContinuityCoordinator({ databaseUrl, production: false });
    let device;
    const sessionId = randomUUID();
    try {
      await expect(first.provision(group, () => { throw new Error('output failed'); })).rejects.toThrow('output failed');
      [device] = await first.provision(group);
      await expect(first.provision(group)).rejects.toThrow('already_provisioned');
      await first.request(device.token, { assistantId: device.assistantId, deviceId: device.deviceId, sessionId,
        op: 'activate', snapshot: 'client-encrypted' });
    } finally { await first.close(); }
    const bytes = (await readFile(databaseUrl)).toString('latin1');
    expect(bytes).not.toContain(device.token);
    expect(bytes).not.toContain(device.key);
    const restarted = await coordinator({ databaseUrl });
    const request = { assistantId: device.assistantId, deviceId: device.deviceId, sessionId, op: 'status' };
    expect(await restarted.request(device.token, request)).toMatchObject({ active: true, snapshot: 'client-encrypted' });
    expect(await restarted.request(device.token, { ...request, sessionId: randomUUID() })).toMatchObject({ active: false });
  });

  it.skipIf(process.platform === 'win32')('creates private single-use invitation files, fits an HTTPS endpoint and serves over loopback', async () => {
    const home = await temporary(), output = join(home, 'devices'), databaseUrl = join(home, 'authority.db');
    const options = ['init', '--account', 'account', '--url', 'https://my.test', '--output', output,
      '--name', 'Laptop', '--name', 'Remote', '--name', 'Linux'];
    await expect(main(['start'], databaseUrl)).rejects.toThrow('invalid_options');
    await expect(main(['serve', '--port', '65536'], databaseUrl)).rejects.toThrow('invalid_port');
    await expect(main(['init', '--output', 'relative-dir'], databaseUrl)).rejects.toThrow('invalid_directory');
    await expect(main(options, databaseUrl)).resolves.toEqual({ status: 'provisioned', devices: 3 });
    await expect(main(options, databaseUrl)).rejects.toMatchObject({ code: 'EEXIST' });
    const alternate = [...options];
    alternate[alternate.indexOf(output)] = output + '-other';
    await expect(main(alternate, databaseUrl)).rejects.toThrow('already_provisioned');
    await expect(stat(output + '-other')).rejects.toMatchObject({ code: 'ENOENT' });
    if (process.platform !== 'win32') expect((await stat(output)).mode & 0o777).toBe(0o700);
    const records = [];
    for (const name of ['controller.json', 'standby-1.json', 'standby-2.json']) {
      const path = join(output, name);
      if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
      const data = JSON.parse(await readFile(path, 'utf8'));
      expect(data).toMatchObject({ version: 1, role: name === 'controller.json' ? 'controller' : 'standby',
        url: 'https://my.test/v1/continuity', key: expect.stringMatching(/^[\w-]{43}$/) });
      records.push(data);
    }
    expect(new Set(records.map(d => d.key)).size).toBe(1);
    expect(new Set(records.map(d => d.token)).size).toBe(3);
    const running = await main(['serve', '--port', '0'], databaseUrl);
    try {
      expect(running.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/continuity$/);
      expect((await fetch(running.url)).status).toBe(404);
    } finally { await running.close(); }
  });
});

it.skipIf(!process.env.ZCC_CONTINUITY_TEST_POSTGRES)(
  'serializes simultaneous grants across two PostgreSQL coordinators sharing one database',
  async () => {
    const databaseUrl = process.env.ZCC_CONTINUITY_TEST_POSTGRES!;
    const first = await coordinator({ databaseUrl, production: true });
    const second = await coordinator({ databaseUrl, production: true });
    const db = await openConnectDatabase(databaseUrl, { production: true });
    const enrollment = membership();
    const devices = await first.provision({ ...enrollment, url: 'https://test.example' });
    const sessionId = randomUUID();
    const call = (c: any, n: number, op: string, args: object = {}) => {
      const { token, assistantId, deviceId } = devices[n];
      return c.request(token, { assistantId, deviceId, sessionId, op, ...args });
    };
    try {
      await call(first, 0, 'activate', { snapshot: 'opaque' });
      await call(first, 0, 'pause', { epoch: 1 });
      await call(second, 0, 'beat', { revision: 1, ready: false });
      await call(second, 0, 'resume', { epoch: 2 });
      const replies = await Promise.all([call(first, 1, 'beat', { ready: true, revision: 1 }),
        call(second, 2, 'beat', { ready: true, revision: 1 })]);
      expect(replies.filter(r => r.active)).toHaveLength(1);
      const winner = replies[0].active ? 1 : 2;
      await call(first, 0, 'work', { epoch: 4, ...work('enqueue') });
      const claim = () => ({ epoch: 4, ...work('claim') });
      const attempts = await Promise.allSettled([call(first, winner, 'work', claim()), call(second, winner, 'work', claim())]);
      expect(attempts.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      await call(second, winner, 'work', { epoch: 4, ...work('dispatch') });
      const revoked = await call(first, 0, 'revoke', { epoch: 4, targetId: devices[winner].deviceId });
      expect(revoked.items).toMatchObject([{ status: 'review' }]);
      await expect(call(second, winner, 'status')).rejects.toThrow('forbidden');
      expect(await call(second, 0, 'status')).toMatchObject({ ownerId: null, epoch: 5 });
    } finally {
      try {
        await db.query('DELETE FROM continuity_devices WHERE assistant_id=$1', [devices[0].assistantId]);
        await db.query('DELETE FROM continuity_assistants WHERE account_id=$1', [enrollment.accountId]);
      } finally { await db.close(); }
    }
  }
);

describe('Retention, membership and restore', () => {
  it('archives only explicitly acknowledged terminal work and refuses stale or unknown acknowledgements', async () => {
    const { call, activate, submit, advance } = await group();
    await activate();
    await submit(0, 1, 'enqueue', 'pending');
    for (const op of ['enqueue', 'claim', 'dispatch', 'complete']) await submit(0, 1, op, 'done', op === 'complete' ? result : {});
    await submit(0, 1, 'enqueue', 'cancelled');
    await submit(0, 1, 'cancel', 'cancelled');
    const ack = (ids: string[], epoch = 1, device = 0) => call(device, 'ack', { epoch, ids });
    for (const ids of [[], [1], ['unknown'], [digest('done'), digest('done')], Array.from({ length: 65 }, (_, i) => digest('n' + i))]) {
      await expect(ack(ids as string[])).rejects.toThrow('invalid_request');
    }
    await expect(ack([digest('done')], 1, 1)).rejects.toThrow('controller_required');
    await expect(ack([digest('done')], 0)).rejects.toThrow('stale_epoch');
    await expect(ack([digest('done'), digest('pending')])).rejects.toThrow('ack_rejected');
    await expect(ack([digest('unknown')])).rejects.toThrow('ack_rejected');
    await ack([digest('done')]);
    for (let i = 0; i < 64; i++) {
      advance(1);
      await submit(0, 1, 'enqueue', 'item' + i);
      await submit(0, 1, 'cancel', 'item' + i);
    }
    // The controller can acknowledge results when a valid lease has expired.
    const ids = Array.from({ length: 64 }, (_, i) => digest('item' + i));
    const received = await ack(ids);
    expect(received.items).toHaveLength(66);
    expect(received.items.some((r: any) => r.id === digest('pending'))).toBe(true);
    expect(received.items.some((r: any) => r.id === digest('cancelled'))).toBe(true);
    expect(received.items.some((r: any) => r.id === digest('done'))).toBe(false);
    expect((await ack([digest('done'), digest('cancelled')])).items).toHaveLength(65);
    const replay = await submit(0, 1, 'enqueue', 'done', { payload: 'new ciphertext' });
    expect(replay.item).toMatchObject({ ...result, payload: 'encrypted done', status: 'completed' });
    expect(replay.items.some((r: any) => r.id === replay.item.id)).toBe(false);
    await expect(submit(0, 1, 'enqueue', 'done', { digest: digest('other') })).rejects.toThrow('work_rejected');
    await expect(submit(0, 1, 'enqueue', 'done', { unexpected: true })).rejects.toThrow('work_rejected');
  });

  it('keeps permanent consumed IDs after the last 512 archived payloads expire', async () => {
    const { call, activate, submit } = await group();
    await activate();
    for (let batch = 0; batch < 10; batch++) {
      const ids = [];
      for (let i = 0; i < 64; i++) {
        const id = 'work-' + (batch * 64 + i);
        await submit(0, 1, 'enqueue', id);
        await submit(0, 1, 'cancel', id);
        ids.push(digest(id));
      }
      expect((await call(0, 'ack', { epoch: 1, ids })).items).toHaveLength(64);
    }
    await expect(submit(0, 1, 'enqueue', 'work-0')).rejects.toThrow('already_archived');
    await expect(submit(0, 1, 'enqueue', 'work-63')).rejects.toThrow('already_archived');
    expect((await submit(0, 1, 'enqueue', 'work-64')).item.status).toBe('cancelled');
    await expect(submit(0, 1, 'claim', 'work-0')).rejects.toThrow('work_rejected');
  }, 30000);

  it('retains recent results within the byte budget while preserving incomplete work', async () => {
    const { call, activate, submit } = await group();
    await activate();
    const ids = [];
    for (let i = 0; i < 26; i++) {
      const id = 'large-' + i;
      await submit(0, 1, 'enqueue', id, { payload: 'a'.repeat(62000) });
      await submit(0, 1, 'cancel', id);
      ids.push(digest(id));
    }
    const remaining = (await call(0, 'ack', { epoch: 1, ids })).items;
    expect(remaining.length).toBeLessThan(26);
    expect(Buffer.byteLength(JSON.stringify(remaining))).toBeLessThanOrEqual(1536 * 1024);
  }, 30000);

  it.skipIf(process.platform === 'win32')('replaces exactly one vacant or revoked slot and quarantines restored state before explicit review', async () => {
    const home = await temporary();
    const databaseUrl = join(home, 'authority.db');
    const init = join(home, 'initial');
    await main(['init', '--account', 'demo', '--url', 'http://localhost:8491', '--output', init,
      '--name', 'Laptop', '--name', 'Workspace'], databaseUrl);
    const c = await coordinator({ databaseUrl });
    const controller = join(init, 'controller.json');
    const read = async (p: string) => JSON.parse(await readFile(p, 'utf8'));
    const primary = await read(controller);
    const old = await read(join(init, 'standby-1.json'));
    expect(primary.url).toBe('http://127.0.0.1:8491/v1/continuity');
    const sessionId = randomUUID();
    const send = (d: any, op: string, args = {}) =>
      c.request(d.token, { op, assistantId: d.assistantId, deviceId: d.deviceId, sessionId, ...args });
    const add = (from: string, name: string, output: string) =>
      main(['add', '--controller', from, '--output', output, '--name', name], databaseUrl);
    const quarantine = (from: string, output: string) =>
      main(['quarantine', '--controller', from, '--output', output], databaseUrl);
    const recovery = join(home, 'quarantine');
    await expect(quarantine(controller, recovery)).rejects.toThrow('not_activated');
    await expect(send(primary, 'quarantine')).rejects.toThrow('invalid_request');
    await expect(send(primary, 'add')).rejects.toThrow('invalid_request');
    await expect(add(join(init, 'standby-1.json'), 'Backup', join(home, 'unexpected'))).rejects.toThrow('invalid_controller');
    await symlink(controller, join(home, 'linked'));
    await expect(add(join(home, 'linked'), 'Backup', join(home, 'unexpected'))).rejects.toThrow('invalid_controller');
    await chmod(controller, 0o644);
    await expect(add(controller, 'Backup', join(home, 'unexpected'))).rejects.toThrow('invalid_controller');
    await chmod(controller, 0o600);
    await expect(add(controller, 'Workspace', join(home, 'duplicate'))).rejects.toThrow('duplicate_name');
    await add(controller, 'Linux', join(home, 'second'));
    const second = await read(join(home, 'second/standby-2.json'));
    expect(second).toMatchObject({ key: primary.key, assistantId: primary.assistantId, role: 'standby' });
    await expect(add(controller, 'More', join(home, 'over'))).rejects.toThrow('membership_full');
    await send(primary, 'activate', { snapshot: 'plaintext-not-a-production-secret' });
    await send(primary, 'revoke', { epoch: 1, targetId: old.deviceId });
    await add(controller, 'New', join(home, 'replacement'));
    const replacement = await read(join(home, 'replacement/standby-1.json'));
    expect(replacement.deviceId).not.toBe(old.deviceId);
    expect((await send(replacement, 'status')).devices[1]).toMatchObject({ name: 'New', priority: 1 });
    await expect(send(old, 'status')).rejects.toThrow('forbidden');
    for (const op of ['enqueue', 'claim', 'dispatch']) await send(primary, 'work', { epoch: 1, ...work(op) });
    await send(primary, 'work', { epoch: 1, ...work('enqueue', 'uncertain') });
    await expect(quarantine(controller, recovery)).resolves.toMatchObject({ status: 'quarantined', paused: true });
    for (const d of [primary, second, replacement]) await expect(send(d, 'status')).rejects.toThrow('forbidden');
    const next = join(recovery, 'controller.json');
    const rotated = await read(next);
    expect(rotated).toMatchObject({ assistantId: primary.assistantId, deviceId: primary.deviceId, key: primary.key });
    expect(rotated.token).not.toBe(primary.token);
    const view = await send(rotated, 'status');
    const epoch = view.epoch;
    expect(view).toMatchObject({ paused: true, ownerId: null });
    expect(epoch).toBeGreaterThan(1);
    expect(view.items.map((x: any) => x.status).sort()).toEqual(['queued', 'review']);
    await expect(send(rotated, 'resume', { epoch })).rejects.toThrow('reconciliation_required');
    await expect(send(rotated, 'retire', { epoch, revision: 1 })).rejects.toThrow('reconciliation_required');
    await expect(add(next, 'New standby', join(home, 'new'))).rejects.toThrow('reconciliation_required');
    const reconcile = ['reconcile', '--controller', next];
    await expect(main(reconcile, databaseUrl)).rejects.toThrow('invalid_operation');
    reconcile.push('--confirm-reconciled');
    await expect(main(reconcile, databaseUrl)).rejects.toThrow('pending_work');
    await send(rotated, 'work', { epoch, ...work('resolve', 'daily', result) });
    await send(rotated, 'work', { epoch, ...work('cancel', 'uncertain') });
    await expect(main(reconcile, databaseUrl)).resolves.toMatchObject({ status: 'reconciled', paused: true });
    await expect(main(reconcile, databaseUrl)).rejects.toThrow('not_quarantined');
    const resumed = await send(rotated, 'resume', { epoch: epoch + 1 });
    expect(resumed).toMatchObject({ paused: false, ownerId: null, epoch: epoch + 2 });
    const active = await send(rotated, 'beat', { ready: true, revision: 1 });
    expect(active).toMatchObject({ active: true, ownerId: primary.deviceId });
    expect(active.items.find((i: any) => i.id === digest('daily')).status).toBe('completed');
  });

  it('keeps errors free of account data and closes the private listener on a stop signal', async () => {
    const host = Object.assign(new EventEmitter(), { env: { CONTINUITY_DATABASE_URL: join(await temporary(), 'cli.db') }, exitCode: 0 });
    const lines: string[] = [];
    const output = { log: (line: string) => lines.push(line), error: (line: string) => lines.push(line) };
    await runCli(['serve', '--port', '0'], host, output);
    expect(JSON.parse(lines[0]!)).toMatchObject({ status: 'ready' });
    await host.listeners('SIGTERM')[0]!();
    expect(host.listenerCount('SIGINT')).toBe(0);
    expect(host.listenerCount('SIGTERM')).toBe(0);
    await runCli(['serve', '--invalid', 'sensitive-input'], host, output);
    expect(host.exitCode).toBe(1);
    expect(lines.at(-1)).toContain('startup_failed');
    expect(lines.at(-1)).not.toContain('sensitive-input');
    await runCli(['serve', '--port', '65536'], host, output);
    expect(lines.at(-1)).toContain('invalid_port');
  });
});
