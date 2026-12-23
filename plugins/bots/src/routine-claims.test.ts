import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import type { PluginSdkThreadSpawnArgs, PluginSdkThreadSummary } from '@zana-ai/zcc-plugin-sdk/server';
import { describe, expect, it, vi } from 'vitest';
import { cronMatches } from './cron.js';
import { BotStore } from './store.js';
import { BotService } from './service.js';
import type { BotRoutine } from './model.js';

type SpawnMode = 'ok' | 'lost-ack' | 'crash-after-create' | 'crash-before-create' | 'defer';
// cronMatches reads local fields, so anchor at local noon (minute 0 in every runner zone).
const HOUR = new Date(2032, 11, 2, 12).getTime();
const never = () => new Promise<never>(() => undefined);

/** A host that keeps its threads and plugin metadata across plugin restarts, supporting stable newest-first pagination. */
function world(machineConnected = true) {
  let time = HOUR - 120_000;
  let mode: SpawnMode = 'ok';
  let release: (() => void) | undefined;
  let seq = 0;
  const threads = new Map<string, PluginSdkThreadSummary>();
  const metadata = new Map<string, Record<string, unknown>>();
  const claimsSeenBySpawn: Array<BotRoutine['pendingClaim']> = [];
  const add = (id: string, row: Partial<PluginSdkThreadSummary> = {}, meta: Record<string, unknown> = {}) => {
    threads.set(id, { id, projectId: 'p', hostId: 'h', environmentId: null, providerId: 'codex', status: 'active', visibility: 'visible',
      archivedAt: null, deletedAt: null, parentThreadId: null, originPluginId: 'bots', createdAt: time, updatedAt: time, ...row });
    metadata.set(id, meta);
  };
  const post = vi.fn(async (_args: { threadId: string; text: string; requestId?: string }) => undefined);
  const archive = vi.fn(async ({ threadId }: { threadId: string }) => {
    const thread = threads.get(threadId);
    if (thread) thread.archivedAt = time;
    return { id: threadId };
  });
  let zccRef: ReturnType<typeof createFakePluginHost>['zcc'];
  const spawn = vi.fn(async (args: PluginSdkThreadSpawnArgs) => {
    const peek = new BotStore(zccRef.storage.kv);
    await peek.warm();
    claimsSeenBySpawn.push((await peek.get('watcher'))?.routines[0]?.pendingClaim);
    if (mode === 'crash-before-create') return never();
    const id = `run-${++seq}`;
    add(id, { visibility: args.visibility ?? 'visible', title: args.title ?? null }, (args.pluginMetadata ?? {}) as Record<string, unknown>);
    if (mode === 'crash-after-create') return never();
    if (mode === 'lost-ack') throw new Error('acknowledgement lost');
    if (mode === 'defer') await new Promise<void>(resolve => { release = resolve; });
    return { id };
  });
  const list = vi.fn(async (args: { originPluginId?: string; includeHidden?: boolean; limit?: number; offset?: number; order?: string; before?: { createdAt: number; id: string } }) => {
    const offset = args.offset ?? 0;
    return [...threads.values()]
      .filter(row => !args.originPluginId || row.originPluginId === args.originPluginId)
      .filter(row => args.includeHidden || row.visibility !== 'hidden')
      .filter(row => !args.before || row.createdAt! < args.before.createdAt || (row.createdAt === args.before.createdAt && row.id < args.before.id))
      .sort((a, b) => args.order === 'desc' ? b.createdAt! - a.createdAt! || (a.id > b.id ? -1 : 1) : 0)
      .slice(offset, offset + Math.min(args.limit ?? 100, 500)).map(row => ({ ...row }));
  });
  const { zcc } = createFakePluginHost({
    pluginId: 'bots',
    listProjects: async () => [{ id: 'p', name: 'P', executionMachines: [{ id: 'remote', name: 'Remote box', connected: machineConnected, isDefault: false }] }],
    spawnThread: spawn,
    getThread: async ({ threadId }) => threads.get(threadId) ?? null,
    listThreads: list,
    getPluginMetadata: async ({ threadId }) => structuredClone(metadata.get(threadId) ?? {}) as never,
    postThreadMessage: post,
    postThreadMessageOnce: post,
    threadOutput: async () => ({ output: 'Disk 91% full' }),
    archiveThread: archive
  } as never);
  zccRef = zcc;
  Object.assign(zcc.sdk.threads, { messageSources: true });
  const runtime = () => {
    const store = new BotStore(zcc.storage.kv, undefined, () => time);
    return { store, service: new BotService(zcc, store, cronMatches, () => time, zcc.storage.kv) };
  };
  const routine = async (store: BotStore) => (await store.get('watcher'))!.routines[0]!;
  return {
    zcc, threads, metadata, spawn, list, post, archive, add, claimsSeenBySpawn, runtime, routine,
    get time() { return time; }, set time(value: number) { time = value; },
    setMode(value: SpawnMode) { mode = value; },
    release() { release?.(); }
  };
}

