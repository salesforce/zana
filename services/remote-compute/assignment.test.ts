import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { RemoteTaskProvider } from '../../packages/plugin-sdk/src/remote-compute.js';
import { runCli } from './cli.js';
import { clients } from './client.js';
import { AdmissionRefused, AssignmentConflict, Targets } from './contracts.js';
import { operate } from './device.js';
import { consoleServer } from './http.js';
import { RemoteWorker } from './worker.js';

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

function setup(overrides: Partial<RemoteTaskProvider> = {}) {
  const targets = new Targets();
  const provider: RemoteTaskProvider = {
    identity: 'mock', description: 'Assignment fixture', parallelism: 3,
    submit: vi.fn(async () => randomUUID()), observe: async () => ({ state: 'succeeded' }),
    ...overrides
  };
  const target = (id: string, project = 'app') => ({
    target: id,
    revision: targets.add({ id, project, settings: {}, account: id, provider: 'fixture' }, provider)
  });
  const first = target('laptop');
  const second = target('linux');
  const independent = target('external', 'another');
  const root = mkdtempSync(join(tmpdir(), 'zana-claims-'));
  const create = () => new RemoteWorker(join(root, 'worker.db'), targets);
  let worker = create();
  cleanups.push(() => { worker.close(); rmSync(root, { recursive: true, force: true }); });
  const pair = (destination = first, access: 'agent' | 'compute' | 'monitor' | 'operate' = 'agent') =>
    worker.pair({ ...destination, access, hours: 1, label: 'client' });
  const owner = pair();
  const other = pair(second);
  const assignment = { id: randomUUID(), generation: 1 };
  const job = (destination = first, generation = 1) => ({
    ...destination, requestId: randomUUID(), prompt: 'Private task', assignment: { ...assignment, generation }
  });
  return { first, second, independent, worker, provider, owner, other, assignment, job, pair,
    restart() { worker.close(); worker = create(); return worker; } };
}

