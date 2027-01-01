import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type {
  PluginSdkThreadSpawnArgs,
  PluginSdkThreadSummary,
  PluginSdkThreadEventRow
} from '@zana-ai/zcc-plugin-sdk/server';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { Autonomy, registerAutonomy } from './autonomy.js';
import { BotService } from './service.js';
import { BotStore } from './store.js';
import { cronMatches } from './cron.js';
import { OwnerCommands } from './owner-command.js';
import { checkedPage, nativeHistory } from './owner-monitor.js';
import { configuration, keyHash, provisionReplica, queueNotice, replicaId } from './owner-state.js';
import type { OwnerRequest } from './owner-transport.js';

const at = Date.parse('2032-03-02T02:00:00Z');
const when = new Date(at).toISOString();
type Command = OwnerRequest & { authority: string; projectId: string };
function machine(remote: boolean) {
  const target = { id: remote ? 'ssh' : 'primary', name: 'Test machine', connected: true, isDefault: true };
  const project = {
    id: remote ? 'desktop-project' : 'owner-project',
    name: 'App',
    local: !remote,
    executionMachines: [target]
  };
  const threads = new Map<string, PluginSdkThreadSummary>();
  const metadata = new Map<string, Record<string, string>>();
  const events = new Map<string, PluginSdkThreadEventRow[]>();
  const spawns: PluginSdkThreadSpawnArgs[] = [];
  const delivered = new Map<string, { text: string; threadId: string }>();
  let losePost = false;
  const post = vi.fn(async (req: { threadId: string; text: string; requestId: string }) => {
    if (!delivered.has(req.requestId)) delivered.set(req.requestId, { text: req.text, threadId: req.threadId });
    if (losePost) {
      losePost = false;
      throw new Error('Lost display acknowledgement');
    }
  });
  const { zcc, harness } = createFakePluginHost({
    pluginId: 'bots',
    listProjects: async () => [project],
    listProviders: async () => [{ id: 'codex', available: true }],
    spawnThread: async (args: PluginSdkThreadSpawnArgs) => {
      const id = (remote ? 'd' : 'o') + spawns.push(args);
      threads.set(id, {
        id,
        hostId: target.id,
        providerId: 'codex',
        projectId: project.id,
        environmentId: 'env',
        title: args.title,
        status: args.visibility === 'hidden' ? 'active' : 'idle',
        visibility: args.visibility,
        originPluginId: 'bots',
        createdAt: at
      });
      metadata.set(id, args.pluginMetadata as Record<string, string>);
      events.set(id, [{ type: 'item/completed', seq: 2, payload: { item: { type: 'agentMessage', text: 'Result' } } }]);
      return { id };
    },
    getThread: async ({ threadId }) => threads.get(threadId) ?? null,
    getEnvironment: async ({ environmentId }) => ({
      id: environmentId,
      projectId: project.id,
      hostId: target.id,
      path: '/srv/checkout'
    }),
    listThreads: async (args) =>
      [...threads.values()].slice(args?.offset ?? 0, (args?.offset ?? 0) + (args?.limit ?? 100)),
    getPluginMetadata: async ({ threadId }) => metadata.get(threadId) ?? {},
    listThreadEvents: async ({ threadId, beforeSeq }) =>
      (events.get(threadId) ?? []).filter((e) => !beforeSeq || e.seq < beforeSeq),
    threadOutput: async () => ({ output: 'Release checks passed' }),
    postThreadMessageOnce: post,
    postThreadMessage: async () => undefined,
    archiveThread: async ({ threadId }) => {
      threads.get(threadId)!.archivedAt = at;
      return { id: threadId };
    }
  });
  const runtime = () => {
    const store = new BotStore(zcc.storage.kv, undefined, () => at - 60_000);
    const service = new BotService(
      zcc,
      store,
      cronMatches,
      () => at - 60_000,
      zcc.storage.kv,
      async () => {}
    );
    const history = nativeHistory(zcc, store);
    return { service, history, store };
  };
  return {
    ...runtime(),
    runtime,
    target,
    project,
    zcc,
    harness,
    threads,
    spawns,
    metadata,
    events,
    post,
    delivered,
    lose: () => {
      losePost = true;
    }
  };
}

