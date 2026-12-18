import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEnvironment, createThread, findRecordConversation, findProjectEnvironmentByHostPath, abandonRecordPreparation, getConversationThread, getEnvironment, getThreadExecutionState, listConversationThreadEvents,
  listEnvironmentsByProject, openDatabase, upsertHost, type ZccDatabase
} from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { verifyCheckout, inspectRegistration } from '../../http/checkout-access.js';
import { closeThreadReads } from './thread-reads.js';
import { createConversationFromRequest } from './conversation-create.js';
import { sendConversationTurn, stopConversation } from './conversation-lifecycle.js';
import { getThreadProvider, registerThreadProvider, trackThreadProviderStartup } from './thread-provider-catalog.js';
import { PluginHostArtifactRegistry } from '../../plugins/plugin-host-artifact-registry.js';

let db: ZccDatabase;
let dir: string;
let ctx: ProductHttpContext;
let unregister: () => void;
const threadId = '11111111-1111-4111-8111-111111111111';
let hostId: string;
let provision: () => Promise<unknown>;
let start: () => Promise<unknown>;
let sessionTools: () => Promise<unknown>;
let commands: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zcc-create-cancel-'));
  db = openDatabase(join(dir, 'db.sqlite'));
  hostId = upsertHost(db, { name: 'test', hostKeyHash: 'h'.repeat(64) }).id;
  unregister = registerThreadProvider('test', {
    id: 'test-provider', displayName: 'Test',
    capabilities: { supportsServiceTier: true, fork: 'tip', supportsManualCompaction: false,
      supportsThreadArchive: false, supportsThreadRename: false, permissionModes: ['full'] }, composerActions: []
  }).unregister;
  const artifacts = new PluginHostArtifactRegistry();
  artifacts.set('test', { path: '/tmp/host.js', digest: 'a'.repeat(64), byteLength: 12, generation: 'g1' });
  const project = { id: 'p', name: 'Test', path: dir, hostId };
  commands = [];
  provision = async () => ({ path: dir, isGitRepo: false, isWorktree: false });
  sessionTools = async () => ({});
  start = async () => ({ providerThreadId: 'provider-created' });
  ctx = {
    db, dataDir: dir, toProjects: () => [project], projects: { list: () => [project] },
    verifyCheckout: (id: string, host: string, expected?: string | null, env?: string) => verifyCheckout(ctx, id, host, expected, env),
    config: { getConfig: () => ({}) }, hub: { emit: vi.fn() },
    pluginHostArtifacts: artifacts,
    plugins: { admitDispatch: vi.fn(async () => ({ action: 'proceed' })), sessionTools: () => sessionTools(), emitThreadEvent: vi.fn(async () => {}) },
    pendingInteractions: { interruptPendingInteractionsForThreadIds: vi.fn(), hasPendingThreadInteraction: () => false },
    hostHub: {
      resolveHostId: () => hostId, ensureHostSessionReady: () => {}, connectedHostIds: () => [hostId],
      callHostOnlineRpc: async ({ command }: { command: { type: string; paths?: string[] } }) => {
        commands.push(command.type);
        if (command.type === 'host.inspect_directories') {
          const path = command.paths![0]!;
          return { directories: [{ requestedPath: path, path, status: 'ready',
            checkout: { origin: 'example.org/team/repo', fingerprint: 'b'.repeat(64) } }] };
        }
        if (command.type === 'environment.provision') return provision();
        if (command.type === 'thread.start') return start();
        return {};
      }
    }
  } as unknown as ProductHttpContext;
});
afterEach(() => { unregister(); db.close(); closeThreadReads(dir); rmSync(dir, { recursive: true, force: true }); });

