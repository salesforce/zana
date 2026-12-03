import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { cronMatches } from './cron.js';
import { BotService } from './service.js';
import { BotChannelStore } from './channel.js';
import { channelTestDatabase } from './channel-test-db.js';
import { BotStore } from './store.js';

afterEach(() => vi.unstubAllGlobals());

it.each(['acknowledgement', 'save'])('recovers the same quote, thread and baseline after a lost %s', async boundary => {
  const visible = new Map<string, string>();
  let loseAck = boundary === 'acknowledgement';
  const post = vi.fn(async ({ requestId, text }: { requestId: string; text: string; threadId: string }) => {
    if (!visible.has(requestId)) visible.set(requestId, text);
    if (loseAck) { loseAck = false; throw new Error('acknowledgement lost'); }
  });
  const { zcc } = createFakePluginHost({
    pluginId: 'bots', postThreadMessageOnce: post,
    getThread: async ({ threadId }) => ({ id: threadId, projectId: 'p', hostId: 'local', environmentId: null, providerId: 'codex', status: 'idle' })
  });
  let now = new Date(2026, 0, 2, 9, 10).getTime();
  const db = channelTestDatabase();
  const restart = () => {
    const store = new BotStore(zcc.storage.kv);
    return { store, service: new BotService(zcc, store, cronMatches, new BotChannelStore(db), () => now, zcc.storage.kv) };
  };
  const first = restart();
  await first.store.create({ name: 'Quotes', projectId: 'p' });
  await first.store.setMainThread('quotes', 'original-home');
  await first.store.addRoutine('quotes', { name: 'BTC', kind: 'price', asset: 'BTC', currencies: ['USD'], cron: '*/10 * * * *' });
  if (boundary === 'save') vi.spyOn(first.store, 'finishDirectDelivery').mockRejectedValueOnce(new Error('disk unavailable'));
  const rates = (USD: number) => Response.json({ data: { currency: 'BTC', rates: { USD } } });
  const fetch = vi.fn().mockResolvedValueOnce(rates(100)).mockResolvedValueOnce(rates(110));
  vi.stubGlobal('fetch', fetch);
  expect(await first.service.tick()).toBe(0);
  const pending = (await first.store.get('quotes'))!.routines[0]!.pendingDelivery!;
  expect(pending).toMatchObject({ at: now, threadId: 'original-home', prices: { USD: 100 } });
  expect(visible.size).toBe(1);
  expect((await first.store.get('quotes'))!.routines[0]!.lastPrices).toBeUndefined();

  // Resume outside the catch-up window and after the bot's home was changed.
  now += 21 * 60_000;
  const next = restart();
  await next.store.setMainThread('quotes', 'new-home');
  expect(await next.service.tick()).toBe(2); // one recovery and one new matching occurrence
  expect(post.mock.calls[1]![0]).toEqual(post.mock.calls[0]![0]);
  expect(visible.size).toBe(2);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[2]![0]).toMatchObject({ threadId: 'new-home', text: expect.stringContaining('(+10.00%)') });
  const routine = (await next.store.get('quotes'))!.routines[0]!;
  expect(routine.pendingDelivery).toBeUndefined();
  expect(routine.lastPrices).toEqual({ USD: 110 });
  expect(routine.runs?.map(run => run.threadId)).toEqual(['new-home', 'original-home']);
  expect(await next.service.tick()).toBe(0);
});
