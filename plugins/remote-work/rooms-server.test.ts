import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import type { PluginApprovalRequest } from '@zana-ai/zcc-plugin-sdk/server';
import { registerRooms, type Room, type RoomSnapshot } from './rooms-server.js';

afterEach(() => {
  vi.restoreAllMocks();
});
function setup() {
  const getThread = vi.fn(async ({ threadId }: { threadId: string }) => ({
    id: threadId,
    projectId: 'local',
    title: 'Private title',
    visibility: 'visible',
    hostId: 'local',
    environmentId: null,
    status: 'idle',
    providerId: 'fake'
  }));
  const { zcc, harness } = createFakePluginHost({ pluginId: 'remote-work', getThread });
  const address = { projectId: 'local', target: 'worker' };
  const secret = 'zrw_' + 'a'.repeat(64);
  const settings = { teamClient: JSON.stringify({ project: 'local', grants: [{ target: 'worker', secret }] }) };
  zcc.sdk.projects.list = async () => [{ id: 'local', name: 'Reports' }];
  const grantId = randomUUID();
  const me: RoomSnapshot['people'][number] = {
    userId: 'me',
    grantId,
    name: 'Alex',
    scope: 'run'
  };
  const actor = {
    userId: me.userId,
    grantId,
    scope: 'run',
    people: [me, { ...me, grantId: randomUUID(), userId: 'sam', name: 'Sam' }],
    clientProject: 'local',
    target: 'worker',
    expires: Date.now() + 60000,
    projectId: randomUUID(),
    audience: randomUUID(),
    revision: 'a'.repeat(64),
    execution: true,
    machineAccess: true,
    used: 1,
    dailyLimit: 5
  };
  const id = randomUUID();
  const room: Room = {
    id,
    title: 'Reports',
    driver: 'me',
    owner: 'me',
    run: randomUUID(),
    phase: 'running',
    previews: [],
    unread: false,
    queue: [],
    version: 3,
    events: [],
    nextBefore: null,
    viewing: ['me'],
    members: [
      {
        ...me,
        self: true,
        parallel: false,
        controls: [],
        canEditControls: false,
        canClearControls: false,
        canEditParallel: false,
        needsMachineAccess: false
      }
    ]
  };
  const addMember = () => {
    const peer = { ...room.members[0], ...actor.people[1], self: false };
    room.members.push(peer);
    return peer;
  };
  const writes: unknown[] = [];
  const responses = new Map<string, () => Response>();
  const actions: string[] = [];
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    const { command } = JSON.parse(String(init?.body));
    actions.push(command.action);
    const override = responses.get(command.action);
    if (override) return override();
    if (command.action === 'people') return Response.json(actor);
    if (command.action === 'list') return Response.json({ threads: [room] });
    if (command.action === 'follow') return new Response(null, { status: 503 });
    if (command.action === 'open') return Response.json(room);
    if (command.action === 'history') return Response.json({ events: [], nextBefore: null });
    writes.push(command);
    return Response.json({ id: command.id ?? command.requestId, requestId: command.requestId });
  });
  const abort = new AbortController();
  registerRooms(zcc, async () => settings, abort.signal);
  const rpc = (method: string, args?: unknown) => harness.callRpc('rooms.' + method, args);
  const request = (action = 'comment', fields: object = { text: 'Reviewed' }) => ({
    ...address,
    grantId,
    command: { id, version: 3, requestId: randomUUID(), action, ...fields }
  });
  const create = (fields: object = {}) => ({
    ...address,
    grantId,
    command: { action: 'create', requestId: randomUUID(), title: 'Weekly report', ...fields }
  });
  const review = async (args: object) => (await rpc('review', args)) as PluginApprovalRequest;
  const approve = async (args: object) => harness.approve((await review(args)).binding);
  return {
    create,
    getThread,
    responses,
    actions,
    addMember,
    address,
    secret,
    settings,
    actor,
    room,
    id,
    request,
    review,
    approve,
    rpc,
    fetcher,
    zcc,
    harness,
    writes,
    abort
  };
}