/** Watcher has a Home thread and one hourly (or one-time) AI routine due at HOUR. */
async function setup(options: { oneTime?: boolean; hostId?: string; machineConnected?: boolean } = {}) {
  const w = world(options.machineConnected);
  const { store } = w.runtime();
  await store.create({ name: 'Watcher', projectId: 'p', ...(options.hostId && { hostId: options.hostId }) });
  w.add('home', {}, { botId: 'watcher', botRole: 'main' });
  await store.setMainThread('watcher', 'home');
  await store.addRoutine('watcher', options.oneTime
    ? { name: 'Check', prompt: 'Check machines', runAt: new Date(HOUR).toISOString() }
    : { name: 'Check', prompt: 'Check machines', cron: '0 * * * *' });
  return w;
}

/** Fire the first occurrence in a process that dies inside spawn; return a restarted runtime. */
async function crashDuringSpawn(w: Awaited<ReturnType<typeof setup>>, mode: 'crash-after-create' | 'crash-before-create') {
  w.setMode(mode);
  w.time = HOUR;
  void w.runtime().service.tick().catch(() => undefined);
  await vi.waitFor(() => expect(w.spawn).toHaveBeenCalledTimes(1));
  w.setMode('ok');
  w.time = HOUR + 120_000;
  const restarted = w.runtime();
  await restarted.store.warm();
  return restarted;
}

