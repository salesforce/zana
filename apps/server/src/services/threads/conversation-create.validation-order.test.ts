import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEnvironment, listConversationThreadsByProject, openDatabase, upsertHost, type ZccDatabase } from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { registerThreadProvider } from './thread-provider-catalog.js';
import { createConversationFromRequest } from './conversation-create.js';

let db: ZccDatabase;
let dir: string;
let unregister: () => void;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zcc-create-order-'));
  db = openDatabase(join(dir, 'db.sqlite'));
  unregister = registerThreadProvider('test', {
    id: 'test-provider', displayName: 'Test', models: { scope: 'workspace' },
    capabilities: { supportsServiceTier: false, fork: 'none', supportsManualCompaction: false,
      supportsThreadArchive: false, supportsThreadRename: false, permissionModes: ['full'],
      reasoningLevels: ['low', 'high'] }, composerActions: []
  }).unregister;
});
afterEach(() => { unregister(); db.close(); rmSync(dir, { recursive: true, force: true }); });

function harness(opts: { provisionFails?: boolean; remote?: boolean; provisionPath?: string } = {}) {
  if (opts.remote) upsertHost(db, { name: 'primary', hostKeyHash: 'p'.repeat(64), isPrimary: true });
  const hostId = upsertHost(db, { name: 'exec', hostKeyHash: 'h'.repeat(64) }).id;
  const project = { id: 'p', name: 'Test', path: dir, hostId, ...(opts.remote ? { remote: { host: 'box.example', user: 'dev' } } : {}) };
  const emitThreadEvent = vi.fn(async () => {});
  const commands: string[] = [];
  const catalogRead = vi.fn(async (_request: { cwd?: string }) => ({
    models: [{ id: 'good', model: 'good', displayName: 'Good', description: '', isDefault: true,
      supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }], defaultReasoningEffort: 'low' }],
    selectedOnlyModels: [], modelLoadError: null
  }));
  const ctx = {
    db, dataDir: dir, toProjects: () => [project], projects: { list: () => [project] },
    config: { getConfig: () => ({ customModels: [], remoteDefaultPath: '/mnt/work' }) }, hub: { emit: vi.fn() },
    pluginHostArtifacts: { get: () => ({ digest: 'a'.repeat(64), byteLength: 1 }) },
    modelCatalogs: { read: catalogRead },
    plugins: { admitDispatch: vi.fn(async () => ({ action: 'proceed' })), sessionTools: () => ({}), emitThreadEvent },
    pendingInteractions: { interruptPendingInteractionsForThreadIds: vi.fn(), hasPendingThreadInteraction: () => false },
    hostHub: {
      resolveHostId: () => hostId, ensureHostSessionReady: () => {}, connectedHostIds: () => [hostId],
      callHostOnlineRpc: async ({ command }: { command: { type: string } }) => {
        commands.push(command.type);
        if (command.type === 'host.inspect_directories') {
          return { directories: [{ requestedPath: '/mnt/work', path: '/home/dev/work', status: 'ready' }] };
        }
        if (command.type === 'environment.provision') {
          if (opts.provisionFails) throw Object.assign(new Error('provider crashed'), { code: 'provider_unavailable' });
          return { path: opts.provisionPath ?? (opts.remote ? '/home/dev/work' : dir), isGitRepo: false, isWorktree: false };
        }
        if (command.type === 'thread.start') return { providerThreadId: 'pt' };
        return {};
      }
    }
  } as unknown as ProductHttpContext;
  const eventNames = () => emitThreadEvent.mock.calls.map(([event]) => (event as { name: string }).name);
  const readCwds = () => catalogRead.mock.calls.map(([request]) => request.cwd);
  return { ctx, hostId, project, commands, eventNames, readCwds, threads: () => listConversationThreadsByProject(db, 'p', false, { includeHidden: true }) };
}

const request = (extra: Record<string, unknown> = {}) =>
  ({ projectId: 'p', providerId: 'test-provider', input: ['say hi'], ...extra }) as Parameters<typeof createConversationFromRequest>[1];