it.each(['before', 'during', 'stable', 'redirect', 'late-redirect', 'missing'] as const)('checks the secondary checkout identity before dispatch: %s', async change => {
  const primary = hostId;
  const remote = upsertHost(db, { name: 'build', hostKeyHash: 'b'.repeat(64), isPrimary: false });
  const { binding } = await inspectRegistration(ctx, ctx.toProjects()[0]!, primary, remote.id, '/srv/remote');
  const source = { id: 'chosen', hostId: remote.id, path: '/srv/remote', createdAt: 1, binding };
  const project = { ...ctx.toProjects()[0], hostId: primary, sources: [source] };
  ctx.toProjects = () => [project];
  ctx.hostHub.resolveHostId = () => remote.id;
  if (change === 'redirect' || change === 'late-redirect' || change === 'missing') {
    let probes = 0;
    const original = ctx.hostHub.callHostOnlineRpc;
    ctx.hostHub.callHostOnlineRpc = vi.fn(async (args: Parameters<typeof original>[0]) => {
      if (args.command.type !== 'host.inspect_directories' || (change === 'late-redirect' && probes++ === 0)) return original(args);
      return { directories: [{ requestedPath: source.path, path: '/srv/other', status: change === 'missing' ? 'missing' : 'ready' }] };
    }) as typeof original;
  }
  provision = async () => {
    if (change === 'during') project.sources = [{ ...source, id: 'replacement' }];
    return { path: source.path, isGitRepo: true, isWorktree: false };
  };
  const request = createConversationFromRequest(ctx, {
    id: threadId, projectId: 'p', providerId: 'test-provider', input: ['Review'], hostId: remote.id,
    environment: { kind: 'unmanaged' }, projectSourceId: change === 'before' ? 'removed' : source.id
  });
  if (change === 'stable') {
    await expect(request).resolves.toMatchObject({ hostId: remote.id, projectId: 'p' });
    expect(commands).toContain('thread.start');
    expect(getConversationThread(db, threadId)?.projectSourceId).toBe(source.id);
    project.sources = [{ ...source, id: 'replacement' }];
    await expect(sendConversationTurn(ctx, threadId, 'Continue')).rejects.toMatchObject({ code: 'checkout-changed' });
    expect(commands).not.toContain('turn.submit');
  } else {
    await expect(request).rejects.toMatchObject({ code: change === 'missing' || change === 'redirect' ? 'checkout-unavailable' : 'checkout-changed' });
    expect(commands).not.toContain('thread.start');
    expect(commands.includes('environment.provision')).toBe(change === 'during');
  }
});

