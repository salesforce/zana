import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import {
  openDatabase,
  createConversationThread,
  ensureServerPlacementHost,
  SERVER_PLACEMENT_HOST_ID,
  getConversationThread,
  listServerThreadsToRecover,
  setConversationProviderThreadId,
  updateConversationThreadStatus,
} from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { PluginHostArtifactRegistry } from '../../plugins/plugin-host-artifact-registry.js';
import { registerThreadProvider } from '../threads/thread-provider-catalog.js';
import { createServerBridgeClient, type ServerBridgeClientOptions } from './server-bridge-client.js';
import { disposeServerProvider, serverThreads } from './server-threads.js';

vi.mock('./server-bridge-client.js', () => ({ createServerBridgeClient: vi.fn() }));
vi.mock('./server-machine-tools.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./server-machine-tools.js')>()),
  callServerMachineTool: vi.fn(),
}));
const providerId = 'fixture';
const pluginId = 'test-owned';
const identity = { threadId: 'thr1', providerThreadId: 'private' };
const call = {
  ...identity,
  turnId: 'job:job-id',
  callId: 'call',
  tool: 'program.reads.count',
  arguments: {},
};
const signal = new AbortController().signal;
const answer = { success: true, contentItems: [{ type: 'inputText', text: '1' }] };
let ctx: ProductHttpContext;
let latest: ServerBridgeClientOptions;
let unregister: () => void;
const close = vi.fn(async () => {});
const invoke = vi.fn(async () => answer);
const policy = vi.fn(async () => ({ action: 'allow' }));
const request = vi.fn(async (method: string, _params: Record<string, unknown>): Promise<unknown> => {
  if (method === 'model/list') return { models: [], selectedOnlyModels: [] };
  if (method === 'thread/resume') {
    latest.onNotification?.('thread/identity', identity);
    return { ...identity, pendingRequestId: null };
  }
  return {};
});
function live() {
  return getConversationThread(ctx.db, identity.threadId)!;
}
beforeEach(() => {
  vi.clearAllMocks();
  const dir = mkdtempSync(join(tmpdir(), 'server-threads-'));
  const db = openDatabase(join(dir, 'db.sqlite'));
  ensureServerPlacementHost(db);
  createConversationThread(db, {
    id: 'thr1',
    projectId: 'p',
    hostId: SERVER_PLACEMENT_HOST_ID,
    environmentId: null,
    providerId,
    title: 'Fixture',
    status: 'idle',
  });
  setConversationProviderThreadId(db, 'thr1', 'private');
  const artifacts = new PluginHostArtifactRegistry();
  artifacts.set(pluginId, { path: '/fixture.mjs', generation: 'one', digest: 'd', byteLength: 1 });
  const project = { id: 'p', name: 'Example', path: dir };
  ctx = {
    db,
    dataDir: dir,
    pluginHostArtifacts: artifacts,
    projects: { list: () => [project] },
    hub: { emit: vi.fn() },
    config: { getConfig: () => ({}) },
    plugins: {
      invokeAgentTool: invoke,
      decideToolPolicy: policy,
      emitThreadEvent: vi.fn(async () => {}),
      sessionTools: async () => ({
        tools: [
          {
            name: 'count',
            description: 'Count rows',
            programNamespace: 'reads',
            inputSchema: { type: 'object' },
          },
        ],
      }),
    },
  } as unknown as ProductHttpContext;
  unregister = registerThreadProvider(
    pluginId,
    {
      id: providerId,
      displayName: 'Fixture',
      env: { passthrough: ['FIRST_API_KEY', 'BLOCKED_API_KEY'] },
      capabilities: {
        fork: 'none',
        supportsThreadArchive: false,
        supportsThreadRename: false,
        supportsServiceTier: false,
        permissionModes: ['accept-edits'],
      },
    },
    undefined,
    undefined,
    { id: providerId, environment: ['FIRST_API_KEY'] },
  ).unregister;
  vi.mocked(createServerBridgeClient).mockImplementation(async (opts) => {
    latest = opts;
    return { request, close };
  });
});
afterEach(async () => {
  await disposeServerProvider(ctx);
  unregister();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  ctx.db.close();
  rmSync(ctx.dataDir, { recursive: true, force: true });
});
it('limits environment to reviewed names, coalesces model reads and rejects a changed generation', async () => {
  vi.stubEnv('FIRST_API_KEY', 'test-one');
  vi.stubEnv('BLOCKED_API_KEY', 'test-two');
  const runtime = serverThreads(ctx);
  await Promise.all([runtime.models(providerId), runtime.models(providerId)]);
  expect(latest.env).toEqual({ FIRST_API_KEY: 'test-one' });
  expect(await latest.onToolCall(call, signal)).toMatchObject({ success: false });
  await runtime.models(providerId);
  expect(createServerBridgeClient).toHaveBeenCalledOnce();
  await runtime.models(providerId, true);
  expect(createServerBridgeClient).toHaveBeenCalledTimes(2);
  ctx.pluginHostArtifacts.delete(pluginId);
  await expect(runtime.models(providerId)).rejects.toThrow(/disabled/);
  await disposeServerProvider(ctx);
  await expect(runtime.models(providerId)).rejects.toThrow(/shutting/);
});
it('checks program bindings, scope, active work and revocation on each nested read', async () => {
  await serverThreads(ctx).resume(live());
  const { onToolCall, onNotification } = latest;
  expect(await onToolCall(call, signal)).toMatchObject({ success: false });
  onNotification!('thread/openWork', { threadId: 'thr1', open: true });
  expect(listServerThreadsToRecover(ctx.db, '')).toContain('thr1');
  for (const patch of [
    { threadId: 'wrong' },
    { providerThreadId: 'wrong' },
    { tool: 'program.other.count' },
    { tool: 'count' },
    { tool: 'run_in_terminal' },
    { arguments: { allProjects: true } },
    { turnId: 'no-active-turn' },
  ])
    expect(await onToolCall({ ...call, ...patch }, signal)).toMatchObject({ success: false });
  expect(policy).not.toHaveBeenCalled();
  expect(await onToolCall(call, signal)).toEqual(answer);
  expect(invoke).toHaveBeenCalledOnce();
  policy.mockImplementationOnce(async () => {
    onNotification!('thread/openWork', { threadId: 'thr1', open: false });
    return { action: 'allow' };
  });
  expect(await onToolCall(call, signal)).toMatchObject({ success: false });
  expect(invoke).toHaveBeenCalledOnce();
  expect(listServerThreadsToRecover(ctx.db, '')).not.toContain('thr1');
  ctx.pluginHostArtifacts.delete(pluginId);
  await expect(onToolCall(call, signal)).rejects.toThrow(/changed/);
});
it('authorizes the nested Project SDK against the live thread before reading its database', async () => {
  await serverThreads(ctx).resume(live());
  latest.onNotification!('thread/openWork', { threadId: 'thr1', open: true });
  const query = {
    ...call,
    tool: 'program.project.project_overview',
    arguments: { method: 'threads.list', args: { limit: 1 } },
  };
  const response = await latest.onToolCall(query, signal);
  expect(response.success).toBe(true);
  expect(response.contentItems[0]).toMatchObject({ text: expect.stringContaining('"title":"Fixture"') });
  expect(policy).toHaveBeenCalledWith(
    expect.objectContaining({ toolName: 'project_overview', projectId: 'p' }),
  );
  policy.mockResolvedValueOnce({ action: 'deny' });
  expect(await latest.onToolCall(query, signal)).toMatchObject({ success: false });
  expect(
    await latest.onToolCall(
      {
        ...query,
        arguments: { method: 'threads.list', args: { projectId: 'another' } },
      },
      signal,
    ),
  ).toMatchObject({ success: false });
  expect(invoke).not.toHaveBeenCalled();
});
it('restores with the stop flag, releases resources, and never resumes a foreign session', async () => {
  const service = serverThreads(ctx);
  await expect(service.resume({ ...live(), hostId: 'other' })).rejects.toThrow(/Invalid/);
  await expect(service.resume({ ...live(), providerThreadId: null })).rejects.toThrow(/saved/);
  updateConversationThreadStatus(ctx.db, 'thr1', 'stopping');
  await service.stop(live());
  expect(request).toHaveBeenCalledWith('thread/resume', expect.objectContaining({ abortPending: true }));
  expect(close).toHaveBeenCalledOnce();
});

