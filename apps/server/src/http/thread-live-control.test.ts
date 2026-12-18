import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { appendConversationThreadEvent, createConversationThread, createEnvironment, createPendingInteraction,
  openDatabase, setConversationProviderThreadId, upsertHost } from '@zana-ai/zcc-db';
import { PendingInteractionLifecycle } from '../services/interactions/pending-interactions.js';
import type { ProductHttpContext } from './product-context.js';
import { handleThreadLiveControl } from './thread-live-control.js';
import { enrolled } from '../../../../services/remote-compute/adapters/enrolled.js';
import type { ThreadControl } from '../../../../services/remote-compute/adapters/thread-control.js';

const turnId = 'bturn_1';
const providerId = 'test-provider';
const providerThreadId = 'native-session';
const cwd = '/tmp/checkout';
const pending = { kind: 'pending' } as const;

async function fixture(dedicated = false) {
  const folder = mkdtempSync(join(tmpdir(), 'live-control-'));
  const db = openDatabase(join(folder, 'test.db'));
  const host = upsertHost(db, { name: 'remote', isPrimary: false, hostKeyHash: 'b'.repeat(64) });
  const project = { id: randomUUID(), hostId: host.id, path: dedicated ? cwd : '/repo' };
  const environment = createEnvironment(db, { projectId: project.id, hostId: host.id, path: cwd, status: 'ready',
    isWorktree: !dedicated, workspaceProvisionType: dedicated ? 'unmanaged' : 'managed-worktree' });
  const { id: threadId } = createConversationThread(db, { projectId: project.id, hostId: host.id, environmentId: environment.id,
    status: 'active', originPluginId: 'sdk', providerId });
  setConversationProviderThreadId(db, threadId, providerThreadId);
  const event = (type: string, child = false) => appendConversationThreadEvent(db, { threadId, type,
    payload: { event: { type, threadId, scope: { kind: 'turn', turnId: child ? 'child' : turnId }, providerThreadId,
      ...(child ? { parentToolCallId: 'parent' } : {}) } } });
  event('turn/started');
  const rpc = vi.fn(async () => ({ threadId, accepted: true }));
  const hub = { emit: vi.fn() } as unknown as ProductHttpContext['hub'];
  const ctx = { db, hub, toProjects: () => [project], hostHub: { connectedHostIds: () => [host.id], callHostOnlineRpc: rpc },
    pendingInteractions: new PendingInteractionLifecycle({ db, hub, callHostOnlineRpc: rpc }) } as unknown as ProductHttpContext;
  const server = createServer(async (request, response) => {
    if (!await handleThreadLiveControl(request, response, ctx, request.url!, request.method!)) response.writeHead(404).end();
  });
  onTestFinished(() => {
    server.close();
    db.close();
    rmSync(folder, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  const port = String(address.port);
  const binding = { projectId: project.id, hostId: host.id, providerId, checkout: dedicated ? cwd : null };
  const raw = (body: unknown, headers = {}) => fetch(`http://127.0.0.1:${port}/api/v1/threads/${threadId}/live-control`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
  });
  const provider = enrolled({ project: project.id, id: 'test', provider: 'test', account: 'test', settings: { agent: providerId, host: host.id, port } },
    fetch, dedicated ? cwd : undefined);
  const control = (command: ThreadControl) => provider.control({ taskId: threadId, requestId: threadId, signal: AbortSignal.timeout(5000), command });
  const add = (payload: unknown, overrides = {}) => createPendingInteraction(db, {
    threadId, providerId, turnId, providerThreadId, providerRequestId: randomUUID(), payload: JSON.stringify(payload), ...overrides
  }).id;
  return { control, rpc, add, raw, binding, event, project, threadId };
}

it('strictly steers only an open turn on a bound live thread, without forwarding headers or fallback sends', async () => {
  const { control, rpc, raw, binding, event, threadId } = await fixture();
  const command = { kind: 'steer', requestId: randomUUID(), turnId, text: 'adjust course' } as const;
  for (const headers of [{ origin: 'http://localhost' }, { 'x-forwarded-for': '1.2.3.4' }, { 'x-zcc-caller-session-id': 'session' }]) {
    expect((await raw({ binding, command }, headers)).status).toBe(403);
  }
  for (const patch of [{ projectId: randomUUID() }, { hostId: randomUUID() }, { providerId: 'other' }, { checkout: cwd }]) {
    expect((await raw({ binding: { ...binding, ...patch }, command })).status).toBe(409);
  }
  await expect(control({ ...command, turnId: 'other' })).rejects.toThrow('409');
  expect(rpc).not.toHaveBeenCalled();
  event('turn/started', true);
  event('turn/completed', true);
  expect(await control(pending)).toEqual({ turnId, interactions: [] });
  expect(await control(command)).toEqual({ ok: true, requestId: command.requestId, turnId });
  expect(rpc).toHaveBeenCalledWith({ hostId: binding.hostId, command: expect.objectContaining({ type: 'turn.submit', threadId,
    mode: 'steer-strict', expectedTurnId: turnId, clientRequestId: expect.stringMatching(/^creq_/), input: [{ type: 'text', text: command.text, mentions: [] }] }) });
  rpc.mockRejectedValueOnce(new Error('unsupported'));
  await expect(control({ ...command, requestId: randomUUID() })).rejects.toThrow('409');
  event('turn/completed');
  await expect(control(command)).rejects.toThrow('409');
  expect(rpc).toHaveBeenCalledTimes(2);
});

const approval = (command: string) => ({ kind: 'approval', reason: 'private', availableDecisions: ['allow_once', 'deny', 'allow_for_session'],
  subject: { kind: 'command', itemId: 'private', cwd, command, actions: [], sessionGrant: null } });

it('shows the exact command and cwd only for reviewable actions and resolves a matching provider request once', async () => {
  const { control, rpc, add, project } = await fixture(true);
  const interactionId = add(approval('git status --short'));
  add(approval('pwd'), { providerThreadId: 'stale' });
  add(approval('pwd'), { turnId: 'old' });
  add(approval('pwd'), { expiresAt: 1 });
  add({}, { originKind: 'plugin', pluginId: 'other', rendererId: 'form' });
  expect(await control(pending)).toEqual({ turnId, interactions: [{ interactionId, kind: 'approval', subject: 'command',
    command: 'git status --short', cwd, decisions: ['allow-once', 'deny'] }] });
  const command = { kind: 'approve', interactionId, decision: 'allow-once' } as const;
  await expect(control({ kind: 'steer', turnId, requestId: randomUUID(), text: 'continue' })).rejects.toThrow('409');
  await expect(control(command)).resolves.toEqual({ ok: true, interactionId });
  expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ command: expect.objectContaining({ type: 'interactive.resolve', interactionId,
    resolution: { decision: 'allow_once', grantedPermissions: null } }) }));
  await expect(control(command)).rejects.toThrow('not pending');
  expect(rpc).toHaveBeenCalledTimes(1);
  project.path = '/different';
  await expect(control(pending)).rejects.toThrow('409');
});