describe('SDK child threads on SSH Projects', () => {
  const child = (hostId: string, expectedRemoteEnvironmentId: string) =>
    request({ hostId, expectedRemoteEnvironmentId, origin: 'system', originPluginId: 'helper', visibility: 'hidden' });

  it.each([true, false])('revalidates a mapped secondary checkout on the same machine (replaced=%s)', async replaced => {
    const h = harness({ provisionPath: '/home/dev/work' });
    const primary = upsertHost(db, { name: 'primary', hostKeyHash: 'p'.repeat(64), isPrimary: true });
    Object.assign(h.project, { hostId: primary.id, sources: [{ id: 'second', hostId: h.hostId, path: '/mnt/work', createdAt: 1 }] });
    const env = createEnvironment(db, { projectId: 'p', hostId: h.hostId, path: replaced ? '/home/dev/old' : '/home/dev/work', status: 'ready' });
    const launch = createConversationFromRequest(h.ctx, request({ origin: 'system', originPluginId: 'helper',
      hostId: h.hostId, environment: { kind: 'reuse', environmentId: env.id }, model: 'good' }));
    if (replaced) {
      await expect(launch).rejects.toMatchObject({ code: 'host-workspace-mismatch' });
      expect(h.readCwds()).toEqual([]);
      expect(h.threads()).toHaveLength(0);
      expect(h.commands).not.toContain('environment.provision');
    } else {
      await expect(launch).resolves.toMatchObject({ hostId: h.hostId, environmentId: env.id });
      expect(h.commands).toContain('thread.start');
    }
    expect(h.commands).toContain('host.inspect_directories');
  });

  it('reattaches the current unmanaged checkout after resolving its path on the selected daemon', async () => {
    const h = harness({ remote: true });
    const env = createEnvironment(db, { projectId: 'p', hostId: h.hostId, path: '/home/dev/work', status: 'ready' });
    const thread = await createConversationFromRequest(h.ctx, child(h.hostId, env.id));
    expect(thread).toMatchObject({ projectId: 'p', hostId: h.hostId, environmentId: env.id, originPluginId: 'helper' });
    expect(h.commands).toContain('host.inspect_directories');
    expect(h.commands).toContain('environment.provision');
    expect(h.commands).toContain('thread.start');
  });

  it.each(['missing', 'different Project', 'different host', 'old path', 'managed', 'personal', 'retiring', 'retargeted alias'])(
    'rejects an environment with %s before provisioning or creating a child', async reason => {
      const h = harness({ remote: true });
      const foreign = upsertHost(db, { name: 'other', hostKeyHash: 'o'.repeat(64) });
      const id = reason === 'missing' ? 'missing' : createEnvironment(db, {
        projectId: reason === 'different Project' ? 'other' : 'p',
        hostId: reason === 'different host' ? foreign.id : h.hostId,
        path: reason === 'old path' ? '/home/dev/old' : reason === 'retargeted alias' ? '/mnt/work' : '/home/dev/work',
        status: reason === 'retiring' ? 'retiring' : 'ready',
        managed: reason === 'managed',
        workspaceProvisionType: reason === 'personal' ? 'personal' : 'unmanaged'
      }).id;
      await expect(createConversationFromRequest(h.ctx, { ...child(h.hostId, id), model: 'good' })).rejects.toMatchObject({ code: 'host-workspace-mismatch' });
      expect(h.readCwds()).toEqual([]);
      expect(h.threads()).toHaveLength(0);
      expect(h.commands).not.toContain('environment.provision');
    }
  );

  it('refuses a changed host binding before contacting the replacement machine', async () => {
    const h = harness({ remote: true });
    await expect(createConversationFromRequest(h.ctx, child('old-host', 'env'))).rejects.toMatchObject({ code: 'host-workspace-mismatch' });
    expect(h.commands).toEqual([]);
  });

  it('refuses a Project that has become local', async () => {
    const h = harness();
    await expect(createConversationFromRequest(h.ctx, child(h.hostId, 'env'))).rejects.toMatchObject({ code: 'host-workspace-mismatch' });
    expect(h.threads()).toHaveLength(0);
  });

  it('stops before starting the provider if the directory changes during re-attach', async () => {
    const h = harness({ remote: true, provisionPath: '/home/dev/changed' });
    const env = createEnvironment(db, { projectId: 'p', hostId: h.hostId, path: '/home/dev/work', status: 'ready' });
    await expect(createConversationFromRequest(h.ctx, child(h.hostId, env.id))).rejects.toMatchObject({ code: 'host-workspace-mismatch' });
    expect(h.commands).not.toContain('thread.start');
    expect(h.threads()[0]).toMatchObject({ status: 'error' });
  });

  it.each([{ kind: 'reuse', environmentId: 'chosen' }, { kind: 'worktree' }, { kind: 'personal' }])(
    'keeps arbitrary remote environment requests forbidden for %o', async environment => {
      const h = harness({ remote: true });
      await expect(createConversationFromRequest(h.ctx, request({ originPluginId: 'helper', hostId: h.hostId, environment })))
        .rejects.toMatchObject({ code: 'remote-unsupported' });
      expect(h.threads()).toHaveLength(0);
    }
  );
});