it('dispatches one builder run for simultaneous launches with the same caller-assigned id', async () => {
  const create = () => createConversationFromRequest(ctx, {
    id: threadId, projectId: 'p', providerId: 'test-provider', input: ['Build a page'], environment: { kind: 'unmanaged' }
  });
  const launches = await Promise.allSettled([create(), create()]);
  expect(launches.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(getConversationThread(db, threadId)?.projectId).toBe('p');
  expect(commands.filter(command => command === 'thread.start')).toHaveLength(1);
});

it.each(['same', 'different'] as const)('reattaches a pinned folder before starting a Thread when the host returns the %s root', async mode => {
  const path = join(realpathSync(dir), 'extra');
  mkdirSync(path);
  const saved = createEnvironment(db, { projectId: 'p', hostId, path, status: 'ready' });
  const calls = vi.spyOn(ctx.hostHub, 'callHostOnlineRpc');
  provision = async () => ({ path: mode === 'same' ? path : dir, isGitRepo: false, isWorktree: false });
  const request = createConversationFromRequest(ctx, { projectId: 'p', providerId: 'test-provider',
    input: ['review'], environment: { kind: 'reuse', environmentId: saved.id } });
  if (mode === 'same') {
    await expect(request).resolves.toMatchObject({ environmentId: saved.id, hostId });
    expect(commands).toContain('thread.start');
  } else {
    await expect(request).rejects.toMatchObject({ code: 'folder-changed' });
    expect(commands).not.toContain('thread.start');
  }
  expect(calls).toHaveBeenCalledWith(expect.objectContaining({ hostId, command: expect.objectContaining({
    type: 'environment.provision', path, environmentId: saved.id
  }) }));
  expect(getEnvironment(db, saved.id)?.path).toBe(path);
});

it('resumes a record conversation after dispatch and adopts an unmanaged directory registered concurrently', async () => {
  // Another database writer registers the path between preflight and the allocation transaction.
  const original = db.transaction.bind(db);
  const physical = realpathSync(dir);
  provision = async () => ({ path: physical, isGitRepo: false, isWorktree: false });
  vi.spyOn(db, 'transaction').mockImplementationOnce(<T,>(fn: () => T): T => {
    createEnvironment(db, {
      projectId: 'p',
      hostId,
      path: physical,
      workspaceProvisionType: 'unmanaged',
      status: 'ready'
    });
    return original(fn);
  });
  const binding = {
    key: 'sales:123',
    resourceKey: '123',
    firstRequestId: 'first',
    page: {
      projectId: 'p',
      pluginId: 'crm',
      panel: 'sales',
      page: { title: 'Acme', mention: { providerId: 'records', itemId: '123' } }
    }
  };
  const thread = await createConversationFromRequest(ctx, {
    id: threadId,
    projectId: 'p',
    providerId: 'test-provider',
    input: ['Review this account'],
    environment: { kind: 'unmanaged' },
    originPluginId: 'crm',
    recordBinding: binding
  });
  expect(findProjectEnvironmentByHostPath(db, 'p', hostId, physical)?.id).toBe(thread.environmentId);
  expect(listEnvironmentsByProject(db, 'p', hostId)).toHaveLength(1);
  expect(findRecordConversation(db, binding.key)).toEqual({
    id: threadId,
    firstRequestId: 'first',
    started: 1
  });
  abandonRecordPreparation(db, threadId);
  expect(getConversationThread(db, threadId)?.archivedAt).toBeNull();
  expect(findRecordConversation(db, binding.key)?.id).toBe(threadId);
  expect(commands.filter((type) => type === 'thread.start')).toHaveLength(1);
});

describe('prepared plugin conversations', () => {
  it('shares the host’s canonical environment across concurrent record-bound threads and later sends', async () => {
    const physical = join(realpathSync(dir), 'project');
    mkdirSync(physical);
    const alias = join(dir, 'registered');
    symlinkSync(physical, alias, 'junction');
    ctx.toProjects = () => [{ id: 'p', name: 'Records', path: alias, hostId }];
    provision = async () => ({ path: physical, isGitRepo: false, isWorktree: false });
    const create = () => createConversationFromRequest(ctx, {
      projectId: 'p', providerId: 'test-provider', input: [], deferFirstTurn: true,
      originPluginId: 'records', visibility: 'hidden'
    });
    const [first, second] = await Promise.all([create(), create()]);
    const third = await create();
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    expect([second.environmentId, third.environmentId]).toEqual([first.environmentId, first.environmentId]);
    expect(listEnvironmentsByProject(db, 'p', hostId)).toMatchObject([{ path: physical, status: 'ready' }]);
  });

  it('adopts an existing unmanaged alias row without changing its ID', async () => {
    const parent = realpathSync(dir);
    const alias = join(parent, 'checkout');
    const physical = join(parent, 'physical');
    mkdirSync(physical);
    symlinkSync(physical, alias, 'junction');
    const existing = createEnvironment(db, { projectId: 'p', hostId, path: alias, status: 'ready' });
    ctx.toProjects = () => [{ id: 'p', name: 'Records', path: alias, hostId }];
    provision = async () => ({ path: physical, isGitRepo: false, isWorktree: false });
    const thread = await createConversationFromRequest(ctx, {
      projectId: 'p', providerId: 'test-provider', input: [], deferFirstTurn: true
    });
    expect(thread.environmentId).toBe(existing.id);
    expect(listEnvironmentsByProject(db, 'p', hostId)).toMatchObject([{ id: existing.id, path: physical }]);
  });

  it('checks canonical managed roots and keeps live and foreign claims stored under the registered alias', async () => {
    const home = join(realpathSync(dir), 'actual-home');
    const actual = join(home, 'worktrees', 'example');
    mkdirSync(actual, { recursive: true });
    const alias = join(dir, 'registered-folder');
    const dataAlias = join(dir, 'home-alias');
    symlinkSync(home, dataAlias, 'junction');
    symlinkSync(actual, alias, 'junction');
    ctx.dataDir = dataAlias;
    ctx.toProjects = () => [{ id: 'p', name: 'Records', path: alias, hostId }];
    const input = { projectId: 'p', providerId: 'test-provider', input: ['work'] };
    await expect(createConversationFromRequest(ctx, input)).rejects.toMatchObject({ code: 'foreign-managed' });
    createEnvironment(db, { projectId: 'other', hostId, path: alias, workspaceProvisionType: 'managed-worktree' });
    const ours = createEnvironment(db, { projectId: 'p', hostId, path: actual, status: 'ready' });
    await expect(createConversationFromRequest(ctx, input)).rejects.toMatchObject({ code: 'foreign-managed' });
    const other = listEnvironmentsByProject(db, 'other', hostId)[0]!;
    db.sqlite.prepare("UPDATE environments SET managed = 0, workspace_provision_type = 'unmanaged' WHERE id = ?").run(other.id);
    createThread(db, { projectId: 'other', hostId, environmentId: other.id, providerId: 'test-provider', status: 'running' });
    await expect(createConversationFromRequest(ctx, { ...input, checkout: { kind: 'existing', name: 'feature' } }))
      .rejects.toMatchObject({ code: 'live-thread' });
    expect(getEnvironment(db, ours.id)?.status).toBe('ready');
  });

  it.each([undefined, 'planning'])('retains the requested mode for an empty conversation (%s)', async acpMode => {
    const thread = await createConversationFromRequest(ctx, {
      id: threadId, projectId: 'p', providerId: 'test-provider', input: [], deferFirstTurn: true,
      originPluginId: 'test-plugin', title: 'Helper', acpMode
    });
    expect(thread.providerThreadId).toBeNull();
    expect(getThreadExecutionState(db, threadId)?.requestedMode).toBe(acpMode ?? 'agent');
    expect(commands).not.toContain('thread.start');
  });

  it.each([true, false])('waits for the first real turn before starting the provider (reuse=%s)', async reuse => {
    const environment = reuse ? createEnvironment(db, { projectId: 'p', hostId, path: dir, status: 'ready', workspaceProvisionType: 'unmanaged' }) : null;
    const thread = await createConversationFromRequest(ctx, {
      id: threadId, projectId: 'p', providerId: 'test-provider', input: [], deferFirstTurn: 'slash-plan',
      title: 'Helper', originPluginId: 'test-plugin', permissionMode: 'full', reasoningLevel: 'high',
      ...(environment ? { environment: { kind: 'reuse', environmentId: environment.id } } : {})
    });
    expect(thread).toMatchObject({ status: 'idle', providerThreadId: null, title: 'Helper' });
    expect(getThreadExecutionState(db, threadId)?.requestedMode).toBe('plan');
    expect(commands).not.toContain('thread.start');
    expect(listConversationThreadEvents(db, threadId).map(event => event.type)).not.toContain('client/turn/requested');
    await sendConversationTurn(ctx, threadId, ['My first message']);
    await vi.waitFor(() => expect(getConversationThread(db, threadId)?.providerThreadId).toBe('provider-created'));
    expect(commands.filter(command => command === 'thread.start')).toHaveLength(1);
    const turns = listConversationThreadEvents(db, threadId).filter(event => event.type === 'client/turn/requested');
    expect(turns).toHaveLength(1);
    expect(turns[0]?.payload).toMatchObject({ execution: { permissionMode: 'full', reasoningLevel: 'high' } });
  });
});

describe('initial thread cancellation', () => {
  it.each(['create', 'send'])('does not dispatch after Stop while worker provider options are pending (%s)', async phase => {
    const input = [{ type: 'text' as const, text: 'do work', mentions: [] }];
    if (phase === 'send') {
      await createConversationFromRequest(ctx, { id: threadId, projectId: 'p', providerId: 'test-provider', input: ['do work'], promptInput: input });
      await vi.waitFor(() => expect(getConversationThread(db, threadId)?.providerThreadId).toBe('provider-created'));
      await stopConversation(ctx, threadId);
    }
    const count = () => listConversationThreadEvents(db, threadId).filter(event => event.type === 'client/turn/requested').length;
    const before = phase === 'send' ? count() : 0;
    const pending = Promise.withResolvers<Record<string, unknown>>(), hook = vi.fn(() => pending.promise);
    const provider = registerThreadProvider('test', { ...getThreadProvider('test-provider')!, deriveProviderOptions: hook as never });
    const previous = unregister; unregister = () => { provider.unregister(); previous(); };
    ctx.plugins!.getSettings = () => ({ descriptors: {}, values: {} });
    commands.length = 0;
    const work = phase === 'create'
      ? createConversationFromRequest(ctx, { id: threadId, projectId: 'p', providerId: 'test-provider', input: ['do work'], promptInput: input })
      : sendConversationTurn(ctx, threadId, input);
    const cancelled = work.catch(error => error);
    await vi.waitFor(() => expect(hook).toHaveBeenCalledOnce());
    await stopConversation(ctx, threadId); pending.resolve({ resolved: true });
    expect(await cancelled).toMatchObject({ code: 'send_cancelled' });
    expect(commands.filter(type => ['thread.start', 'thread.resume', 'thread.submit'].includes(type))).toEqual([]);
    expect(count()).toBe(before); expect(getConversationThread(db, threadId)?.status).toBe('idle');
  });

  it.each([false, true])('does not start after Stop during environment provisioning (reuse=%s)', async reuse => {
    const environment = reuse ? createEnvironment(db, { projectId: 'p', hostId, path: dir, status: 'ready', workspaceProvisionType: 'unmanaged' }) : null;
    let release!: () => void;
    provision = () => new Promise(resolve => { release = () => resolve({ path: dir, isGitRepo: false, isWorktree: false }); });
    const creating = createConversationFromRequest(ctx, { id: threadId, projectId: 'p', providerId: 'test-provider', input: ['do work'], promptInput: [{ type: 'text', text: 'do work', mentions: [] }],
      ...(environment ? { environment: { kind: 'reuse', environmentId: environment.id } as const } : {}) });
    const cancelled = creating.catch(error => error);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await stopConversation(ctx, threadId);
    release();
    expect(await cancelled).toMatchObject({ code: 'send_cancelled' });
    expect(commands).not.toContain('thread.start');
    const thread = getConversationThread(db, threadId)!;
    expect(thread.status).toBe('idle');
    expect(getEnvironment(db, thread.environmentId!)?.status).toBe('ready');
    expect(listConversationThreadEvents(db, threadId).some(event => event.type === 'client/turn/requested')).toBe(false);
  });

  it('does not start or record a new turn after Stop during session tool preparation', async () => {
    let release!: () => void;
    sessionTools = () => new Promise(resolve => { release = () => resolve({}); });
    const creating = createConversationFromRequest(ctx, { id: threadId, projectId: 'p', providerId: 'test-provider', input: ['do work'], promptInput: [{ type: 'text', text: 'do work', mentions: [] }] });
    const cancelled = creating.catch(error => error);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await stopConversation(ctx, threadId);
    release();
    expect(await cancelled).toMatchObject({ code: 'send_cancelled' });
    expect(commands).not.toContain('thread.start');
    expect(getConversationThread(db, threadId)?.status).toBe('idle');
    expect(listConversationThreadEvents(db, threadId).some(event => event.type === 'client/turn/requested')).toBe(false);
  });

  it.each(['success', 'error'])('keeps Stop settled after a late start response (%s)', async outcome => {
    let settle!: () => void;
    start = () => new Promise((resolve, reject) => {
      settle = () => outcome === 'success' ? resolve({ providerThreadId: 'too-late' }) : reject(new Error('late failure'));
    });
    const created = await createConversationFromRequest(ctx, { id: threadId, projectId: 'p', providerId: 'test-provider', input: ['do work'], promptInput: [{ type: 'text', text: 'do work', mentions: [] }] });
    expect(created.status).toBe('active');
    await stopConversation(ctx, threadId);
    settle();
    if (outcome === 'error') {
      await vi.waitFor(() => expect(listConversationThreadEvents(db, threadId)).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'client/turn/rejected', payload: expect.objectContaining({ reason: 'send_cancelled' }) })
      ])));
    } else {
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(getConversationThread(db, threadId)).toMatchObject({ status: 'idle', providerThreadId: null });
  });

});

