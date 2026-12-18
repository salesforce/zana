import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { MachineTransport } from '../../packages/plugin-sdk/src/remote-compute.js';
import { modalBackend } from './adapters/modal.js';
import type { bootstrapMachine } from './adapters/bootstrap.js';
import { type Binding, digest, EnrollmentCleanupRequired, PreparationFailed, ProviderRegistry, Targets } from './contracts.js';
import { operate } from './device.js';
import { providers } from './providers.js';
import { RemoteWorker } from './worker.js';

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });
const target: Binding = { id: 'check', project: randomUUID(), provider: 'modal', account: 'cloud', settings: {
  agent: 'codex', image: 'im-base', port: '17880', repository: 'demo/project', ref: 'a'.repeat(40), fork: 'patch',
  reuse: 'checkout', minutes: '30', appName: 'cloud', relayHost: 'connect.example.org', modelSecret: 'model-key'
} };

function setup(settings: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'managed-controller-'));
  const project = { host: randomUUID(), project: randomUUID(), cwd: '/home/user/zana-projects/demo/project' };
  const state = { status: 'active', pending: false, terminals: 0, truncated: false, connected: true, path: project.cwd };
  const requests: Record<string, unknown>[] = [];
  const product: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname.slice('/api/v1/'.length);
    if (path === 'system/instance') return Response.json({ connectMachines: state.connected });
    if (path === 'projects') return Response.json({ projects: [{ id: project.project, hostId: project.host, path: state.path }] });
    if (path === 'hosts') return Response.json([{ id: project.host, isPrimary: false, status: 'connected' }]);
    if (path === `hosts/${project.host}/performance`) return Response.json({ hostId: project.host, connected: state.connected,
      workload: { activeThreads: 0, terminals: state.terminals, truncated: state.truncated } });
    if (path.endsWith('/conversation-outline')) return Response.json({ items: [{ role: 'assistant', preview: 'Report' }] });
    if (path.endsWith('/stop')) { state.status = 'idle'; return Response.json({}); }
    if (!path.startsWith('threads')) throw new Error('Unexpected API');
    if (init?.body) requests.push(JSON.parse(String(init.body)));
    return Response.json({ thread: { id: init?.body ? requests.at(-1)!.id : path.split('/')[1], projectId: project.project,
      hostId: project.host, providerId: 'codex', cwd: project.cwd, originPluginId: 'sdk', status: state.status, hasPendingInteraction: state.pending } });
  };
  let sequence = 0;
  const transport = {
    preflight: vi.fn<MachineTransport['preflight']>().mockResolvedValue(undefined),
    create: vi.fn<MachineTransport['create']>(async () => `sb-${++sequence}`),
    find: vi.fn<MachineTransport['find']>(), inspect: vi.fn<MachineTransport['inspect']>().mockResolvedValue('running'),
    exec: vi.fn<MachineTransport['exec']>().mockResolvedValue('3:YWJj'), write: vi.fn<MachineTransport['write']>(),
    snapshot: vi.fn<MachineTransport['snapshot']>(async () => `im-checkpoint-${sequence}`),
    deleteSnapshot: vi.fn<MachineTransport['deleteSnapshot']>().mockResolvedValue(undefined),
    terminate: vi.fn<MachineTransport['terminate']>().mockResolvedValue(undefined)
  } satisfies MachineTransport;
  const config = { ...target, provider: 'test-compute', settings: { ...target.settings, sourceAccount: 'source', ...settings } };
  const targets = new Targets();
  let worker: RemoteWorker;
  const services = { product, bootstrap: vi.fn<typeof bootstrapMachine>(async () => project), shutdown: vi.fn(async () => {}), retire: vi.fn(async () => {}) };
  const connect = (accountIdentity = 'fixture', backendTransport: MachineTransport = transport) => providers(account => {
    expect(account).toBe('source');
    return 'private-source';
  }, () => worker.machineStore(), { sandboxes: [{
    id: config.provider, version: 1,
    configure: () => ({ transport: backendTransport, accountIdentity, capacity: { cpu: 2, memoryMiB: 4096 },
      accepts: (kind, reference) => kind === 'machine' ? /^(sb-|projects\/)/.test(reference) : /^(im-|sha256:)/.test(reference) })
  }] }, services).create(config);
  const provider = connect();
  const revision = targets.add(config, provider);
  const create = () => new RemoteWorker(join(dir, 'worker.db'), targets);
  worker = create();
  cleanups.push(() => { worker.close(); rmSync(dir, { recursive: true, force: true }); });
  const pair = { target: target.id, revision, label: 'test', hours: 1, access: 'compute' as const };
  const { secret } = worker.pair(pair);
  const grant = worker.device(secret);
  const spec = () => ({ target: target.id, revision, requestId: randomUUID(), prompt: 'Inspect checkout' });
  const id = randomUUID();
  const op = { requestId: id, resourceId: id, signal: AbortSignal.timeout(10_000) };
  return { worker, state, requests, connect, project, transport, services, provider, machine: provider.machine!, grant, pair, secret, spec, op, id,
    restart() { worker.close(); worker = create(); return worker; } };
}

