import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listConversationThreadsByProject, openDatabase, upsertHost, type ZccDatabase } from '@zana-ai/zcc-db';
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

function harness(opts: { provisionFails?: boolean } = {}) {
  const hostId = upsertHost(db, { name: 'exec', hostKeyHash: 'h'.repeat(64) }).id;
  const project = { id: 'p', name: 'Test', path: dir, hostId };
  const emitThreadEvent = vi.fn(async () => {});
  const commands: string[] = [];
  const ctx = {
    db, dataDir: dir, toProjects: () => [project], projects: { list: () => [project] },
    config: { getConfig: () => ({ customModels: [] }) }, hub: { emit: vi.fn() },
    pluginHostArtifacts: { get: () => ({ digest: 'a'.repeat(64), byteLength: 1 }) },
    modelCatalogs: { read: vi.fn(async () => ({
      models: [{ id: 'good', model: 'good', displayName: 'Good', description: '', isDefault: true,
        supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }], defaultReasoningEffort: 'low' }],
      selectedOnlyModels: [], modelLoadError: null
    })) },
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
  return { ctx, commands, eventNames, threads: () => listConversationThreadsByProject(db, 'p') };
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
});
