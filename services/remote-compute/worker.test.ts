import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSqliteDatabase } from '../../packages/db/src/sqlite.js';
import type { RemoteTaskProvider } from '../../packages/plugin-sdk/src/remote-compute.js';
import { Targets, nextTime, boundedJson, PreparationFailed } from './contracts.js';
import { RemoteWorker } from './worker.js';

const now = Date.parse('2026-12-12T15:00:00Z');
const target = { id: 'build', project: 'app', provider: 'mock', account: 'one', settings: {} };
const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });
function setup(overrides: Partial<RemoteTaskProvider> = {}, file = ':memory:') {
  const targets = new Targets();
  const provider: RemoteTaskProvider = {
    identity: 'v1', description: 'sandbox', submit: vi.fn(async () => 'task'),
    observe: vi.fn(async () => ({ state: 'succeeded' as const })), ...overrides
  };
  const revision = targets.add(target, provider);
  const input = { requestId: randomUUID(), target: 'build', prompt: 'private request', revision };
  const worker = new RemoteWorker(file, targets, 1);
  cleanups.push(() => worker.close());
  return { worker, input, targets, provider, latest: () => worker.status().runs[0] };
}

describe('remote worker', () => {
  it.each(['missing', 'failed', 'expired', 'during-create', 'budget', 'empty', 'tampered', 'retention'])('handles %s checkpoints without fallback or extra dispatch', async scenario => {
    const root = mkdtempSync(join(tmpdir(), 'remote-fork-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, 'worker.db');
    let state: 'ready' | 'paused' | 'released' = 'ready';
    const create = vi.fn(async ({ requestId }: { requestId: string }) => { state = 'ready'; return requestId; });
    const bytes = Buffer.from(scenario === 'empty' ? '' : 'saved patch');
    const { targets, input, provider } = setup({
      observe: async () => ({ state: scenario === 'failed' ? 'failed' : 'succeeded' }),
      parallelism: 2, machine: { checkpointFork: true, leaseMinutes: 5, create, inspect: async () => state,
        artifact: async () => { if (scenario === 'missing') throw new Error('Missing'); return bytes; },
        reconcile: async () => undefined, resume: async () => {}, suspend: async () => { state = 'paused'; }, release: async () => { state = 'released'; } }
    });
    let worker = new RemoteWorker(file, targets, 2, 20, undefined, [{ account: 'one', capacity: 2, dailyLimit: 20, dailyLeaseMinutes: scenario === 'budget' ? 5 : 10 }]);
    cleanups.push(() => worker.close());
    const key = { ...input, access: 'compute' as const, hours: 1, label: 'test' };
    const grant = worker.device(worker.pair(key).secret);
    const other = worker.device(worker.pair(key).secret);
    const child = { ...input, requestId: randomUUID(), assignment: { id: randomUUID(), generation: 1 } };
    worker.accept(input, Date.now(), grant.id);
    await worker.tick();
    await worker.tick();
    await worker.act(input.requestId, 'release');
    expect(() => worker.forkMachine(other, input.requestId, child)).toThrow('unavailable');
    expect(() => worker.forkMachine({ ...grant, access: 'agent' }, input.requestId, child)).toThrow('Invalid fork');
    expect(() => worker.forkMachine(grant, input.requestId, { ...child, timing: { at: '2030-01-01T00:00:00Z' } })).toThrow('Invalid fork');
    if (scenario === 'missing' || scenario === 'failed') {
      expect(() => worker.forkMachine(grant, input.requestId, child)).toThrow('unavailable');
      expect(worker.usage().attempts).toBe(1);
      return;
    }
    worker.forkMachine(grant, input.requestId, child);
    expect(() => worker.forkMachine(grant, randomUUID(), child)).toThrow('Admission refused');
    if (scenario === 'expired') worker.revoke(grant.id);
    if (scenario === 'during-create') create.mockImplementationOnce(async ({ requestId }) => {
      state = 'ready'; worker.revoke(grant.id); return requestId;
    });
    if (scenario === 'tampered') {
      worker.close();
      const database = createSqliteDatabase(file);
      database.prepare("UPDATE artifacts SET bytes=? WHERE kind='patch'").run(Buffer.from('changed'));
      database.close();
      worker = new RemoteWorker(file, targets, 2);
    }
    if (scenario === 'retention') {
      for (let index = 0; index < 501; index++) {
        const id = worker.accept({ ...input, requestId: randomUUID() });
        await worker.act(id, 'stop');
      }
    }
    await worker.tick();
    const run = worker.status().runs.find(row => row.id === child.requestId)!;
    if (scenario === 'empty' || scenario === 'retention') {
      expect(provider.submit).toHaveBeenLastCalledWith(expect.objectContaining({ checkpoint: bytes, resourceId: child.requestId }));
      expect(run.phase).toBe('running');
      expect(worker.usage().accounts[0].minutes).toBe(10);
      return;
    }
    expect(run.phase).toBe(scenario === 'budget' ? 'skipped' : scenario === 'tampered' ? 'failed' : 'cancelled');
    if (scenario === 'during-create') expect(run.machine).toBe('paused');
    expect(provider.submit).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(scenario === 'during-create' ? 2 : 1);
  });

  it('does not overlap occurrences of one schedule or exceed account capacity on a parallel destination', async () => {
    const { input, targets, provider } = setup({ parallelism: 3, observe: async () => ({ state: 'running' }), machine: {
      leaseMinutes: 5, create: async ({ requestId }) => requestId, inspect: async () => 'ready',
      reconcile: async () => undefined, resume: async () => {}, suspend: async () => {}, release: async () => {}
    } });
    const worker = new RemoteWorker(':memory:', targets, 3, 5, undefined, [{ account: 'one', capacity: 2, dailyLimit: 5 }]);
    cleanups.push(() => worker.close());
    worker.accept({ ...input, timing: { cron: '* * * * *', timezone: 'UTC' } }, now);
    await worker.tick(now + 60000);
    await worker.tick(now + 120000);
    expect(worker.status().runs[0]).toMatchObject({ note: 'target-busy', schedule: input.requestId });
    worker.accept({ ...input, requestId: randomUUID() }, now + 121000);
    worker.accept({ ...input, requestId: randomUUID() }, now + 121000);
    await worker.tick(now + 121000);
    expect(worker.status().runs.some(row => row.note === 'account-busy')).toBe(true);
    expect(worker.usage(now).accounts[0]).toMatchObject({ occupied: 2, minutes: 10, attempts: 2 });
    expect(provider.submit).toHaveBeenCalledTimes(2);
  });

  it.each(['pause', 'lost-pause', 'release', 'lost-release', 'running-again'])('recovers %s after restart without repeating a confirmed effect', async scenario => {
    const root = mkdtempSync(join(tmpdir(), 'remote-cleanup-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, 'worker.db');
    let state: 'ready' | 'paused' | 'released' = 'ready';
    const suspend = vi.fn(async () => { state = 'paused'; });
    const release = vi.fn(async () => { state = 'released'; });
    const deleting = !scenario.includes('pause');
    const machine: RemoteTaskProvider['machine'] = { leaseMinutes: 5, inspect: async () => state, create: async () => 'box',
      reconcile: async () => 'box', resume: async () => {}, suspend, release };
    if (deleting) release.mockImplementationOnce(async () => {
      if (scenario === 'lost-release') state = 'released';
      if (scenario === 'running-again') state = 'ready';
      throw new Error('no response');
    });
    else suspend.mockImplementationOnce(async () => {
      if (scenario === 'lost-pause') state = 'paused';
      throw new Error('no response');
    });
    const { worker, input, latest } = setup({ machine }, file);
    worker.accept(input);
    await worker.tick();
    await worker.tick();
    if (deleting) await expect(worker.act(input.requestId, 'release')).rejects.toThrow('Cleanup pending');
    const due = latest().cleanup!.next!;
    expect(latest()).toMatchObject({ phase: 'succeeded', machine: 'unknown', cleanup: { attempts: 1, action: deleting ? 'release' : 'suspend' } });
    worker.freeze(true);
    cleanups.pop()!();
    const restored = setup({ machine }, file);
    await restored.worker.tick(due - 1);
    expect(restored.latest().cleanup?.attempts).toBe(1);
    await expect(restored.worker.act(input.requestId, 'reconcile')).rejects.toThrow('pending');
    await restored.worker.tick(due);
    expect(restored.provider.submit).not.toHaveBeenCalled();
    expect(restored.worker.usage().attempts).toBe(1);
    expect(suspend).toHaveBeenCalledTimes(scenario === 'pause' ? 2 : 1);
    expect(release).toHaveBeenCalledTimes(scenario === 'release' ? 2 : deleting ? 1 : 0);
    if (scenario === 'running-again') {
      await restored.worker.tick(due + 60000);
      await restored.worker.tick(due + 360000);
      await restored.worker.tick(due + 900000);
      expect(restored.latest().cleanup).toEqual({ action: 'release', attempts: 4, next: null });
      expect(release).toHaveBeenCalledTimes(1);
      await restored.worker.act(input.requestId, 'reconcile');
    }
    expect(restored.latest().cleanup).toBeUndefined();
    expect(restored.latest().machine).toBe(state);
  });

  it.each(['revoked', 'during-resume', 'limit', 'deleted', 'preparation', 'ambiguous', 'missing'])('never creates a replacement when continuation is %s', async scenario => {
    let state: 'ready' | 'paused' | 'released' = 'ready';
    const create = vi.fn(async () => 'box');
    const resume = vi.fn(async () => {
      state = 'ready';
      if (scenario === 'during-resume') worker.freeze(true);
      if (scenario === 'ambiguous') throw new Error('timeout');
    });
    const { targets, input, provider } = setup({ machine: { persistentCheckout: true, leaseMinutes: 5, create, resume,
      inspect: async () => state, reconcile: async () => 'box', suspend: async () => { state = 'paused'; }, release: async () => { state = 'released'; } } });
    const worker = new RemoteWorker(':memory:', targets, 1, scenario === 'limit' ? 1 : 3);
    cleanups.push(() => worker.close());
    const pair = worker.pair({ ...input, access: 'compute', hours: 1, label: 'test' });
    const grant = worker.device(pair.secret);
    worker.accept(input, Date.now(), pair.id);
    await worker.tick();
    await worker.tick();
    const follow = { ...input, requestId: randomUUID(), assignment: { id: randomUUID(), generation: 1 } };
    expect(() => worker.continueMachine(grant, input.requestId, { ...follow, notify: true })).toThrow();
    if (scenario === 'missing') {
      await worker.act(input.requestId, 'release');
      expect(() => worker.continueMachine(grant, input.requestId, follow)).toThrow();
      return;
    }
    worker.continueMachine(grant, input.requestId, follow);
    if (scenario === 'deleted') await worker.act(input.requestId, 'release');
    if (scenario === 'revoked') worker.revoke(grant.id);
    if (scenario === 'preparation') vi.mocked(provider.submit).mockRejectedValueOnce(new PreparationFailed());
    await worker.tick();
    await worker.tick();
    expect(create).toHaveBeenCalledTimes(1);
    expect(provider.submit).toHaveBeenCalledTimes(scenario === 'preparation' ? 2 : 1);
    const run = worker.status().runs.find(row => row.id === follow.requestId)!;
    expect(run.phase).toBe(scenario === 'ambiguous' ? 'unknown' : scenario === 'limit' ? 'skipped'
      : ['deleted', 'preparation'].includes(scenario) ? 'failed' : 'cancelled');
    if (scenario === 'preparation' || scenario === 'during-resume') expect(run.machine).toBe('paused');
    if (scenario === 'limit' || scenario === 'revoked') expect(worker.status().runs.find(row => row.id === input.requestId)?.machine).toBe('paused');
  });

  it('reports blocked budgets and unsupported checks without spending or disclosing account data', async () => {
    const { targets, worker, input } = setup();
    const credentials = { ...input, access: 'agent' as const, hours: 1, label: 'CI' };
    const grant = worker.pair(credentials);
    expect((await worker.preflight(grant.secret)).reason).toBe('probe-unsupported');
    const monitor = worker.pair({ ...credentials, access: 'monitor' });
    await expect(worker.preflight(monitor.secret)).rejects.toThrow();
    expect(() => worker.reserveMachine(worker.device(grant.secret), randomUUID())).toThrow();
    const preflight = vi.fn(async () => {});
    const revision = targets.add({ ...target, id: 'cloud' }, { identity: 'mock', description: 'mock', preflight,
      submit: async () => 'task', observe: async () => ({ state: 'running' }), machine: {
        leaseMinutes: 10, create: async () => 'box', inspect: async () => 'ready', reconcile: async () => 'box',
        suspend: async () => {}, resume: async () => {}, release: async () => {}
      } });
    for (const reason of ['daily-limit', 'account-daily-limit', 'account-busy', 'account-lease-limit']) {
      const limited = new RemoteWorker(':memory:', targets, 4, reason === 'daily-limit' ? 1 : 10, undefined, [
        { account: 'one', dailyLimit: reason === 'account-daily-limit' ? 0 : 2, capacity: reason === 'account-busy' ? 1 : 2,
          dailyLeaseMinutes: reason === 'account-lease-limit' ? 5 : 30 }
      ]);
      cleanups.push(() => limited.close());
      const key = limited.pair({ ...credentials, target: 'cloud', revision });
      if (reason === 'account-busy' || reason === 'daily-limit') {
        limited.accept(input);
        await limited.tick();
      }
      const before = limited.usage();
      expect(await limited.preflight(key.secret)).toEqual({ ready: false, reason, checkedAt: expect.any(Number) });
      expect(limited.usage()).toEqual(before);
    }
    expect(preflight).not.toHaveBeenCalled();
  });

  it('recovers a prepared assignment across restart without allocating or spending twice', async () => {
    const root = mkdtempSync(join(tmpdir(), 'reserved-machine-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, 'worker.db');
    const create = vi.fn(async () => 'box');
    const machine: RemoteTaskProvider['machine'] = { leaseMinutes: 15, create, inspect: async () => 'ready',
      reconcile: async () => 'box', suspend: async () => {}, resume: async () => {}, release: async () => {} };
    const { worker, input, provider } = setup({ machine }, file);
    const grant = worker.pair({ ...input, access: 'compute', hours: 1, label: 'CI' });
    const device = worker.device(grant.secret);
    const assigned = { ...input, assignment: { id: randomUUID(), generation: 1 } };
    const allocation = randomUUID();
    const start = Date.now();
    worker.reserveMachine(device, allocation, start);
    await worker.tick(start);
    expect(provider.submit).not.toHaveBeenCalled();
    expect(worker.status().runs[0]).toMatchObject({ phase: 'available', reserveUntil: start + 300000 });
    expect(() => worker.attachMachine(device, allocation, assigned, start + 300000)).toThrow();
    expect(() => worker.attachMachine(device, allocation, { ...input, notify: true }, start)).toThrow();
    expect(worker.attachMachine(device, allocation, assigned, start + 1000)).toBe(input.requestId);
    cleanups.pop()!();
    const restored = setup({ machine }, file);
    await restored.worker.tick(start + 2000);
    expect(restored.provider.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ allocationId: allocation, prompt: input.prompt }));
    expect(restored.worker.attachMachine(restored.worker.device(grant.secret), allocation, assigned)).toBe(input.requestId);
    expect(restored.worker.deviceStatus(restored.worker.device(grant.secret)).runs.find(run => run.id === assigned.requestId)?.assignment)
      .toEqual(assigned.assignment);
    expect(restored.worker.usage().attempts).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each(['timeout', 'frozen', 'revoked', 'assigned', 'suspended', 'disappeared', 'before-create'])('ends unused leases safely: %s', async event => {
    let state: 'ready' | 'paused' | 'released' = 'ready';
    const suspend = vi.fn(async () => { state = 'paused'; });
    const create = vi.fn(async () => 'box');
    const { worker, input, provider } = setup({ machine: { leaseMinutes: 2, create, inspect: async () => state,
      reconcile: async () => 'box', suspend, resume: async () => {}, release: async () => {} } });
    const credentials = { ...input, access: 'compute' as const, hours: 1, label: 'CI' };
    const grant = worker.pair(credentials);
    const device = worker.device(grant.secret);
    const other = worker.device(worker.pair(credentials).secret);
    const start = Date.now();
    const allocation = worker.reserveMachine(device, randomUUID(), start);
    if (event === 'before-create') worker.revoke(grant.id);
    await worker.tick(start);
    if (event === 'before-create') {
      expect(create).not.toHaveBeenCalled();
      expect(worker.usage().attempts).toBe(0);
      return;
    }
    expect(() => worker.attachMachine(other, allocation, input)).toThrow();
    await worker.tick(start + 1000);
    expect(worker.status().runs[0]).toMatchObject({ phase: 'available', reserveUntil: start + 105000 });
    if (event === 'frozen') worker.freeze(true);
    if (event === 'revoked') worker.revoke(grant.id);
    if (event === 'assigned' || event === 'disappeared') worker.attachMachine(device, allocation, input, start + 1000);
    if (event === 'disappeared') state = 'released';
    if (event === 'suspended') await worker.act(allocation, 'suspend');
    await worker.tick(start + (event === 'disappeared' ? 2000 : 106000));
    const run = worker.status().runs.find(row => row.machine);
    expect(run).toMatchObject(event === 'disappeared' ? { machine: 'released', phase: 'failed' } : { machine: 'paused', phase: 'cancelled' });
    expect(provider.submit).not.toHaveBeenCalled();
    expect(suspend).toHaveBeenCalledTimes(event === 'disappeared' ? 0 : 1);
  });

  it('reconciles a lost creation response without treating a machine as a running agent', async () => {
    const create = vi.fn(async () => { throw new Error('lost reply'); });
    const recover = vi.fn(async () => 'not-a-task');
    const { worker, input, latest } = setup({ recover, machine: { leaseMinutes: 15, create, inspect: async () => 'ready',
      reconcile: async () => 'box', suspend: async () => {}, resume: async () => {}, release: async () => {} } });
    const grant = worker.pair({ ...input, access: 'compute', hours: 1, label: 'CI' });
    const id = worker.reserveMachine(worker.device(grant.secret), randomUUID());
    await worker.tick();
    expect(latest().phase).toBe('unknown');
    await worker.act(id, 'reconcile');
    expect(latest().phase).toBe('available');
    expect(create).toHaveBeenCalledTimes(1);
    expect(recover).not.toHaveBeenCalled();
  });

  it('coalesces concurrent read-only probes, checks for revocation and refuses when capacity is exhausted', async () => {
    let finish!: () => void;
    const preflight = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const { worker, targets, provider, input } = setup({ preflight });
    const grant = worker.pair({ ...input, access: 'agent', hours: 1, label: 'CI' });
    const other = worker.pair({ ...input, access: 'agent', hours: 1, label: 'Other' });
    const first = worker.preflight(grant.secret);
    const second = worker.preflight(other.secret);
    worker.revoke(other.id);
    finish();
    await expect(second).rejects.toThrow('Device unavailable');
    expect((await first).ready).toBe(true);
    expect(preflight).toHaveBeenCalledTimes(1);
    const revision = targets.add({ ...target, id: 'second' }, { ...provider, preflight: undefined });
    worker.accept({ ...input, target: 'second', revision });
    await worker.tick();
    expect((await worker.preflight(grant.secret)).reason).toBe('capacity');
    expect(preflight).toHaveBeenCalledTimes(1);
  });

  it('deduplicates approvals and ticks, rejects changed requests and skips busy targets', async () => {
    const { worker, input, targets, provider } = setup();
    expect(worker.accept(input, now)).toBe(input.requestId);
    expect(worker.accept(input, now)).toBe(input.requestId);
    expect(() => worker.accept({ ...input, prompt: 'changed' })).toThrow();
    expect(() => worker.accept({ ...input, cwd: '/tmp' })).toThrow();
    expect(() => targets.add(target, provider)).toThrow();
    worker.accept({ ...input, requestId: randomUUID() }, now + 1);
    await Promise.all([worker.tick(now), worker.tick(now)]);
    expect(provider.submit).toHaveBeenCalledTimes(1);
    expect(worker.status().runs.map(row => row.phase)).toEqual(['skipped', 'running']);
    expect(JSON.stringify(worker.status())).not.toContain(input.prompt);
    await worker.tick(now);
    expect(worker.status().runs.at(-1)?.phase).toBe('succeeded');
  });

  it('fails closed for changed targets, failed checks and frozen admission', async () => {
    const { worker, input, provider, latest } = setup({ preflight: async () => { throw new Error('private account'); } });
    expect(() => worker.accept({ ...input, revision: 'a'.repeat(64) })).toThrow();
    worker.freeze(true);
    expect(() => worker.accept(input)).toThrow();
    worker.freeze(false);
    worker.accept(input, now);
    await worker.tick(now);
    expect(latest()).toMatchObject({ phase: 'failed', note: 'Destination not ready' });
    expect(provider.submit).not.toHaveBeenCalled();
  });

  it('recovers an uncertain response via observation only', async () => {
    const { worker, input, provider, latest } = setup({
      submit: vi.fn(async () => { throw new Error('response lost'); }), recover: async () => 'original'
    });
    worker.accept(input, now);
    await worker.tick(now);
    await worker.tick(now);
    expect(latest().phase).toBe('unknown');
    await worker.act(input.requestId, 'reconcile');
    expect(latest()).not.toHaveProperty('taskId');
    await worker.tick(now);
    expect(provider.observe).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'original' }));
    expect(provider.submit).toHaveBeenCalledTimes(1);
    expect(latest().phase).toBe('succeeded');
  });

  it.each([false, true])('keeps creation failures uncertain unless cleanup is confirmed (%s)', async confirmed => {
    const create = vi.fn(async () => { throw confirmed ? new PreparationFailed('private') : new Error('unknown'); });
    const recover = vi.fn(async () => undefined);
    const { worker, provider, input, latest } = setup({ nativeThread: true, recover, machine: {
      create, leaseMinutes: 15, inspect: async () => 'ready', reconcile: async () => undefined,
      suspend: async () => {}, resume: async () => {}, release: async () => {}
    } });
    worker.accept(input, now);
    await worker.tick(now);
    await worker.tick(now);
    expect(create).toHaveBeenCalledTimes(1);
    expect(provider.submit).not.toHaveBeenCalled();
    if (confirmed) {
      expect(latest().phase).toBe('failed');
      expect(latest().managed).toBeUndefined();
      expect(latest().machine).toBeUndefined();
      expect(latest().note).not.toContain('private');
      await expect(worker.act(input.requestId, 'reconcile')).rejects.toThrow('Already reconciled');
      worker.accept({ ...input, requestId: randomUUID() }, now + 1);
      expect(latest().phase).toBe('queued');
    } else {
      expect(latest()).toMatchObject({ phase: 'unknown', managed: true });
      await worker.act(input.requestId, 'reconcile');
      expect(recover).toHaveBeenCalledWith(expect.objectContaining({ requestId: input.requestId, allocationId: input.requestId }));
      expect(latest().phase).toBe('unknown');
    }
  });

  it.each(['allocation', 'dispatch'])('persists a released machine and skips native recovery after uncertain %s', async stage => {
    const recover = vi.fn(async () => { throw new Error('Cannot bootstrap a released machine'); });
    const { worker, input, latest } = setup({ nativeThread: true, recover,
      submit: async () => { throw new Error('Dispatch interrupted'); }, machine: {
        create: async () => {
          if (stage === 'allocation') throw new Error('Bootstrap interrupted');
          return 'box';
        },
        reconcile: async () => 'box', inspect: async () => 'released',
        suspend: async () => {}, resume: async () => {}, release: async () => {}
      } });
    worker.accept(input, now);
    await worker.tick(now);
    expect(latest().phase).toBe('unknown');
    await worker.act(input.requestId, 'reconcile');
    expect(recover).not.toHaveBeenCalled();
    expect(latest()).toMatchObject({ phase: 'unknown', machine: 'released' });
    worker.resolveUnknown(input.requestId, `verified stopped ${input.requestId}`);
    expect(latest().phase).toBe('failed');
  });

  it.each(['before-create', 'during-create', 'frozen', 'operator-frozen', 'valid-agent'])('checks direct machine authority across bootstrap: %s', async event => {
    let state: 'ready' | 'paused' = 'ready';
    const suspend = vi.fn(async () => { state = 'paused'; });
    const create = vi.fn(async () => 'box');
    const { worker, provider, input, latest } = setup({ nativeThread: true, machine: {
      create, leaseMinutes: 15, suspend, inspect: async () => state, reconcile: async () => 'box', resume: async () => {}, release: async () => {}
    } });
    const grant = worker.pair({ ...input, access: event === 'valid-agent' ? 'agent' : 'compute', hours: 1, label: 'test' });
    worker.accept(input, Date.now(), event === 'operator-frozen' ? undefined : grant.id);
    if (event === 'before-create') worker.revoke(grant.id);
    create.mockImplementationOnce(async () => {
      if (event === 'during-create') worker.revoke(grant.id);
      if (event === 'frozen' || event === 'operator-frozen') worker.freeze(true);
      return 'box';
    });
    await worker.tick();
    expect(create).toHaveBeenCalledTimes(event === 'before-create' ? 0 : 1);
    expect(provider.submit).toHaveBeenCalledTimes(event === 'valid-agent' ? 1 : 0);
    expect(latest().phase).toBe(event === 'valid-agent' ? 'running' : 'cancelled');
    if (event === 'during-create' || event === 'frozen' || event === 'operator-frozen') {
      expect(suspend).toHaveBeenCalledTimes(1);
      expect(latest().machine).toBe('paused');
    }
  });

  it('recovers by managed resource, refuses active native suspension and checkpoints only after stop reaches idle', async () => {
    let state: 'ready' | 'paused' = 'ready';
    const nativeThread = randomUUID();
    const recover = vi.fn(async () => nativeThread);
    const suspend = vi.fn(async () => { state = 'paused'; });
    const { worker, input, latest } = setup({ nativeThread: true, recover, stop: async () => {},
      submit: async () => { throw new Error('Lost response'); }, machine: {
        create: async () => 'private-machine', leaseMinutes: 15, inspect: async () => state,
        reconcile: async () => undefined, suspend, resume: async () => {}, release: async () => {}
      } });
    const grant = worker.device(worker.pair({ ...input, access: 'compute', hours: 1, label: 'test' }).secret);
    worker.accept(input, now, grant.id);
    await worker.tick(now);
    await worker.act(input.requestId, 'reconcile');
    expect(recover).toHaveBeenCalledWith(expect.objectContaining({ requestId: input.requestId, allocationId: 'private-machine' }));
    const before = latest();
    expect(before).toMatchObject({ phase: 'running', machine: 'ready', nativeThread });
    expect(JSON.stringify(before)).not.toContain('private-machine');
    await expect(worker.act(input.requestId, 'suspend')).rejects.toThrow('Stop the native thread');
    expect(latest()).toEqual(before);
    await worker.act(input.requestId, 'stop');
    await expect(worker.act(input.requestId, 'suspend')).rejects.toThrow('Stop the native thread');
    expect(suspend).not.toHaveBeenCalled();
    await worker.tick(now);
    expect(suspend).toHaveBeenCalledTimes(1);
    expect(latest()).toMatchObject({ phase: 'cancelled', machine: 'paused', note: expect.stringContaining('idle') });
    expect(worker.agentResult(grant, input.requestId)).toEqual({ id: input.requestId, nativeThread, result: null });
    const reservation = worker.reserveMachine(grant, randomUUID());
    state = 'ready';
    await worker.tick();
    await worker.act(reservation, 'suspend');
    expect(suspend).toHaveBeenCalledTimes(2);
    expect(worker.deviceStatus(grant).runs.find(row => row.id === reservation)).toMatchObject({ phase: 'cancelled', machine: 'paused' });
  });

  it('allows three minutes for machine startup but not for inspection, task calls or suspension', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    cleanups.push(() => timeout.mockRestore());
    let state: 'ready' | 'paused' = 'ready';
    const { worker, input } = setup({ machine: {
      create: async () => 'box', inspect: async () => state, reconcile: async () => undefined,
      suspend: async () => { state = 'paused'; }, resume: async () => { state = 'ready'; }, release: async () => {}
    } });
    worker.accept(input, now);
    await worker.tick(now);
    await worker.act(input.requestId, 'suspend');
    await worker.act(input.requestId, 'resume');
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([180000, 45000, 45000, 45000, 180000, 45000]);
  });

  it.each([[true, 'opaque-task'], [false, randomUUID()]] as const)('never publishes provider handles without both native capability (%s) and a UUID', async (nativeThread, taskId) => {
    const { worker, input, latest } = setup({ nativeThread, submit: async () => taskId });
    const grant = worker.device(worker.pair({ ...input, access: 'agent', hours: 1, label: 'test' }).secret);
    worker.accept(input, now, grant.id);
    await worker.tick(now);
    await worker.tick(now);
    for (const view of [latest(), worker.deviceStatus(grant).runs[0], worker.agentResult(grant, input.requestId)]) {
      expect(view).not.toHaveProperty('nativeThread');
      expect(JSON.stringify(view)).not.toContain(taskId);
    }
  });

  it('holds an exclusive writer, persists receipts and quarantines interrupted dispatch on boot', async () => {
    const root = mkdtempSync(join(tmpdir(), 'remote-work-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, 'worker.db');
    const { targets, input, worker } = setup({}, file);
    worker.accept(input, now);
    expect(() => new RemoteWorker(file, targets)).toThrow();
    cleanups.pop()!();
    const storage = createSqliteDatabase(file);
    storage.exec(`UPDATE runs SET body=json_set(body,'$.phase','dispatching')`);
    storage.close();
    const restored = setup({}, file);
    expect(restored.worker.accept(input)).toBe(input.requestId);
    await restored.worker.tick(now + 1);
    expect(restored.latest().phase).toBe('unknown');
    expect(restored.provider.submit).not.toHaveBeenCalled();
  });

  it('schedules by timezone and records only one stale occurrence, never backfills a burst', async () => {
    const { worker, input, latest } = setup();
    const timing = { cron: '1 16 * * *', timezone: 'Europe/Zurich' };
    expect(nextTime(timing, now)).toBe(now + 60000);
    expect(nextTime({ cron: '0 9 * * *', timezone: 'America/New_York' }, Date.parse('2026-03-07T15:00:00Z'))).toBe(Date.parse('2026-03-08T13:00:00Z'));
    expect(() => nextTime({ ...timing, cron: 'bad' }, now)).toThrow();
    expect(() => nextTime({ ...timing, timezone: 'Bad/Timezone' }, now)).toThrow();
    expect(nextTime(undefined, now)).toBeNull();
    worker.accept({ ...input, timing }, now);
    expect(() => worker.removeSchedule(input.requestId)).toThrow();
    worker.setSchedule(input.requestId, true, now);
    await worker.tick(now + 60000);
    expect(worker.status().runs).toHaveLength(0);
    worker.setSchedule(input.requestId, false, now + 60000);
    await worker.tick(now + 7 * 86400000);
    expect(latest().note).toBe('missed');
    expect(worker.status().runs).toHaveLength(1);
    worker.setSchedule(input.requestId, true);
    worker.removeSchedule(input.requestId);
    expect(worker.status().schedules).toHaveLength(0);
  });

  it('does not immediately fire a one-shot and never fires it twice', async () => {
    const { worker, input, provider } = setup();
    const timing = { at: new Date(now + 1000).toISOString() };
    expect(() => worker.accept({ ...input, timing }, now + 2000)).toThrow();
    worker.accept({ ...input, timing }, now);
    await worker.tick(now);
    expect(provider.submit).not.toHaveBeenCalled();
    await worker.tick(now + 1000);
    await worker.tick(now + 2000);
    expect(provider.submit).toHaveBeenCalledTimes(1);
    expect(worker.status().schedules[0].next).toBeNull();
  });

  it('keeps cancellation pending until acknowledged and does not destroy active resources', async () => {
    let state: 'ready' | 'paused' | 'released' = 'ready';
    const { worker, input, latest } = setup({
      machine: {
        create: async () => 'box', inspect: async () => state, reconcile: async () => 'box',
        suspend: async () => { state = 'paused'; }, resume: async () => { state = 'ready'; },
        release: async () => { state = 'released'; }, artifact: async (_operation, kind) => Buffer.from(kind)
      }, stop: async () => {}, observe: async () => ({ state: 'cancelled' })
    });
    const { requestId } = input;
    worker.accept(input, now);
    await worker.tick(now);
    await expect(worker.act(requestId, 'release')).rejects.toThrow();
    await worker.act(requestId, 'suspend');
    await worker.tick(now);
    expect(latest().machine).toBe('paused');
    await expect(worker.act(requestId, 'stop')).rejects.toThrow();
    await worker.act(requestId, 'resume');
    expect(await worker.artifact(requestId, 'log')).toEqual(Buffer.from('log'));
    await worker.act(requestId, 'stop');
    expect(latest().phase).toBe('stopping');
    await worker.tick(now);
    expect(latest()).toMatchObject({ phase: 'cancelled', machine: 'paused' });
    await worker.act(requestId, 'release');
    expect(latest().machine).toBe('released');
    expect(await worker.artifact(requestId, 'patch')).toEqual(Buffer.from('patch'));
    await expect(worker.act(requestId, 'release')).rejects.toThrow();
  });

  it('expires queued work, permits cancellation before dispatch and retries only reads', async () => {
    const { worker, input, latest } = setup({ observe: async () => { throw new Error('sensitive error'); } });
    worker.accept(input, now);
    await worker.act(input.requestId, 'stop');
    expect(latest().phase).toBe('cancelled');
    worker.accept({ ...input, requestId: randomUUID() }, now + 1);
    await worker.tick(now + 400000);
    expect(latest().note).toBe('queue-expired');
    worker.accept({ ...input, requestId: randomUUID() }, now + 400001);
    await worker.tick(now + 400002);
    await worker.tick(now + 400003);
    expect(latest().phase).toBe('running');
    expect(latest().note).not.toContain('sensitive');
  });

  it('bounds streamed responses and redacts provider error bodies', async () => {
    await expect(boundedJson(new Response('123456'), 5)).rejects.toThrow('large');
    await expect(boundedJson(new Response('secret', { status: 401 }))).rejects.toThrow('HTTP 401');
    await expect(boundedJson(Response.json({ ok: true }))).resolves.toEqual({ ok: true });
  });

  it('requires explicit verification to close an uncorrelated dispatch', async () => {
    const { worker, input, latest } = setup({ submit: async () => { throw new Error('lost'); } });
    worker.accept(input, now);
    await worker.tick(now);
    expect(() => worker.resolveUnknown(input.requestId, 'ok')).toThrow();
    await worker.act(input.requestId, 'reconcile');
    expect(latest().phase).toBe('unknown');
    worker.resolveUnknown(input.requestId, `verified stopped ${input.requestId}`);
    expect(latest().phase).toBe('failed');
    expect(() => worker.resolveUnknown(input.requestId, `verified stopped ${input.requestId}`)).toThrow();
  });

  it('hands a paused machine only to the same schedule and refuses work over the UTC budget', async () => {
    let status: 'paused' | 'ready' = 'ready';
    const create = vi.fn(async () => 'sandbox');
    const resume = vi.fn(async () => { status = 'ready'; });
    const { targets, input, provider } = setup({ machine: {
      reusePerSchedule: true, create, resume, inspect: async () => status, reconcile: async () => 'sandbox',
      suspend: async () => { status = 'paused'; }, release: async () => {}
    } });
    const worker = new RemoteWorker(':memory:', targets, 1, 2);
    cleanups.push(() => worker.close());
    worker.accept({ ...input, timing: { cron: '* * * * *', timezone: 'UTC' } }, now);
    await worker.tick(now + 60000);
    const first = worker.status().runs[0].id;
    await worker.tick(now + 61000);
    await worker.tick(now + 120000);
    expect(create).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ resourceId: 'sandbox', allocationId: first }));
    expect(worker.status().runs[1].machine).toBeUndefined();
    await worker.tick(now + 121000);
    await worker.tick(now + 180000);
    expect(worker.status().runs[0].note).toBe('daily-limit');
    expect(provider.submit).toHaveBeenCalledTimes(2);
  });

  it('limits shared accounts across destinations without charging refused work or other accounts', async () => {
    const { targets, input, provider } = setup();
    const second = targets.add({ ...target, id: 'second' }, provider);
    const third = targets.add({ ...target, id: 'third', account: 'two' }, provider);
    const limits = [{ account: 'one', capacity: 1, dailyLimit: 2 }, { account: 'two', capacity: 1, dailyLimit: 1 }];
    expect(() => new RemoteWorker(':memory:', targets, 3, 3, undefined, [limits[0], limits[0]])).toThrow('duplicate');
    expect(() => new RemoteWorker(':memory:', targets, 3, 3, undefined, [{ ...limits[0], account: 'missing' }])).toThrow('Unknown');
    const worker = new RemoteWorker(':memory:', targets, 3, 3, undefined, limits);
    cleanups.push(() => worker.close());
    worker.accept(input, now);
    worker.accept({ ...input, target: 'second', revision: second, requestId: randomUUID() }, now);
    worker.accept({ ...input, target: 'third', revision: third, requestId: randomUUID() }, now);
    await worker.tick(now);
    expect(worker.status().runs.find(row => row.target === 'second')?.note).toBe('account-busy');
    expect(worker.usage(now)).toMatchObject({ attempts: 2, accounts: [{ occupied: 1, attempts: 1 }, { occupied: 1, attempts: 1 }] });
    await worker.tick(now);
    worker.accept({ ...input, target: 'second', revision: second, requestId: randomUUID() }, now + 1);
    await worker.tick(now + 1);
    await worker.tick(now + 2);
    worker.accept({ ...input, requestId: randomUUID() }, now + 3);
    await worker.tick(now + 3);
    expect(worker.status().runs[0].note).toBe('account-daily-limit');
    expect(worker.usage(now).attempts).toBe(3);
    expect(provider.submit).toHaveBeenCalledTimes(3);
    const tomorrow = now + 86400000;
    expect(worker.usage(tomorrow)).toMatchObject({ attempts: 0, accounts: [{ attempts: 0 }, { attempts: 0 }] });
    worker.accept({ ...input, requestId: randomUUID() }, tomorrow);
    await worker.tick(tomorrow);
    await worker.tick(tomorrow);
    worker.accept({ ...input, requestId: randomUUID() }, now);
    await worker.tick(now);
    expect(worker.usage(tomorrow).attempts).toBe(1);
    expect(provider.submit).toHaveBeenCalledTimes(4);
  });

  it('persists lease reservations across restart and refuses excess resumes before waking compute', async () => {
    const root = mkdtempSync(join(tmpdir(), 'account-usage-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, 'worker.db');
    let state: 'ready' | 'paused' = 'ready';
    const resume = vi.fn(async () => { state = 'ready'; });
    const { targets, input } = setup({ machine: {
      leaseMinutes: 15, create: async () => 'box', resume, inspect: async () => state, reconcile: async () => 'box',
      suspend: async () => { state = 'paused'; }, release: async () => {}
    } });
    const open = () => new RemoteWorker(file, targets, 1, 24, undefined, [{ account: 'one', capacity: 1, dailyLimit: 4, dailyLeaseMinutes: 30 }]);
    const worker = open();
    worker.accept(input);
    await worker.tick();
    await worker.act(input.requestId, 'suspend');
    worker.close();
    const restored = open();
    cleanups.push(() => restored.close());
    await restored.act(input.requestId, 'resume');
    await restored.act(input.requestId, 'suspend');
    await expect(restored.act(input.requestId, 'resume')).rejects.toThrow('account-lease-limit');
    expect(resume).toHaveBeenCalledTimes(1);
    expect(restored.usage()).toMatchObject({ attempts: 2, accounts: [{ attempts: 2, minutes: 30, occupied: 1 }] });
    expect(restored.status().runs[0].machine).toBe('paused');
  });

  it('blocks disabled accounts before preflight and unmetered machines before creation', async () => {
    const preflight = vi.fn(async () => {});
    const create = vi.fn(async () => 'box');
    const { targets, input } = setup({ preflight, machine: {
      create, inspect: async () => 'ready', reconcile: async () => 'box',
      suspend: async () => {}, resume: async () => {}, release: async () => {}
    } });
    for (const dailyLimit of [0, 2]) {
      const worker = new RemoteWorker(':memory:', targets, 1, 24, undefined, [{ account: 'one', capacity: 1, dailyLimit, dailyLeaseMinutes: 30 }]);
      cleanups.push(() => worker.close());
      worker.accept(input, now);
      await worker.tick(now);
      expect(worker.status().runs[0].note).toBe(dailyLimit ? 'account-lease-limit' : 'account-daily-limit');
      expect(worker.usage(now).attempts).toBe(0);
    }
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it('prevents a frozen worker dispatching work approved before a pending readiness check', async () => {
    let ready!: () => void;
    const gate = new Promise<void>(resolve => { ready = resolve; });
    const { worker, input, provider, latest } = setup({ preflight: () => gate });
    worker.accept(input, now);
    const pending = worker.tick(now);
    worker.freeze(true);
    ready();
    await pending;
    expect(latest().phase).toBe('queued');
    expect(provider.submit).not.toHaveBeenCalled();
  });
});