async function setup() {
  const desk = machine(true),
    remote = machine(false);
  const ownerId = randomUUID(),
    authority = randomUUID();
  const commands = new OwnerCommands(remote.zcc, remote.service, remote.history, authority);
  const health = { ownerId, startup: 'manual', status: 'ready', providerIds: ['codex'] };
  const wire: Command[] = [];
  let drop = '',
    before = '';
  const rpc = vi.fn(async (request: { hostId?: string; projectId: string; input?: unknown; method: string }) => {
    expect(request).toMatchObject({ hostId: 'ssh', projectId: desk.project.id, method: 'owner' });
    const input = request.input as OwnerRequest;
    if (input.action === 'status') return { result: health };
    if (input.action === 'relaunch') {
      health.status = 'ready';
      return { result: health };
    }
    if (health.status !== 'ready' || input.ownerId !== health.ownerId) throw new Error('private service data');
    const message = { ...input, projectId: remote.project.id, authority };
    wire.push(message);
    if (before === input.action) {
      before = '';
      throw new Error('not delivered');
    }
    const result = await commands.receive(message);
    if (drop === input.action) {
      drop = '';
      throw new Error('lost ack');
    }
    return { result };
  });
  desk.zcc.host.projectCall = rpc as typeof desk.zcc.host.projectCall;
  const client = registerAutonomy(desk.zcc, desk.service, desk.history);
  const b = await desk.service.create({ name: 'Scout', projectId: desk.project.id, providerId: 'codex' });
  const get = () => desk.service.requireBot(b.id);
  const owner = () => remote.service.requireBot(replicaId(remote.project.id, b.instanceId!));
  const control = (action: string) => client.control(b.id, action);
  return {
    desk,
    remote,
    client,
    commands,
    wire,
    owner,
    control,
    health,
    get,
    b,
    drop: (cmd: string) => {
      drop = cmd;
    },
    before: (cmd: string) => {
      before = cmd;
    }
  };
}

it('hands off a due minute once, survives lost activation and display acknowledgements, fences moves and returns to desktop', async () => {
  const { desk, remote, control, get, b, drop, owner, client, commands, wire } = await setup();
  await desk.service.addRoutine(b.id, { name: 'Report', prompt: 'Review the build', runAt: when });
  drop('enable');
  await expect(control('enable')).rejects.toThrow('did not confirm');
  expect((await get()).autonomy?.phase).toBe('enabling');
  expect(await desk.service.tick(at)).toBe(0);
  await expect(desk.service.runRoutine(b.id, 'report')).rejects.toThrow('Finish connecting');
  await expect(desk.service.update(b.id, { hostId: '' })).rejects.toThrow('Turn off');
  await expect(desk.service.remove(b.id)).rejects.toThrow('Turn off');
  await expect(desk.service.addRoutine(b.id, { name: 'Extra' })).rejects.toThrow('synchronizing');
  const restarted = desk.runtime();
  await restarted.store.warm();
  const resumed = new Autonomy(desk.zcc, restarted.service, restarted.history);
  expect(await resumed.control(b.id, 'enable')).toMatchObject({ phase: 'active' });
  expect((await remote.store.list()).filter((row) => row.resident)).toHaveLength(1);
  expect(await remote.service.tick(at)).toBe(1);
  expect(await remote.service.tick(at)).toBe(0);
  const thread = [...remote.threads.values()].find((t) => t.visibility === 'hidden')!;
  expect(thread.projectId).toBe(remote.project.id);
  thread.status = 'idle';
  await remote.service.settleRoutineRun(thread.id, { text: 'The build is green.' });
  expect((await owner()).resident?.sequence).toBe(1);
  desk.lose();
  await expect(resumed.control(b.id, 'sync')).rejects.toThrow('acknowledgement');
  await resumed.refresh();
  expect(desk.post).toHaveBeenCalledTimes(2);
  expect(desk.delivered.size).toBe(1);
  expect([...desk.delivered.values()][0]).toMatchObject({ threadId: 'd1', text: expect.stringContaining('green') });
  expect((await restarted.service.requireBot(b.id)).routines[0]).toMatchObject({ enabled: false, lastRunAt: at });
  drop('disable');
  await expect(resumed.control(b.id, 'disable')).rejects.toThrow('did not confirm');
  expect((await owner()).resident?.active).toBe(false);
  expect(await restarted.service.tick(at + 60000)).toBe(0);
  await resumed.control(b.id, 'disable');
  expect((await restarted.service.requireBot(b.id)).autonomy).toBeUndefined();
  await expect(commands.receive(wire[0])).rejects.toThrow('generation');
  await resumed.control(b.id, 'enable');
  expect((await owner()).resident?.generation).toBe('2');
  await expect(commands.receive(wire[0])).rejects.toThrow();
  await resumed.control(b.id, 'disable');
  await client.forget(b);
  expect(await desk.zcc.storage.kv.list('owner-key:')).toEqual([]);
});