describe('durable routine occurrence claims', () => {
  it('persists the occurrence claim, keyed to the due time, before the run is spawned and binds it afterwards', async () => {
    const w = await setup();
    const { store, service } = w.runtime();
    const bot = (await store.get('watcher'))!;
    w.time = HOUR;
    await service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(1);
    expect(w.claimsSeenBySpawn[0]).toMatchObject({ key: expect.any(String), dueAt: HOUR });
    expect(w.spawn.mock.calls[0]![0].pluginMetadata).toMatchObject({
      botId: 'watcher', botInstanceId: bot.instanceId, botRole: 'routine', routineId: 'check', dueAt: HOUR, occurrenceKey: w.claimsSeenBySpawn[0]!.key
    });
    const saved = await w.routine(store);
    expect(saved.pendingClaim).toBeUndefined();
    expect(saved.runs).toMatchObject([{ status: 'running', threadId: 'run-1' }]);
    expect(await store.jobs('watcher')).toMatchObject([{ threadId: 'run-1', routineId: 'check' }]);
  });

  it('keeps offline work waiting before a claim and reports the real offline error for manual launches', async () => {
    const w = await setup({ hostId: 'remote', machineConnected: false });
    const { store, service } = w.runtime();
    w.time = HOUR;
    await service.tick();
    expect(w.spawn).not.toHaveBeenCalled();
    const saved = await w.routine(store);
    expect(saved.pendingClaim).toBeUndefined();
    expect(saved.waitingForMachineAt).toBe(HOUR);
    expect(saved.runs).toBeUndefined();
    await expect(service.runRoutine('watcher', 'check')).rejects.toThrow('offline');
    expect((await w.routine(store)).pendingClaim).toBeUndefined();
  });

  it('binds a run whose spawn acknowledgement was lost and never spawns that occurrence again', async () => {
    const w = await setup();
    w.setMode('lost-ack');
    w.time = HOUR;
    await w.runtime().service.tick().catch(() => undefined);
    w.setMode('ok');
    w.time = HOUR + 120_000;
    const restarted = w.runtime();
    await restarted.store.warm();
    await restarted.service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(1);
    const saved = await w.routine(restarted.store);
    expect(saved.pendingClaim).toBeUndefined();
    expect(saved.runs).toMatchObject([{ status: 'running', threadId: 'run-1' }]);
    expect(saved.runs!.some(run => run.status === 'failed')).toBe(false);
    expect(await restarted.store.jobs('watcher')).toMatchObject([{ threadId: 'run-1' }]);
  });

  it('after a restart, finds the claimed run behind more than 100 older Bots threads', async () => {
    const w = await setup();
    for (let i = 0; i < 150; i++) {
      w.add(`other-${i}`, { visibility: 'hidden' }, { botId: 'other', botInstanceId: 'other-instance', botRole: 'routine', routineId: 'check', occurrenceKey: `k${i}` });
    }
    const restarted = await crashDuringSpawn(w, 'crash-after-create');
    await restarted.service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(1);
    const saved = await w.routine(restarted.store);
    expect(saved.pendingClaim).toBeUndefined();
    expect(saved.runs).toMatchObject([{ status: 'running', threadId: 'run-1' }]);
  });

  it('continues the saved search after a full tick of newer threads and a second restart', async () => {
    const w = await setup();
    const first = await crashDuringSpawn(w, 'crash-after-create');
    for (let i = 0; i < 410; i++) w.add('other-' + i, { createdAt: HOUR + 10 }, {});
    await first.service.tick();
    expect((await w.routine(first.store)).pendingClaim?.before).toBeDefined();
    const next = w.runtime();
    await next.store.warm();
    w.add('arriving', { createdAt: HOUR + 60_000 }, {});
    await next.service.tick();
    expect((await w.routine(next.store)).runs).toMatchObject([{ status: 'running', threadId: 'run-1' }]);
    expect(w.spawn).toHaveBeenCalledTimes(1);
  });

  it('flags an unconfirmed start for review when a complete scan finds no run, without replaying it', async () => {
    const w = await setup({ oneTime: true });
    const restarted = await crashDuringSpawn(w, 'crash-before-create');
    await restarted.service.tick();
    const saved = await w.routine(restarted.store);
    expect(saved.pendingClaim).toBeUndefined();
    expect(saved.enabled).toBe(false);
    expect(saved.runs).toHaveLength(1);
    expect(saved.runs![0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/confirm/i) });
    expect(w.post).not.toHaveBeenCalled();
    w.time += 3_600_000;
    await restarted.service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(1);
    expect((await w.routine(restarted.store)).runs).toHaveLength(1);
  });

  it('does not count a flagged occurrence as fired, and a manual run on it is refused rather than reported as started', async () => {
    const w = await setup();
    const restarted = await crashDuringSpawn(w, 'crash-before-create');
    await expect(restarted.service.runRoutine('watcher', 'check')).rejects.toThrow(/confirm/i);
    const flagged = await w.routine(restarted.store);
    expect(flagged.pendingClaim).toBeUndefined();
    expect(flagged.runs).toMatchObject([{ status: 'failed', error: expect.stringMatching(/confirm/i) }]);
    expect(w.spawn).toHaveBeenCalledTimes(1);

    const other = await setup();
    const again = await crashDuringSpawn(other, 'crash-before-create');
    await expect(again.service.tick()).resolves.toBe(0);
    expect((await other.routine(again.store)).runs).toMatchObject([{ status: 'failed' }]);
  });

  it('keeps the claim pending when reconciliation after a spawn error cannot complete, and binds the run once the host answers', async () => {
    const w = await setup();
    w.setMode('lost-ack');
    w.time = HOUR;
    w.list.mockRejectedValueOnce(new Error('host unavailable'));
    const { store, service } = w.runtime();
    await expect(service.tick()).resolves.toBe(0);
    let saved = await w.routine(store);
    expect(saved.pendingClaim).toMatchObject({ dueAt: HOUR });
    expect(saved.runs ?? []).toEqual([]);
    expect(w.post).not.toHaveBeenCalled();

    // A failing scan on the next tick still neither flags nor replays.
    w.setMode('ok');
    w.time = HOUR + 60_000;
    w.list.mockRejectedValueOnce(new Error('host unavailable'));
    await service.tick();
    saved = await w.routine(store);
    expect(saved.pendingClaim).toMatchObject({ dueAt: HOUR });
    expect(saved.runs ?? []).toEqual([]);

    w.time = HOUR + 120_000;
    await service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(1);
    saved = await w.routine(store);
    expect(saved.pendingClaim).toBeUndefined();
    expect(saved.runs).toMatchObject([{ status: 'running', threadId: 'run-1' }]);
  });

  it('does not flag or re-dispatch an occurrence whose spawn is still in flight in the same process', async () => {
    const w = await setup();
    const { store, service } = w.runtime();
    w.setMode('defer');
    w.time = HOUR;
    const first = service.tick();
    await vi.waitFor(() => expect(w.threads.has('run-1')).toBe(true));
    w.time = HOUR + 60_000;
    const second = service.tick();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect((await w.routine(store)).pendingClaim).toMatchObject({ dueAt: HOUR });
    expect((await w.routine(store)).runs ?? []).toEqual([]);
    w.release();
    await Promise.all([first, second]);
    expect(w.spawn).toHaveBeenCalledTimes(1);
    const saved = await w.routine(store);
    expect(saved.pendingClaim).toBeUndefined();
    expect(saved.runs).toMatchObject([{ status: 'running', threadId: 'run-1' }]);
  });

  it('keeps a pending claim through edits and disabling, reconciles it without firing, and fires the next occurrence', async () => {
    const w = await setup();
    const { store, service } = await crashDuringSpawn(w, 'crash-after-create');
    const claim = (await w.routine(store)).pendingClaim;
    expect(claim).toMatchObject({ dueAt: HOUR });
    await service.updateRoutine('watcher', 'check', { prompt: 'Check disks' });
    await service.updateRoutine('watcher', 'check', { enabled: false });
    expect((await w.routine(store)).pendingClaim).toEqual(claim);
    await service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(1);
    let saved = await w.routine(store);
    expect(saved.pendingClaim).toBeUndefined();
    expect(saved.runs).toMatchObject([{ status: 'running', threadId: 'run-1' }]);
    // Run now while the reconciled run is in flight returns that run.
    await expect(service.runRoutine('watcher', 'check')).resolves.toEqual({ threadId: 'run-1' });
    expect(w.spawn).toHaveBeenCalledTimes(1);
    w.threads.get('run-1')!.status = 'idle';
    await service.settleRoutineRun('run-1', { text: 'NO_CHANGE' });
    // Disabled: the next due time does not fire.
    w.time = HOUR + 3_600_000;
    await service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(1);
    await service.updateRoutine('watcher', 'check', { enabled: true });
    w.time = HOUR + 7_200_000;
    await service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(2);
    saved = await w.routine(store);
    expect(w.spawn.mock.calls[1]![0].pluginMetadata).toMatchObject({ dueAt: HOUR + 7_200_000 });
    expect(w.spawn.mock.calls[1]![0].pluginMetadata!.occurrenceKey).not.toBe(claim!.key);
    expect(saved.runs!.map(run => run.status)).toEqual(['running', 'quiet']);
  });

  it('fires the next occurrence of a recurring routine after a flagged one', async () => {
    const w = await setup();
    const { store, service } = await crashDuringSpawn(w, 'crash-before-create');
    await service.tick();
    expect((await w.routine(store)).runs).toMatchObject([{ status: 'failed' }]);
    expect(w.spawn).toHaveBeenCalledTimes(1);
    w.time = HOUR + 3_600_000;
    await service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(2);
    const saved = await w.routine(store);
    expect(saved.runs!.map(run => run.status)).toEqual(['running', 'failed']);
  });

  it('settles exactly once a run that finished before its receipt was recorded', async () => {
    const w = await setup();
    const { store, service } = await crashDuringSpawn(w, 'crash-after-create');
    w.threads.get('run-1')!.status = 'idle';
    await service.tick();
    await service.tick();
    await service.settleRoutineRun('run-1', { text: 'Disk 91% full' });
    expect(w.spawn).toHaveBeenCalledTimes(1);
    expect(w.post).toHaveBeenCalledTimes(1);
    expect(w.post.mock.calls[0]![0]).toMatchObject({ threadId: 'home', text: expect.stringContaining('Disk 91% full') });
    const saved = await w.routine(store);
    expect(saved.pendingClaim).toBeUndefined();
    expect(saved.runs).toMatchObject([{ status: 'posted', threadId: 'run-1' }]);
    expect(await store.jobs('watcher')).toEqual([]);
    expect(w.archive).toHaveBeenCalledTimes(1);
  });
});