it('runs a native thread, persists exports and continues the same checkout across a controller restart', async () => {
  const { worker, project, grant, spec, state, transport, requests, services, restart } = setup({ setupSha256: 'b'.repeat(64), teardownSha256: 'c'.repeat(64) });
  const first = spec();
  worker.accept(first, Date.now(), grant.id);
  await worker.tick();
  expect(requests).toEqual([expect.objectContaining({ id: first.requestId, projectId: project.project, hostId: project.host,
    providerId: 'codex', environment: { kind: 'unmanaged' }, permissionMode: 'accept-edits' })]);
  expect(worker.deviceStatus(grant).runs[0]).toMatchObject({ nativeThread: first.requestId, phase: 'running',
    binding: { hostId: project.host, projectId: project.project, leaseExpires: expect.any(Number) } });
  expect(await worker.targets.resolve(first.target, first.revision).previews!({ requestId: first.requestId,
    taskId: first.requestId, resourceId: first.requestId, signal: AbortSignal.timeout(1000) })).toEqual(['Report']);
  state.pending = true;
  await worker.tick();
  expect(worker.deviceStatus(grant).runs[0].phase).toBe('waiting');
  await expect(worker.act(first.requestId, 'suspend')).rejects.toThrow('Stop the native thread');
  state.pending = false;
  state.status = 'idle';
  await worker.tick();
  expect(worker.deviceStatus(grant).runs[0]).toMatchObject({ phase: 'succeeded', machine: 'paused', artifacts: ['patch', 'log'],
    binding: { snapshotExpires: expect.any(Number) } });
  expect(worker.agentArtifact(grant, first.requestId, 'patch', 0).base64).toBe('YWJj');
  expect(worker.agentResult(grant, first.requestId).result?.summary).toBe('Report');
  expect(services.shutdown).toHaveBeenCalledBefore(transport.snapshot);
  expect(transport.snapshot).toHaveBeenCalledBefore(transport.terminate);
  const next = restart();
  const second = spec();
  next.continueMachine(grant, first.requestId, second);
  await next.tick();
  expect(transport.create.mock.calls[1][0]).toMatchObject({ image: 'im-checkpoint-1', minutes: 30 });
  expect(transport.create.mock.calls[1][0].key).not.toBe(transport.create.mock.calls[0][0].key);
  expect(services.bootstrap).toHaveBeenLastCalledWith(expect.objectContaining({ previous: project }));
  expect(services.bootstrap.mock.calls[1][0]).not.toHaveProperty('sourceToken');
  await next.tick();
  await next.act(second.requestId, 'release');
  expect(transport.deleteSnapshot.mock.calls.map(([image]) => image)).toEqual(['im-checkpoint-1', 'im-checkpoint-2']);
  expect(services.retire.mock.invocationCallOrder[0]).toBeLessThan(transport.deleteSnapshot.mock.invocationCallOrder[1]);
  expect(transport.deleteSnapshot).toHaveBeenCalledWith('im-checkpoint-2', expect.any(AbortSignal));
  expect(JSON.stringify(next.status())).not.toMatch(/sb-1|im-checkpoint|private-source/);
});

