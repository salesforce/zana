import { describe, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import type { PluginSdkThreadListArgs, PluginSdkThreadEventListArgs, PluginSdkThreadEventRow, PluginSdkThreadSummary } from '@zana-ai/zcc-plugin-sdk/server';
import plugin from '../server.js';
import { BotStore } from './store.js';
import type { Bot } from './model.js';

type Row = { threadId: string; title: string; kind: string; status: string; archived: boolean; at: number; hidden?: boolean; routineId?: string };
type Page = { rows: Row[]; nextCursor?: string | null };
type Transcript = { rows: Array<{ seq: number; role: string; text: string }>; nextBeforeSeq?: number | null };

const local = { id: 'proj-a', name: 'Local', local: true, executionMachines: [{ id: 'h', name: 'This machine', connected: true, isDefault: true }] };
const topicRequest = (n: number) => `10db1c24-b1c4-4d38-adda-e3891bf9628${n}`;

/** A host whose native thread list supports newest-first keyset pagination, like the real registry. */
async function load(seed?: (store: BotStore) => Promise<void>) {
  const threads = new Map<string, PluginSdkThreadSummary>();
  const metadata = new Map<string, Record<string, unknown>>();
  const events = new Map<string, PluginSdkThreadEventRow[]>();
  const spawns: Array<Record<string, unknown>> = [];
  let clock = 1_000;
  let seq = 0;
  const add = (id: string, row: Partial<PluginSdkThreadSummary>, meta: Record<string, unknown>) => {
    threads.set(id, { id, projectId: 'proj-a', hostId: 'h', environmentId: null, providerId: 'codex', status: 'idle', visibility: 'visible',
      archivedAt: null, deletedAt: null, parentThreadId: null, originPluginId: 'bots', createdAt: ++clock, updatedAt: clock, ...row });
    metadata.set(id, meta);
  };
  const listThreads = vi.fn(async (args: PluginSdkThreadListArgs) => {
    const offset = args.offset ?? 0;
    return [...threads.values()]
      .filter(row => !args.originPluginId || row.originPluginId === args.originPluginId)
      .filter(row => args.includeHidden || row.visibility !== 'hidden')
      .sort((a,b) => args.order === 'desc' ? b.createdAt! - a.createdAt! || b.id.localeCompare(a.id) : a.createdAt! - b.createdAt!)
      .filter(row => !args.before || row.createdAt! < args.before.createdAt || (row.createdAt === args.before.createdAt && row.id < args.before.id))
      .slice(offset, offset + Math.min(args.limit ?? 100, 500)).map(row => ({ ...row }));
  });
  const getPluginMetadata = vi.fn(async ({ threadId }: { threadId: string }) => structuredClone(metadata.get(threadId) ?? {}) as never);
  const host = createFakePluginHost({
    pluginId: 'bots',
    listProjects: async () => [local, { id: 'default', name: 'Default', quickAgent: true } as never],
    listProviders: async () => [{ id: 'codex', available: true }] as never,
    spawnThread: async (args: Record<string, unknown>) => {
      spawns.push(args);
      const id = `t${++seq}`;
      add(id, { status: 'active', visibility: String(args.visibility), parentThreadId: (args.parentThreadId as string | undefined) ?? null,
        title: String(args.title ?? '') }, (args.pluginMetadata as Record<string, unknown>) ?? {});
      return { id };
    },
    getThread: async ({ threadId }: { threadId: string }) => threads.get(threadId) ?? null,
    listThreads,
    getPluginMetadata,
    listThreadEvents: async (args: PluginSdkThreadEventListArgs) => {
      const rows = (events.get(args.threadId) ?? [])
        .filter(row => (args.beforeSeq === undefined || row.seq < args.beforeSeq) && (!args.types || args.types.includes(row.type)))
        .sort((a, b) => args.order === 'desc' ? b.seq - a.seq : a.seq - b.seq);
      return rows.slice(0, args.limit ?? 100);
    },
    sendThread: async (args: { threadId: string }) => ({ id: args.threadId }),
    postThreadMessage: async () => undefined,
    archiveThread: async ({ threadId }: { threadId: string }) => {
      threads.get(threadId)!.archivedAt = 5;
      return { id: threadId };
    },
    unarchiveThread: async ({ threadId }: { threadId: string }) => {
      threads.get(threadId)!.archivedAt = null;
      return { id: threadId };
    }
  } as never);
  Object.assign(host.zcc.sdk.threads, { messageSources: true });
  if (seed) {
    const store = new BotStore(host.zcc.storage.kv);
    await seed(store);
  }
  await plugin(host.zcc);
  const { harness } = host;
  const tool = (name: string) => harness.agentTools.find(row => row.name === name)!;
  const call = (name: string, input: unknown, threadId: string) =>
    tool(name).execute(input, { threadId, projectId: 'proj-a', signal: new AbortController().signal });
  const configure = (threadId: string, pluginMetadata?: Record<string, unknown>) =>
    (harness.agentConfigurers[0] as (ctx: unknown) => { tools: string[]; instructions?: string })({ threadId, projectId: 'p', pluginMetadata });
  const monitor = (args: Record<string, unknown>) => harness.callRpc('monitorThreads', args) as Promise<Page>;
  const transcript = (args: Record<string, unknown>) => harness.callRpc('monitorThread', args) as Promise<Transcript>;
  const bot = async (ref: string) => ((await harness.callRpc('get', { bot: ref })) as { bot: Bot }).bot;
  /** Every page of the monitor, following nextCursor to its end. */
  const allPages = async (ref: string, limit: number) => {
    const pages: Page[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 50; i++) {
      const page = await monitor({ bot: ref, limit, ...(cursor !== undefined && { cursor }) });
      pages.push(page);
      if (!page.nextCursor) return pages;
      cursor = page.nextCursor;
    }
    throw new Error('monitor never ended');
  };
  return { host, harness, threads, metadata, events, spawns, add, listThreads, getPluginMetadata, call, configure, monitor, transcript, bot, allPages };
}

/** Home, a Home job, a topic, a topic job and a settled routine run for Scout, with Owl's work interleaved. */
async function scoutWithHistory() {
  const world = await load();
  const { harness, call, threads } = world;
  await harness.callRpc('create', { name: 'Scout', projectId: 'proj-a' });
  await harness.callRpc('create', { name: 'Owl', projectId: 'proj-a' });
  const home = await harness.callRpc('openThread', { bot: 'scout' }) as { threadId: string };
  const owlHome = await harness.callRpc('openThread', { bot: 'owl' }) as { threadId: string };
  const job = await call('bot_job_start', { prompt: 'Prepare slides' }, home.threadId) as { threadId: string };
  const topic = await harness.callRpc('createTopic', { bot: 'scout', requestId: topicRequest(1), title: 'Meetings' }) as { threadId: string };
  // A topic job inherits the permissions of the topic's current turn.
  world.events.set(topic.threadId, [
    { seq: 1, type: 'turn/started', payload: { scope: { turnId: 'current' } } },
    { seq: 2, type: 'turn/input/accepted', payload: { scope: { turnId: 'current' }, clientRequestId: 'accepted' } },
    { seq: 3, type: 'client/turn/requested', payload: { requestId: 'accepted', target: { kind: 'new-turn' }, execution: { permissionMode: 'accept-edits' } } }
  ]);
  const topicJob = await call('bot_job_start', { prompt: 'Summarize the meeting' }, topic.threadId) as { threadId: string };
  world.events.delete(topic.threadId);
  await harness.callRpc('addRoutine', { bot: 'scout', routine: { kind: 'agent', name: 'Digest', cron: '0 9 * * *', prompt: 'Review changes' } });
  const run = await harness.callRpc('runRoutine', { bot: 'scout', routineId: 'digest' }) as { threadId: string };
  const thread = threads.get(run.threadId)!;
  thread.status = 'idle';
  await harness.emitThreadEvent('thread.idle', { thread, lastAssistantText: 'NO_CHANGE' } as never);
  return { ...world, home: home.threadId, owlHome: owlHome.threadId, job: job.threadId, topic: topic.threadId, topicJob: topicJob.threadId, run: run.threadId };
}

describe('bot instance identity on new threads', () => {
  it('stamps the immutable instance on Home, Home jobs, topics, topic jobs and routine runs', async () => {
    const world = await scoutWithHistory();
    const scout = await world.bot('scout');
    expect(scout.instanceId).toEqual(expect.any(String));
    const meta = (id: string) => world.spawns.find((_, index) => `t${index + 1}` === id)!.pluginMetadata as Record<string, unknown>;
    const instance = { botId: 'scout', botInstanceId: scout.instanceId };
    expect(meta(world.home)).toMatchObject({ ...instance, botRole: 'main' });
    expect(meta(world.job)).toMatchObject({ ...instance, botRole: 'job', parentThreadId: world.home });
    expect(meta(world.topic)).toMatchObject({ ...instance, botRole: 'topic' });
    expect(meta(world.topicJob)).toMatchObject({ ...instance, botRole: 'job' });
    expect(meta(world.run)).toMatchObject({ ...instance, botRole: 'routine', routineId: 'digest', dueAt: expect.any(Number), occurrenceKey: expect.any(String) });
    expect(meta(world.owlHome)).toMatchObject({ botId: 'owl', botInstanceId: (await world.bot('owl')).instanceId });
  });

  it('gives a recreated bot with the same name none of the old bot’s history or roles', async () => {
    const world = await scoutWithHistory();
    const oldHomeMetadata = world.metadata.get(world.home)!;
    const plainThreadTools = world.configure('unrelated').tools;
    expect((await world.monitor({ bot: 'scout' })).rows.length).toBeGreaterThan(0);
    await world.harness.callRpc('remove', { bot: 'scout' });
    const recreated = await world.harness.callRpc('create', { name: 'Scout', projectId: 'proj-a' }) as Bot;
    expect(recreated.id).toBe('scout');
    const pages = await world.allPages('scout', 50);
    expect(pages.flatMap(page => page.rows)).toEqual([]);
    for (const threadId of [world.home, world.run, world.topic, world.job]) {
      await expect(world.transcript({ bot: 'scout', threadId })).rejects.toThrow('Unknown thread');
    }
    // A first turn carrying the old bot's spawn metadata is a plain thread, not the new bot's Home.
    expect(world.configure('fresh', oldHomeMetadata)).toMatchObject({ tools: plainThreadTools });
    expect(world.configure('fresh', oldHomeMetadata).instructions).toBeUndefined();
    expect(world.configure('fresh', { ...oldHomeMetadata, botRole: 'routine', routineId: 'digest' }).instructions).toBeUndefined();
    expect(world.configure('fresh', { ...oldHomeMetadata, botRole: 'job' }).instructions).toBeUndefined();
    expect(world.configure('fresh', { ...oldHomeMetadata, botInstanceId: recreated.instanceId }).instructions).toEqual(expect.any(String));
  });

  it('accepts a legacy thread only through registry linkage and rejects other plugins’ threads', async () => {
    let scout!: Bot;
    const world = await load(async store => {
      scout = await store.create({ name: 'Scout', projectId: 'proj-a' });
      await store.setMainThread('scout', 'legacy-home');
      await store.reserveTopic('scout', { requestId: topicRequest(2), title: 'Old topic', createdAt: scout.createdAt });
      await store.bindTopic('scout', topicRequest(2), 'legacy-topic');
      await store.addJob({ threadId: 'legacy-job', botId: 'scout', title: 'Old job', startedAt: scout.createdAt + 1 });
      // A job record left from before this bot was created, e.g. by an older bot with the same slug.
      await store.addJob({ threadId: 'stale-job', botId: 'scout', title: 'Stale job', startedAt: scout.createdAt - 1 });
    });
    const legacy = (role: string) => ({ botId: 'scout', botRole: role });
    world.add('legacy-home', {}, legacy('main'));
    world.add('legacy-topic', {}, legacy('topic'));
    world.add('legacy-job', { visibility: 'hidden', parentThreadId: 'legacy-home' }, legacy('job'));
    world.add('stale-job', { visibility: 'hidden' }, legacy('job'));
    world.add('legacy-orphan-home', {}, legacy('main'));
    world.add('legacy-orphan-run', { visibility: 'hidden', archivedAt: 3 }, { ...legacy('routine'), routineId: 'digest' });
    world.add('foreign-origin', { originPluginId: 'other' }, { ...legacy('main'), botInstanceId: scout.instanceId });
    const rows = (await world.allPages('scout', 50)).flatMap(page => page.rows);
    expect(rows.map(row => row.threadId).sort()).toEqual(['legacy-home', 'legacy-job', 'legacy-topic']);
    expect(Object.fromEntries(rows.map(row => [row.threadId, row.kind]))).toEqual({ 'legacy-home': 'home', 'legacy-topic': 'topic', 'legacy-job': 'job' });
    for (const threadId of ['stale-job', 'legacy-orphan-home', 'legacy-orphan-run', 'foreign-origin']) {
      await expect(world.transcript({ bot: 'scout', threadId })).rejects.toThrow('Unknown thread');
    }
    await expect(world.transcript({ bot: 'scout', threadId: 'legacy-home' })).resolves.toMatchObject({ rows: [] });
  });
});

describe('monitorThreads', () => {
  it('pages all retained Home, topic, job and routine threads exactly once, including an archived hidden run', async () => {
    const world = await scoutWithHistory();
    const pages = await world.allPages('scout', 2);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.rows.length).toBeLessThanOrEqual(2);
      expect(new Set(page.rows.map(row => row.threadId)).size).toBe(page.rows.length);
    }
    expect(pages.at(-1)!.nextCursor ?? null).toBeNull();
    const rows = pages.flatMap(page => page.rows);
    expect(rows.map(row => row.threadId).sort()).toEqual([world.home, world.job, world.topic, world.topicJob, world.run].sort());
    const byId = Object.fromEntries(rows.map(row => [row.threadId, row]));
    expect(byId[world.home]).toMatchObject({ kind: 'home', archived: false, status: expect.any(String), title: expect.any(String), at: expect.any(Number) });
    expect(byId[world.topic]).toMatchObject({ kind: 'topic', archived: false });
    expect(byId[world.job]).toMatchObject({ kind: 'job' });
    expect(byId[world.topicJob]).toMatchObject({ kind: 'job' });
    // The run's job record was removed at settlement; the stamped metadata still authorizes it.
    expect(byId[world.run]).toMatchObject({ kind: 'routine', archived: true, status: 'idle' });
    const owl = (await world.allPages('owl', 50)).flatMap(page => page.rows);
    expect(owl.map(row => row.threadId)).toEqual([world.owlHome]);
  });

  it('rejects malformed cursors and cursors minted for another bot instance', async () => {
    const world = await scoutWithHistory();
    const first = await world.monitor({ bot: 'scout', limit: 1 });
    expect(first.nextCursor).toEqual(expect.any(String));
    const owlCursor = (await world.monitor({ bot: 'owl', limit: 1 })).nextCursor;
    for (const cursor of ['not-a-cursor', '', 'eyJ2IjoxfQ', 42]) {
      await expect(world.monitor({ bot: 'scout', cursor })).rejects.toThrow();
    }
    await expect(world.monitor({ bot: 'scout', limit: 'ten' })).rejects.toThrow();
    if (owlCursor) await expect(world.monitor({ bot: 'scout', cursor: owlCursor })).rejects.toThrow();
    await world.harness.callRpc('remove', { bot: 'scout' });
    await world.harness.callRpc('create', { name: 'Scout', projectId: 'proj-a' });
    await expect(world.monitor({ bot: 'scout', cursor: first.nextCursor })).rejects.toThrow();
    await expect(world.monitor({ bot: 'ghost' })).rejects.toThrow();
  });

  it('bounds host reads per call when many Bots threads belong to other bots', async () => {
    const world = await load();
    await world.harness.callRpc('create', { name: 'Scout', projectId: 'proj-a' });
    const home = await world.harness.callRpc('openThread', { bot: 'scout' }) as { threadId: string };
    for (let i = 0; i < 600; i++) world.add(`other-${i}`, { visibility: 'hidden' }, { botId: 'owl', botInstanceId: 'owl-instance', botRole: 'job' });
    world.listThreads.mockClear();
    world.getPluginMetadata.mockClear();
    const first = await world.monitor({ bot: 'scout', limit: 10 });
    expect(world.listThreads.mock.calls.length).toBeLessThanOrEqual(4);
    expect(world.listThreads.mock.calls.reduce((sum, [args]) => sum + (args.limit ?? 0), 0)).toBeLessThanOrEqual(200);
    expect(world.getPluginMetadata.mock.calls.length).toBeLessThanOrEqual(200);
    expect(first.rows).toEqual([]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const rows = (await world.allPages('scout', 10)).flatMap(page => page.rows);
    expect(rows.map(row => row.threadId)).toEqual([home.threadId]);
  });
});