async function projectSession() {
  const { upsertHost } = await import('@zana-ai/zcc-db');
  const owner = { instanceId: 'session' };
  const callHostOnlineRpc = vi.fn(async () => ({ state: 'complete', exitCode: 0 }));
  ctx.hostHub = {
    getSession: () => owner,
    resolveHostId: (id: string) => id,
    callHostOnlineRpc,
  } as unknown as ProductHttpContext['hostHub'];
  upsertHost(ctx.db, {
    id: 'host', name: 'Host', homeDir: '/home/test', hostKeyHash: 'e'.repeat(64), isPrimary: true,
  });
  ctx.toProjects = () =>
    [{ id: 'p', name: 'Project', path: '/project' }] as ReturnType<ProductHttpContext['toProjects']>;
  const values = {
    allowCommands: true, allowTransfers: true, allowEdits: true, allowProjectText: true,
    allowImageInput: true, webSearch: true, anthropicSearch: false, anthropicSearchFallback: false,
  };
  Object.assign(ctx.plugins!, { getSettings: () => ({ values }) });
  const approval = vi.fn(async () => ({ approved: false as const, reason: 'denied' as const }));
  ctx.requestPluginToolApproval = approval;
  ctx.verifyPluginApproval = vi.fn(() => true);
  const runtime = serverThreads(ctx);
  await runtime.resume(live());
  const { onEvent, onToolCall } = latest;
  const turnId = 'turn-1';
  const run = (tool: string, args: Record<string, unknown> = {}) =>
    onToolCall({ ...call, turnId, tool, arguments: args }, signal);
  const start = () => onEvent({ type: 'turn/started', threadId: 'thr1', scope: { kind: 'turn', turnId } } as never);
  return { start, run, values, approval, callHostOnlineRpc };
}

it('checks search consent each time and ignores callbacks from a closed session', async () => {
  const { start, run, values } = await projectSession();
  const { onEvent, onNotification, onSearchPermit } = latest;
  expect(onSearchPermit!('thr1', 'openai')).toBe(false);
  start();
  expect(onSearchPermit!('other', 'openai')).toBe(false);
  expect(onSearchPermit!('thr1', 'openai')).toBe(true);
  expect(onSearchPermit!('thr1', 'anthropic')).toBe(false);
  values.anthropicSearch = true;
  expect(onSearchPermit!('thr1', 'anthropic')).toBe(true);
  expect(onSearchPermit!('thr1', 'anthropic-fallback')).toBe(false);
  values.anthropicSearchFallback = true;
  expect(onSearchPermit!('thr1', 'anthropic-fallback')).toBe(true);
  values.anthropicSearch = false;
  expect(onSearchPermit!('thr1', 'anthropic-fallback')).toBe(false);
  values.anthropicSearch = true;
  values.webSearch = false;
  expect(onSearchPermit!('thr1', 'anthropic-fallback')).toBe(false);
  expect(onSearchPermit!('thr1', 'openai')).toBe(false);
  expect(await run('count')).toEqual(answer);
  expect(invoke).toHaveBeenCalledOnce();
  await serverThreads(ctx).close(live());
  expect(onEvent({ type: 'turn/started', threadId: 'thr1' } as never)).toBe(false);
  expect(() => onNotification!('thread/identity', { ...identity, providerThreadId: 'late' })).not.toThrow();
  await expect(run('count')).rejects.toThrow(/closed/);
  expect(invoke).toHaveBeenCalledOnce();
});

it('enforces the per-turn text budget before calling the Project machine', async () => {
  const { callServerMachineTool } = await import('./server-machine-tools.js');
  const machineRead = vi.mocked(callServerMachineTool);
  machineRead.mockResolvedValue({ success: true, contentItems: [] });
  const { start, run } = await projectSession();
  start();
  // A 2 MiB file plus one 32 KiB retry fits. An extra full page must never reach the machine.
  for (let page = 0; page < 65; page++) {
    const args = { path: 'example.txt', range: { offset: page * 32768, maxBytes: 32768 } };
    expect(await run('project_file_read', args)).toMatchObject({ success: true });
  }
  expect(await run('project_file_read', { path: 'next.txt' })).toMatchObject({ success: false });
  expect(machineRead).toHaveBeenCalledTimes(65);
});

