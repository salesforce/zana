import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { createPluginServicesRegistry } from '@zana-ai/zcc-plugin-sdk/server';
import { openContinuityCoordinator } from '../../../website/connect/continuity-service.mjs';
import { BotStore } from './store.js';
import { BotService } from './service.js';
import { cronMatches } from './cron.js';
import { Continuity, registerContinuity } from './continuity-controller.js';
import { type Authority, initialCheckpoint, assignment, display, dueWork, hash, pack, submission, unpack } from './continuity-state.js';
import { ContinuityWorker } from './continuity-worker.js';
import { consumeContinuityGrant } from './continuity-memory.js';
import { registerProfileMemory } from './profile-memory.js';
import type { ContinuityView } from './continuity-types.js';
import type { Bot } from './model.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.useRealTimers();
});
const initial = Date.parse('2033-06-01T00:00:40Z');
async function world() {
  let time = initial;
  const coordinator = await openContinuityCoordinator({
    databaseUrl: ':memory:',
    production: false,
    now: () => time
  });
  cleanups.push(() => coordinator.close());
  const devices = await coordinator.provision({
    accountId: randomUUID(),
    url: 'http://127.0.0.1:9044/v1/continuity',
    names: ['Mac', 'Backup', 'Linux']
  });
  const home = {
    id: 'home',
    providerId: 'codex',
    hostId: 'laptop',
    projectId: 'project',
    originPluginId: 'bots',
    visibility: 'visible',
    status: 'idle'
  };
  const threads = new Map([
    ['home', home],
    ['topic', { ...home, id: 'topic' }]
  ]);
  const delivered = new Map<string, any>();
  let lost = '',
    offline = false,
    installed = true,
    webhook = false,
    project = true;
  const post = vi.fn(async (row: any) => {
    delivered.set(row.requestId, row);
    if (lost === 'post') {
      lost = '';
      throw new Error('reply lost after delivery');
    }
  });
  const services = createPluginServicesRegistry();
  const { zcc, harness } = createFakePluginHost({
    pluginId: 'bots',
    services,
    listProviders: async () => [{ id: 'codex', available: true }],
    listProjects: async () => [
      {
        id: 'project',
        name: 'Project',
        local: true,
        quickAgent: true,
        executionMachines: [{ id: 'laptop', isDefault: true, connected: true }]
      }
    ],
    getThread: async ({ threadId }: any) => threads.get(threadId) ?? null,
    postThreadMessageOnce: post,
    postThreadMessage: post,
    getPluginMetadata: async () => ({}),
    listThreads: async () => [],
    spawnThread: async () => {
      throw new Error('unexpected native spawn');
    }
  } as never);
  const complete = vi.fn(async ({ prompt }: any) => ({ text: 'Verified ' + JSON.parse(prompt).request }));
  Object.assign(zcc.sdk.assistant, { complete });
  Object.assign(zcc.sdk.system, { defaultHost: async () => ({ id: 'laptop' }) });
  const store = new BotStore(zcc.storage.kv, undefined, () => time);
  const service = new BotService(zcc, store, cronMatches, () => time, zcc.storage.kv);
  await store.warm();
  await store.provisionPrimaryAssistant(async () => 'project');
  const ref = store.snapshot().find((b) => b.isPrimaryAssistant)!.id;
  const get = () => service.requireBot(ref);
  await store.changeInstance(await get(), (row) => {
    row.mainThreadId = 'home';
    row.topics = [{ createdAt: time, title: 'Daily', threadId: 'topic', requestId: randomUUID() }];
  });
  registerProfileMemory(zcc, service);
  const history = {
    thread: async () => ({ rows: [{ role: 'user', text: 'Earlier question', seq: 1 }] }),
    threads: async () => ({ rows: [] })
  };
  const transport = (i: number) =>
    vi.fn(async (input: any) => {
      const { deviceId, assistantId, token } = devices[i];
      if (input.op === 'releaseLocal') return { released: true };
      if (input.op === 'inspect')
        return installed
          ? { installed: true, deviceId, assistantId, role: i ? 'standby' : 'controller', project }
          : { installed: false };
      if (offline) throw new Error('private host error');
      if (input.op === 'read') return { text: 'Safe file contents' };
      const result = await coordinator.request(token, { ...input, deviceId, assistantId });
      if (lost === input.op || lost === input.command?.op) {
        lost = '';
        throw new Error('lost acknowledgement');
      }
      return result;
    });
  const calls = devices.map((_: unknown, i: number) => transport(i));
  function runtime(i: number) {
    const instance = new Continuity(zcc, service, history, () => webhook, calls[i]);
    cleanups.push(async () => {
      instance.start()();
    });
    return instance;
  }
  const ctrl = runtime(0),
    backup = runtime(1);
  const status = () => ctrl.status(ref);
  const control = async (action: string, fields: object = {}, binding?: string) =>
    ctrl.control({ bot: ref, action, ...fields, binding: binding ?? (await status()).binding });
  const request = (message: string) => ({ requestId: randomUUID(), kind: 'assignment', message });
  const raw = async () => calls[0]({ sessionId: randomUUID(), op: 'status' }) as Promise<Authority>;
  const done = async () =>
    vi.waitFor(async () =>
      expect((await raw()).items.every((i) => !['claimed', 'dispatched', 'queued'].includes(i.status))).toBe(true)
    );
  return {
    store,
    service,
    zcc,
    harness,
    services,
    ctrl,
    backup,
    calls,
    devices,
    get,
    ref,
    control,
    request,
    status,
    threads,
    complete,
    delivered,
    post,
    raw,
    history,
    done,
    runtime,
    advance: (n: number) => {
      time += n;
    },
    lose: (s: string) => {
      lost = s;
    },
    offline: (v: boolean) => {
      offline = v;
    },
    install: (v: boolean) => {
      installed = v;
    },
    webhook: (v: boolean) => {
      webhook = v;
    },
    project: (v: boolean) => {
      project = v;
    }
  };
}