describe('monitorThread', () => {
  const user = (seq: number, text: string, kind?: string, extra: Array<Record<string, unknown>> = []): PluginSdkThreadEventRow => ({
    seq, type: 'client/turn/requested', payload: {
      ...(kind && { messageSource: { pluginId: 'bots', kind, label: 'Source' } }),
      input: [{ type: 'text', text }, ...extra]
    }
  });
  const item = (seq: number, value: Record<string, unknown>, wrapped = false): PluginSdkThreadEventRow => ({
    seq, type: 'item/completed', payload: wrapped ? { event: { item: value } } : { item: value }
  });
  const plugin = (seq: number, pluginId: string, text: string): PluginSdkThreadEventRow => ({ seq, type: 'system/plugin/message', payload: { pluginId, text } });

  it('returns only user-visible messages and excludes deliveries, agent-only context, tools and other plugins', async () => {
    const world = await scoutWithHistory();
    world.events.set(world.home, [
      user(1, 'Panel question', 'user', [{ type: 'text', text: '[From the user (Bots panel)] AGENT CONTEXT', visibility: 'agent-only' }]),
      user(2, 'Typed in composer'),
      user(3, 'ROUTINE PROMPT', 'routine'),
      user(4, 'JOB PROMPT', 'job'),
      user(5, 'BOT PROMPT', 'bot'),
      user(6, 'THREAD PROMPT', 'thread'),
      item(7, { type: 'agentMessage', text: 'Visible answer' }),
      item(8, { type: 'agentMessage', phase: 'commentary', text: 'COMMENTARY' }),
      item(9, { type: 'commandExecution', command: 'cat COMMAND INPUT', aggregatedOutput: 'COMMAND OUTPUT' }),
      item(10, { type: 'mcpToolCall', tool: 'lookup', arguments: { query: 'TOOL INPUT' }, result: 'TOOL OUTPUT' }),
      item(11, { type: 'reasoning', text: 'REASONING' }),
      plugin(12, 'bots', 'Bot update'),
      plugin(13, 'other', 'OTHER PLUGIN'),
      item(14, { type: 'agentMessage', text: 'Wrapped answer' }, true),
      { seq: 15, type: 'turn/started', payload: { text: 'TURN STARTED' } }
    ]);
    const result = await world.transcript({ bot: 'scout', threadId: world.home });
    expect(result.rows).toMatchObject([
      { seq: 1, role: 'user', text: 'Panel question' },
      { seq: 2, role: 'user', text: 'Typed in composer' },
      { seq: 7, role: 'assistant', text: 'Visible answer' },
      { seq: 12, role: 'bot', text: 'Bot update' },
      { seq: 14, role: 'assistant', text: 'Wrapped answer' }
    ]);
    expect(JSON.stringify(result)).not.toMatch(/AGENT CONTEXT|PROMPT|COMMENTARY|COMMAND|TOOL|REASONING|OTHER PLUGIN|TURN STARTED/);
    expect(result.nextBeforeSeq ?? null).toBeNull();
  });

  it('keeps legacy unmarked instructions out of job titles and job, routine and Home transcripts', async () => {
    const world = await scoutWithHistory();
    world.threads.get(world.job)!.title = 'Internal job prompt';
    for (const threadId of [world.job, world.run, world.home]) {
      world.events.set(threadId, [
        user(1, threadId === world.home ? '[Routine: digest]\nInternal check' : 'Internal check'),
        item(2, { type: 'agentMessage', text: 'Finished' })
      ]);
      expect((await world.transcript({ bot: 'scout', threadId })).rows).toEqual([{ seq: 2, role: 'assistant', text: 'Finished' }]);
    }
    const jobs = (await world.allPages('scout', 10)).flatMap(page => page.rows).filter(row => row.kind === 'job');
    expect(jobs.map(row => row.title)).toEqual(['Job', 'Job']);
  });

  it('redacts credential-shaped strings and caps each entry', async () => {
    const world = await scoutWithHistory();
    const secret = 'Deploy with Bearer abcdefghijklmnopqrstuvwxyz123456 and sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX0123 then password=hunter2-very-secret\n' +
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\nDone';
    world.events.set(world.topic, [user(1, secret, 'user'), item(2, { type: 'agentMessage', text: 'x'.repeat(20_000) })]);
    const { rows } = await world.transcript({ bot: 'scout', threadId: world.topic });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text).toContain('Deploy');
    expect(rows[0]!.text).toContain('Done');
    for (const value of ['abcdefghijklmnopqrstuvwxyz123456', 'ABCDEFGHIJKLMNOPQRSTUVWX0123', 'hunter2-very-secret', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC']) {
      expect(rows[0]!.text).not.toContain(value);
    }
    expect(rows[1]!.text.length).toBeGreaterThan(0);
    expect(rows[1]!.text.length).toBeLessThanOrEqual(8001);
  });

  it('pages backwards with beforeSeq in ascending order until the start of history', async () => {
    const world = await scoutWithHistory();
    const rows: PluginSdkThreadEventRow[] = [];
    for (let seq = 1; seq <= 30; seq++) {
      rows.push(seq % 3 === 0 ? item(seq, { type: 'commandExecution', command: 'ls' }) : item(seq, { type: 'agentMessage', text: `answer ${seq}` }));
    }
    world.events.set(world.run, rows);
    const seen: number[] = [];
    let beforeSeq: number | undefined;
    for (let page = 0; ; page++) {
      expect(page).toBeLessThan(20);
      const result = await world.transcript({ bot: 'scout', threadId: world.run, limit: 4, ...(beforeSeq !== undefined && { beforeSeq }) });
      expect(result.rows.length).toBeLessThanOrEqual(4);
      const seqs = result.rows.map(row => row.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      seen.unshift(...seqs);
      if (result.nextBeforeSeq == null) break;
      beforeSeq = result.nextBeforeSeq;
    }
    expect(seen).toEqual(rows.filter(row => row.seq % 3 !== 0).map(row => row.seq));
    await expect(world.transcript({ bot: 'scout', threadId: world.run, beforeSeq: -1 })).rejects.toThrow();
  });

  it('rejects unknown threads and another bot’s threads with the same error', async () => {
    const world = await scoutWithHistory();
    const errors = await Promise.all(['missing-thread', world.owlHome].map(threadId =>
      world.transcript({ bot: 'scout', threadId }).then(() => null, (error: Error) => error.message)));
    expect(errors[0]).toContain('Unknown thread');
    expect(errors[1]).toBe(errors[0]);
    await expect(world.transcript({ bot: 'owl', threadId: world.home })).rejects.toThrow('Unknown thread');
    await expect(world.transcript({ bot: 'scout' })).rejects.toThrow('threadId');
  });
});