it('records cancellation ahead of a delayed enable and refuses other principals', async () => {
  const { commands, control, wire, before, owner } = await setup();
  before('enable');
  await expect(control('enable')).rejects.toThrow('did not confirm');
  await control('disable');
  expect((await owner()).resident?.active).toBe(false);
  const message = wire[0]!;
  for (const bad of [
    {},
    { authority: '' },
    { botInstanceId: 'not-an-id' },
    { generation: '0' },
    { projectId: 'other' },
    { linkId: 'forged' },
    { ownerId: randomUUID() }
  ]) {
    await expect(commands.receive({ ...message, ...bad })).rejects.toThrow();
  }
});

it('keeps agent permissions and topic destinations when mirroring a scheduled result', async () => {
  const { desk, remote, control, get, b, owner } = await setup();
  const { threadId } = await desk.service.createTopic(b.id, randomUUID(), 'Alerts');
  await desk.store.addRoutine(b.id, { name: 'Report', runAt: when, prompt: 'Review changes' }, threadId, {
    hostId: 'ssh',
    projectId: desk.project.id,
    providerId: 'codex',
    permissionMode: 'accept-edits',
    model: 'chosen',
    environment: { kind: 'reuse', environmentId: 'env' }
  });
  await control('enable');
  expect(await remote.service.tick(at)).toBe(1);
  expect(remote.spawns[0]).toMatchObject({
    permissionMode: 'accept-edits',
    model: 'chosen',
    providerId: 'codex',
    projectId: remote.project.id
  });
  expect(remote.spawns[0]).not.toHaveProperty('environment');
  remote.threads.get('o1')!.status = 'idle';
  await remote.service.settleRoutineRun('o1', { text: 'Approval needed' });
  await control('sync');
  expect(desk.post).toHaveBeenCalledWith(
    expect.objectContaining({ threadId, text: expect.stringContaining('Approval needed') })
  );
  expect((await get()).autonomy?.cursor).toBe(1);
  expect((await owner()).resident?.destinations.report).toBe(threadId);
  await control('disable');
  desk.threads.get(threadId)!.hostId = 'moved';
  await expect(control('enable')).rejects.toThrow('another checkout');
});