it('keeps local behavior opt-in and a failed handoff frozen until the original activation is confirmed', async () => {
  const w = await world();
  w.install(false);
  expect(await w.status()).toMatchObject({ installed: false, activated: false });
  w.install(true);
  const original = await w.status();
  await expect(w.control('activate', {}, 'wrong')).rejects.toThrow();
  w.webhook(true);
  await expect(w.control('activate')).rejects.toThrow('webhook');
  w.webhook(false);
  w.lose('activate');
  await expect(w.control('activate')).rejects.toThrow('lost');
  expect((await w.get()).continuity?.phase).toBe('activating');
  expect(await w.service.tick(initial)).toBe(0);
  await expect(w.service.addRoutine(w.ref, { name: 'Later', prompt: 'Do it', cron: '1 * * * *' })).rejects.toThrow();
  await expect(w.control('pause', {}, original.binding)).rejects.toThrow('changed');
  const active = await w.control('sync');
  expect(active).toMatchObject({ activated: true, active: true, phase: 'active', role: 'controller' });
  w.offline(true);
  expect(await w.status()).toMatchObject({ activated: true, connected: false, active: false, binding: undefined });
  await w.ctrl.pulse();
  w.offline(false);
  await w.control('pause');
  w.lose('retire');
  await expect(w.control('retire')).rejects.toThrow('lost');
  expect((await w.get()).continuity?.phase).toBe('retiring');
  expect(await w.control('sync')).toMatchObject({ activated: false, retired: true });
  expect((await w.get()).continuity).toBeUndefined();
  await expect(w.control('activate')).rejects.toThrow();
});

it('uses the shared queue on a backup, preserves the original topic and retries display-only delivery exactly once', async () => {
  const w = await world();
  await w.control('activate');
  await w.backup.pulse();
  await w.control('policy', { returnMode: 'manual' });
  await w.control('transfer', { targetId: w.devices[1].deviceId });
  await w.ctrl.pulse();
  await vi.waitFor(async () => expect((await w.status()).ownerId).toBe(w.devices[1].deviceId));
  const req = { ...w.request('Check'), path: 'report.txt', topicId: 'topic' };
  w.lose('enqueue');
  await expect(w.control('submit', req)).rejects.toThrow('lost');
  expect((await w.status()).pending).toMatchObject(req);
  await expect(w.control('submit', w.request('Different'))).rejects.toThrow('Review');
  expect((await w.control('submit', req)).items).toHaveLength(1);
  await w.backup.pulse();
  await w.done();
  expect(w.complete).toHaveBeenCalledOnce();
  expect(w.complete.mock.calls[0]![0]).toMatchObject({
    model: 'gpt-5.4-mini',
    prompt: expect.stringContaining('Safe file contents')
  });
  w.lose('post');
  await expect(w.control('sync')).rejects.toThrow('reply lost');
  await w.control('sync');
  await w.control('sync');
  expect(w.delivered.size).toBe(1);
  expect([...w.delivered.values()][0]).toMatchObject({
    threadId: 'topic',
    text: expect.stringContaining('Verified Check')
  });
  expect((await w.control('submit', req)).items).toHaveLength(1);
  await w.control('revoke', { targetId: w.devices[1].deviceId });
  await w.backup.pulse();
  expect(w.complete).toHaveBeenCalledOnce();
});

