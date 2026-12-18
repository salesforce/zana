import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runCli } from './cli.js';
import { clients } from './client.js';
import { AdmissionRefused, Targets } from './contracts.js';
import { operate } from './device.js';
import { consoleServer } from './http.js';
import { RemoteWorker } from './worker.js';

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });
const now = Date.parse('2026-12-12T15:00:00Z');
const timing = { cron: '* * * * *', timezone: 'UTC' };

function setup(file = ':memory:') {
  const targets = new Targets();
  const nativeThread = randomUUID();
  const submit = vi.fn(async () => nativeThread);
  const preflight = vi.fn(async () => {});
  const revision = targets.add({ id: 'build', project: 'app', provider: 'mock', settings: {}, account: 'one' }, {
    identity: 'mock', description: 'local fixture', nativeThread: true, preflight, submit, parallelism: 2,
    observe: async () => ({ state: 'succeeded', summary: 'private output' })
  });
  const create = () => new RemoteWorker(file, targets, 2, 10, undefined, [{ account: 'one', capacity: 2, dailyLimit: 1 }]);
  let worker = create();
  cleanups.push(() => worker.close());
  const pair = { revision, target: 'build', label: 'CLI', access: 'agent' as const, hours: 1 };
  const owner = worker.pair(pair);
  const id = randomUUID();
  const input = { target: pair.target, revision, requestId: id, prompt: 'private instructions', timing };
  return { worker, owner, pair, id, revision, input, submit, nativeThread, preflight,
    restart() { worker.close(); worker = create(); return worker; } };
}

it('replays exact schedule receipts after restart, later edits, deletion and freeze without replaying effects', async () => {
  const root = mkdtempSync(join(process.cwd(), '.remote-automation-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const { worker, restart, owner, pair, input, id, revision, submit } = setup(join(root, 'worker.db'));
  const grant = worker.device(owner.secret);
  worker.accept(input, now, grant.id);
  const update = { action: 'update' as const, id, requestId: randomUUID(), revision, prompt: 'changed' };
  const manual = { action: 'run-now' as const, id, requestId: randomUUID(), revision };
  const remove = { action: 'delete' as const, id, requestId: randomUUID() };
  const first = worker.mutateSchedule(update, grant, now);
  expect(() => worker.mutateSchedule({ ...manual, requestId: update.requestId }, grant, now)).toThrow(AdmissionRefused);
  expect(() => worker.accept({ ...input, requestId: update.requestId }, now, grant.id)).toThrow(AdmissionRefused);
  expect(() => worker.mutateSchedule(remove, grant, now)).toThrow('Pause first');
  const occurrence = worker.mutateSchedule(manual, grant, now);
  expect(occurrence.runId).toBe(manual.requestId);
  expect(worker.status().schedules[0].next).toBe(now + 60000);
  const restored = restart();
  const current = restored.device(owner.secret);
  restored.mutateSchedule({ ...update, requestId: randomUUID(), prompt: 'later' }, current, now);
  expect(restored.mutateSchedule(update, current, now)).toEqual(first);
  expect(restored.status().schedules[0].prompt).toBe('later');
  expect(restored.mutateSchedule(manual, current, now)).toEqual(occurrence);
  await restored.tick(now);
  expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'changed', requestId: manual.requestId }));
  restored.setSchedule(id, true, now);
  restored.freeze(true);
  const deleted = restored.mutateSchedule(remove, current, now);
  const final = restart();
  expect(final.mutateSchedule(remove, current, now)).toEqual(deleted);
  expect(final.mutateSchedule(manual, current, now)).toEqual(occurrence);
  expect(final.mutateSchedule(update, current, now)).toEqual(first);
  const other = final.device(final.pair(pair).secret);
  expect(() => final.mutateSchedule(remove, other, now)).toThrow(AdmissionRefused);
  await final.tick(now);
  expect(final.status().schedules).toHaveLength(0);
  expect(final.deviceRuns(current, id)).toMatchObject([{ id: manual.requestId, phase: 'succeeded' }]);
  expect(submit).toHaveBeenCalledTimes(1);
});

