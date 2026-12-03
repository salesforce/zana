import { expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { cronMatches, nextRoutineRun, zonedCronMatches } from './cron.js';
import { BotService } from './service.js';
import { BotChannelStore } from './channel.js';
import { channelTestDatabase } from './channel-test-db.js';
import { newRoutine, patchRoutine } from './model.js';
import { BotStore } from './store.js';

const base = { name: 'Morning', prompt: 'Check the calendar', kind: 'reminder' };
const runAt = '2026-12-18T09:00:00+01:00';

it('skips a missing Zurich wall time and delivers a repeated wall time only at the first instant', () => {
  const zone = 'Europe/Zurich', daily = '30 2 * * *';
  expect(nextRoutineRun(daily, Date.parse('2026-03-28T01:30Z'), zone)).toBe(Date.parse('2026-03-30T00:30Z'));
  expect(zonedCronMatches(daily, new Date('2026-03-29T01:30Z'), zone)).toBe(false);
  const first = Date.parse('2026-10-25T00:30Z'), second = first + 3_600_000;
  expect(nextRoutineRun(daily, first - 1, zone)).toBe(first);
  expect(zonedCronMatches(daily, new Date(first), zone)).toBe(true);
  expect(zonedCronMatches(daily, new Date(second), zone)).toBe(false);
  for (const at of [first, second - 1]) expect(nextRoutineRun(daily, at, zone)).toBe(Date.parse('2026-10-26T01:30Z'));
  // The half-hour spring transition skips 02:15 but still has a real 02:30.
  const lordHowe = Date.parse('2026-10-03T15:30Z');
  expect(nextRoutineRun('15,30 2 * * *', lordHowe - 3_600_000, 'Australia/Lord_Howe')).toBe(lordHowe);
  expect(zonedCronMatches('15,30 2 * * *', new Date(lordHowe), 'Australia/Lord_Howe')).toBe(true);
});

it('delivers an absolute one-shot after an early manual run at the first copy of the same host time', async () => {
  vi.stubEnv('TZ', 'Europe/Zurich');
  try {
    const first = Date.parse('2027-10-31T00:30Z'), due = first + 3_600_000;
    let now = first;
    const post = vi.fn(async () => {});
    const { zcc } = createFakePluginHost({ pluginId: 'bots', postThreadMessageOnce: post,
      getThread: async ({ threadId }) => ({ id: threadId, projectId: 'p', hostId: 'local', providerId: 'codex', environmentId: null, status: 'idle' }) });
    const store = new BotStore(zcc.storage.kv, undefined, () => now);
    const db = channelTestDatabase();
    const service = new BotService(zcc, store, cronMatches, new BotChannelStore(db), () => now, zcc.storage.kv);
    const bot = await store.create({ name: 'Clock', projectId: 'p' });
    await store.setMainThread(bot.id, 'home');
    const { routine } = await store.addRoutine(bot.id, { ...base, runAt: new Date(due).toISOString() });
    await service.runRoutine(bot.id, routine.id);
    now = due;
    expect(await service.tick()).toBe(1);
    expect(post).toHaveBeenCalledTimes(2);
    expect(await service.tick()).toBe(0);
  } finally { vi.unstubAllEnvs(); }
});

it('forecasts and dispatches a Zurich weekday reminder across both clock changes', () => {
  const zone = 'Europe/Zurich';
  const weekdays = '0 9 * * 1,2,3,4,5';
  for (const [friday, monday] of [
    ['2026-03-27T08:00:00Z', '2026-03-30T07:00:00Z'],
    ['2026-10-23T07:00:00Z', '2026-10-26T08:00:00Z']
  ]) {
    expect(nextRoutineRun(weekdays, Date.parse(friday!), zone)).toBe(Date.parse(monday!));
    expect(zonedCronMatches(weekdays, new Date(monday!), zone)).toBe(true);
    expect(zonedCronMatches(weekdays, new Date(Date.parse(monday!) + 3_600_000), zone)).toBe(false);
  }
});

it('preserves the Bots minute, calendar-day and month step rules in an explicit zone', () => {
  const cron = '5/10 9 */2 */2 *', zone = 'Asia/Kathmandu';
  const hit = Date.parse('2027-02-02T09:15:00+05:45');
  expect(nextRoutineRun(cron, hit - 1, zone)).toBe(hit);
  expect(zonedCronMatches(cron, new Date(hit), zone)).toBe(true);
  expect(zonedCronMatches(cron, new Date('2027-02-03T09:15:00+05:45'), zone)).toBe(false);
  expect(zonedCronMatches(cron, new Date('2027-03-02T09:15:00+05:45'), zone)).toBe(false);
});

it('validates absolute one-time instants and preserves a routine destination when editing', () => {
  const once = newRoutine({ ...base, runAt }, 'morning');
  expect(once.runAt).toBe(Date.parse('2026-12-18T08:00:00Z'));
  expect(patchRoutine({ ...once, topicThreadId: 'topic-1' }, { name: 'Review' })).toMatchObject({ runAt: once.runAt, topicThreadId: 'topic-1' });
  const recurring = patchRoutine(once, { cron: '10 9 * * *', timezone: 'Europe/Zurich' });
  expect(recurring.runAt).toBeUndefined();
  expect(recurring.timezone).toBe('Europe/Zurich');
  expect(patchRoutine(recurring, { timezone: '' }).timezone).toBeUndefined();
  expect(patchRoutine(recurring, { runAt }).runAt).toBe(once.runAt);
  for (const invalid of ['2030-05-10', {}, 'not a date', '2026-02-12T09:00', '2026-02-30T09:00Z', '2026-12-18T24:00Z']) {
    expect(() => newRoutine({ ...base, runAt: invalid }, 'r')).toThrow();
  }
  expect(() => newRoutine({ ...base, runAt, cron: '5 8 * * *' }, 'r')).toThrow();
  expect(() => newRoutine({ ...base, cron: '5 8 * * *', timezone: 'Not/Real' }, 'r')).toThrow();
});

it('disables a delivered one-time reminder, preserves a future reminder on an early manual run, and rejects past scheduling', async () => {
  const entries = new Map<string, unknown>();
  const kv = { get: async <T>(key: string) => entries.get(key) as T, set: async (key: string, value: unknown) => { entries.set(key, value); } };
  let now = Date.parse(runAt) - 120_000;
  const store = new BotStore(kv, () => 'id', () => now);
  await store.create({ name: 'Calendar bot', projectId: 'p' });
  const { bot, routine } = await store.addRoutine('calendar-bot', { ...base, runAt });
  expect((await store.markRoutineRun(bot.id, routine.id, now, 'posted')).routines[0]?.enabled).toBe(true);
  now = Date.parse(runAt) + 1_800_000;
  await store.stageDirectDelivery(bot.id, routine.id, { requestId: 'once', at: now, text: 'Check the calendar', threadId: 'topic' });
  expect((await store.finishDirectDelivery(bot.id, routine.id, 'once')).routines[0]?.enabled).toBe(false);
  await expect(store.updateRoutine(bot.id, routine.id, { enabled: true })).rejects.toThrow('future');
  await expect(store.addRoutine(bot.id, { ...base, name: 'Old', runAt })).rejects.toThrow('future');
});