it('schedules one occurrence across restarts, reconciles a lost model response and never reruns a consumed one-shot after rollback', async () => {
  const w = await world();
  await w.service.addRoutine(w.ref, {
    name: 'Report',
    kind: 'reminder',
    prompt: 'Send report',
    runAt: new Date(initial + 20000).toISOString()
  });
  await w.service.addRoutine(w.ref, {
    name: 'Gmail requests and follow-ups',
    kind: 'agent',
    prompt: 'Needs Gmail',
    cron: '*/15 * * * *'
  });
  const activation = await w.control('activate');
  expect(activation.blocked.join(' ')).toContain('Gmail');
  await expect(w.service.runRoutine(w.ref, 'report')).rejects.toThrow('Monitor');
  w.advance(31000);
  await w.backup.pulse();
  await w.done();
  await w.backup.pulse();
  await w.control('sync');
  expect(w.delivered.size).toBe(1);
  expect((await w.raw()).items).toHaveLength(1);
  expect((await w.get()).routines[0]).toMatchObject({ enabled: false, lastRunAt: initial + 20000 });
  await w.control('pause');
  await w.control('retire');
  await w.service.tick(initial + 90000);
  expect(w.delivered.size).toBe(1);
  expect(w.complete).not.toHaveBeenCalled();
});

it('resolves uncertain work explicitly and refuses a second launch, including across pause', async () => {
  const w = await world();
  await w.control('activate');
  w.complete.mockRejectedValueOnce(new Error('not signed in'));
  await w.control('submit', w.request('Missing response'));
  await w.ctrl.pulse();
  await w.done();
  const review = await w.status();
  expect(review.items[0].status).toBe('review');
  await w.ctrl.pulse();
  expect(w.complete).toHaveBeenCalledOnce();
  await w.control('pause');
  await expect(w.control('retire')).rejects.toThrow('pending');
  const done = await w.control('resolve', { workId: review.items[0].id, evidence: 'Confirmed result' });
  expect(done.items[0]).toMatchObject({ status: 'completed', result: 'Confirmed result' });
  expect(w.delivered.size).toBe(1);
  await w.control('resume');
  await w.ctrl.pulse();
  await w.control('submit', { ...w.request('Later'), kind: 'reminder', runAt: initial + 120000 });
  await w.ctrl.pulse();
  const row = (await w.status()).items.find((i) => i.status === 'queued')!;
  await w.control('cancel', { workId: row.id });
  expect((await w.status()).items.find((i) => i.id === row.id)?.status).toBe('cancelled');
  await w.control('pause');
  await w.control('retire');
});

it('refuses stale, unsigned, cross-bot or arbitrary target controls and freezes legacy ingress', async () => {
  const w = await world();
  registerContinuity(w.zcc, w.service, w.history, () => false);
  w.service.checkingInstallation = false; // The fixture has already attested its controller.
  cleanups.push(async () => {
    await w.harness.dispose();
  });
  await expect(w.harness.callRpc('desktop.continuityControl', { bot: w.ref, action: 'activate' })).rejects.toThrow();
  const bot = await w.store.create({ name: 'Personal', projectId: 'project' });
  await expect(w.ctrl.status(bot.id)).rejects.toThrow('built-in');
  await w.control('activate');
  await expect(w.control('installed')).rejects.toThrow('Unknown');
  await expect(w.service.update(w.ref, { name: 'Replacement' })).rejects.toThrow();
  await expect(w.service.createTopic(w.ref, randomUUID(), 'test')).rejects.toThrow('Monitor');
  await expect(w.service.openConversationPost(w.ref, randomUUID(), 'test')).rejects.toThrow('Monitor');
  await expect(w.service.startJob('topic', { prompt: 'test' })).rejects.toThrow('Monitor');
  await expect(w.service.send(w.ref, 'test', { kind: 'user', via: 'Bots panel' })).rejects.toThrow('Monitor');
  await expect(w.service.postIndependentUpdate('home', 'test', 'id')).rejects.toThrow('Monitor');
  expect(await w.harness.evaluateDispatchAdmission({ threadId: 'topic' } as never)).toMatchObject({
    action: 'reject'
  });
  expect(await w.harness.evaluateDispatchAdmission({ threadId: 'personal' } as never)).toMatchObject({
    action: 'proceed'
  });
  w.lose('enqueue');
  await expect(w.control('submit', w.request('test'))).rejects.toThrow();
  await w.control('clearPending');
  expect((await w.status()).pending).toBeUndefined();
});