describe('createConversationFromRequest validation ordering (#1210)', () => {
  it.each([
    ['invalid-model', { model: 'nope' }],
    ['invalid-reasoning-level', { model: 'good', reasoningLevel: 'high' }]
  ])('%s leaves no thread, environment work or plugin events', async (code, extra) => {
    const h = harness();
    await expect(createConversationFromRequest(h.ctx, request(extra))).rejects.toMatchObject({ status: 400, code });
    expect(h.threads()).toHaveLength(0);
    expect(h.commands).not.toContain('environment.provision');
    expect(h.commands).not.toContain('thread.start');
    expect(h.eventNames()).not.toContain('thread.created');
    expect(h.eventNames()).not.toContain('thread.failed');
  });

  it('rejects an invalid model on the deferred first-turn path without a row', async () => {
    const h = harness();
    await expect(createConversationFromRequest(h.ctx, request({ model: 'nope', input: [], deferFirstTurn: true })))
      .rejects.toMatchObject({ code: 'invalid-model' });
    expect(h.threads()).toHaveLength(0);
  });

  it('a valid model creates the thread', async () => {
    const h = harness();
    await createConversationFromRequest(h.ctx, request({ model: 'good', reasoningLevel: 'low' }));
    expect(h.threads()).toHaveLength(1);
    expect(h.eventNames()).toContain('thread.created');
  });

  it('a genuine launch failure still keeps an errored thread and emits thread.failed', async () => {
    const h = harness({ provisionFails: true });
    await expect(createConversationFromRequest(h.ctx, request({ model: 'good' }))).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(h.threads()).toHaveLength(1);
    expect(h.threads()[0]).toMatchObject({ status: 'error' });
    expect(h.eventNames()).toContain('thread.failed');
  });

  describe('catalogue cwd and environment choice', () => {
    it('reads the new unmanaged checkout path when the host owns the cwd', async () => {
      const h = harness({ remote: true });
      await expect(createConversationFromRequest(h.ctx, request({ model: 'nope' }))).rejects.toMatchObject({ code: 'invalid-model' });
      expect(h.readCwds()).toEqual([expect.any(String)]);
      expect(h.threads()).toHaveLength(0);
    });

    it('validates a new managed worktree against the source checkout', async () => {
      const h = harness();
      await expect(createConversationFromRequest(h.ctx, request({ model: 'nope', environment: { kind: 'worktree' } })))
        .rejects.toMatchObject({ code: 'invalid-model' });
      expect(h.readCwds()).toEqual([dir]);
      expect(h.threads()).toHaveLength(0);
      expect(h.commands).not.toContain('environment.provision');
    });

    it('validates a reused environment against its own path and creates no thread', async () => {
      const h = harness();
      const env = createEnvironment(db, { projectId: 'p', hostId: h.hostId, path: dir, status: 'ready', workspaceProvisionType: 'managed-worktree' });
      await expect(createConversationFromRequest(h.ctx, request({ model: 'nope', environment: { kind: 'reuse', environmentId: env.id } })))
        .rejects.toMatchObject({ code: 'invalid-model' });
      expect(h.readCwds()).toEqual([dir]);
      expect(h.threads()).toHaveLength(0);
    });

    it.each(['missing', 'foreign'])('a %s reused environment keeps its own error even with a bad model', async (kind) => {
      const h = harness();
      const environmentId = kind === 'missing'
        ? '00000000-0000-4000-8000-000000000000'
        : createEnvironment(db, { projectId: 'other', hostId: h.hostId, path: dir, status: 'ready' }).id;
      await expect(createConversationFromRequest(h.ctx, request({ model: 'nope', environment: { kind: 'reuse', environmentId } })))
        .rejects.toMatchObject({ status: 404, code: 'unknown-environment' });
      expect(h.readCwds()).toEqual([]);
      expect(h.threads()).toHaveLength(0);
    });

    it('names the resolved provider id in the invalid-provider message', async () => {
      const h = harness();
      await expect(createConversationFromRequest(h.ctx, request({ providerId: 'no-such-provider' })))
        .rejects.toMatchObject({ code: 'invalid-provider', message: expect.stringContaining('no-such-provider') });
    });
  });
});