it('routes foreground tools through the live grant and refuses background actions', async () => {
  const { randomUUID } = await import('node:crypto');
  const { start, run, approval, callHostOnlineRpc } = await projectSession();
  const { onNotification, onToolCall } = latest;
  start();
  expect(await run('skill_read', { source: 'server' })).toMatchObject({ success: true });
  expect(await run('program.media.project_image')).toMatchObject({ success: true });
  expect(await run('project_attachment', { action: 'list' })).toMatchObject({ success: true });
  const actions = [
    ['thread_rename', { title: 'Denied' }],
    ['project_command', { command: 'echo denied' }],
    ['project_edit', { path: 'denied.txt', change: { operation: 'create', content: 'new' } }],
  ] as const;
  for (const [tool, params] of actions) {
    expect(await run(tool, { ...params, operationId: randomUUID() })).toMatchObject({ success: false });
    expect(approval).toHaveBeenLastCalledWith(expect.objectContaining({
      pluginId, serverPlacement: true, request: expect.objectContaining({ binding: expect.objectContaining({ action: tool }) }),
    }));
  }
  expect(live().title).toBe('Fixture');
  expect(callHostOnlineRpc).not.toHaveBeenCalled();
  expect(await run('delegate_work', { action: 'stop', id: randomUUID(), operationId: randomUUID() }))
    .toMatchObject({ success: false });
  onNotification!('thread/openWork', { threadId: 'thr1', open: true });
  expect(await onToolCall({ ...call, tool: 'program.media.project_image' }, signal)).toMatchObject({ success: false });
  expect(await onToolCall({ ...call, tool: 'thread_rename' }, signal)).toMatchObject({ success: false });
  expect(approval).toHaveBeenCalledTimes(3);
});

it('rejects substituted thread and provider IDs, and stops a live turn by assembled ID', async () => {
  const service = serverThreads(ctx);
  await service.resume(live());
  expect(() =>
    latest.onNotification!('thread/identity', { ...identity, providerThreadId: 'other' }),
  ).toThrow(/identity/);
  expect(() => latest.onEvent({ type: 'turn/started', threadId: 'x' } as never)).toThrow(/Unexpected/);
  latest.onEvent({
    type: 'turn/started',
    threadId: 'thr1',
    scope: { kind: 'turn', turnId: 'turn1' },
  } as never);
  await service.stop(live());
  expect(request).toHaveBeenCalledWith(
    'thread/stop',
    expect.objectContaining({ intent: 'interrupt', activeTurnId: 'turn1' }),
  );
  latest.onExit?.('worker disappeared');
  expect(live().status).toBe('error');
});
it('closes idle sessions and fails closed after the provider has been removed', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const service = serverThreads(ctx);
  await service.resume(live());
  await vi.advanceTimersByTimeAsync(120001);
  expect(close).toHaveBeenCalledOnce();
  unregister();
  await expect(service.resume(live())).rejects.toThrow(/unavailable/);
});

it('settles an active turn on provider disable and releases its isolated child', async () => {
  const service = serverThreads(ctx);
  await service.resume(live());
  latest.onEvent({
    type: 'turn/started',
    threadId: 'thr1',
    scope: { kind: 'turn', turnId: 'turn1' },
  } as never);
  await disposeServerProvider(ctx, pluginId);
  expect(request).toHaveBeenCalledWith(
    'thread/stop',
    expect.objectContaining({ intent: 'interrupt', activeTurnId: 'turn1' }),
  );
  expect(close).toHaveBeenCalledOnce();
  expect(live().status).toBe('error');
});

it('checks the owner review grant before applying saved account keys, and never forwards a disallowed key', async () => {
  const { getThreadProvider } = await import('../threads/thread-provider-catalog.js');
  vi.stubEnv('FIRST_API_KEY', 'ambient');
  const entry = getThreadProvider(providerId)!;
  entry.serverEnvironment = async () => ({ FIRST_API_KEY: 'saved', BLOCKED_API_KEY: 'denied' });
  await serverThreads(ctx).models(providerId);
  expect(latest.env).toEqual({ FIRST_API_KEY: 'saved' });
  entry.serverEnvironment = async () => ({ FIRST_API_KEY: 'unsafe\ninput' });
  await expect(serverThreads(ctx).models(providerId, true)).rejects.toThrow(/Unable to load/);
  entry.serverEnvironment = async () => {
    throw new Error('sensitive value');
  };
  await expect(serverThreads(ctx).models(providerId, true)).rejects.toThrow(/Unable to load/);
  expect(createServerBridgeClient).toHaveBeenCalledOnce();
});
it('stops a single script separately from the active turn, and supports explicit full release', async () => {
  const service = serverThreads(ctx);
  await service.resume(live());
  expect(service.hasBackgroundWork(live())).toBe(false);
  await service.stopAllBackgroundTasks(live());
  latest.onNotification!('thread/openWork', { threadId: 'thr1', open: true });
  expect(service.hasBackgroundWork(live())).toBe(true);
  expect(await service.stopBackgroundTask(live(), '../bad')).toBe(false);
  request.mockResolvedValueOnce({ stopped: true });
  expect(await service.stopBackgroundTask(live(), 'job:70c72142-008d-49c5-b163-597bc8fe16c1')).toBe(true);
  request.mockResolvedValueOnce({ stopped: true });
  await service.stopAllBackgroundTasks(live());
  expect(service.hasBackgroundWork(live())).toBe(false);
  expect(request).toHaveBeenCalledWith(
    'thread/backgroundTask/stop',
    expect.objectContaining({ providerItemId: 'all' }),
  );
});