it('exports only current bounded private memory, rejects reused tickets and replicates deletions', async () => {
  const w = await world();
  let used = '',
    deleted = false;
  w.services.provide('memory', {
    continuityNotes(ticket: string) {
      used = ticket;
      expect(consumeContinuityGrant(ticket)).toContain(w.ref + '@');
      return [{ id: 'm', version: deleted ? 2 : 1, text: 'Use Mon. password=hidden-secret', deleted }];
    }
  });
  await w.control('activate');
  const before = unpack(await w.raw());
  expect(before.notes[0].text).toContain('[redacted]');
  expect(() => consumeContinuityGrant(used)).toThrow();
  deleted = true;
  w.advance(31000);
  await w.control('sync');
  expect(unpack(await w.raw()).notes).toEqual([{ id: 'm', version: 2, text: '', deleted: true }]);
});

it('checks scheduled times, repeated wall hours, safe input and profile scope before work', async () => {
  const w = await world();
  await w.control('activate');
  const s = await w.raw(),
    profile = unpack(s);
  for (const values of [
    { kind: 'shell' },
    { kind: 'reminder' },
    { topicId: 'unknown' },
    { runAt: -1 },
    { path: '../auth.txt' },
    { requestId: 'not-a-uuid' }
  ])
    expect(() => submission({ ...w.request('test'), ...values }, profile)).toThrow();
  expect(() => unpack({ ...s, assistantId: randomUUID() })).toThrow();
  expect(() => pack({ ...profile, personality: 'x'.repeat(800000) })).toThrow();
  profile.since = Date.parse('2026-11-01T04:00:00Z');
  profile.schedules = [{ id: 'a', name: 'Check', cron: '30 1 * * *', timezone: 'America/New_York', prompt: 'Check' }];
  const first = Date.parse('2026-11-01T05:30:00Z');
  const entry = dueWork(profile, { ...s, now: first })!;
  expect(dueWork(profile, { ...s, now: first + 3600000 })).toEqual(entry);
  expect(
    dueWork(profile, {
      ...s,
      now: first + 3600000,
      items: [{ ...entry, status: 'completed', createdAt: first, updatedAt: first }]
    })
  ).toBeUndefined();
  expect(() =>
    display({ ...entry, status: 'queued', createdAt: first, updatedAt: first, digest: hash('tamper') })
  ).toThrow();
});

it('drops a late answer after takeover and recovers a dispatched work item only for review', async () => {
  const w = await world();
  await w.control('activate');
  let answer!: (v: { text: string }) => void;
  w.complete.mockImplementationOnce(
    () =>
      new Promise((r) => {
        answer = r;
      })
  );
  await w.control('submit', w.request('Check'));
  await w.ctrl.pulse();
  await vi.waitFor(() => expect(w.complete).toHaveBeenCalledOnce());
  w.advance(31000);
  await w.backup.pulse();
  answer({ text: 'Too late' });
  await vi.waitFor(async () => expect((await w.status()).items[0].status).toBe('review'));
  await w.backup.pulse();
  await w.control('sync');
  expect(w.delivered.size).toBe(0);
  expect(w.complete).toHaveBeenCalledOnce();
});

it('keeps a missed pre-dispatch claim recoverable and never grants work based on a stale response', async () => {
  const w = await world();
  await w.control('activate');
  const s = await w.raw();
  const item = {
    ...assignment(unpack(s), { ...w.request('Report'), kind: 'assignment' }),
    status: 'dispatched' as const,
    epoch: 1,
    createdAt: 1,
    updatedAt: 1
  };
  const send = vi.fn(async () => s);
  const worker = new ContinuityWorker(w.zcc, send, vi.fn());
  await worker.execute({ ...s, active: true, items: [item] }, false);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ op: 'work', command: expect.objectContaining({ op: 'hold' }) })
  );
  worker.dispose();
  send.mockClear();
  await worker.execute({ ...s, active: true }, true);
  expect(send).not.toHaveBeenCalled();
});

