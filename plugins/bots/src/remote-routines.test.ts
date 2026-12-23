import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { expect, it, vi } from 'vitest';
import { cronMatches } from './cron.js';
import { BotService } from './service.js';
import { BotStore } from './store.js';

const due = Date.parse('2030-03-01T09:00:00Z');
const minute = 60_000;

async function scenario(once = false) {
  const machine = { id: 'ssh', name: 'Build machine', isDefault: true, connected: false };
  const remote = { id: 'remote', name: 'Build', local: false, executionMachines: [machine] };
  const spawnThread = vi.fn(async () => ({ id: 'worker' }));
  const { zcc } = createFakePluginHost({
    pluginId: 'bots', spawnThread, listThreads: async () => [],
    listProjects: async () => [remote, { id: 'other', name: 'Other', local: true }],
    getThread: async ({ threadId }) => ({
      id: threadId, status: 'active', hostId: machine.id, projectId: remote.id, providerId: 'codex', environmentId: 'checkout'
    })
  });
  const now = () => due - minute;
  async function restart() {
    const store = new BotStore(zcc.storage.kv, undefined, now);
    await store.warm();
    return new BotService(zcc, store, cronMatches, now, zcc.storage.kv);
  }
  const service = await restart();
  const bot = await service.create({ name: 'Scout', projectId: remote.id });
  await service.addRoutine(bot.id, { name: 'Build', prompt: 'Inspect the build.',
    ...(once ? { runAt: new Date(due).toISOString() } : { cron: '*/15 * * * *', timezone: 'UTC' }) });
  const read = async (owner = service) => (await owner.requireBot(bot.id)).routines[0]!;
  return { service, restart, machine, remote, spawnThread, read };
}

it.each([true, false])('retains one offline occurrence across a restart and coalesces catch-up (once=%s)', async once => {
  const { service, restart, machine, spawnThread, read } = await scenario(once);
  expect(await service.tick(due)).toBe(0);
  await service.updateRoutine('scout', 'build', { name: 'Daily build', enabled: true });
  expect(await service.tick(due + 30 * minute)).toBe(0);
  expect(await read()).toMatchObject({ enabled: true, waitingForMachineAt: due });
  await expect(service.runRoutine('scout', 'build')).rejects.toThrow('offline');
  expect((await read()).waitingForMachineAt).toBe(due);
  expect((await read()).lastRunAt).toBeUndefined();
  expect(spawnThread).not.toHaveBeenCalled();
  const resumed = await restart();
  machine.connected = true;
  const at = due + 47 * minute;
  expect(await resumed.tick(at)).toBe(1);
  expect(await resumed.tick(at)).toBe(0);
  expect(spawnThread).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    hostId: 'ssh', projectId: 'remote', visibility: 'hidden', permissionMode: 'full'
  }));
  expect(await read(resumed)).toMatchObject({ lastRunAt: at, enabled: !once, runs: [{ status: 'running', threadId: 'worker' }] });
  expect((await read(resumed)).waitingForMachineAt).toBeUndefined();
  expect((await read(resumed)).runs).toHaveLength(1);
});

it('consumes a waiting occurrence before the daemon can accept it, even across a server restart', async () => {
  const { service, restart, machine, read, spawnThread } = await scenario(true);
  await service.tick(due);
  machine.connected = true;
  const started = Promise.withResolvers<void>();
  const ack = Promise.withResolvers<{ id: string }>();
  spawnThread.mockImplementationOnce(() => { started.resolve(); return ack.promise; });
  const launching = service.tick(due + minute);
  await started.promise;
  try {
    const afterCrash = await restart();
    expect((await read(afterCrash)).runs).toMatchObject([{ status: 'unconfirmed' }]);
    expect(await afterCrash.tick(due + 2 * minute)).toBe(0);
    expect(spawnThread).toHaveBeenCalledTimes(1);
  } finally {
    ack.resolve({ id: 'worker' });
    await launching;
  }
  expect((await read()).runs).toEqual([{ at: due + minute, status: 'running', threadId: 'worker' }]);
});

it('cancels an old pending interval when the owner changes the schedule', async () => {
  const { service, machine, spawnThread, read } = await scenario();
  await service.tick(due);
  await service.updateRoutine('scout', 'build', { cron: '0 12 * * *' });
  expect((await read()).waitingForMachineAt).toBeUndefined();
  machine.connected = true;
  expect(await service.tick(due + minute)).toBe(0);
  expect(spawnThread).not.toHaveBeenCalled();
});

it('will not move a waiting Home check to a different Project, and pausing cancels the wait', async () => {
  const { service, machine, spawnThread, read } = await scenario();
  await service.tick(due);
  await expect(service.update('scout', { projectId: 'other' })).rejects.toThrow('Pause');
  await service.updateRoutine('scout', 'build', { enabled: false });
  expect((await read()).waitingForMachineAt).toBeUndefined();
  await service.update('scout', { projectId: 'other' });
  machine.connected = true;
  expect(await service.tick(due + minute)).toBe(0);
  expect(spawnThread).not.toHaveBeenCalled();
});

it('does not replay an ambiguous launch even if the transport reports the machine offline', async () => {
  const { service, restart, machine, spawnThread, read } = await scenario(true);
  await service.tick(due);
  machine.connected = true;
  spawnThread.mockRejectedValueOnce(new Error('offline after acceptance'));
  expect(await service.tick(due + minute)).toBe(0);
  expect(await read()).toMatchObject({ enabled: false, runs: [{ status: 'failed', error: expect.stringContaining('offline after acceptance') }] });
  expect((await read()).waitingForMachineAt).toBeUndefined();
  expect(await (await restart()).tick(due + 2 * minute)).toBe(0);
  expect(spawnThread).toHaveBeenCalledTimes(1);
});

it('fails a waiting occurrence if its registered checkout disappears', async () => {
  const { service, remote, read, spawnThread } = await scenario(true);
  await service.tick(due);
  remote.executionMachines = [{ id: 'different', name: 'Different', connected: true, isDefault: true }];
  expect(await service.tick(due + minute)).toBe(0);
  expect((await read()).runs?.[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('checkout') });
  expect(spawnThread).not.toHaveBeenCalled();
});