it('checks account material at the next turn boundary and retires only the affected idle bridge', async () => {
  const { getThreadProvider } = await import('../threads/thread-provider-catalog.js');
  const entry = getThreadProvider(providerId)!;
  let key = 'fixture-one';
  const lookup = vi.fn(async () => ({ FIRST_API_KEY: key }));
  entry.serverEnvironment = lookup;
  const service = serverThreads(ctx);
  await service.resume(live());
  service.refreshCatalog(pluginId);
  expect(close).not.toHaveBeenCalled();
  expect(lookup).toHaveBeenCalledWith(
    expect.objectContaining({ threadId: identity.threadId, projectId: 'p' }),
  );
  const submit = () =>
    service.submit({
      thread: live(),
      clientRequestId: 'test',
      input: [{ type: 'text', text: 'fixture' }],
      execution: {},
    });
  await submit();
  expect(close).not.toHaveBeenCalled();
  key = 'fixture-two';
  await submit();
  expect(close).toHaveBeenCalledOnce();
  expect(latest.env.FIRST_API_KEY).toBe(key);
  latest.onNotification!('thread/openWork', { threadId: identity.threadId, open: true });
  key = 'fixture-three';
  await expect(submit()).rejects.toThrow(/active work/);
  expect(close).toHaveBeenCalledOnce();
});

it('routes reviewed rename through live authority and preserves the original receipt on retry', async () => {
  const { renameThread } = await import('./server-actions.js');
  const { randomUUID } = await import('node:crypto');
  const approval = vi.fn(async () => ({
    approved: true as const,
    token: 'proof',
    expiresAt: Date.now() + 10000,
  }));
  ctx.requestPluginToolApproval = approval;
  ctx.verifyPluginApproval = vi.fn(() => true);
  const opts = { ctx, thread: live(), signal, pluginId, current: () => true };
  const input = { operationId: randomUUID(), title: 'Reviewed change' };
  const first = await renameThread(opts, input);
  expect(first.success).toBe(true);
  expect(live().title).toBe(input.title);
  expect(await renameThread(opts, input)).toEqual(first);
  expect(approval).toHaveBeenCalledOnce();
  expect((await renameThread(opts, { ...input, title: 'different' })).success).toBe(false);
  expect((await renameThread(opts, { ...input, operationId: 'bad' })).success).toBe(false);
  expect(
    (await renameThread(opts, { ...input, operationId: randomUUID(), method: 'anything' })).success,
  ).toBe(false);
  expect(JSON.stringify(ctx.db.sqlite.prepare('SELECT * FROM server_action_receipts').all())).not.toContain(
    input.title,
  );
});
it('rejects revoked authority, changed targets, missing proofs and unknown effects without replay', async () => {
  const { approvedAction } = await import('./server-actions.js');
  const { randomUUID } = await import('node:crypto');
  const scope = { ctx, thread: live(), signal, pluginId, current: () => true };
  let revision = 0;
  const apply = vi.fn(() => ({ id: 'done' }));
  const action = () => ({
    operationId: randomUUID(),
    action: 'test',
    target: 'self',
    targetLabel: 'Current thread',
    subject: 'test',
    input: {},
    revision: () => revision,
    apply,
  });
  const grant = () => ({ approved: true as const, token: 'proof', expiresAt: Date.now() + 10000 });
  expect((await approvedAction(scope, action())).success).toBe(false);
  ctx.verifyPluginApproval = () => false;
  ctx.requestPluginToolApproval = async () => grant();
  expect((await approvedAction(scope, action())).success).toBe(false);
  ctx.verifyPluginApproval = () => true;
  ctx.requestPluginToolApproval = async () => {
    revision++;
    return grant();
  };
  expect((await approvedAction(scope, action())).success).toBe(false);
  ctx.requestPluginToolApproval = async () => ({ ...grant(), expiresAt: 1 });
  expect((await approvedAction(scope, action())).success).toBe(false);
  ctx.requestPluginToolApproval = async () => grant();
  policy.mockResolvedValueOnce({ action: 'deny' });
  expect((await approvedAction(scope, action())).success).toBe(false);
  expect((await approvedAction({ ...scope, signal: AbortSignal.abort() }, action())).success).toBe(false);
  expect(apply).not.toHaveBeenCalled();
  const request = action();
  apply.mockImplementationOnce(() => {
    throw Error('unknown');
  });
  expect((await approvedAction(scope, request)).success).toBe(false);
  expect((await approvedAction(scope, request)).success).toBe(false);
  expect(apply).toHaveBeenCalledOnce();
});

it('creates visible restricted children once, checks parentage and emits one display-only result', async () => {
  const { delegate, reportChild } = await import('./server-delegation.js');
  const creation = await import('../threads/conversation-create.js');
  const lifecycle = await import('../threads/conversation-lifecycle.js');
  const { randomUUID } = await import('node:crypto');
  ctx.verifyPluginApproval = () => true;
  ctx.requestPluginToolApproval = async () => ({
    approved: true,
    token: 'proof',
    expiresAt: Date.now() + 10000,
  });
  const scope = { ctx, thread: live(), signal, pluginId, current: () => true };
  const spawn = vi
    .spyOn(creation, 'createConversationFromRequest')
    .mockImplementation(async (_ctx, args) => {
      createConversationThread(ctx.db, {
        id: args.id!,
        projectId: 'p',
        providerId,
        hostId: SERVER_PLACEMENT_HOST_ID,
        environmentId: null,
        status: 'active',
        parentThreadId: args.parentThreadId,
        title: 'demo',
      });
      throw Error('simulated lost acknowledgment');
    });
  const stop = vi.spyOn(lifecycle, 'stopConversation').mockResolvedValue(live());
  try {
    const input = {
      action: 'start',
      operationId: randomUUID(),
      purpose: 'Review',
      model: 'openai/model',
      prompt: 'Inspect the synthetic results',
    };
    const first = await delegate(scope, input);
    expect(first.success).toBe(true);
    expect(await delegate(scope, input)).toEqual(first);
    expect(spawn).toHaveBeenCalledOnce();
    const id = spawn.mock.calls[0]![1].id!;
    const child = getConversationThread(ctx.db, id)!;
    expect(child.parentThreadId).toBe('thr1');
    expect((await delegate({ ...scope, thread: child }, input)).success).toBe(false);
    expect((await delegate(scope, { ...input, operationId: randomUUID() })).success).toBe(true);
    expect((await delegate(scope, { ...input, operationId: randomUUID() })).success).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(2);
    const settings = vi.fn(() => ({ values: { delegatedStartsPerHour: 2 } }));
    Object.assign(ctx.plugins!, { getSettings: settings });
    expect(JSON.stringify(await delegate(scope, { ...input, operationId: randomUUID() }))).toContain(
      'Hourly child budget',
    );
    expect(await delegate(scope, input)).toEqual(first);
    settings.mockReturnValue({ values: { delegatedStartsPerHour: 0 } });
    expect(JSON.stringify(await delegate(scope, { ...input, operationId: randomUUID() }))).toContain(
      'disabled',
    );
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(
      (await delegate(scope, { action: 'stop', operationId: randomUUID(), id: randomUUID() })).success,
    ).toBe(false);
    expect((await delegate(scope, { action: 'stop', operationId: randomUUID(), id })).success).toBe(true);
    expect(stop).toHaveBeenCalledExactlyOnceWith(ctx, id);
    reportChild(ctx, { ...child, projectId: 'wrong' }, pluginId, 'failed');
    reportChild(ctx, child, pluginId, 'completed');
    reportChild(ctx, child, pluginId, 'completed');
    const events = ctx.db.sqlite
      .prepare("SELECT payload FROM thread_events WHERE thread_id='thr1' AND type='system/plugin/message'")
      .all();
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).toContain('completed');
    expect(JSON.stringify(events)).not.toContain(input.prompt);
  } finally {
    spawn.mockRestore();
    stop.mockRestore();
  }
});