it('renews only an idle owned reservation, charges a fresh lease and transfers it exactly once', async () => {
  const { worker, spec, secret, grant, pair, id, transport } = setup();
  worker.reserveMachine(grant, id);
  await worker.tick();
  const monitor = worker.device(worker.pair({ ...pair, access: 'monitor' }).secret);
  expect(worker.deviceStatus(monitor).runs[0].binding).toBeUndefined();
  await worker.act(id, 'suspend');
  await operate(worker, secret, { action: 'machine', id, phase: 'cancelled', machine: 'paused', operation: 'resume' });
  expect(worker.status().usage.attempts).toBe(2);
  const task = spec();
  worker.attachMachine(grant, id, task);
  expect(() => worker.attachMachine(grant, id, spec())).toThrow('Reservation unavailable');
  await worker.tick();
  await worker.act(task.requestId, 'stop');
  await worker.tick();
  expect(worker.deviceStatus(grant).runs[0]).toMatchObject({ machine: 'paused', phase: 'cancelled' });
  expect(transport.create).toHaveBeenCalledTimes(2);
});

it('does not renew a revoked reservation or allocate a machine on a failed Connect probe', async () => {
  const { worker, state, grant, id, transport } = setup();
  worker.reserveMachine(grant, id);
  await worker.tick();
  await worker.act(id, 'suspend');
  worker.revoke(grant.id);
  await expect(worker.act(id, 'resume')).rejects.toThrow('Reservation unavailable');
  state.connected = false;
  worker.reserveMachine(grant, randomUUID());
  await worker.tick();
  expect(transport.create).toHaveBeenCalledTimes(1);
});

it('recovers a lost allocation acknowledgement without submitting a second create', async () => {
  const { worker, grant, id, restart, transport } = setup();
  transport.create.mockRejectedValueOnce(new Error('lost'));
  worker.reserveMachine(grant, id);
  await worker.tick();
  const next = restart();
  await expect(next.act(id, 'reconcile')).rejects.toThrow('Unknown allocation');
  transport.find.mockResolvedValueOnce('sb-lost');
  await next.act(id, 'reconcile');
  expect(transport.find.mock.calls[0][0]).toBe(transport.create.mock.calls[0][0].key);
  expect(transport.terminate).toHaveBeenCalledWith('sb-lost', expect.any(AbortSignal));
  expect(transport.create).toHaveBeenCalledTimes(1);
  expect(next.deviceStatus(grant).runs[0]).toMatchObject({ machine: 'released', phase: 'cancelled' });
});

it('warns the operator about an unrevoked host without leaking bootstrap errors or host IDs to devices', async () => {
  const { worker, grant, services, transport, project, id } = setup();
  services.bootstrap.mockRejectedValueOnce(new EnrollmentCleanupRequired(project.host, 'sensitive stage'));
  worker.reserveMachine(grant, id);
  await worker.tick();
  expect(transport.terminate).toHaveBeenCalledOnce();
  expect(worker.status().runs[0]).toMatchObject({ phase: 'failed', note: expect.stringContaining(project.host) });
  expect(JSON.stringify(worker.status())).not.toContain('sensitive stage');
  expect(worker.deviceStatus(grant).runs[0].note).toContain('verify Connect revocation');
  expect(JSON.stringify(worker.deviceStatus(grant))).not.toContain(project.host);
});

