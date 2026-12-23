import { expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import type { PluginSdkThreadEventRow, PluginSdkThreadSummary } from '@zana-ai/zcc-plugin-sdk/server';
import { BotStore } from './store.js';
import { checkedPage, nativeHistory } from './owner-monitor.js';

async function sample() {
  const rows: PluginSdkThreadSummary[] = [];
  const meta = new Map<string, Record<string, string>>();
  const events: PluginSdkThreadEventRow[] = [];
  const listThreadEvents = vi.fn(async (q: { beforeSeq?: number }) =>
    events.filter((e) => q.beforeSeq === undefined || e.seq < q.beforeSeq)
  );
  const { zcc } = createFakePluginHost({
    pluginId: 'bots',
    getThread: async ({ threadId }) => rows.find((row) => row.id === threadId) ?? null,
    listThreads: async (q) =>
      rows
        .filter(
          (r) =>
            !q?.before ||
            r.createdAt! < q.before.createdAt ||
            (r.createdAt === q.before.createdAt && r.id < q.before.id)
        )
        .slice(0, q?.limit),
    getPluginMetadata: async ({ threadId }) => meta.get(threadId) ?? {},
    listThreadEvents
  });
  const store = new BotStore(zcc.storage.kv, undefined, () => 1);
  const bot = await store.create({ name: 'Scout', projectId: 'p' });
  const add = (id: string, role: string, stamp: string | undefined = bot.instanceId) => {
    rows.push({
      id,
      hostId: 'h',
      projectId: 'p',
      environmentId: 'env',
      providerId: 'codex',
      originPluginId: 'bots',
      status: 'idle',
      title: 'Work ' + id,
      createdAt: 3,
      visibility: role === 'routine' ? 'hidden' : 'visible',
      archivedAt: role === 'routine' ? 20 : null
    });
    meta.set(id, { botId: bot.id, botRole: role, ...(stamp && { botInstanceId: stamp }) });
  };
  return { rows, meta, events, store, bot, add, listThreadEvents, history: nativeHistory(zcc, store) };
}
it('pages the native archive and skips recreated identities, deleted work, other origins and old unlinked records', async () => {
  const { rows, meta, add, history, bot, store } = await sample();
  add('z', 'topic', 'previous');
  add('y', 'main', '');
  add('x', 'job');
  add('w', 'routine');
  add('v', 'main');
  add('u', 'record');
  add('t', 'topic');
  add('s', 'job', '');
  add('r', 'main', '');
  add('q', 'routine', '');
  add('p', 'topic', '');
  add('o', 'unknown');
  rows[2]!.originPluginId = 'another';
  rows[4]!.deletedAt = 8;
  meta.get('u')!.botId = 'unrelated';
  bot.mainThreadId = 'r';
  bot.topics = [{ requestId: 'request', threadId: 'p', createdAt: 3, title: 'News' }];
  bot.routines = [
    {
      name: 'Check',
      id: 'check',
      cron: '0 9 * * *',
      enabled: true,
      prompt: 'Check',
      runs: [{ at: 4, status: 'quiet', threadId: 'q' }]
    }
  ];
  await store.addJob({ threadId: 's', botId: bot.id, title: 'Legacy', startedAt: 4 });
  const page = (await history.threads(bot, { limit: 2 })) as { rows: unknown[]; nextCursor: string };
  expect(page.rows).toMatchObject([{ kind: 'routine', threadId: 'w', archived: true }, { threadId: 't' }]);
  rows.unshift({ ...rows[0]!, id: 'newest', createdAt: 9 });
  const next = await history.threads(bot, { cursor: page.nextCursor });
  expect(next).toMatchObject({
    rows: [
      { kind: 'job', threadId: 's' },
      { kind: 'home', threadId: 'r' },
      { kind: 'routine', threadId: 'q' },
      { kind: 'topic', threadId: 'p' }
    ]
  });
  for (const cursor of ['bad url', 'xx', Buffer.from('{"id":"x","createdAt":-1}').toString('base64url')]) {
    await expect(history.threads(bot, { cursor })).rejects.toThrow();
  }
  for (const threadId of ['z', 'x', 'v', 'u', 'y', 'missing']) {
    await expect(history.thread(bot, { threadId })).rejects.toThrow();
  }
});

it('limits scans through another bot’s history and lets the next page continue', async () => {
  const { add, history, bot } = await sample();
  for (let i = 210; i > 10; i--) add('t' + String(i).padStart(3, '0'), 'job', 'different');
  add('t010', 'record');
  const first = (await history.threads(bot, {})) as { rows: unknown[]; nextCursor: string };
  expect(first.rows).toEqual([]);
  expect(await history.threads(bot, { cursor: first.nextCursor })).toMatchObject({
    rows: [{ kind: 'record', threadId: 't010' }]
  });
});

it('exposes only visible user text, final replies, owned notices and interruption evidence', async () => {
  const { add, events, history, bot, listThreadEvents } = await sample();
  add('a', 'topic');
  const push = (type: string, payload: unknown) => events.push({ seq: 20 - events.length, type, payload });
  push('item/completed', { event: { item: { type: 'agentMessage', phase: 'final_answer', text: 'Public' } } });
  push('item/completed', { item: { type: 'agentMessage', phase: 'commentary', text: 'sensitive' } });
  push('client/turn/requested', {
    input: [
      { type: 'text', text: 'Message' },
      { type: 'text', text: 'sensitive', visibility: 'agent-only' },
      { type: 'image', path: 'sensitive' }
    ]
  });
  push('system/plugin/message', { pluginId: 'other', text: 'sensitive' });
  push('system/plugin/message', { pluginId: 'bots', text: 'Notice' });
  push('system/thread/interrupted', { message: 'sensitive' });
  push('item/completed', { item: { type: 'tool', text: 'sensitive' } });
  push('item/completed', { parentToolCallId: 'child', item: { type: 'agentMessage', text: 'sensitive' } });
  const result = (await history.thread(bot, { threadId: 'a', limit: 2 })) as { nextBeforeSeq: number };
  expect(result).toEqual({
    rows: [
      { seq: 18, role: 'user', text: 'Message' },
      { seq: 20, role: 'assistant', text: 'Public' }
    ],
    nextBeforeSeq: 18
  });
  const more = await history.thread(bot, { threadId: 'a', beforeSeq: result.nextBeforeSeq });
  expect(JSON.stringify(more)).not.toContain('sensitive');
  expect(more).toMatchObject({ rows: [{ role: 'system' }, { role: 'bot', text: 'Notice' }] });
  expect(listThreadEvents).toHaveBeenLastCalledWith(expect.objectContaining({ beforeSeq: 18, order: 'desc' }));
  expect(checkedPage('thread', result)).toEqual(result);
});