it('retries configuration safely, routes direct runs through the service, and synchronizes one tagged notice', async () => {
  const { desk, control, owner, b, get, drop, wire, commands } = await setup();
  await control('enable');
  drop('configure');
  await expect(
    desk.service.addRoutine(b.id, { name: 'Alarm', kind: 'reminder', prompt: 'Check mail', cron: '0 * * * *' })
  ).rejects.toThrow('confirm');
  expect((await get()).autonomy?.needsSync).toBe(true);
  await control('sync');
  expect((await owner()).routines).toHaveLength(1);
  await desk.service.updateRoutine(b.id, 'alarm', { prompt: 'Check the new build' });
  expect((await owner()).routines[0]?.prompt).toBe('Check the new build');
  expect(await desk.service.runRoutine(b.id, 'alarm')).toEqual({ threadId: 'd1' });
  const manual = wire.find((row) => row.action === 'run')!;
  await commands.receive(manual);
  expect((await owner()).resident?.notices).toHaveLength(1);
  await control('sync');
  expect(desk.post).toHaveBeenCalledOnce();
  await desk.service.removeRoutine(b.id, 'alarm');
  expect((await owner()).routines).toHaveLength(0);
  await expect(
    commands.receive({ ...manual, payload: { requestId: randomUUID(), routineId: 'unknown' } })
  ).rejects.toThrow();
});

it('supports scoped assignments, offline pages and a stopped-service relaunch without changing the machine', async () => {
  const { client, desk, health, remote, b, get, control, wire, drop } = await setup();
  const call = (method: string, args: object = {}) => desk.harness.callRpc(method, { bot: b.id, ...args });
  expect(await call('autonomyStatus')).toMatchObject({ status: 'ready', eligible: true });
  const binding = (await client.status(b)).binding;
  await expect(call('autonomyControl', { action: 'enable' })).rejects.toThrow();
  await call('desktop.autonomyControl', { action: 'enable', binding });
  await expect(call('desktop.autonomyControl', { action: 'disable', binding })).rejects.toThrow();
  const request = {
    requestId: randomUUID(),
    message: 'Review the release',
    binding: (await client.status(await get())).binding
  };
  drop('task');
  await expect(call('desktop.autonomyTask', request)).rejects.toThrow('confirm');
  const recovered = await client.status(await get());
  expect(recovered.pendingTask).toEqual({ requestId: request.requestId, message: request.message });
  await expect(call('desktop.autonomyTask', request)).rejects.toThrow('confirm');
  const task = (await call('desktop.autonomyTask', { ...request, binding: recovered.binding })) as { threadId: string };
  expect(remote.spawns).toHaveLength(1);
  await expect(client.task(b.id, request.requestId, 'Changed')).rejects.toThrow('confirm');
  await control('sync');
  await control('sync');
  expect(desk.post).toHaveBeenCalledOnce();
  expect([...desk.delivered.values()][0]?.text).toBe('**Remote task**\nResult');
  const list = () => call('monitorThreads', { source: 'owner', limit: 20 });
  const read = () => call('monitorThread', { source: 'owner', threadId: task.threadId, limit: 30 });
  expect(await list()).toMatchObject({ rows: [{ kind: 'topic', threadId: task.threadId }], cached: false });
  expect(await read()).toMatchObject({ rows: [{ seq: 2, role: 'assistant', text: 'Result' }] });
  health.status = 'stopped';
  expect(await call('autonomyStatus')).toMatchObject({ status: 'stopped' });
  expect(await list()).toMatchObject({ cached: true });
  expect(await read()).toMatchObject({ cached: true });
  await expect(call('monitorThread', { source: 'owner', threadId: 'foreign' })).rejects.toThrow('confirm');
  expect(await control('relaunch')).toMatchObject({ status: 'ready' });
  expect(wire.filter((r) => r.action === 'task')).toHaveLength(3);
  desk.target.connected = false;
  expect(await client.status(await get())).toMatchObject({ status: 'offline' });
  expect(await list()).toMatchObject({ cached: true });
  desk.target.connected = true;
  health.ownerId = randomUUID();
  expect(await client.status(await get())).toMatchObject({ status: 'changed' });
  await expect(control('disable')).rejects.toThrow('connected');
  expect((await get()).autonomy?.phase).toBe('active');
});