it('preserves a best-effort patch near expiry without misreporting success or automatically resubmitting', async () => {
  const { worker, grant, spec, transport, restart } = setup();
  const task = spec();
  worker.accept(task, Date.now(), grant.id);
  await worker.tick();
  const expires = worker.deviceStatus(grant).runs[0].binding!.leaseExpires!;
  transport.exec.mockRejectedValueOnce(new Error('temporary'));
  await worker.tick(expires - 110_000);
  expect(worker.deviceStatus(grant).runs[0].note).toContain('unavailable');
  await worker.tick(expires - 90_000);
  expect(worker.deviceStatus(grant).runs[0]).toMatchObject({ phase: 'running', recoveryPatchAt: expires - 90_000 });
  const next = restart();
  await next.tick(expires - 30_000);
  transport.inspect.mockResolvedValueOnce('missing');
  await next.tick(expires);
  expect(next.deviceStatus(grant).runs[0]).toMatchObject({ phase: 'unknown', machine: 'released' });
  expect(next.agentArtifact(grant, task.requestId, 'patch', 0).base64).toBe('YWJj');
  expect(() => next.forkMachine(grant, task.requestId, spec())).toThrow('Checkpoint unavailable');
  expect(transport.exec).toHaveBeenCalledTimes(2);
  expect(transport.create).toHaveBeenCalledOnce();
});

it.each([true, false])('replaces the emergency patch only after verified final export: %s', async complete => {
  const { worker, grant, spec, transport, state } = setup();
  const task = spec();
  worker.accept(task, Date.now(), grant.id);
  await worker.tick();
  const expires = worker.deviceStatus(grant).runs[0].binding!.leaseExpires!;
  await worker.tick(expires - 90_000);
  if (complete) transport.exec.mockResolvedValueOnce('3:ZGVm');
  else transport.exec.mockRejectedValueOnce(new Error('failed export'));
  state.status = 'idle';
  await worker.tick(expires - 60_000);
  expect(worker.agentArtifact(grant, task.requestId, 'patch', 0).base64).toBe(complete ? 'ZGVm' : 'YWJj');
  expect(worker.deviceStatus(grant).runs[0].recoveryPatchAt).toBe(complete ? undefined : expires - 90_000);
  if (!complete) expect(() => worker.forkMachine(grant, task.requestId, spec())).toThrow('Checkpoint unavailable');
});

it('blocks shutdown on incomplete workload data and resumes cleanup after snapshot and termination errors', async () => {
  const { machine, op, state, services, transport, restart } = setup();
  await machine.create(op);
  state.terminals = 1;
  await expect(machine.suspend(op)).rejects.toThrow('in use');
  state.terminals = 0;
  state.truncated = true;
  await expect(machine.suspend(op)).rejects.toThrow('in use');
  expect(services.shutdown).not.toHaveBeenCalled();
  state.truncated = false;
  transport.snapshot.mockRejectedValueOnce(new Error('timeout'));
  await expect(machine.suspend(op)).rejects.toThrow('timeout');
  expect(transport.terminate).not.toHaveBeenCalled();
  transport.terminate.mockRejectedValueOnce(new Error('ack'));
  await expect(machine.suspend(op)).rejects.toThrow('ack');
  restart();
  await expect(machine.inspect(op)).resolves.toBe('paused');
  expect(transport.snapshot).toHaveBeenCalledTimes(2);
  services.retire.mockRejectedValueOnce(new Error('busy'));
  await expect(machine.release(op)).rejects.toThrow('busy');
  expect(transport.deleteSnapshot).not.toHaveBeenCalled();
  await expect(machine.inspect(op)).resolves.toBe('released');
});