it('serializes two independent CLI grants through HTTP across different machines in one Project', async () => {
  const { worker, provider, first, second, owner, other, assignment, job, pair } = setup();
  const server = consoleServer(worker, randomBytes(32).toString('hex'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => { server.close(); });
  const port = (server.address() as AddressInfo).port;
  const cli = (secret: string) => async (...args: string[]) => {
    const result = await runCli([...args, '--json'], async signal => clients({ project: 'app', port, secret }, signal));
    expect(result.stdout).not.toContain(secret);
    expect(result.stdout).not.toContain('Private task');
    return JSON.parse(result.stdout);
  };
  const a = job(first);
  const b = job(second);
  const args = (spec: typeof a) => ['submit', '--revision', spec.revision, '--request-id', spec.requestId,
    '--prompt', spec.prompt, '--assignment', spec.assignment.id, '--generation', String(spec.assignment.generation)];
  const entries = [{ call: cli(owner.secret), spec: a }, { call: cli(other.secret), spec: b }];
  const responses = await Promise.all(entries.map(({ call, spec }) => call(...args(spec))));
  expect(responses.filter(row => row.ok)).toHaveLength(1);
  const win = responses.findIndex(row => row.ok);
  const winner = entries[win];
  const loser = entries[1 - win];
  expect(responses[1 - win]).toMatchObject({ ok: false, error: { code: 'ASSIGNMENT_CONFLICT' }, id: loser.spec.requestId });
  expect(JSON.stringify(responses[1 - win])).not.toContain(winner.spec.requestId);
  expect((await loser.call('runs')).runs).toEqual([]);
  expect((await winner.call('runs')).runs).toMatchObject([{ id: winner.spec.requestId, assignment }]);
  expect(await winner.call(...args(winner.spec))).toMatchObject({ ok: true, id: winner.spec.requestId, assignment });
  expect((await winner.call(...args({ ...winner.spec, prompt: 'changed' }))).error.code).toBe('ADMISSION_REFUSED');
  expect(worker.status().runs).toHaveLength(1);
  await worker.tick();
  expect(provider.submit).toHaveBeenCalledTimes(1);
  expect(worker.usage().attempts).toBe(1);
  expect((await loser.call(...args(job(loser.spec, 2)))).error.code).toBe('ASSIGNMENT_CONFLICT');
  await worker.tick();
  expect((await loser.call(...args(loser.spec))).error.code).toBe('ASSIGNMENT_CONFLICT');
  const next = job(loser.spec, 2);
  expect((await loser.call(...args(next))).ok).toBe(true);
  await worker.tick();
  expect(provider.submit).toHaveBeenCalledTimes(2);
  const monitor = cli(pair(first, 'monitor').secret);
  expect(JSON.stringify(await monitor('runs'))).not.toContain(assignment.id);
  expect((await monitor(...args(a))).error.code).toBe('READ_ONLY');
});

it('keeps an uncertain launch claimed across restart until an operator verifies termination', async () => {
  const { worker, owner, other, second, job, restart, provider } = setup({
    submit: vi.fn(async () => { throw new Error('reply lost'); })
  });
  const request = job();
  worker.accept(request, Date.now(), owner.id);
  await worker.tick();
  const restored = restart();
  expect(restored.status().runs[0].phase).toBe('unknown');
  const next = job(second, 2);
  expect(() => restored.accept(next, Date.now(), other.id)).toThrow(AssignmentConflict);
  expect(() => restored.resolveUnknown(request.requestId, 'unchecked')).toThrow();
  restored.resolveUnknown(request.requestId, 'verified stopped ' + request.requestId);
  restored.accept(next, Date.now(), other.id);
  restored.freeze(true);
  expect(restored.accept(request, Date.now(), owner.id)).toBe(request.requestId);
  expect(restored.status().runs).toHaveLength(2);
  expect(provider.submit).toHaveBeenCalledTimes(1);
});

it('isolates Projects, normalizes UUID case and leaves unrelated parallel work alone', () => {
  const { worker, independent, owner, job, pair } = setup();
  const a = job();
  worker.accept(a, Date.now(), owner.id);
  expect(() => worker.accept({ ...job(), assignment: { id: a.assignment.id.toUpperCase(), generation: 1 } },
    Date.now(), pair().id)).toThrow(AssignmentConflict);
  worker.accept(job(independent), Date.now(), pair(independent).id);
  worker.accept({ ...job(), assignment: undefined }, Date.now(), owner.id);
  worker.accept({ ...job(), assignment: { id: randomUUID(), generation: 1 } }, Date.now(), owner.id);
  expect(worker.status().runs).toHaveLength(4);
});

it('rolls back both receipt and claim on capacity refusal and cancels revoked queued work before spending', async () => {
  const { worker, owner, job, provider } = setup({ parallelism: 1 });
  const prior = worker.accept({ ...job(), assignment: undefined }, Date.now(), owner.id);
  const input = job();
  expect(() => worker.accept(input, Date.now(), owner.id)).toThrow(AdmissionRefused);
  expect(worker.status().runs).toHaveLength(1);
  await worker.act(prior, 'stop');
  worker.accept(input, Date.now(), owner.id);
  worker.revoke(owner.id);
  await worker.tick();
  expect(worker.status().runs.find(run => run.id === input.requestId)?.phase).toBe('cancelled');
  expect(provider.submit).not.toHaveBeenCalled();
  expect(worker.usage().attempts).toBe(0);
});

it('rejects implicit assignments, stale generations, schedules and malformed CLI flags', async () => {
  const { worker, job, first, pair, owner } = setup();
  const request = job();
  expect(() => worker.accept(request)).toThrow(AdmissionRefused);
  expect(() => worker.accept(job(first, 2), Date.now(), owner.id)).toThrow(AssignmentConflict);
  const timing = { at: new Date(Date.now() + 60000).toISOString() };
  await expect(operate(worker, owner.secret, { action: 'submit', input: { ...request, timing } })).rejects.toThrow(AdmissionRefused);
  await expect(operate(worker, pair(first, 'operate').secret, { action: 'submit', input: request })).rejects.toThrow();
  const open = vi.fn(async (): Promise<never> => { throw new Error(); });
  const base = ['--revision', request.revision, '--request-id', request.requestId, '--prompt', request.prompt];
  const id = ['--assignment', request.assignment.id];
  const both = [...id, '--generation', '1'];
  for (const args of [['submit', ...base, ...id], ['submit', ...base, '--generation', '2'],
    ['submit', ...base, ...id, '--generation', '0'], ['submit', ...base, ...both, '--at', timing.at],
    ['update', randomUUID(), ...base, ...both], ['submit', ...base, ...id, '--generation', '9007199254740992']]) {
    expect(JSON.parse((await runCli(args, open)).stdout).error.code).toBe('INVALID_ARGUMENT');
  }
  expect(open).not.toHaveBeenCalled();
  expect(worker.status().runs).toEqual([]);
});

it('keeps the winning generation after terminal history is pruned', async () => {
  const { worker, owner, job, restart, first } = setup();
  const original = job();
  const submit = (request: unknown) => worker.accept(request, Date.now(), owner.id);
  await worker.act(submit(original), 'stop');
  for (let i = 0; i < 501; i++) {
    const id = submit({ ...job(), assignment: undefined });
    await worker.act(id, 'stop');
  }
  const restored = restart();
  expect(() => restored.accept(job(), Date.now(), owner.id)).toThrow(AssignmentConflict);
  expect(restored.accept(original, Date.now(), owner.id)).toBe(original.requestId);
  expect(restored.status().runs.some(run => run.id === original.requestId)).toBe(false);
  const next = job(first, 2);
  expect(restored.accept(next, Date.now(), owner.id)).toBe(next.requestId);
});

it('blocks a new generation during uncertain machine cleanup and accepts it after confirmation', async () => {
  let paused = false;
  const { worker, job, owner, first } = setup({
    machine: {
      leaseMinutes: 5, create: async () => 'box', inspect: async () => paused ? 'paused' : 'ready',
      reconcile: async () => 'box', suspend: async () => {}, resume: async () => {}, release: async () => {}
    }
  });
  const start = Date.now();
  worker.accept(job(), start, owner.id);
  await worker.tick(start);
  await worker.tick(start + 1);
  expect(worker.status().runs[0]).toMatchObject({ phase: 'succeeded', machine: 'unknown' });
  const next = job(first, 2);
  expect(() => worker.accept(next, start + 2, owner.id)).toThrow(AssignmentConflict);
  paused = true;
  await worker.tick(start + 16000);
  expect(worker.status().runs[0].machine).toBe('paused');
  expect(worker.accept(next, start + 16001, owner.id)).toBe(next.requestId);
});
