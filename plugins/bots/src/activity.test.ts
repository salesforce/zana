import { expect, it, vi } from 'vitest';
import type { PluginSdkThreadSummary } from '@zana-ai/zcc-plugin-sdk/server';
import { readBotActivity } from './activity.js';
import type { Bot, BotRoutine, RoutineRun } from './model.js';
import type { BotJob } from './store.js';

const now = Date.UTC(2026, 10, 28, 12);
const routine = (id: string, ...runs: RoutineRun[]): BotRoutine => ({
  id, name: id, enabled: true, cron: '0 * * * *', prompt: 'Check for updates', runs
});
const bot = (id: string, projectId: string, ...routines: BotRoutine[]): Bot => ({
  id, name: id, projectId, personality: '', routines, mainThreadId: `chat-${id}`, createdAt: 0, updatedAt: 0
});
const thread = (id: string, status: string, props: Partial<PluginSdkThreadSummary> = {}): PluginSdkThreadSummary => ({
  id, status, projectId: 'p1', hostId: 'host', providerId: 'fake', environmentId: null, ...props
});
const job = (threadId: string, botId: string, age = 0, routineId?: string): BotJob => ({
  threadId, botId, title: threadId, startedAt: now - age, routineId
});

it('groups live work by bot and returns recent results with scoped destinations', async () => {
  const bots = [
    bot('Scout', 'p1',
      routine('digest', { status: 'quiet', at: now }, { status: 'posted', at: now - 20 }),
      routine('check', { status: 'running', at: now, threadId: 'active-routine' }, { status: 'failed', at: now - 10, threadId: 'other-project-run' }),
      routine('legacy', { status: 'sent', at: now }),
      routine('old', { status: 'failed', at: 0 })),
    bot('Clock', 'p1'),
    bot('Other', 'p2')
  ];
  const jobs = [
    job('active-job', 'Scout', 1), job('finished-job', 'Scout', 5), job('error-job', 'Scout', 8),
    job('archived-job', 'Scout'), job('deleted-job', 'Scout'), job('unknown-job', 'Scout'), job('old-job', 'Scout', now),
    job('active-routine', 'Scout', 0, 'check'), job('unknown-bot', 'Missing'), job('other-job', 'Other')
  ];
  const threads = new Map<string, PluginSdkThreadSummary | 'unknown'>([
    ['chat-Scout', thread('chat-Scout', 'active', { updatedAt: now - 2 })],
    ['chat-Clock', thread('chat-Clock', 'starting', { updatedAt: now - 3 })],
    ['chat-Other', thread('chat-Other', 'active', { projectId: 'p2' })],
    ['active-job', thread('active-job', 'active')],
    ['finished-job', thread('finished-job', 'idle')],
    ['error-job', thread('error-job', 'error')],
    ['archived-job', thread('archived-job', 'active', { archivedAt: now })],
    ['deleted-job', thread('deleted-job', 'active', { deletedAt: now })],
    ['unknown-job', 'unknown'],
    ['old-job', thread('old-job', 'idle')],
    ['active-routine', thread('active-routine', 'active')],
    ['other-project-run', thread('other-project-run', 'error', { projectId: 'p2' })]
  ]);
  const lookup = vi.fn(async (id: string) => threads.get(id) ?? null);
  const result = await readBotActivity(bots, jobs, lookup, now, 'p1');
  expect(result.workingCount).toBe(2);
  expect(result.working.map(row => [row.threadId, row.kind])).toEqual([['active-routine', 'routine'], ['chat-Clock', 'chat']]);
  expect(result.recent.map(row => [row.title, row.state, row.threadId])).toEqual([
    ['finished-job', 'finished', 'finished-job'],
    ['error-job', 'failed', 'error-job'],
    ['check', 'failed', undefined],
    ['digest', 'posted', 'chat-Scout']
  ]);
  expect(lookup).not.toHaveBeenCalledWith('chat-Other');
  expect(lookup).not.toHaveBeenCalledWith('other-job');
  expect(lookup.mock.calls.filter(([id]) => id === 'active-routine')).toHaveLength(1);
  expect((await readBotActivity(bots, jobs, lookup, now, null)).workingCount).toBe(3);
});

it('bounds the preview while keeping the working total and returns an empty result for an unoccupied project', async () => {
  const bots = Array.from({ length: 35 }, (_, index) => bot(`Bot ${index}`, 'p1',
    routine('Digest', { at: now - index, status: 'failed' })));
  const lookup = vi.fn(async (id: string) => thread(id, 'active', { updatedAt: now }));
  const result = await readBotActivity(bots, [], lookup, now, null);
  expect(result).toMatchObject({ hasBots: true, workingCount: 35 });
  expect(lookup).toHaveBeenCalledTimes(35);
  expect(result.working).toHaveLength(5);
  expect(result.recent).toHaveLength(5);
  await expect(readBotActivity(bots, [], lookup, now, 'p3')).resolves.toEqual({
    hasBots: false, workingCount: 0, working: [], recent: []
  });
});

it('keeps one recent result per routine when a bot reports repeatedly', async () => {
  const interval = 5 * 60_000;
  const frequent = routine('Watch',
    { at: now, status: 'quiet' },
    { at: now - interval, status: 'failed', threadId: 'failed-watch' },
    { at: now - 2 * interval, status: 'posted' },
    { at: now - 3 * interval, status: 'posted' },
    { at: now - 4 * interval, status: 'posted' });
  const occasional = routine('Digest', { at: now - 6 * interval, status: 'posted' });
  const lookup = vi.fn(async (id: string) => thread(id, id === 'failed-watch' ? 'error' : 'idle'));
  const result = await readBotActivity([bot('Scout', 'p1', frequent, occasional)], [], lookup, now, null);
  expect(result.recent.map(row => [row.title, row.state, row.threadId])).toEqual([
    ['Watch', 'failed', 'failed-watch'],
    ['Digest', 'posted', 'chat-Scout']
  ]);
  expect(result.workingCount).toBe(0);
});