it('denies blind grants even for direct callers and rejects malformed, stale and mismatched requests', async () => {
  const { control, add, raw, binding, rpc } = await fixture();
  for (const action of ['git status\nrm -rf /', 'git status --token private', 'ls ' + 'x'.repeat(600), 'ls \u202ehidden', 'cat .env']) {
    const interactionId = add(approval(action));
    expect(await control(pending)).toEqual({ turnId, interactions: [{ interactionId, kind: 'approval', subject: 'command', decisions: ['deny'] }] });
    await expect(control({ kind: 'approve', interactionId, decision: 'allow-once' })).rejects.toThrow('Unsupported');
    const command = { kind: 'resolve', interactionId, turnId, resolution: { decision: 'allow_once', grantedPermissions: null } };
    expect((await raw({ binding, command })).status).toBe(409);
    expect((await raw({ binding, command: { ...command, resolution: { decision: 'allow_for_session' } } })).status).toBe(409);
    await control({ kind: 'approve', interactionId, decision: 'deny' });
  }
  expect(rpc).toHaveBeenCalledTimes(5);
});

it('projects questions and enforces option values, cardinality and free-text permission before answering', async () => {
  const { control, rpc, add } = await fixture();
  const interactionId = add({ kind: 'user_question', questions: [
    { id: 'color', prompt: 'Choose\ncolor', multiSelect: false, allowFreeText: false,
      options: [{ label: 'Red', value: 'r', description: 'private' }, { label: 'Blue', value: 'b' }] },
    { id: 'why', prompt: 'Why?', multiSelect: false, allowFreeText: true }
  ] });
  expect(JSON.stringify(await control(pending))).not.toContain('private');
  const answers = { color: ['r'], why: ['because'] };
  const command = { kind: 'answer', interactionId, answers } as const;
  for (const invalid of [{ why: ['x'] }, { other: ['r'], why: ['x'] }, ...[['no'], ['r', 'b'], ['b', 'b']].map(color => ({ ...answers, color }))]) {
    await expect(control({ ...command, answers: invalid })).rejects.toThrow();
  }
  await expect(control({ kind: 'approve', interactionId, decision: 'deny' })).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalled();
  await control(command);
  expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ command: expect.objectContaining({ resolution: {
    kind: 'user_answer', answers: { color: { selected: ['r'] }, why: { selected: [], freeText: 'because' } }
  } }) }));
});