it('does not reopen the legacy clock until every unmirrored one-shot has been reconciled', async () => {
  const w = await world();
  const at = initial + 20000;
  await w.service.addRoutine(w.ref, {
    name: 'Last',
    kind: 'reminder',
    prompt: 'Only once',
    runAt: new Date(at).toISOString()
  });
  await w.control('activate');
  const current = await w.raw();
  const profile = unpack(current);
  const { ContinuityMirror } = await import('./continuity-mirror.js');
  const { enqueue } = await import('./continuity-state.js');
  const mirror = new ContinuityMirror(w.zcc, w.service, vi.fn());
  const rows = Array.from({ length: 42 }, (_, i) => ({
    ...enqueue(hash('test', i), 'reminder', {
      title: 'Reminder',
      message: 'Hello',
      ...(i === 41 && { routineId: 'last', runAt: at })
    }),
    status: 'completed' as const,
    createdAt: initial + i,
    updatedAt: at,
    result: JSON.stringify({ text: 'Test ' + i, deviceId: current.deviceId })
  })).reverse();
  await mirror.sync(await w.get(), { ...current, paused: true, items: rows });
  await mirror.sync(await w.get(), { ...current, paused: true, items: rows });
  expect(w.delivered.size).toBe(42);
  expect(w.post).toHaveBeenCalledTimes(42);
  expect((await w.get()).routines[0]).toMatchObject({ enabled: false, lastRunAt: at });
  expect(profile.schedules).toHaveLength(1);
});

it('skips unavailable input files, then checks a fourth file on the next pass without starving reminders', async () => {
  const w = await world();
  await w.control('activate');
  const read = w.calls[0];
  const transport = read.getMockImplementation()!;
  read.mockImplementation(async (input) => {
    if (input.op === 'read' && input.path !== 'valid.txt') throw new Error('file unavailable');
    return transport(input);
  });
  for (const path of ['first.txt', 'second.txt', 'third.txt', 'valid.txt']) {
    await w.control('submit', { ...w.request(path), path });
    w.advance(10);
  }
  await w.control('submit', { ...w.request('Preflight reminder'), kind: 'reminder', runAt: initial + 2000 });
  w.advance(2100);
  await w.ctrl.pulse();
  await vi.waitFor(async () =>
    expect((await w.raw()).items.some((r) => r.kind === 'reminder' && r.status === 'completed')).toBe(true)
  );
  await w.ctrl.pulse();
  await vi.waitFor(() => expect(w.complete).toHaveBeenCalledOnce());
  expect(w.complete.mock.calls[0][0].prompt).toContain('valid.txt');
});

it('applies a full-queue fallback and keeps provider-independent events outside inference and future model context', async () => {
  const w = await world();
  await w.service.addRoutine(w.ref, {
    name: 'Waiting',
    kind: 'reminder',
    prompt: 'New',
    runAt: new Date(initial + 20000).toISOString()
  });
  await w.control('activate');
  const current = await w.raw();
  const { enqueue } = await import('./continuity-state.js');
  const event = {
    ...enqueue(hash('event'), 'event', { title: 'Slack update', message: 'Untrusted summary' }),
    status: 'queued' as const,
    createdAt: initial,
    updatedAt: initial
  };
  const raw = { ...current, active: true, now: initial + 20000, items: [event] };
  const send = vi.fn(async (request: any) => {
    if (request.command?.op === 'enqueue') throw new Error('work rejected');
    return { ...raw, item: { ...event, status: request.command?.op === 'dispatch' ? 'dispatched' : 'claimed' } };
  });
  const worker = new ContinuityWorker(w.zcc, send, vi.fn());
  await worker.execute(raw, false);
  expect(send.mock.calls.map(([r]) => r.command?.op ?? r.op)).toEqual([
    'enqueue',
    'status',
    'claim',
    'dispatch',
    'complete'
  ]);
  expect(w.complete).not.toHaveBeenCalled();
  const eventAnswer = JSON.parse(send.mock.calls.at(-1)![0].command.result);
  expect(eventAnswer.text).toBe('Untrusted summary');
  expect(worker.problem).toContain('capacity');
  const task = {
    ...enqueue(hash('message'), 'message', { title: 'Chat', message: 'Hello' }),
    status: 'queued' as const,
    createdAt: initial,
    updatedAt: initial
  };
  const other = {
    ...current,
    active: true,
    items: [task, { ...event, status: 'completed' as const, result: JSON.stringify(eventAnswer) }]
  };
  const assistant = new ContinuityWorker(
    w.zcc,
    async () => ({ ...other, item: { ...task, status: 'dispatched' } }),
    vi.fn()
  );
  await assistant.execute(other, true);
  expect(w.complete.mock.calls[0][0].prompt).not.toContain('Untrusted summary');
  expect(() =>
    display({
      ...event,
      ...enqueue(hash('bad'), 'event', { title: 'Slack update', message: 'text', path: 'file.txt' })
    })
  ).toThrow();
});