it('refuses an ineligible target and hides owner internals in invalid responses', async () => {
  const { client, desk, b, control, health, get } = await setup();
  expect(await client.status({ ...b, isHelper: true })).toMatchObject({ eligible: false });
  desk.project.local = true;
  expect(await client.status(await get())).toMatchObject({ status: 'local' });
  await expect(control('enable')).rejects.toThrow('ready');
  desk.project.local = false;
  health.status = 'uninstalled';
  expect(await client.status(b)).toMatchObject({ status: 'uninstalled' });
  health.status = 'bad';
  expect(await client.status(b)).toMatchObject({ status: 'unavailable' });
  await expect(control('delete')).rejects.toThrow('invalid');
  await expect(client.read(b.id, 'thread', { source: 'other' })).rejects.toThrow('invalid');
  expect(() => checkedPage('thread', { rows: [{ seq: 1, role: 'tool', text: 'secret' }] })).toThrow();
  expect(() => checkedPage('threads', { rows: [{ threadId: 'bogus', kind: 'bad', status: 'active' }] })).toThrow();
  expect(() => checkedPage('threads', { rows: 'bad' })).toThrow();
});

it('rejects unsafe topic grants and duplicate definitions, and bounds the durable result queue', async () => {
  const { b } = await setup();
  const auth = { ownerId: randomUUID(), linkHash: keyHash('test'), generation: '1' };
  const target = { projectId: 'x', hostId: 'y', botInstanceId: b.instanceId! };
  const cfg = {
    ...configuration(b),
    routines: [{ id: 'one', name: 'one', cron: '0 * * * *', enabled: true, prompt: 'test' }]
  };
  expect(() =>
    provisionReplica({ ...cfg, routines: [...cfg.routines, ...cfg.routines] }, undefined, auth, target, at)
  ).toThrow();
  expect(() =>
    provisionReplica(
      { ...cfg, routines: [{ ...cfg.routines[0], topicId: 't', execution: { permissionMode: 'wild' } }] },
      undefined,
      auth,
      target,
      at
    )
  ).toThrow();
  const replica = provisionReplica(cfg, undefined, auth, target, at);
  for (let i = 0; i < 150; i++) queueNotice(replica, 'notice ' + i);
  expect(replica.resident?.notices).toHaveLength(100);
  expect(replica.resident?.sequence).toBe(150);
});

it('reuses the desktop manual run id across an ambiguous response and server restart', async () => {
  const { desk, drop, control, b, wire, owner } = await setup();
  await desk.service.addRoutine(b.id, { name: 'Alarm', kind: 'reminder', prompt: 'Hello again', cron: '0 * * * *' });
  await control('enable');
  drop('run');
  await expect(desk.service.runRoutine(b.id, 'alarm')).rejects.toThrow('confirm');
  const next = desk.runtime();
  await next.store.warm();
  next.service.autonomy = new Autonomy(desk.zcc, next.service, next.history);
  await next.service.runRoutine(b.id, 'alarm');
  const keys = wire.filter((r) => r.action === 'run').map((r) => (r.payload as { requestId: string }).requestId);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toEqual(keys[1]);
  expect((await owner()).resident?.notices).toHaveLength(1);
  await next.service.runRoutine(b.id, 'alarm');
  expect((await owner()).resident?.notices).toHaveLength(2);
});

it('keeps a missing delivery private and permits recovery and disable after deletion', async () => {
  const { desk, remote, b, get, control, owner } = await setup();
  await control('enable');
  const saved = await owner();
  await remote.store.changeInstance(saved, (row) => {
    queueNotice(row, 'Deleted Home result');
    row.resident!.destinations.earlier = 'forgotten';
    queueNotice(row, 'Private old topic', 'earlier');
  });
  desk.threads.delete((await get()).mainThreadId!);
  await expect(control('sync')).resolves.toMatchObject({ undelivered: 2 });
  expect(desk.delivered.size).toBe(0);
  await control('disable');
  expect((await get()).autonomy).toBeUndefined();
});