it('retries snapshot pruning and final deletion without repeating termination or host retirement', async () => {
  const { machine, transport, services, op, restart } = setup();
  await machine.create(op);
  await machine.suspend(op);
  await machine.resume(op);
  transport.deleteSnapshot.mockRejectedValueOnce(new Error('transient'));
  await expect(machine.suspend(op)).rejects.toThrow('transient');
  restart();
  expect(await machine.inspect(op)).toBe('paused');
  expect(transport.terminate).toHaveBeenCalledTimes(2);
  transport.deleteSnapshot.mockRejectedValueOnce(new Error('offline'));
  await expect(machine.release(op)).rejects.toThrow('offline');
  restart();
  expect(await machine.inspect(op)).toBe('released');
  expect(services.retire).toHaveBeenCalledOnce();
  expect(transport.deleteSnapshot.mock.calls.map(([image]) => image)).toEqual(['im-checkpoint-1', 'im-checkpoint-1', 'im-checkpoint-2', 'im-checkpoint-2']);
});

it('does not prune the current snapshot when an unchanged filesystem reuses its identity', async () => {
  const { machine, transport, op } = setup();
  transport.snapshot.mockResolvedValue('im-same');
  await machine.create(op);
  await machine.suspend(op);
  await machine.resume(op);
  await machine.suspend(op);
  expect(transport.deleteSnapshot).not.toHaveBeenCalled();
  await machine.release(op);
  expect(transport.deleteSnapshot).toHaveBeenCalledOnce();
});

it('retains the previous snapshot on restore failure and rejects cross-account or wrong allocation access', async () => {
  const { machine, services, op, connect, project, transport } = setup();
  await machine.create(op);
  await expect(machine.create(op)).rejects.toThrow('Reconcile');
  const other = connect('different');
  await expect(other.machine!.inspect(op)).rejects.toThrow('ownership');
  await expect(machine.inspect({ ...op, resourceId: randomUUID() })).rejects.toThrow('Wrong machine');
  await expect(machine.release(op)).rejects.toThrow('No private snapshot');
  await machine.suspend(op);
  services.bootstrap.mockResolvedValueOnce({ ...project, cwd: '/unexpected' });
  await expect(machine.resume(op)).rejects.toThrow(PreparationFailed);
  expect(await machine.inspect(op)).toBe('paused');
  await machine.resume(op);
  expect(transport.create.mock.calls[2][0].image).toBe('im-checkpoint-1');
  transport.inspect.mockResolvedValueOnce('stopped');
  expect(await machine.inspect(op)).toBe('released');
  expect(services.retire).toHaveBeenCalledOnce();
});

it('applies checkpoints only to verified checkouts and reports teardown failures', async () => {
  const { op, provider, state, project, requests, transport } = setup({ teardownSha256: 'd'.repeat(64) });
  await provider.machine!.create(op);
  const task = { ...op, prompt: 'Hello', checkpoint: Buffer.from('patch') };
  state.path = '/wrong';
  await expect(provider.submit(task)).rejects.toThrow(PreparationFailed);
  expect(requests).toHaveLength(0);
  state.path = project.cwd;
  await provider.submit(task);
  expect(transport.exec).toHaveBeenCalledWith('sb-1', expect.arrayContaining(['apply', '--index']), task.checkpoint, op.signal);
  expect(await provider.recover!(op)).toBe(op.requestId);
  state.status = 'idle';
  transport.exec.mockRejectedValueOnce(new Error('hook error'));
  expect(await provider.observe({ ...op, taskId: op.requestId })).toMatchObject({ state: 'failed' });
});