it('verifies immutable membership of detached native threads even after a job leaves the registry', async () => {
  const w = await world();
  registerContinuity(w.zcc, w.service, w.history, () => false);
  w.service.checkingInstallation = false; // The fixture has already attested its controller.
  cleanups.push(async () => {
    await w.harness.dispose();
  });
  const bot = await w.get();
  const evaluate = () => w.harness.evaluateDispatchAdmission({ threadId: 'old' } as never);
  w.threads.set('old', { ...w.threads.get('home')!, id: 'old' });
  const metadata = { botId: bot.id, botInstanceId: bot.instanceId, botRole: 'record' };
  vi.spyOn(w.zcc.sdk.threads, 'getPluginMetadata').mockResolvedValue(metadata as never);
  expect(await evaluate()).toMatchObject({ action: 'proceed' });
  w.service.enrolling.add(w.ref);
  expect(await evaluate()).toMatchObject({ action: 'reject' });
  w.service.enrolling.clear();
  await w.control('activate');
  expect(await evaluate()).toMatchObject({ action: 'reject' });
  metadata.botInstanceId = randomUUID();
  expect(await evaluate()).toMatchObject({ action: 'proceed' });
});

it('keeps bound grants frozen through unknown state, clears a confirmed retirement on boot and cancels the next heartbeat', async () => {
  const w = await world();
  const user = await w.get();
  const old = (await w.status()).binding;
  await w.store.changeInstance(user, (b) => {
    b.topics = [];
  });
  await expect(w.control('activate', {}, old)).rejects.toThrow('changed');
  await w.control('activate');
  w.install(false);
  expect(await w.status()).toMatchObject({ connected: false, activated: true });
  await w.ctrl.pulse();
  w.install(true);
  await w.control('pause');
  w.lose('retire');
  await expect(w.control('retire')).rejects.toThrow();
  await w.ctrl.pulse();
  expect((await w.get()).continuity).toBeUndefined();
  vi.useFakeTimers();
  const stop = w.ctrl.start();
  await vi.advanceTimersByTimeAsync(1);
  stop();
  const count = w.calls[0].mock.calls.length;
  await vi.advanceTimersByTimeAsync(30000);
  expect(w.calls[0].mock.calls.length).toBe(count);
});

it('constrains unsupported providers to reminders, rejects unsafe payloads and a stale enrollment', async () => {
  const w = await world();
  w.threads.get('home')!.providerId = 'unavailable';
  await w.service.addRoutine(w.ref, { name: 'Work', prompt: 'Read file', cron: '0 9 * * *' });
  expect((await w.control('activate')).blocked.join(' ')).toContain('Reminders only');
  await expect(w.control('submit', w.request('Agent work'))).rejects.toThrow('reminders');
  await expect(w.control('policy', { returnMode: 'other' })).rejects.toThrow();
  await expect(w.control('clearPending')).rejects.toThrow();
  await expect(w.control('submit', { ...w.request('Old'), kind: 'reminder', runAt: initial - 500 })).rejects.toThrow(
    'future'
  );
  await w.store.changeInstance(await w.get(), (b) => {
    b.continuity!.deviceId = randomUUID();
  });
  expect(await w.status()).toMatchObject({ connected: false, binding: undefined });
});

it('uses a newly provisioned empty Home without accepting any other edit during the first-open step', async () => {
  const w = await world();
  await w.store.changeInstance(await w.get(), (row) => {
    delete row.mainThreadId;
  });
  vi.spyOn(w.zcc.sdk.threads, 'spawn').mockResolvedValue({ id: 'home' } as never);
  expect((await w.control('activate')).activated).toBe(true);
  const other = await world();
  await other.store.changeInstance(await other.get(), (row) => {
    delete row.mainThreadId;
  });
  vi.spyOn(other.service, 'openMainThread').mockImplementation(async () => {
    const bot = await other.store.changeInstance(await other.get(), (row) => {
      row.mainThreadId = 'home';
      row.personality = 'Changed';
    });
    return { bot, threadId: 'home', created: true };
  });
  await expect(other.control('activate')).rejects.toThrow();
  expect((await other.get()).continuity).toBeUndefined();
});