it('only clears an unconfirmed run with the current signed review binding and never dispatches on review', async () => {
  const { desk, drop, b, control, owner, get, client } = await setup();
  await desk.service.addRoutine(b.id, { name: 'Alarm', kind: 'reminder', prompt: 'Stand up', cron: '0 * * * *' });
  const previous = await control('enable');
  drop('run');
  await expect(desk.service.runRoutine(b.id, 'alarm')).rejects.toThrow('confirm');
  const status = await client.status(await get());
  expect(status.pendingManual).toEqual(['Alarm']);
  const review = (binding?: string) =>
    desk.harness.callRpc('desktop.autonomyControl', { bot: b.id, action: 'review', binding });
  await expect(review(previous.binding)).rejects.toThrow();
  await expect(review(status.binding)).resolves.toMatchObject({ pendingManual: [] });
  expect((await owner()).resident?.manual).toHaveLength(1);
  await expect(review(status.binding)).rejects.toThrow();
});

it('keeps the same bot in a different authorized Project separate after deactivation', async () => {
  const { control, owner, commands, remote, wire, b } = await setup();
  await control('enable');
  const old = await owner();
  await control('disable');
  const previous = wire[0]!;
  remote.project.id = 'another-checkout';
  const enable = { ...previous, projectId: remote.project.id, generation: '2' };
  await expect(commands.receive(enable)).resolves.toMatchObject({ active: true, generation: '2' });
  expect((await owner()).id).not.toEqual(old.id);
  expect((await owner()).mainThreadId).toBeUndefined();
  await expect(commands.receive({ ...enable, action: 'disable', payload: {} })).resolves.toMatchObject({
    active: false
  });
  expect((await remote.store.get(old.id))?.instanceId).toBe(b.instanceId);
});

it('rechecks native environment paths before enabling and sends only trusted checkout assertions', async () => {
  const { desk, control, b, wire } = await setup();
  const t = await desk.service.createTopic(b.id, randomUUID(), 'Earlier');
  desk.threads.get(t.threadId)!.environmentId = 'earlier';
  await desk.store.addRoutine(b.id, { name: 'Daily', runAt: when, prompt: 'Check' }, t.threadId, {
    hostId: 'ssh',
    projectId: desk.project.id,
    providerId: 'codex',
    permissionMode: 'auto',
    environment: { kind: 'reuse', environmentId: 'earlier' }
  });
  const lookup = vi.spyOn(desk.zcc.sdk.environments, 'get');
  lookup.mockImplementation(async ({ environmentId }) => ({
    id: environmentId,
    hostId: 'ssh',
    projectId: desk.project.id,
    path: environmentId === 'earlier' ? '/old/checkout' : '/new/checkout'
  }));
  await expect(control('enable')).rejects.toThrow('another checkout');
  expect(wire).toHaveLength(0);
  lookup.mockRestore();
  await control('enable');
  expect(wire[0]?.payload).toMatchObject({
    checkout: '/srv/checkout',
    routines: [{ execution: { checkout: '/srv/checkout', permissionMode: 'auto' } }]
  });
});

it('survives a lost assignment response and restart with a single retry and an explicit signed clear', async () => {
  const { desk, remote, b, client, control, get, drop, before, wire } = await setup();
  const active = await control('enable');
  const id = randomUUID();
  const prompt = 'Check the count. password=example-passphrase';
  drop('task');
  await expect(client.task(b.id, id, prompt, active.binding)).rejects.toThrow('confirm');
  const restarted = desk.runtime();
  await restarted.store.warm();
  const resumed = new Autonomy(desk.zcc, restarted.service, restarted.history);
  const status = await resumed.status(await restarted.service.requireBot(b.id));
  expect(status.pendingTask).toEqual({ requestId: id, message: 'Check the count. password=[redacted]' });
  expect(status.binding).not.toBe(active.binding);
  await expect(resumed.task(b.id, randomUUID(), prompt, status.binding)).rejects.toThrow();
  await expect(resumed.task(b.id, id, 'Changed', status.binding)).rejects.toThrow();
  await expect(resumed.control(b.id, 'disable', status.binding)).rejects.toThrow('Review');
  await expect(resumed.task(b.id, id, status.pendingTask!.message, status.binding)).resolves.toMatchObject({ threadId: 'o1' });
  expect(remote.spawns).toHaveLength(1);
  const ready = await resumed.status(await get());
  expect(ready.pendingTask).toBeUndefined();
  before('task');
  await expect(resumed.task(b.id, randomUUID(), 'Other work', ready.binding)).rejects.toThrow();
  const review = await resumed.status(await get());
  await expect(resumed.control(b.id, 'clearTask', status.binding)).rejects.toThrow();
  await expect(resumed.control(b.id, 'clearTask', review.binding)).resolves.toMatchObject({ pendingTask: undefined });
  expect(wire.filter((row) => row.action === 'task')).toHaveLength(3);
  expect(remote.spawns).toHaveLength(1);
});

