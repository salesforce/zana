import { describe, expect, it, vi } from 'vitest';
import { SyncCoordinator } from '../lib/sync-coordinator.js';

describe('SyncCoordinator', () => {
  it('joins covered work but queues an uncovered scoped sync', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const run = vi.fn(async () => { await gate; return { ok: true, prs: [], deltas: [] }; });
    const complete = vi.fn(async () => {});
    const coordinator = new SyncCoordinator(run, complete, vi.fn());

    const first = coordinator.start('repos', ['acme/web']);
    const joined = coordinator.start('repos', ['acme/web']);
    const queued = coordinator.start('repos', ['acme/api']);

    expect(joined).toMatchObject({ id: first.id, state: 'running' });
    expect(queued).toMatchObject({ id: 2, state: 'queued', repos: ['acme/api'] });
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(run.mock.calls[1]).toEqual(['repos', ['acme/api']]);
  });

  it('merges queued work into a full sync and logs failures', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const run = vi.fn(async () => { await gate; return { ok: true, prs: [] }; });
    const log = vi.fn();
    const coordinator = new SyncCoordinator(run, async () => {}, log);
    coordinator.start('repos', ['acme/web']);
    coordinator.start('repos', ['acme/api']);
    const full = coordinator.start('all');

    expect(full).toMatchObject({ state: 'queued', scope: 'all' });
    release();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(run.mock.calls[1]).toEqual(['all', undefined]);

    const failed = new SyncCoordinator(async () => { throw new Error('slow gh failed'); }, async () => {}, log);
    const job = failed.start('all');
    await vi.waitFor(() => expect(failed.status(job.id)).toMatchObject({ state: 'failed' }));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('slow gh failed'));
  });
});

it('bounds completed boards without dropping running, queued or recently failed results', async () => {
  const { SYNC_COMPLETED_LIMIT } = await import('../lib/sync-coordinator.js');
  let runs = 0;
  const gate = Promise.withResolvers<void>();
  const coordinator = new SyncCoordinator(async () => {
    const count = ++runs;
    if (count === 97) await gate.promise;
    return { ok: count !== 96, prs: Array.from({ length: 20 }, () => ({ number: count } as never)) };
  }, async () => {}, vi.fn());
  for (let n = 1; n <= 96; n++) {
    coordinator.start('all');
    await Promise.resolve();
    await Promise.resolve();
  }
  const running = coordinator.start('repos', ['org/one']);
  const queued = coordinator.start('repos', ['org/two']);
  expect(coordinator.status(running.id).state).toBe('running');
  expect(coordinator.status(queued.id).state).toBe('queued');
  expect(coordinator.status(96)).toMatchObject({ state: 'failed', prs: expect.any(Array) });
  const retained = () => Array.from({ length: runs }, (_, i) => coordinator.status(i + 1).prs?.length ?? 0)
    .reduce((sum, n) => sum + n, 0);
  expect(retained()).toBe(20 * SYNC_COMPLETED_LIMIT);
  expect(coordinator.status(1)).toMatchObject({ id: 1, state: 'failed', error: expect.stringContaining('expired') });
  expect(coordinator.status(0).id).toBe(running.id);
  gate.resolve();
  await vi.waitFor(() => expect(coordinator.status(queued.id).state).toBe('succeeded'));
  expect(retained()).toBe(20 * SYNC_COMPLETED_LIMIT);
});