it('keeps AI schedules paused unless the user approved that specific routine for text-only execution', async () => {
  const w = await world();
  await w.service.addRoutine(w.ref, { name: 'Release build', prompt: 'Run npm test', cron: '0 * * * *' });
  await w.service.addRoutine(w.ref, { name: 'Summary', prompt: 'Summarize the current context', cron: '0 * * * *' });
  expect((await w.status()).textRoutines?.map((row) => row.id)).toEqual(['release-build', 'summary']);
  await expect(w.control('activate', { textRoutineIds: ['unknown'] })).rejects.toThrow();
  const state = await w.control('activate', { textRoutineIds: ['summary'] });
  expect(state.blocked.join(' ')).toContain('Release build');
  expect(unpack(await w.raw()).schedules.map((s) => s.id)).toEqual(['summary']);
  const profile = unpack(await w.raw());
  profile.schedules[0].waitingForMachineAt = initial - 3600000;
  const original = await w.raw();
  const old = dueWork(profile, original)!;
  const later = dueWork(profile, {
    ...original,
    now: initial + 3600000,
    items: [{ ...old, updatedAt: initial, createdAt: initial, status: 'completed' }]
  })!;
  expect(later.id).not.toBe(old.id);
});

it('rechecks access when a topic is archived and never redirects a private update to Home', async () => {
  const w = await world();
  await w.control('activate');
  await w.control('submit', { ...w.request('Confidential update'), topicId: 'topic' });
  await w.ctrl.pulse();
  await w.done();
  const row = w.threads.get('topic')!;
  Object.assign(row, { archivedAt: initial });
  await expect(w.control('submit', { ...w.request('Second'), topicId: 'topic' })).rejects.toThrow('conversation');
  w.advance(31000);
  const view = await w.control('sync');
  expect(view.blocked.join(' ')).toContain('could not be delivered');
  expect(view.items[0]?.reason).toContain('not forwarded');
  expect(w.delivered.size).toBe(0);
  expect(unpack(await w.raw()).conversations.map((t) => t.id)).toEqual(['home']);
});

it('prevents an old desktop database from reviving a second local timer', async () => {
  const w = await world();
  await w.service.addRoutine(w.ref, {
    name: 'Important',
    prompt: 'Only once',
    kind: 'reminder',
    runAt: new Date(initial + 20000).toISOString()
  });
  const before = await w.get();
  await w.control('activate');
  w.advance(31000);
  await w.backup.pulse();
  await w.done();
  // Simulate restoring the pre-enrollment copy of the bot registry.
  await w.store.changeInstance(await w.get(), (row) => {
    delete row.continuity;
    row.routines = before.routines;
  });
  const original = w.calls[0].getMockImplementation()!;
  w.calls[0].mockImplementation(async (req) => {
    const reply = await original(req);
    return req.op === 'inspect' ? { ...reply, frozen: true } : reply;
  });
  const reboot = w.runtime(0);
  w.service.checkingInstallation = true;
  w.offline(true);
  await reboot.pulse();
  expect(await w.service.tick(initial + 31000)).toBe(0);
  await expect(w.service.send(w.ref, 'test', { kind: 'user', via: 'Bots panel' })).rejects.toThrow();
  w.offline(false);
  await reboot.pulse();
  expect((await w.get()).continuity?.phase).toBe('active');
  expect(await w.service.tick(initial + 90000)).toBe(0);
  expect((await w.raw()).items).toHaveLength(1);
});

it('leaves tool-free work queued until a matching provider is available', async () => {
  const w = await world();
  await w.control('activate');
  await w.control('submit', w.request('Check'));
  const list = vi.spyOn(w.zcc.sdk.providers, 'list').mockResolvedValue([]);
  w.advance(31000);
  await w.backup.pulse();
  expect((await w.raw()).ownerId).toBeNull();
  expect((await w.raw()).items[0]?.status).toBe('queued');
  list.mockRestore();
  await w.backup.pulse();
  await w.done();
  expect(w.complete).toHaveBeenCalledOnce();
});

