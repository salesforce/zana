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

function harness(opts: { provisionFails?: boolean; remote?: boolean } = {}) {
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
    config: { getConfig: () => ({ customModels: [], remoteDefaultPath: '~/work' }) }, hub: { emit: vi.fn() },
    pluginHostArtifacts: { get: () => ({ digest: 'a'.repeat(64), byteLength: 1 }) },
    modelCatalogs: { read: catalogRead },
    plugins: { admitDispatch: vi.fn(async () => ({ action: 'proceed' })), sessionTools: () => ({}), emitThreadEvent },
    pendingInteractions: { interruptPendingInteractionsForThreadIds: vi.fn(), hasPendingThreadInteraction: () => false },
    hostHub: {
      resolveHostId: () => hostId, ensureHostSessionReady: () => {}, connectedHostIds: () => [hostId],
      callHostOnlineRpc: async ({ command }: { command: { type: string } }) => {
        commands.push(command.type);
        if (command.type === 'environment.provision') {
          if (opts.provisionFails) throw Object.assign(new Error('provider crashed'), { code: 'provider_unavailable' });
          return { path: dir, isGitRepo: false, isWorktree: false };
        }
        if (command.type === 'thread.start') return { providerThreadId: 'pt' };
        return {};
      }
    }
  } as unknown as ProductHttpContext;
  const eventNames = () => emitThreadEvent.mock.calls.map(([event]) => (event as { name: string }).name);
  const readCwds = () => catalogRead.mock.calls.map(([request]) => request.cwd);
  return { ctx, hostId, project, commands, eventNames, readCwds, threads: () => listConversationThreadsByProject(db, 'p') };
}

const request = (extra: Record<string, unknown> = {}) =>
  ({ projectId: 'p', providerId: 'test-provider', input: ['say hi'], ...extra }) as Parameters<typeof createConversationFromRequest>[1];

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