it('rediscovers an interrupted assignment receipt after a page of newer threads and posts it once', async () => {
  const { remote, desk, b, client, control, owner } = await setup();
  await control('enable');
  const bind = vi.spyOn(remote.store, 'bindTopic').mockRejectedValueOnce(new Error('lost after spawn'));
  await expect(client.task(b.id, randomUUID(), 'An important check')).rejects.toThrow('confirm');
  expect((await owner()).resident?.tasks[0]?.threadId).toBeUndefined();
  bind.mockRestore();
  const receipt = [...remote.threads.values()][0]!;
  const list = vi.spyOn(remote.zcc.sdk.threads, 'list')
    .mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => ({
      ...receipt, id: 'foreign-' + i, createdAt: at + 100 - i, originPluginId: 'different'
    })))
    .mockResolvedValueOnce([receipt]);
  await control('sync');
  expect(desk.delivered.size).toBe(0);
  await control('sync');
  expect(list.mock.calls[1]?.[0]).toMatchObject({ order: 'desc', before: { createdAt: at + 1, id: 'foreign-99' } });
  await control('sync');
  expect((await owner()).resident?.tasks).toMatchObject([{ threadId: receipt.id, delivered: true }]);
  expect(remote.spawns).toHaveLength(1);
  expect(desk.delivered.size).toBe(1);
});

it('carries a deferred occurrence across configuration and handoff, and clears it after a pause', async () => {
  const { desk, remote, control, b, owner, get } = await setup();
  await desk.service.addRoutine(b.id, { name: 'Daily', cron: '0 * * * *', prompt: 'Check' });
  await control('enable');
  await remote.store.waitForMachine((await owner()).id, 'daily', at);
  await desk.service.addRoutine(b.id, { name: 'Extra', prompt: 'Check two', runAt: when });
  const waiting = async () => (await get()).routines.find(row => row.id === 'daily')!.waitingForMachineAt;
  expect(await waiting()).toBe(at);
  await control('disable');
  expect(await waiting()).toBe(at);
  await control('enable');
  await desk.service.updateRoutine(b.id, 'daily', { enabled: false });
  expect(await waiting()).toBeUndefined();
  expect((await owner()).routines.find(row => row.id === 'daily')!.waitingForMachineAt).toBeUndefined();
});

it('counts an archived topic once, delivers the next result and allows disabling', async () => {
  const { desk, remote, control, b, owner } = await setup();
  const topic = await desk.service.createTopic(b.id, randomUUID(), 'Retired');
  await control('enable');
  desk.threads.get(topic.threadId)!.archivedAt = at;
  await remote.store.changeInstance(await owner(), row => {
    row.resident!.destinations.first = topic.threadId;
    queueNotice(row, 'Private topic result', 'first');
    queueNotice(row, 'Home result');
  });
  await expect(control('sync')).resolves.toMatchObject({ undelivered: 1 });
  await control('disable');
  expect([...desk.delivered.values()].map(row => row.text)).toEqual(['Home result']);
});

