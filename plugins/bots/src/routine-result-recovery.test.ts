import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { expect, it, vi } from 'vitest';
import { cronMatches } from './cron.js';
import { BotStore } from './store.js';
import { BotService } from './service.js';

it('settles a disabled one-time AI schedule after restart and replays an unacknowledged result to its original Home', async () => {
  const at = Date.parse('2032-12-02T12:00Z');
  let time = at - 60_000;
  const visible = new Map<string, string>();
  const send = vi.fn(async ({ requestId, text }: { requestId: string; text: string; threadId: string }) => {
    visible.set(requestId, text);
    if (send.mock.calls.length === 1) throw new Error('Lost acknowledgement');
  });
  const output = vi.fn(async () => ({ output: 'FINDING: meeting\nThe meeting brief is ready.' }));
  const archive = vi.fn(async ({ threadId }: { threadId: string }) => ({ id: threadId }));
  const { zcc } = createFakePluginHost({ pluginId: 'bots', postThreadMessageOnce: send, threadOutput: output,
    archiveThread: archive, getThread: async ({ threadId }) => ({ id: threadId, status: 'idle',
      hostId: 'local', projectId: 'p', providerId: 'codex', environmentId: null }) });
  const runtime = () => {
    const store = new BotStore(zcc.storage.kv, undefined, () => time);
    return { store, service: new BotService(zcc, store, cronMatches, () => time, zcc.storage.kv) };
  };
  const original = runtime();
  await original.store.create({ name: 'Secretary', projectId: 'p' });
  await original.store.setMainThread('secretary', 'home-a');
  await original.store.addRoutine('secretary', { name: 'Brief', prompt: 'Prepare a brief', runAt: new Date(at).toISOString() });
  await original.store.addJob({ threadId: 'worker', botId: 'secretary', routineId: 'brief', title: 'Brief', startedAt: at, runAt: at });
  await original.store.markRoutineRun('secretary', 'brief', at, 'running', { threadId: 'worker' });
  expect((await original.store.get('secretary'))!.routines[0]!.enabled).toBe(false);

  time = at + 1_800_000;
  const first = runtime();
  await first.store.warm();
  await first.service.tick();
  expect(visible.size).toBe(1);
  expect(await first.store.jobs('secretary')).toMatchObject([{ pendingResult: { threadId: 'home-a', finding: { key: 'meeting' } } }]);
  expect((await first.store.get('secretary'))!.routines[0]!.findings).toBeUndefined();
  await first.store.setMainThread('secretary', 'home-b');

  const restarted = runtime();
  await restarted.store.warm();
  await Promise.all([restarted.service.tick(), restarted.service.settleRoutineRun('worker', { text: 'A later event.' })]);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  expect(visible.size).toBe(1);
  expect(output).toHaveBeenCalledTimes(1);
  expect(await restarted.store.jobs('secretary')).toEqual([]);
  expect(archive).toHaveBeenCalledTimes(1);
  await restarted.store.markRoutineRun('secretary', 'brief', at, 'running', { threadId: 'worker' });
  expect((await restarted.store.get('secretary'))!.routines[0]).toMatchObject({
    enabled: false, lastResult: 'The meeting brief is ready.', runs: [{ status: 'posted', threadId: 'worker' }],
    findings: [{ key: 'meeting', homeId: 'home-a', deliveryHash: expect.stringMatching(/^[0-9a-f]{64}$/) }]
  });
});