it('reclaims only settled command receipts and requires fresh approval after eviction', async () => {
  const { approvedAction } = await import('./server-actions.js');
  const { randomUUID } = await import('node:crypto');
  const thread = live();
  const sql = ctx.db.sqlite;
  const insert = sql.prepare(`INSERT INTO server_action_receipts
    (thread_id, operation_id, action, fingerprint, status, updated_at) VALUES (?, ?, ?, 'fixture', ?, ?)`);
  const expired = randomUUID();
  const recent = randomUUID();
  const old = Date.now() - 3600_000;
  sql.transaction(() => {
    insert.run(thread.id, expired, 'project_command', 'completed', old);
    insert.run(thread.id, recent, 'project_command', 'denied', Date.now());
    insert.run(thread.id, randomUUID(), 'delegate_work', 'completed', old);
    for (let i = 0; i < 2045; i++) insert.run(thread.id, randomUUID(), 'project_command', 'unconfirmed', old);
  })();
  const approval = vi.fn(async () => ({ approved: false as const, reason: 'denied' as const }));
  ctx.requestPluginToolApproval = approval;
  ctx.verifyPluginApproval = () => true;
  const apply = vi.fn(() => ({}));
  const requestCommand = (operationId: string) => approvedAction({
    ctx, thread, pluginId, signal, current: () => true,
  }, {
    operationId, action: 'project_command', target: 'p', targetLabel: 'demo', subject: 'sample',
    input: { operationId }, revision: () => 'version', apply,
  });
  const exists = (id: string) => sql.prepare('SELECT 1 FROM server_action_receipts WHERE thread_id=? AND operation_id=?').get(thread.id, id);
  await requestCommand(randomUUID());
  expect(approval).toHaveBeenCalledOnce();
  expect(exists(expired)).toBeUndefined();
  expect(exists(recent)).toBeDefined();
  expect(JSON.stringify(await requestCommand(randomUUID()))).toContain('receipt-limit');
  expect(approval).toHaveBeenCalledOnce();
  sql.prepare('UPDATE server_action_receipts SET updated_at=? WHERE operation_id=?').run(old, recent);
  await requestCommand(expired);
  expect(approval).toHaveBeenCalledTimes(2);
  expect(exists(recent)).toBeUndefined();
  expect(apply).not.toHaveBeenCalled();
});

it('requires live desktop authorization and the same registered owner for command execution', async () => {
  const { projectCommand } = await import('./server-command.js');
  const { upsertHost } = await import('@zana-ai/zcc-db');
  const { randomUUID } = await import('node:crypto');
  const owner = { instanceId: 'session' };
  const callHostOnlineRpc = vi.fn(async () => ({ state: 'complete', exitCode: 0, stdout: 'fixture' }));
  ctx.hostHub = {
    getSession: () => owner,
    resolveHostId: (id: string) => id,
    callHostOnlineRpc,
  } as unknown as ProductHttpContext['hostHub'];
  upsertHost(ctx.db, {
    id: 'host',
    name: 'Host',
    homeDir: '/home/test',
    hostKeyHash: 'e'.repeat(64),
    isPrimary: true,
  });
  ctx.toProjects = () =>
    [{ id: 'p', name: 'Project', path: '/project' }] as ReturnType<ProductHttpContext['toProjects']>;
  const thread = live();
  const scope = { ctx, thread, signal, pluginId, current: () => true };
  const input = { operationId: randomUUID(), command: 'echo "' + 'a'.repeat(231) + '🌿 café  東京"' };
  let allowCommands = false;
  ctx.plugins!.getSettings = (() => ({ values: { allowCommands } })) as NonNullable<
    ProductHttpContext['plugins']
  >['getSettings'];
  ctx.verifyPluginApproval = () => true;
  ctx.requestPluginToolApproval = async ({ request }) => {
    const lines = request.details!.slice(3);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every(line => line.length <= 240 && !/ {2}/.test(line))).toBe(true);
    const preview = lines.map(line => JSON.parse(line)).join('');
    expect(preview).toBe(input.command);
    expect(request.details!.slice(3).join('')).toContain('\\u0020\\u0020');
    return { approved: true, expiresAt: Date.now() + 10000, token: 'proof' };
  };
  expect((await projectCommand(scope, input)).success).toBe(false);
  allowCommands = true;
  for (const command of ['echo a\nb', 'echo a\u202Eb', 'echo a' + ' '.repeat(300) + 'b']) {
    const blocked = await projectCommand(scope, { operationId: randomUUID(), command });
    expect(blocked.success).toBe(false);
  }
  expect(callHostOnlineRpc).not.toHaveBeenCalled();
  const result = await projectCommand(scope, input);
  expect(result.success).toBe(true);
  expect(callHostOnlineRpc).toHaveBeenCalledWith(
    expect.objectContaining({
      hostId: 'host',
      command: expect.objectContaining({ root: '/project', request: input, issuedAt: expect.any(Number) }),
    }),
  );
  await projectCommand(scope, input);
  expect(callHostOnlineRpc).toHaveBeenCalledOnce();
  ctx.requestPluginToolApproval = async () => {
    allowCommands = false;
    return { approved: true, expiresAt: Date.now() + 10000, token: 'proof' };
  };
  expect((await projectCommand(scope, { ...input, operationId: randomUUID() })).success).toBe(false);
  expect(callHostOnlineRpc).toHaveBeenCalledOnce();
  allowCommands = true;
  const status = { control: 'status', operationId: input.operationId };
  expect(await projectCommand(scope, status)).toMatchObject({ success: true });
  expect(callHostOnlineRpc).toHaveBeenLastCalledWith(
    expect.objectContaining({ timeoutMs: 5000, command: expect.objectContaining({ request: status }) }),
  );
  callHostOnlineRpc.mockImplementationOnce(async () => {
    allowCommands = false;
    return { state: 'complete', exitCode: 0, stdout: 'stale output' };
  });
  const stale = await projectCommand(scope, status);
  expect(stale.success).toBe(false);
  expect(JSON.stringify(stale)).not.toContain('stale output');
  allowCommands = true;
  ctx.hostHub.getSession = () => undefined;
  expect(await projectCommand(scope, status)).toMatchObject({ success: false });
  expect(callHostOnlineRpc).toHaveBeenCalledTimes(3);
});