it('limits the tab and network to registered, explicitly configured team destinations', async () => {
  const { rpc, secret, harness, settings, address, zcc, fetcher } = setup();
  const tab = harness.projectTabAvailability[0];
  const check = (projectId: string) => tab.evaluate({ projectId } as Parameters<typeof tab.evaluate>[0]);
  expect(await check('local')).toMatchObject({ available: true });
  expect(await check('other')).toMatchObject({ available: false });
  expect(await rpc('link')).toEqual({ projectId: 'local', name: 'Reports', targets: ['worker'], hasDevice: false });
  for (const bad of [{ projectId: 'foreign' }, { target: 'another' }, { port: 3000 }])
    await expect(rpc('read', { ...address, ...bad })).rejects.toThrow();
  zcc.sdk.projects.list = async () => [];
  expect(await rpc('link')).toBeNull();
  expect(await check('local')).toMatchObject({ available: false });
  for (const value of [
    '{',
    JSON.stringify({ project: 'local', secret }),
    settings.teamClient.replace(secret, 'rw1.' + 'a'.repeat(64))
  ]) {
    settings.teamClient = value;
    expect(await check('local')).toMatchObject({ available: false });
    await expect(rpc('read', address)).rejects.toThrow('Configure a team client');
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it('sanitizes list, falls back on missing previews, rechecks identity and clears revoked access', async () => {
  const { rpc, secret, room, address, id, actor, abort } = setup();
  const state = await rpc('read', { ...address, id });
  expect(state).toMatchObject({ room: { id, previews: [] }, canRun: true });
  expect(JSON.stringify(state)).not.toContain(secret);
  await expect(rpc('read', { ...address, id, before: 2, grantId: randomUUID() })).rejects.toThrow('Team account changed');
  expect(await rpc('read', { ...address, id, before: 2, grantId: actor.grantId })).toEqual({
    events: [],
    nextBefore: null
  });
  room.members[0].self = false;
  await expect(rpc('read', { ...address, id })).rejects.toThrow('Shared thread changed');
  actor.expires = 0;
  await expect(rpc('read', address)).rejects.toThrow('Invalid team session');
  abort.abort();
  await expect(rpc('read', address)).rejects.toThrow('Team client changed');
});

it('requires exact single-use approval and checks the grant, shared thread, recipient, run and request before sending', async () => {
  const { rpc, room, writes, request, approve, review, actor, settings } = setup();
  const original = request();
  const token = await approve(original);
  const execute = (request: object, signature = token) => rpc('execute', { request, token: signature });
  await expect(execute({ ...original, command: { ...original.command, text: 'Edited' } })).rejects.toThrow();
  await expect(review({ ...original, grantId: randomUUID() })).rejects.toThrow('Team account changed');
  await expect(review(request('withdraw', {}))).rejects.toThrow('Unsupported');
  await expect(review(request('share', { userId: 'other' }))).rejects.toThrow('Member changed');
  await expect(review(request('restrict', { userId: 'sam', run: randomUUID() }))).rejects.toThrow('Run changed');
  await expect(review(request('comment', { text: 'x'.repeat(201) }))).rejects.toThrow('200');
  room.version++;
  await expect(execute(original)).rejects.toThrow('Shared thread changed');
  room.version--;
  const fresh = await approve(original);
  await execute(original, fresh);
  await expect(execute(original, fresh)).rejects.toThrow();
  const next = request();
  const prior = await approve(next);
  settings.teamClient = settings.teamClient.replace('a'.repeat(64), 'b'.repeat(64));
  await expect(execute(next, prior)).rejects.toThrow();
  actor.grantId = actor.people[0].grantId = randomUUID();
  await expect(review(original)).rejects.toThrow('Team account changed');
  expect(writes).toEqual([original.command]);
});

it('shows who receives access, what changes, and which work can incur charges', async () => {
  const { room, request, review, secret, addMember } = setup();
  const member = { userId: 'sam' };
  const live = { ...member, run: room.run };
  const share = await review(request('share', member));
  expect(share.summary).toContain('previous');
  expect(share.details).toContain('Sam');
  expect(share.confirmLabel).toBe('Share thread');
  expect(JSON.stringify(share)).not.toContain(secret);
  const peer = addMember();
  expect((await review(request('unshare', member))).summary).toContain('revokes');
  expect((await review(request('stop', {}))).summary).toContain('clears');
  expect((await review(request('queue', { text: 'Next' }))).summary).toContain('charges');
  peer.canEditControls = true;
  const controls = await review(request('set-controls', { ...live, controls: ['answer', 'approve', 'steer'] }));
  expect(controls.binding.targetLabel).toContain('answer questions, decide approvals, steer the agent');
  expect(controls.details).toContain('Sam');
  peer.controls = ['answer'];
  peer.canClearControls = true;
  expect((await review(request('restrict', live))).title).toBe('Clear run controls');
  room.machine = { state: 'ready', retired: false, canDrive: true };
  peer.canEditParallel = true;
  expect((await review(request('invite-peer', live))).summary).toContain('billable');
  peer.parallel = true;
  expect((await review(request('remove-peer', live))).summary).toContain('stops');
  room.phase = 'succeeded';
  expect((await review(request('run-machine', { text: 'Start' }))).summary).toContain('charges');
  delete room.machine;
  expect((await review(request('send', { text: 'Start' }))).summary).toContain('charges');
});

it('signs the title, named recipient and entire 200-character handoff in one create approval', async () => {
  const { actor, create, review, rpc, harness, writes, secret } = setup();
  const text = 'A'.repeat(199) + 'Z';
  const request = create({ userId: 'sam', text });
  const approval = await review(request);
  expect(approval).toMatchObject({
    title: 'Share thread',
    confirmLabel: 'Share thread',
    binding: { action: 'rooms.create', target: request.command.requestId, subject: text }
  });
  expect(approval.binding.targetLabel).toContain(request.command.title);
  expect(approval.binding.targetLabel).toContain('sam');
  expect(approval.details).toContain('Sam');
  expect(approval.summary).toMatch(/Sam.*no private history/i);
  expect(JSON.stringify(approval)).not.toContain(secret);
  const execute = (change: object) =>
    rpc('execute', {
      request: { ...request, command: { ...request.command, ...change } },
      token: harness.approve(approval.binding)
    });
  await expect(execute({ title: 'Another title' })).rejects.toThrow('Review required');
  await expect(execute({ text: text.slice(0, 199) + 'X' })).rejects.toThrow('Review required');
  const original = actor.people[1].grantId;
  actor.people[1].grantId = randomUUID();
  await expect(execute({})).rejects.toThrow('Review required');
  actor.people[1].grantId = original;
  await expect(execute({})).resolves.toEqual({ id: request.command.requestId, requestId: request.command.requestId });
  expect(writes).toEqual([request.command]);
});

it('handles no note, no recipient, and long names without exceeding the host approval limits', async () => {
  const { actor, create, review } = setup();
  expect((await review(create())).title).toBe('Create shared thread');
  expect((await review(create({ userId: 'sam' }))).binding.subject).toContain('sam');
  const title = 'T'.repeat(120);
  const name = 'N'.repeat(128);
  const userId = 'U'.repeat(128);
  Object.assign(actor.people[1], { name, userId });
  const result = await review(create({ title, userId, text: 'Handoff' }));
  expect(result.binding.targetLabel).toContain(userId);
  expect(JSON.stringify(result.binding)).toContain(title);
  expect(result.details).toEqual(expect.arrayContaining([title, name]));
  for (const value of [result.binding.targetLabel, result.binding.subject, result.binding.target])
    expect(value.length).toBeLessThanOrEqual(200);
  expect(result.details?.every((line) => line.length <= 240)).toBe(true);
});

it('rejects an orphan note, an oversized handoff, a self-share, an unknown recipient and any private transcript', async () => {
  const { create, review, writes, actions } = setup();
  for (const fields of [
    { text: 'Orphan' },
    { userId: 'sam', text: 'a'.repeat(201) },
    { userId: 'sam', history: ['secret'] },
    { action: 'create-machine', userId: 'sam' },
    { userId: 'sam', text: '   ' }
  ])
    await expect(review(create(fields))).rejects.toThrow();
  expect(actions).toEqual([]);
  for (const userId of ['me', 'other']) await expect(review(create({ userId }))).rejects.toThrow('Member changed');
  expect(writes).toEqual([]);
});

it('refuses an ambiguous roster, a different destination, and inconsistent self or member grants', async () => {
  const { actor, address, id, responses, rpc, actions, room, addMember } = setup();
  for (const patch of [
    { clientProject: 'elsewhere' },
    { target: 'another' },
    { scope: 'review' },
    { people: [] },
    { people: [...actor.people, { ...actor.people[1], grantId: randomUUID() }] },
    { people: [...actor.people, { ...actor.people[1], userId: 'other' }] }
  ]) {
    responses.set('people', () => Response.json({ ...actor, ...patch }));
    await expect(rpc('read', address)).rejects.toThrow('Invalid team session');
  }
  expect(new Set(actions)).toEqual(new Set(['people']));
  responses.delete('people');
  const peer = addMember();
  peer.self = true;
  await expect(rpc('read', { ...address, id })).rejects.toThrow('Shared thread changed');
  peer.self = false;
  peer.grantId = randomUUID();
  await expect(rpc('read', { ...address, id })).rejects.toThrow('Shared thread changed');
  room.members.pop();
  room.viewing.push('sam');
  await expect(rpc('read', { ...address, id })).rejects.toThrow('Shared thread changed');
});

it('rejects crossed responses, duplicate entries and unauthorized previews without retrying open', async () => {
  const { address, id, room, actions, responses, rpc, secret } = setup();
  responses.set('list', () => Response.json({ grantId: randomUUID(), threads: [room] }));
  await expect(rpc('read', address)).rejects.toThrow('Team account changed');
  responses.set('list', () => Response.json({ threads: [room, room] }));
  await expect(rpc('read', address)).rejects.toThrow('Invalid shared thread list');
  responses.delete('list');
  for (const patch of [{ id: randomUUID() }, { version: 1 }, { title: 'Other' }, { members: [] }, { queue: [randomUUID()] }]) {
    responses.set('follow', () => Response.json({ ...room, ...patch }));
    await expect(rpc('read', { ...address, id })).rejects.toThrow('Shared thread changed');
  }
  for (const status of [401, 403, 409, 200]) {
    responses.set('follow', () => new Response(secret, { status }));
    await expect(rpc('read', { ...address, id })).rejects.toThrow(/^Shared thread request failed$/);
  }
  expect(actions).not.toContain('open');
  responses.set('follow', () => Response.json({ ...room, previews: ['working'], secret }));
  const state = await rpc('read', { ...address, id });
  expect(state).toMatchObject({ room: { previews: ['working'] } });
  expect(JSON.stringify(state)).not.toContain(secret);
});

it('gates history on current membership, thread ID, increasing event sequence and cursor', async () => {
  const { address, actor, id, room, responses, rpc, actions } = setup();
  const read = (before = 3) => rpc('read', { ...address, grantId: actor.grantId, id, before });
  const event = { seq: 2, at: 1, actor: 'me', action: 'comment' };
  await expect(read(100)).rejects.toThrow('history changed');
  expect(actions).not.toContain('history');
  for (const patch of [{ id: randomUUID() }, { events: [{ ...event, seq: 3 }] }, { events: [event, event] }, { nextBefore: 1 }]) {
    responses.set('history', () => Response.json({ events: [event], nextBefore: null, ...patch }));
    await expect(read()).rejects.toThrow('changed');
  }
  responses.set('history', () => Response.json({ events: [event], nextBefore: 2 }));
  await expect(read()).resolves.toEqual({ events: [event], nextBefore: 2 });
  room.members.length = 0;
  actions.length = 0;
  await expect(read()).rejects.toThrow('Shared thread changed');
  expect(actions).not.toContain('history');
});

it('discards in-flight snapshots after a team grant or client change', async () => {
  const { actor, address, id, room, responses, rpc, settings, actions } = setup();
  responses.set('list', () => {
    actor.grantId = actor.people[0].grantId = randomUUID();
    return Response.json({ threads: [room] });
  });
  await expect(rpc('read', address)).rejects.toThrow('Team account changed');
  responses.set('list', () => {
    settings.teamClient = settings.teamClient.replace('worker', 'another');
    return Response.json({ threads: [room] });
  });
  await expect(rpc('read', { ...address, id })).rejects.toThrow('Team client changed');
  expect(actions).not.toContain('follow');
});

it('reserves sharing for the owner and refuses duplicates, absent members and removing the driver', async () => {
  const { room, request, review, addMember } = setup();
  const share = request('share', { userId: 'sam' });
  const remove = request('unshare', { userId: 'sam' });
  room.owner = 'other';
  await expect(review(share)).rejects.toThrow('unavailable');
  room.owner = 'me';
  await expect(review(remove)).rejects.toThrow('unavailable');
  addMember();
  await expect(review(share)).rejects.toThrow('unavailable');
  room.driver = 'sam';
  await expect(review(remove)).rejects.toThrow('unavailable');
  await expect(review(request('stop', {}))).rejects.toThrow('unavailable');
  room.version = 999;
  await expect(review({ ...request(), command: { ...request().command, version: 999 } })).rejects.toThrow('unavailable');
});

it('allows review-only comments but blocks creation, execution and invalid machine or queue actions', async () => {
  const { actor, room, request, review, create } = setup();
  const machine = create({ action: 'create-machine' });
  actor.scope = room.members[0].scope = actor.people[0].scope = 'review';
  expect((await review(request())).summary).toContain('shared thread');
  await expect(review(create({ userId: 'sam' }))).rejects.toThrow('unavailable');
  await expect(review(request('stop', {}))).rejects.toThrow('unavailable');
  actor.scope = room.members[0].scope = actor.people[0].scope = 'run';
  actor.machineAccess = false;
  await expect(review(machine)).rejects.toThrow('unavailable');
  actor.machineAccess = true;
  expect((await review(machine)).title).toMatch(/shared thread/);
  const send = request('send', { text: 'Go' });
  const queue = request('queue', { text: 'Later' });
  const queueMachine = request('queue-machine', { text: 'Later' });
  const dequeue = request('dequeue', {});
  await expect(review(send)).rejects.toThrow('unavailable');
  await expect(review(queueMachine)).rejects.toThrow('unavailable');
  await expect(review(dequeue)).rejects.toThrow('unavailable');
  room.queue = Array.from({ length: 8 }, () => randomUUID());
  room.queued = room.queue[0];
  await expect(review(queue)).rejects.toThrow('unavailable');
  expect((await review(dequeue)).title).toContain('Remove next');
  room.queue = [];
  delete room.queued;
  room.phase = 'failed';
  await expect(review(queue)).rejects.toThrow('unavailable');
  await expect(review(request('stop', {}))).rejects.toThrow('unavailable');
  actor.execution = false;
  await expect(review(send)).rejects.toThrow('unavailable');
  actor.execution = true;
  room.phase = 'waiting';
  room.machine = { state: 'ready', canDrive: false, retired: false };
  await expect(review(queueMachine)).rejects.toThrow('unavailable');
  room.machine.canDrive = true;
  expect((await review(queueMachine)).title).toContain('Queue');
  room.machine.retired = true;
  await expect(review(queueMachine)).rejects.toThrow('unavailable');
});

it('blocks pending handoffs and missing or stale per-member controls', async () => {
  const { responses, room, request, review, addMember } = setup();
  responses.set('open', () => Response.json({ ...room, offer: { to: 'sam' } }));
  await expect(review(request('queue', { text: 'Go' }))).rejects.toThrow('handoff');
  responses.delete('open');
  const live = { userId: 'sam', run: room.run };
  const edit = request('set-controls', { ...live, controls: ['approve'] });
  await expect(review(edit)).rejects.toThrow('unavailable');
  const peer = addMember();
  await expect(review(edit)).rejects.toThrow('unavailable');
  await expect(review(request('restrict', live))).rejects.toThrow('unavailable');
  peer.canEditControls = true;
  peer.needsMachineAccess = true;
  await expect(review(edit)).rejects.toThrow('unavailable');
  peer.needsMachineAccess = false;
  peer.canEditParallel = true;
  await expect(review(request('invite-peer', live))).rejects.toThrow('unavailable');
  room.machine = { state: 'ready', canDrive: true, retired: false };
  await expect(review(request('remove-peer', live))).rejects.toThrow('unavailable');
  peer.parallel = true;
  await expect(review(request('invite-peer', live))).rejects.toThrow('unavailable');
  room.phase = 'failed';
  await expect(review(edit)).rejects.toThrow('unavailable');
});

it.each(['phase', 'grant', 'settings', 'expiry', 'shutdown'])(
  'rechecks %s after consuming approval and before dispatch',
  async (change) => {
    const { room, actor, settings, abort, zcc, create, request, approve, rpc, writes } = setup();
    const args = change === 'phase' ? request('stop', {}) : create({ userId: 'sam' });
    const token = await approve(args);
    const consume = zcc.ui.consumeApproval;
    vi.spyOn(zcc.ui, 'consumeApproval').mockImplementationOnce(async (input) => {
      const approved = await consume(input);
      if (change === 'phase') room.phase = 'succeeded';
      if (change === 'grant') actor.people[1].grantId = randomUUID();
      if (change === 'settings') settings.teamClient = settings.teamClient.replace('worker', 'other');
      if (change === 'expiry') actor.expires = 0;
      if (change === 'shutdown') abort.abort();
      return approved;
    });
    await expect(rpc('execute', { request: args, token })).rejects.toThrow(/changed|Invalid team session/);
    expect(zcc.ui.consumeApproval).toHaveBeenCalledOnce();
    expect(writes).toEqual([]);
  }
);

it('invalidates approval when the audience or run changes without a version bump', async () => {
  const { actor, room, addMember, request, approve, rpc, writes } = setup();
  const args = request();
  const change = async (apply: () => void) => {
    const token = await approve(args);
    apply();
    await expect(rpc('execute', { request: args, token })).rejects.toThrow('Review required');
  };
  await change(() => {
    actor.audience = randomUUID();
  });
  await change(() => {
    addMember();
  });
  await change(() => {
    room.run = randomUUID();
  });
  expect(writes).toEqual([]);
});

it('sends only the approved create payload and keeps the local source pointer scoped to its grant', async () => {
  const { actor, address, room, create, review, approve, rpc, writes, fetcher, harness } = setup();
  const sourceId = 'private:thread-1';
  const request = { ...create({ userId: 'sam', text: 'Please check the totals.' }), sourceId };
  const read = async () => (await rpc('read', { ...address, sourceId })) as RoomSnapshot;
  expect(await read()).toMatchObject({ source: { title: 'Private title' } });
  await expect(review({ ...create(), sourceId })).rejects.toThrow('Only a new shared thread');
  await expect(rpc('execute', { request: { ...request, sourceId: 'other' }, token: await approve(request) })).rejects.toThrow(
    'Review required'
  );
  const id = request.command.requestId;
  await expect(rpc('execute', { request, token: await approve(request) })).resolves.toEqual({ id, requestId: id });
  expect(writes).toEqual([request.command]);
  expect((await read()).source?.sharedId).toBeUndefined();
  room.id = id;
  expect(await read()).toMatchObject({ source: { sharedId: id } });
  actor.grantId = actor.people[0].grantId = randomUUID();
  expect((await read()).source?.sharedId).toBeUndefined();
  expect(JSON.stringify([...harness.kv.values()])).not.toMatch(/private:thread-1|Private title|totals/);
  for (const [url, init] of fetcher.mock.calls) {
    expect(url).toBe('http://127.0.0.1:18796/device/team');
    expect(JSON.parse(String(init?.body))).toMatchObject({ target: 'worker', project: 'local' });
    expect(String(init?.body)).not.toMatch(/private:thread-1|Private title|sourceId/);
  }
});

it('does not dispatch if the private source becomes inaccessible while approval is being consumed', async () => {
  const { getThread, create, approve, zcc, rpc, writes } = setup();
  const request = { ...create({ userId: 'sam' }), sourceId: 'local-thread' };
  const token = await approve(request);
  const consume = zcc.ui.consumeApproval;
  vi.spyOn(zcc.ui, 'consumeApproval').mockImplementationOnce(async (input) => {
    const approved = await consume(input);
    getThread.mockImplementation(async ({ threadId }) => ({
      id: threadId,
      projectId: 'elsewhere',
      title: 'Private title',
      visibility: 'visible',
      hostId: 'local',
      environmentId: null,
      status: 'idle',
      providerId: 'fake'
    }));
    return approved;
  });
  await expect(rpc('execute', { request, token })).rejects.toThrow('Private thread unavailable');
  expect(writes).toEqual([]);
});

it('never links a mismatched receipt and reports a failed local link without replaying a successful share', async () => {
  const { create, approve, zcc, rpc, writes, responses, harness } = setup();
  const request = { ...create({ userId: 'sam' }), sourceId: 'local-thread' };
  const id = request.command.requestId;
  responses.set('create', () => Response.json({ id, requestId: randomUUID() }));
  await expect(rpc('execute', { request, token: await approve(request) })).rejects.toThrow('Invalid shared thread receipt');
  expect(harness.kv.size).toBe(0);
  responses.delete('create');
  vi.spyOn(zcc.storage.kv, 'set').mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(rpc('execute', { request, token: await approve(request) })).resolves.toEqual({
    id,
    requestId: id,
    linkFailed: true
  });
  expect(writes).toEqual([request.command]);
});

it('passes the reviewed recipient and actor grant to the controller on dispatch', async () => {
  const { actor, create, rpc, fetcher, approve } = setup();
  const request = create({ userId: 'sam' });
  await rpc('execute', { request, token: await approve(request) });
  const sent = fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body))).find((r) => r.command.action === 'create');
  expect(sent.expectedGrants).toEqual({ actor: actor.grantId, recipient: actor.people[1].grantId });
});