it('uses the same queue, pause, overlap, account and preflight checks for manual and timed occurrences', async () => {
  const { worker, owner, input, id, revision, submit, preflight } = setup();
  const grant = worker.device(owner.secret);
  worker.accept(input, now, grant.id);
  const manual = { action: 'run-now' as const, id, revision, requestId: randomUUID() };
  const update = { action: 'update' as const, id, revision, requestId: randomUUID(), timing: { at: new Date(now + 60000).toISOString() } };
  worker.freeze(true);
  for (const request of [manual, update]) expect(() => worker.mutateSchedule(request, grant, now)).toThrow(AdmissionRefused);
  worker.freeze(false);
  worker.setSchedule(id, true, now);
  expect(() => worker.mutateSchedule(manual, grant, now)).toThrow('paused');
  expect(() => worker.mutateSchedule(update, grant, now + 60000)).toThrow(AdmissionRefused);
  worker.mutateSchedule(update, grant, now);
  expect(worker.status().schedules[0]).toMatchObject({ paused: true, next: now + 60000 });
  worker.setSchedule(id, false, now);
  worker.mutateSchedule(manual, grant, now);
  preflight.mockRejectedValueOnce(new Error('private'));
  await worker.tick(now);
  expect(worker.deviceRuns(grant, id)[0]).toMatchObject({ phase: 'failed', note: 'Destination not ready' });
  await worker.tick(now + 60000);
  expect(worker.status().schedules[0].next).toBeNull();
  worker.mutateSchedule({ ...manual, requestId: randomUUID() }, grant, now + 60001);
  expect(worker.deviceRuns(grant, id)[0].note).toBe('target-busy');
  await worker.tick(now + 60002);
  worker.mutateSchedule({ ...manual, requestId: randomUUID() }, grant, now + 60003);
  await worker.tick(now + 60003);
  expect(worker.deviceRuns(grant, id)[0].note).toBe('account-daily-limit');
  expect(submit).toHaveBeenCalledTimes(1);
  expect(worker.status().schedules[0].next).toBeNull();
});

it('bounds edits and history, binds the grant to its own destination, and never promotes desktop permissions', async () => {
  const { worker, owner, input, pair, id, revision } = setup();
  const grant = worker.device(owner.secret);
  worker.accept(input, now, owner.id);
  const update = { action: 'update' as const, id, requestId: randomUUID(), revision };
  const run = { ...update, action: 'run-now' as const };
  for (const fields of [{}, { prompt: ' ' }, { prompt: 'x'.repeat(16001) }, { prompt: 'new', notify: true },
    { prompt: 'new', target: 'other' }, { prompt: 'new', revision: '0'.repeat(64) }, { timing: { ...timing, timezone: 'bad/zone' } },
    { timing: { ...timing, cron: 'not cron' } }, { timing: { ...timing, cron: '*'.repeat(101) } }]) {
    await expect(operate(worker, owner.secret, { ...update, ...fields })).rejects.toThrow();
  }
  for (const access of ['monitor', 'operate', 'agent', 'compute'] as const) {
    const other = worker.pair({ ...pair, access });
    for (const request of [run, { ...update, prompt: 'new' }, { action: 'delete', id, requestId: randomUUID() }]) {
      await expect(operate(worker, other.secret, request)).rejects.toThrow();
    }
  }
  expect(() => worker.mutateSchedule(run, { ...grant, target: 'other' }, now)).toThrow(AdmissionRefused);
  expect(() => worker.mutateSchedule(run, { ...grant, access: 'operate' }, now)).toThrow(AdmissionRefused);
  expect(() => worker.mutateSchedule(run, undefined, now)).toThrow(AdmissionRefused);
  expect(worker.status().schedules[0].prompt).toBe(input.prompt);
  expect(worker.status().runs).toHaveLength(0);
  const latest = randomUUID();
  for (let index = 0; index < 100; index++) worker.mutateSchedule({ ...run, requestId: randomUUID() }, grant, now);
  worker.mutateSchedule({ ...run, requestId: latest }, grant, now);
  const history = worker.deviceRuns(grant, id);
  expect(history).toHaveLength(100);
  expect(history[0].id).toBe(latest);
  expect(JSON.stringify(history)).not.toContain('private');
  worker.revoke(owner.id);
  await expect(operate(worker, owner.secret, run)).rejects.toThrow('Device unavailable');
});