it('validates provider registrations, credentials, pinned revisions and capacity without cloud calls', () => {
  const credential = (name: string) => name === 'cloud' ? JSON.stringify({ tokenId: 'id-example', tokenSecret: 'secret-example' }) : 'source';
  const registry = providers(credential, () => { throw new Error('Unexpected database access'); });
  const { accepts } = modalBackend.configure({ agent: 'codex', image: 'im-base', relayHost: 'connect.example.org',
    settings: { appName: 'cloud', modelSecret: 'model-key' }, credential: () => credential('cloud') });
  expect(accepts('machine', 'sb-id')).toBe(true);
  expect(accepts('machine', 'im-id')).toBe(false);
  expect(accepts('snapshot', 'im-id')).toBe(true);
  expect(accepts('snapshot', 'sb-id')).toBe(false);
  const create = (overrides: Record<string, string>) => registry.create({ ...target, settings: { ...target.settings, ...overrides } });
  expect(create({ size: 'large', sourceAccount: 'git' }).description).toContain('4 CPU / 8192 MiB');
  expect(create({}).identity).toBe(digest(['managed-v1', digest(['id-example', 'cloud']), { cpu: 1, memoryMiB: 2048 }]));
  expect(create({ reuse: 'schedule' }).machine?.reusePerSchedule).toBe(true);
  expect(() => create({ ref: 'main' })).toThrow('pinned');
  expect(() => create({ sourceAccount: 'cloud' })).toThrow('Separate source');
  expect(() => create({ size: 'unlimited' })).toThrow();
  expect(() => create({ image: 'registry.example.org/base:1' })).toThrow();
  expect(() => create({ unknown: 'option' })).toThrow();
  expect(() => providers(account => account === 'git' ? 'secret-example' : credential(account), () => { throw new Error(); })
    .create({ ...target, settings: { ...target.settings, sourceAccount: 'git' } })).toThrow('Separate source');
  expect(() => registry.create({ ...target, provider: 'removed' })).toThrow('retired');
  const registration = { id: 'custom', version: 1 as const, create: () => create({}) };
  expect(() => new ProviderRegistry().register(registration).register(registration)).toThrow('duplicate');
});

it('round-trips opaque compute references across restart and uses a distinct restore operation', async () => {
  const { connect, op, restart, transport, services } = setup({ image: 'registry.example.org/team/image:3.2' });
  const restore = vi.fn<NonNullable<MachineTransport['restore']>>().mockResolvedValue('projects/test/vms/2');
  const open = () => connect('tenant:region', { ...transport, restore }).machine!;
  transport.create.mockResolvedValueOnce('projects/test/vms/1');
  transport.snapshot.mockResolvedValueOnce('sha256:abcd');
  expect(await open().create(op)).toBe(op.requestId);
  expect(services.bootstrap.mock.calls[0][0].sourceToken).toBe('private-source');
  await open().suspend(op);
  restart();
  await open().resume(op);
  expect(restore).toHaveBeenCalledWith({ key: expect.stringMatching(/^zana-/), cpu: 2, memoryMiB: 4096, minutes: 30, snapshot: 'sha256:abcd' }, op.signal);
  expect(restore.mock.calls[0][0].key).not.toBe(transport.create.mock.calls[0][0].key);
  expect(transport.create).toHaveBeenCalledOnce();
  expect(await open().inspect(op)).toBe('ready');
  expect(transport.inspect).toHaveBeenCalledWith('projects/test/vms/2', op.signal);
});

it('does not retire an allocation on a malformed provider status or persist an unsafe snapshot', async () => {
  const { machine, transport, services, op } = setup();
  await machine.create(op);
  transport.inspect.mockResolvedValueOnce('unknown' as 'running');
  await expect(machine.inspect(op)).rejects.toThrow();
  expect(services.retire).not.toHaveBeenCalled();
  transport.snapshot.mockResolvedValueOnce('invalid\nreference');
  await expect(machine.suspend(op)).rejects.toThrow();
  expect(transport.terminate).not.toHaveBeenCalled();
});

it('refuses a foreign resource from allocation or reconciliation before bootstrap and cleanup', async () => {
  const { machine, op, services, transport } = setup();
  transport.create.mockResolvedValueOnce('im-not-a-machine');
  await expect(machine.create(op)).rejects.toThrow('Invalid machine');
  transport.find.mockResolvedValueOnce('other-account/123');
  await expect(machine.inspect(op)).rejects.toThrow('Invalid machine');
  expect(services.bootstrap).not.toHaveBeenCalled();
  expect(transport.terminate).not.toHaveBeenCalled();
  expect(transport.create).toHaveBeenCalledOnce();
});