it('requires an attachment in this thread and repeats source and owner checks before the first chunk', async () => {
  const { transfer } = await import('./server-transfer.js');
  const { upsertHost } = await import('@zana-ai/zcc-db');
  const { randomUUID } = await import('node:crypto');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const name = 'input-1734567890123-abc123.bin';
  const folder = join(ctx.dataDir, 'attachments', 'p');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), Buffer.alloc(70000, 7));
  const owner = { instanceId: 'host' };
  const callHostOnlineRpc = vi.fn(
    async ({ command }: { command: { offset: number; chunk: string; operation: string } }) => ({
      bytes: command.offset + Buffer.from(command.chunk, 'base64').length,
      complete: command.operation === 'commit',
    }),
  );
  ctx.hostHub = {
    getSession: () => owner,
    resolveHostId: (id: string) => id,
    callHostOnlineRpc,
  } as unknown as ProductHttpContext['hostHub'];
  upsertHost(ctx.db, {
    id: 'host',
    name: 'Host',
    homeDir: '/home/test',
    hostKeyHash: 'a'.repeat(64),
    isPrimary: true,
  });
  ctx.toProjects = () =>
    [{ id: 'p', name: 'Project', path: '/project' }] as ReturnType<ProductHttpContext['toProjects']>;
  ctx.plugins!.getSettings = (() => ({ values: { allowTransfers: true } })) as NonNullable<
    ProductHttpContext['plugins']
  >['getSettings'];
  ctx.verifyPluginApproval = () => true;
  ctx.requestPluginToolApproval = async () => ({
    approved: true,
    expiresAt: Date.now() + 10000,
    token: 'proof',
  });
  const scope = { ctx, thread: live(), signal, pluginId, current: () => true };
  const list = async () =>
    JSON.parse(((await transfer(scope, { action: 'list' })).contentItems[0] as { text: string }).text)
      .attachments;
  expect(await list()).toEqual([]);
  ctx.db.sqlite
    .prepare(
      "INSERT INTO thread_events(id,thread_id,sequence,type,payload,created_at) VALUES ('f','thr1',1,'client/turn/requested',?,1)",
    )
    .run(
      JSON.stringify({
        input: [
          { type: 'localFile', path: name },
          { type: 'localFile', path: 'private.txt', sourceProjectId: 'other' },
        ],
      }),
    );
  const [ref] = await list();
  expect(ref.name).toBe(name);
  const input = { action: 'save', operationId: randomUUID(), id: ref.id, path: 'copy.bin' };
  expect((await transfer(scope, { ...input, id: 'a'.repeat(64) })).success).toBe(false);
  expect((await transfer(scope, input)).success).toBe(true);
  expect(callHostOnlineRpc).toHaveBeenCalledTimes(3);
  await transfer(scope, input);
  expect(callHostOnlineRpc).toHaveBeenCalledTimes(3);
  ctx.requestPluginToolApproval = async () => {
    writeFileSync(join(folder, name), 'changed');
    return { approved: true, expiresAt: Date.now() + 10000, token: 'proof' };
  };
  expect((await transfer(scope, { ...input, operationId: randomUUID() })).success).toBe(false);
  expect(callHostOnlineRpc).toHaveBeenCalledTimes(3);
});