it('drives the authoritative scheduler over loopback with scoped CLI JSON, receipts and native thread results', async () => {
  const { worker, id, owner, input, pair, revision, nativeThread, submit } = setup();
  const server = consoleServer(worker, randomBytes(32).toString('hex'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => { server.close(); });
  const port = (server.address() as AddressInfo).port;
  const session = (secret: string) => async (...args: string[]) => {
    const reply = await runCli([...args, '--json'], async signal => clients({ project: 'app', port, secret }, signal));
    const result = JSON.parse(reply.stdout);
    expect(result.ok).toBe(reply.exitCode === 0);
    expect(reply.stdout).not.toContain(secret);
    return result;
  };
  const cli = session(owner.secret);
  const other = session(worker.pair(pair).secret);
  const monitor = session(worker.pair({ ...pair, access: 'monitor' }).secret);
  expect((await cli('targets')).targets[0].target.id).toBe('build');
  expect((await cli('help')).commands.map((row: { name: string }) => row.name)).toEqual(expect.arrayContaining(['update', 'run-now', 'delete', 'history']));
  const base = ['--request-id', id, '--revision', revision];
  const schedule = await cli('submit', ...base, '--prompt', input.prompt, '--at', new Date(Date.now() + 3600000).toISOString());
  expect(schedule).toMatchObject({ ok: true, kind: 'schedule', id });
  const edit = ['update', id, '--request-id', randomUUID(), '--revision', revision];
  const runId = randomUUID();
  const run = ['run-now', id, '--request-id', runId, '--revision', revision];
  const remove = ['delete', id, '--request-id', randomUUID()];
  for (const invalid of [edit, [...edit, '--machine', randomUUID()], [...edit, '--cron', '* * * * *'],
    [...run, '--prompt', 'override'], [...remove, '--request-id', randomUUID()], ['run-now', id], ['history', 'bad']]) {
    expect((await cli(...invalid)).error.code).toBe('INVALID_ARGUMENT');
  }
  expect((await monitor(...run)).error.code).toBe('READ_ONLY');
  expect((await other(...run)).error.code).toBe('ADMISSION_REFUSED');
  expect((await cli(...run.slice(0, -1), '0'.repeat(64))).error.code).toBe('STALE_DESTINATION');
  expect((await cli('history', id)).runs).toEqual([]);
  const update = [...edit, '--prompt', 'revised\nprivate task', '--cron', '0 0 * * *', '--timezone', 'UTC'];
  expect(await cli(...update)).toMatchObject({ ok: true, action: 'update', requestId: edit[3], id });
  expect((await cli(...edit, '--prompt', 'conflict')).error.code).toBe('ADMISSION_REFUSED');
  const next = (await cli('show', id)).schedule.next;
  const lost = await runCli([...run, '--json'], async signal => {
    const config = clients({ project: 'app', port, secret: owner.secret }, signal);
    const api = config.routes[0].api;
    const send = api.send;
    api.send = async request => { await send(request); return { id, requestId: runId, runId: randomUUID() }; };
    return config;
  });
  expect(JSON.parse(lost.stdout)).toMatchObject({ ok: false, error: { code: 'UNCONFIRMED' }, id, requestId: runId });
  expect(await cli(...run, '--target', 'build')).toMatchObject({ ok: true, runId, id, requestId: runId });
  expect((await cli(...run)).runId).toBe(runId);
  expect((await cli('show', id)).schedule.next).toBe(next);
  await worker.tick();
  expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'revised\nprivate task' }));
  expect((await cli('runs')).runs).toMatchObject([{ id: runId, nativeThread, phase: 'running', schedule: id }]);
  await worker.tick();
  expect(await cli('result', runId)).toMatchObject({ nativeThread, untrusted: true, result: { summary: 'private output' } });
  expect((await cli(...remove)).error.code).toBe('ADMISSION_REFUSED');
  expect((await cli('pause', id)).ok).toBe(true);
  expect((await cli(...remove)).ok).toBe(true);
  expect((await cli(...remove)).ok).toBe(true);
  expect((await cli('schedules')).schedules).toEqual([]);
  const history = await cli('history', id);
  expect(history.runs).toMatchObject([{ nativeThread, id: runId, phase: 'succeeded' }]);
  expect(JSON.stringify(history)).not.toContain('private');
  expect((await other('history', id)).error.code).toBe('NOT_FOUND');
  expect((await other('runs')).runs).toHaveLength(0);
  expect(JSON.stringify(await monitor('runs'))).not.toContain(nativeThread);
});