it('never replays a manual run after its receipt ages out', async () => {
  const { desk, remote, b, control, owner, drop } = await setup();
  for (const name of ['Early', 'Later']) {
    await desk.service.addRoutine(b.id, { name, kind: 'reminder', prompt: 'Check', cron: '0 * * * *' });
  }
  await control('enable');
  const launches = vi.spyOn(remote.service, 'runRoutine').mockResolvedValue({ threadId: 'result' });
  drop('run');
  await expect(desk.service.runRoutine(b.id, 'early')).rejects.toThrow('confirm');
  for (let i = 0; i < 100; i++) await desk.service.runRoutine(b.id, 'later');
  expect((await owner()).resident?.manual).toHaveLength(100);
  await expect(desk.service.runRoutine(b.id, 'early')).rejects.toThrow('confirm');
  expect(launches).toHaveBeenCalledTimes(101);
});

it('rechecks pending starts after a configuration change waits for the scheduling lock', async () => {
  const { desk, b, control, remote, owner, commands, wire } = await setup();
  await desk.service.addRoutine(b.id, { name: 'Daily', cron: '0 * * * *', prompt: 'Check' });
  await control('enable');
  const row = await owner();
  const start = wire[0]!;
  const lock = vi.spyOn(remote.service, 'withScheduleLock');
  const configure = {
    ...start, action: 'configure', payload: { ...(start.payload as object), revision: 2, routines: [] }
  };
  let response: Promise<unknown>;
  await remote.service.withScheduleLock(row.id, async () => {
    response = commands.receive(configure);
    await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(2));
    await remote.store.claimOccurrence(row.id, 'daily', { key: 'pending', at, dueAt: at });
  });
  await expect(response!).rejects.toThrow('pending routine');
  expect((await owner()).routines[0]?.pendingClaim?.key).toBe('pending');
});

it('checks a Project-default Home provider before freezing desktop scheduling', async () => {
  const { desk, b, health, control, get, wire } = await setup();
  await desk.store.changeInstance(b, row => { delete row.providerId; });
  health.providerIds = ['other'];
  await expect(control('enable')).rejects.toThrow('Home and topic providers');
  expect((await get()).autonomy).toBeUndefined();
  expect(await desk.zcc.storage.kv.list('owner-key:')).toEqual([]);
  expect(wire).toHaveLength(0);
  health.providerIds = ['codex'];
  await expect(control('enable')).resolves.toMatchObject({ phase: 'active' });
});

it('keeps desktop program routines on their original machine when a remote owner is ready', async () => {
  const { client, b, wire } = await setup();
  const status = await client.status({
    ...b,
    routines: [{
      kind: 'program', id: 'local', name: 'Local', cron: '0 * * * *',
      enabled: true, code: 'return 1', prompt: ''
    }]
  });
  expect(status).toMatchObject({ eligible: false, status: 'unavailable', reason: expect.stringContaining('Code Mode') });
  expect(wire).toHaveLength(0);
});

it('requires an available server provider and fails closed when inventory is unavailable', async () => {
  const { runsOnServer } = await import('./execution-target.js');
  const { desk } = await setup();
  const list = vi.spyOn(desk.zcc.sdk.providers, 'list').mockRejectedValueOnce(new Error('offline'));
  expect(await runsOnServer(desk.zcc.sdk, undefined)).toBe(false);
  expect(list).not.toHaveBeenCalled();
  expect(await runsOnServer(desk.zcc.sdk, 'remote')).toBe(false);
  list.mockResolvedValue([
    { id: 'remote', available: true, placement: 'server' },
    { id: 'inactive', available: false, placement: 'server' },
    { id: 'local', available: true },
  ]);
  expect(await runsOnServer(desk.zcc.sdk, 'remote')).toBe(true);
  expect(await runsOnServer(desk.zcc.sdk, 'inactive')).toBe(false);
  expect(await runsOnServer(desk.zcc.sdk, 'local')).toBe(false);
});