describe('provider plugin startup', () => {
  it('creates the thread once a provider still loading at launch registers', async () => {
    const declaration = getThreadProvider('test-provider')!;
    unregister();
    const startup = Promise.withResolvers<void>();
    trackThreadProviderStartup(startup.promise);
    let toolsCollected = false;
    sessionTools = async () => { toolsCollected = true; return { tools: [] }; };
    try {
      const creating = createConversationFromRequest(ctx, { id: threadId, projectId: 'p', providerId: 'test-provider', input: ['do work'], promptInput: [{ type: 'text', text: 'do work', mentions: [] }] });
      await new Promise(resolve => setImmediate(resolve));
      expect(getConversationThread(db, threadId)).toBeFalsy();
      expect(commands).toEqual([]);
      unregister = registerThreadProvider('test', declaration).unregister;
      // Plugins after the provider are still activating: session tools wait for them.
      await vi.waitFor(() => expect(commands).toContain('environment.provision'));
      await new Promise(resolve => setImmediate(resolve));
      expect(toolsCollected).toBe(false);
      expect(commands).not.toContain('thread.start');
      startup.resolve();
      expect(await creating).toMatchObject({ id: threadId, status: 'active' });
      expect(toolsCollected).toBe(true);
      expect(commands).toContain('thread.start');
    } finally {
      trackThreadProviderStartup(Promise.resolve());
    }
  });
});

describe('conversation titles', () => {
  it('names a thread from visible text, not an agent-only sender header', async () => {
    const namer = { request: vi.fn(), reserve: vi.fn() };
    (ctx as unknown as { threadTitleNamer: typeof namer }).threadTitleNamer = namer;
    const thread = await createConversationFromRequest(ctx, {
      id: threadId, projectId: 'p', providerId: 'test-provider', input: ['Read and execute the brief'],
      promptInput: [
        { type: 'text', text: '[From thread Release planner (abc)]', mentions: [], visibility: 'agent-only' },
        { type: 'text', text: 'Read and execute the brief', mentions: [] }
      ],
      permissionMode: 'full'
    } as never);
    expect(thread.title).toBe('Read and execute the brief');
    expect(namer.request).toHaveBeenCalledWith(thread.id, 'Read and execute the brief');
  });
});