it('schedules eligible idle summaries once across restart, delays for pending inputs and cancels stale turns', async () => {
  const { IdleCompaction } = await import('./idle-compaction.js');
  const model = 'anthropic/claude-sonnet-4-6';
  const usage = { last: { inputTokens: 140000, cachedInputTokens: 10000 }, modelContextWindow: 200000 };
  const run = vi.fn(async () => {});
  let enabled = false,
    pending = false;
  ctx.plugins!.getSettings = (() => ({ values: { idleCompact: enabled } })) as NonNullable<
    ProductHttpContext['plugins']
  >['getSettings'];
  ctx.pendingInteractions = {
    hasPendingThreadInteraction: () => pending,
  } as unknown as ProductHttpContext['pendingInteractions'];
  const event = (seq: number) =>
    ctx.db.sqlite
      .prepare(
        "INSERT INTO thread_events(id,thread_id,sequence,type,payload,created_at) VALUES (?,'thr1',?,'client/turn/requested',?,?)",
      )
      .run(
        'request-' + seq,
        seq,
        JSON.stringify({ type: 'client/turn/requested', execution: { model } }),
        seq,
      );
  const state = () =>
    ctx.db.sqlite.prepare('SELECT state FROM server_idle_compaction').get() as
      { state: string } | undefined;
  const first = new IdleCompaction(ctx, run);
  const resumed = new IdleCompaction(ctx, run);
  try {
    event(1);
    first.observe(live(), usage, 1, model, 0);
    expect(state()).toBeUndefined();
    enabled = true;
    first.observe(live(), usage, 1, 'openai/other', 0);
    first.observe(live(), { ...usage, last: { inputTokens: 139999, cachedInputTokens: 10 } }, 1, model, 0);
    first.observe(live(), { ...usage, last: { inputTokens: 140000, cachedInputTokens: 0 } }, 1, model, 0);
    expect(state()).toBeUndefined();
    first.observe(live(), usage, 1, model, 0);
    first.close();
    await resumed.check(599999);
    expect(run).not.toHaveBeenCalled();
    pending = true;
    await resumed.check(600000);
    expect(run).not.toHaveBeenCalled();
    pending = false;
    await Promise.all([resumed.check(720000), resumed.check(720000)]);
    expect(run).toHaveBeenCalledOnce();
    expect(state()?.state).toBe('submitted');
    event(2);
    resumed.observe(live(), usage, 2, model, 0);
    event(3);
    await resumed.check(600000);
    expect(state()?.state).toBe('superseded');
    resumed.observe(live(), usage, 3, model, 0);
    await resumed.check(3000000);
    expect(state()?.state).toBe('skipped');
    event(4);
    resumed.observe(live(), usage, 4, model, 0);
    run.mockRejectedValueOnce(Error('interrupted'));
    await resumed.check(600000);
    await resumed.check(700000);
    expect(state()?.state).toBe('unconfirmed');
    expect(run).toHaveBeenCalledTimes(2);
    event(5);
    resumed.observe(live(), usage, 5, model, 0);
    enabled = false;
    await resumed.check(600000);
    expect(state()?.state).toBe('skipped');
    enabled = true;
    event(6);
    const checks: boolean[] = [];
    const raced = new IdleCompaction(ctx, async (_, eligible) => {
      checks.push(eligible());
      pending = true;
      checks.push(eligible());
      pending = false;
      event(7);
      checks.push(eligible());
      if (!eligible()) throw Error('superseded');
    });
    try {
      raced.observe(live(), usage, 6, model, 0);
      await raced.check(600000);
      expect(checks).toEqual([true, false, false]);
      expect(state()?.state).toBe('unconfirmed');
    } finally {
      raced.close();
    }
  } finally {
    first.close();
    resumed.close();
  }
});

it('binds approved edits to the complete prior revision and never sends an oversized preview to the owner', async () => {
  const { projectEdit } = await import('./server-edit.js');
  const { upsertHost } = await import('@zana-ai/zcc-db');
  const { randomUUID } = await import('node:crypto');
  const identity = { instanceId: 'primary' };
  const revision = 'a'.repeat(64);
  const rpc = vi.fn(async (args: { command: { type: string } }) =>
    args.command.type === 'host.read_project_text'
      ? {
          content: 'Old',
          range: { revision, offset: 0, bytes: 3, totalBytes: 3, nextOffset: null, complete: true },
        }
      : { revision: 'b'.repeat(64), bytes: 3 },
  );
  ctx.hostHub = {
    getSession: () => identity,
    resolveHostId: (id: string) => id,
    callHostOnlineRpc: rpc,
  } as unknown as ProductHttpContext['hostHub'];
  upsertHost(ctx.db, {
    id: 'host',
    name: 'Mac',
    homeDir: '/home/test',
    hostKeyHash: 'e'.repeat(64),
    isPrimary: true,
  });
  ctx.toProjects = () =>
    [{ id: 'p', name: 'Project', path: '/project' }] as ReturnType<ProductHttpContext['toProjects']>;
  let allowEdits = true;
  ctx.plugins!.getSettings = (() => ({ values: { allowEdits } })) as NonNullable<
    ProductHttpContext['plugins']
  >['getSettings'];
  ctx.verifyPluginApproval = () => true;
  const approve = vi.fn(async () => ({
    approved: true as const,
    token: 'fixture',
    expiresAt: Date.now() + 10000,
  }));
  ctx.requestPluginToolApproval = approve;
  const scope = { ctx, thread: live(), signal, pluginId, current: () => true };
  const invoke = (change: object) =>
    projectEdit(scope, { operationId: randomUUID(), path: 'file.txt', change });
  expect((await invoke({ operation: 'create', content: 'New' })).success).toBe(true);
  expect((await invoke({ operation: 'edit', revision, before: 'Old', after: 'New' })).success).toBe(true);
  expect((await invoke({ operation: 'replace', revision, content: 'New' })).success).toBe(true);
  expect(approve).toHaveBeenLastCalledWith(
    expect.objectContaining({
      request: expect.objectContaining({ details: ['host', '/project', 'file.txt', '- "Old"', '+ "New"'] }),
    }),
  );
  expect((await invoke({ operation: 'replace', revision: 'b'.repeat(64), content: 'New' })).success).toBe(
    false,
  );
  expect((await invoke({ operation: 'create', content: 'x'.repeat(1500) })).success).toBe(false);
  allowEdits = false;
  expect((await invoke({ operation: 'create', content: 'New' })).success).toBe(false);
  expect(approve).toHaveBeenCalledTimes(3);
});
it('permits the verified desktop authority only for the current authorized server turn', async () => {
  const { upsertHost } = await import('@zana-ai/zcc-db');
  const { capturePluginToolApprovalIdentity, isPluginToolApprovalScopeLive } =
    await import('../../http/plugin-approval-proof.js');
  upsertHost(ctx.db, {
    id: 'primary',
    name: 'Mac',
    homeDir: '/home/test',
    hostKeyHash: 'a'.repeat(64),
    isPrimary: true,
  });
  updateConversationThreadStatus(ctx.db, 'thr1', 'active');
  const identity = capturePluginToolApprovalIdentity(ctx, 'thr1')!;
  expect(isPluginToolApprovalScopeLive(ctx, 'thr1', 'p', identity)).toBe(false);
  expect(isPluginToolApprovalScopeLive(ctx, 'thr1', 'p', identity, true)).toBe(true);
  expect(isPluginToolApprovalScopeLive(ctx, 'thr1', 'p', undefined, true)).toBe(false);
  expect(isPluginToolApprovalScopeLive(ctx, 'thr1', 'another', identity, true)).toBe(false);
  ctx.db.sqlite
    .prepare(
      "INSERT INTO thread_events(id,thread_id,sequence,type,payload,created_at) VALUES('t','thr1',1,'turn/completed','{}',1)",
    )
    .run();
  expect(isPluginToolApprovalScopeLive(ctx, 'thr1', 'p', identity, true)).toBe(false);
});