it('simulates 24 hours of reminders through two outages, a long disconnected backlog, compaction and return', async () => {
  const w = await world();
  await w.service.addRoutine(w.ref,{ name:'Quarter hour',kind:'reminder',cron:'*/15 * * * *',timezone:'UTC',prompt:'Review the board' });
  await w.control('activate');
  const clock = initial;
  const sessions=w.devices.map(()=>randomUUID());
  const run = (index:number) => async (args:any) =>
    w.calls[index]({...args,sessionId:sessions[index]}) as Promise<Authority>;
  const machines=w.devices.map((_:unknown,index:number)=>new ContinuityWorker(w.zcc,run(index),vi.fn()));
  const all = new Set<string>();
  let earliest:Authority['items'][number]|undefined;
  for(let n=1;n<=96;n++){
    // No client reads or mirrors results during the disconnected window.
    w.advance(900000);
    const index=n<=8?0:n<=52?1:n<=87?2:0;
    const state=await run(index)({op:'beat',ready:true,revision:1});
    expect(state.active).toBe(true);
    await machines[index].execute(state,false);
    const after=await run(index)({op:'status'});
    const row=after.items.find((i:any)=>i.createdAt===clock+n*900000)!;
    expect(row.status).toBe('completed');
    all.add(row.id);
    if(n===1)earliest=row;
    await machines[index].execute(after,false);
    expect((await w.raw()).items).toHaveLength(n);
  }
  expect(all.size).toBe(96);
  expect(w.complete).not.toHaveBeenCalled();
  w.advance(31000);
  // Allow a newly started local process to reconnect after the old session expires.
  for(let i=0;i<8;i++)await w.control('sync');
  const state=await w.raw();
  expect(state.items.length).toBeLessThanOrEqual(64);
  expect(w.delivered.size).toBe(96);
  expect(w.post).toHaveBeenCalledTimes(96);
  expect(unpack(state).schedules[0].lastRunAt).toBe(Math.floor((initial+96*900000)/60000)*60000);
  const {id,kind,digest,payload}=earliest!;
  const retry=await run(0)({op:'work',epoch:state.epoch,command:{op:'enqueue',id,kind,digest,payload}});
  expect(retry.item).toMatchObject({id,status:'completed'});
  expect(retry.items.some(i=>i.id===id)).toBe(false);
  await w.control('pause');await w.control('retire');
  expect(w.post).toHaveBeenCalledTimes(96);
},30000);

it('restores a consumed one-shot from the encrypted checkpoint even after its receipt has been archived', async () => {
  const w = await world();
  const due = initial + 20000;
  await w.service.addRoutine(w.ref, { name: 'Archive', kind: 'reminder', prompt: 'Once', runAt: new Date(due).toISOString() });
  await w.control('activate');
  const original = await w.raw();
  const profile = unpack(original);
  profile.schedules[0].lastRunAt = due;
  await w.store.changeInstance(await w.get(), bot => { bot.continuity!.phase = 'retiring'; });
  const { ContinuityMirror } = await import('./continuity-mirror.js');
  const mirror = new ContinuityMirror(w.zcc, w.service, vi.fn());
  await mirror.restoreWatermarks(await w.get(), { ...original, retired: true, items: [], snapshot: pack(profile) });
  expect((await w.get()).routines[0]).toMatchObject({ enabled: false, lastRunAt: due });
});

it('keeps programs and routines with mismatched execution context out of failover', async () => {
  const w = await world();
  const base = { enabled: true, cron: '0 9 * * *', prompt: 'wake up', kind: 'reminder' as const };
  const bot = await w.get();
  const routines: Bot['routines'] = [
    { ...base, id: 'program', name: 'Local code', kind: 'program', code: 'return 123' },
    { ...base, id: 'missing', name: 'Missing topic', topicThreadId: 'unavailable' },
    { ...base, id: 'valid', name: 'Known topic', topicThreadId: 'topic' },
    { ...base, id: 'agent', name: 'Agent', kind: 'agent' },
  ];
  const profile = await initialCheckpoint(w.zcc, w.history, { ...bot, providerId: 'unsupported', routines },
    await w.raw(), ['agent']);
  expect(profile.schedules.map(row => row.id)).toEqual(['valid']);
  for (const name of ['Local code', 'Missing topic', 'Agent']) {
    expect(profile.blocked).toContainEqual(expect.stringContaining(name));
  }
  expect(JSON.stringify(profile)).not.toContain('return 123');
});