it('only reports a temporary disconnect for transport failures and unavailable gateways', async () => {
  const { rpc, address, responses, id, actor } = setup();
  for (const status of [502, 503, 504]) {
    responses.set('people', () => new Response(null, { status }));
    expect(await rpc('read', address)).toEqual({ offline: true });
  }
  responses.set('people', () => {
    throw new TypeError('fetch failed');
  });
  expect(await rpc('read', address)).toEqual({ offline: true });
  await expect(rpc('read', { ...address, id, grantId: actor.grantId, before: 2 })).rejects.toThrow();
  for (const status of [401, 403, 409, 500]) {
    responses.set('people', () => new Response(null, { status }));
    await expect(rpc('read', address)).rejects.toThrow('Shared thread request failed');
  }
});

it('checks only exact edit receipts for the current grant and never replays a write', async () => {
  const { rpc, address, responses, id, actor, writes, actions } = setup();
  const operation = randomUUID();
  const receipt = { id, operation, grantId: actor.grantId };
  const read = () => rpc('read', { ...address, receipt });
  responses.set('receipt', () => Response.json({ id, operation, confirmed: true }));
  expect(await read()).toMatchObject({ confirmed: true, expires: actor.expires });
  responses.set('receipt', () => Response.json({ id, operation: randomUUID(), confirmed: true }));
  await expect(read()).rejects.toThrow();
  receipt.grantId = randomUUID();
  actions.length = 0;
  expect(((await read()) as RoomSnapshot).confirmed).toBeUndefined();
  expect(actions).not.toContain('receipt');
  expect(writes).toEqual([]);
});

it('recovers a lost share reply only for the approved local source, without sending private ids', async () => {
  const { rpc, room, actor, responses, address, create, approve, harness, fetcher } = setup();
  const request = { ...create({ userId: 'sam' }), sourceId: 'private-1' };
  const id = (room.id = request.command.requestId);
  responses.set('create', () => {
    throw new TypeError('fetch failed');
  });
  responses.set('receipt', () => Response.json({ id, operation: id, confirmed: true }));
  const check = (sourceId: string) =>
    rpc('read', { ...address, sourceId, receipt: { id, operation: id, grantId: actor.grantId } });
  await check(request.sourceId);
  expect(harness.kv.size).toBe(0);
  await expect(rpc('execute', { request, token: await approve(request) })).rejects.toThrow();
  await check('private-2');
  expect(harness.kv.size).toBe(0);
  expect(await check(request.sourceId)).toMatchObject({ confirmed: true, source: { sharedId: id } });
  expect(harness.kv.size).toBe(1);
  for (const [, init] of fetcher.mock.calls) expect(String(init?.body)).not.toMatch(/private-1|private-2|Private title/);
});