it('rechecks image consent and returns the same bytes as the retained Project thumbnail', async () => {
  const { showImage } = await import('./server-transfer.js');
  const { mkdirSync, writeFileSync, readFileSync } = await import('node:fs');
  const sharp = (await import('sharp')).default;
  const name = 'input-1734567890123-abc123.png';
  const folder = join(ctx.dataDir, 'attachments', 'p');
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, name),
    await sharp({ create: { width: 2700, height: 40, channels: 4, background: '#abc' } })
      .png()
      .toBuffer(),
  );
  ctx.db.sqlite
    .prepare(
      "INSERT INTO thread_events(id,thread_id,sequence,type,payload,created_at) VALUES ('f','thr1',1,'client/turn/requested',?,1)",
    )
    .run(JSON.stringify({ input: [{ type: 'localImage', path: name }] }));
  let allowImageInput = false;
  ctx.plugins!.getSettings = (() => ({ values: { allowImageInput } })) as NonNullable<
    ProductHttpContext['plugins']
  >['getSettings'];
  const scope = { ctx, thread: live(), signal, pluginId, current: () => true };
  expect((await showImage(scope, {})).success).toBe(false);
  allowImageInput = true;
  const info = await showImage(scope, {});
  const [ref] = JSON.parse((info.contentItems[0] as { text: string }).text).images;
  const viewed = await showImage(scope, { id: ref.id });
  const [header, picture] = viewed.contentItems as [{ text: string }, { imageUrl: string }];
  const metadata = JSON.parse(header.text);
  const path = new URL(metadata.path, 'https://local.invalid').searchParams.get('path')!;
  expect(metadata.width).toBe(2048);
  expect(readFileSync(join(folder, path)).toString('base64')).toEqual(picture.imageUrl.split(',')[1]);
  ctx.db.sqlite.prepare("DELETE FROM thread_events WHERE id='f'").run();
  expect((await showImage(scope, { id: ref.id })).success).toBe(false);
});

it('reconciles two lost outcomes on restart exactly once, skipping archived and unrelated threads', async () => {
  const { reconcileDelegations } = await import('./server-delegation.js');
  const { recoverServerPlacedThreads } = await import('../threads/server-placed-thread.js');
  for (const id of ['a', 'b', 'other']) {
    createConversationThread(ctx.db, {
      id,
      projectId: 'p',
      providerId,
      hostId: SERVER_PLACEMENT_HOST_ID,
      environmentId: null,
      status: 'idle',
      parentThreadId: id === 'other' ? undefined : 'thr1',
      title: id,
    });
    ctx.db.sqlite
      .prepare("INSERT INTO server_action_receipts VALUES ('thr1',?,'delegate_work','fixture',?,'{}',0)")
      .run(id, id === 'a' ? 'approved' : 'unconfirmed');
    ctx.db.sqlite.prepare("INSERT INTO server_delegations VALUES (?,'thr1',?,0,0)").run(id, id);
    ctx.db.sqlite
      .prepare("INSERT INTO thread_events VALUES (?,?,1,'turn/completed',?,0)")
      .run(id, id, JSON.stringify({ status: id === 'a' ? 'completed' : 'interrupted' }));
  }
  ctx.db.sqlite.prepare("UPDATE threads SET archived_at=1 WHERE id='b'").run();
  ctx.db.close();
  Object.assign(ctx, { db: openDatabase(join(ctx.dataDir, 'db.sqlite')) });
  const reports = () =>
    ctx.db.sqlite
      .prepare(
        "SELECT payload FROM thread_events WHERE thread_id='thr1' AND type='system/plugin/message' ORDER BY sequence",
      )
      .all();
  await recoverServerPlacedThreads(ctx);
  expect(reports()).toHaveLength(1);
  expect(JSON.stringify(reports())).toContain('a finished with status completed');
  ctx.db.sqlite.prepare("UPDATE threads SET archived_at=NULL WHERE id='b'").run();
  await reconcileDelegations(ctx);
  await reconcileDelegations(ctx);
  expect(reports()).toHaveLength(2);
  expect(JSON.stringify(reports())).toContain('b finished with status interrupted');
  expect(
    ctx.db.sqlite
      .prepare('SELECT operation_id,status,result FROM server_action_receipts ORDER BY operation_id')
      .all(),
  ).toEqual([
    { operation_id: 'a', status: 'completed', result: JSON.stringify({ id: 'a' }) },
    { operation_id: 'b', status: 'completed', result: JSON.stringify({ id: 'b' }) },
    { operation_id: 'other', status: 'unconfirmed', result: '{}' },
  ]);
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ['openai', 'OPENAI_API_KEY'],
  ['google', 'GEMINI_API_KEY'],
  ['anthropic', 'ANTHROPIC_API_KEY'],
] as const)('requires both owner grants and a live turn for a %s fallback', async (provider, key) => {
  const { getThreadProvider } = await import('../threads/thread-provider-catalog.js');
  const owner = getThreadProvider(providerId)!;
  await serverThreads(ctx).resume(live());
  const onQuota = latest.onQuota!;
  const row = { ...identity, turnId: 'turn1', provider, model: 'sample', retryAt: null };
  const env = vi.fn(async () => ({
    [key]: 'synthetic-new',
    routeLabel: 'team',
    BLOCKED_API_KEY: 'hidden',
  }));
  owner.serverEnvironment = env;
  expect(await onQuota(row)).toBeUndefined();
  latest.onEvent({
    type: 'turn/started',
    threadId: 'thr1',
    scope: { kind: 'turn', turnId: 'turn1' },
  } as never);
  expect(await onQuota(row)).toBeUndefined();
  owner.allowedServerEnvironment = [key];
  expect(await onQuota(row)).toBeUndefined();
  expect(env).not.toHaveBeenCalled();
  Object.assign(owner.env!, { passthrough: [key] });
  expect(await onQuota({ ...row, turnId: 'other' })).toBeUndefined();
  expect(await onQuota({ ...row, providerThreadId: 'other' })).toBeUndefined();
  expect(await onQuota(row)).toEqual({ key: 'synthetic-new', label: 'team' });
  expect(env).toHaveBeenCalledExactlyOnceWith({
    kind: 'quota',
    threadId: 'thr1',
    projectId: 'p',
    requestId: 'turn1',
    model: provider + '/sample',
    retryAt: null,
  });
});
