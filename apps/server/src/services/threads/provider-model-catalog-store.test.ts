import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSqliteDatabase, migrate, type ZccDatabase } from '@zana-ai/zcc-db';
import type { AvailableModel } from '@zana-ai/zcc-domain/thread-runtime';
import {
  PROVIDER_MODEL_INFREQUENT_FAILURE_TTL_MS,
  PROVIDER_MODEL_INFREQUENT_FRESH_MS,
  PROVIDER_MODEL_INFREQUENT_VALIDATION_REFRESH_MS,
  ProviderModelCatalogStore
} from './provider-model-catalog-store.js';

const model = (id: string): AvailableModel => ({
  id,
  model: id,
  displayName: id,
  description: id,
  supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Medium' }],
  defaultReasoningEffort: 'medium',
  isDefault: true
});

function database(): ZccDatabase {
  const sqlite = createSqliteDatabase(':memory:');
  sqlite.pragma('foreign_keys = ON');
  migrate(sqlite);
  sqlite.prepare(`INSERT INTO hosts (
    id, name, type, host_key_hash, created_at, updated_at
  ) VALUES ('host-1', 'Host', 'persistent', 'hash', 1, 1)`).run();
  return {
    file: ':memory:',
    sqlite,
    transaction: <T>(fn: () => T) => sqlite.transaction(fn)(),
    close: () => sqlite.close()
  };
}

const launch = {
  pluginId: 'provider-test',
  source: { kind: 'daemon-bundled' as const, id: 'fake' },
  capabilities: {
    supportsServiceTier: false,
    permissionModes: ['full'],
    supportsThreadArchive: false,
    supportsThreadRename: false,
    fork: 'none' as const
  }
};

describe('ProviderModelCatalogStore', () => {
  const databases: ZccDatabase[] = [];
  afterEach(() => databases.splice(0).forEach((db) => db.close()));

  it('coalesces discovery and persists a host-scoped catalog across store instances', async () => {
    const db = database(); databases.push(db);
    const rpc = vi.fn(async () => ({ models: [model('live')], selectedOnlyModels: [] }));
    const request = { hostId: 'host-1', providerId: 'fake', scope: 'host' as const, cwd: '/ignored', bridgeLaunch: launch };
    const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc });
    const [first, second] = await Promise.all([store.read(request), store.read(request)]);
    expect(first.models[0]?.model).toBe('live');
    expect(second.models[0]?.model).toBe('live');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]?.[0].command).not.toHaveProperty('cwd');

    const restored = new ProviderModelCatalogStore({ db, callHostOnlineRpc: vi.fn() });
    expect((await restored.read(request)).models[0]?.model).toBe('live');
  });

  it('serves last-good data with an error when a forced refresh fails', async () => {
    const db = database(); databases.push(db);
    const rpc = vi.fn()
      .mockResolvedValueOnce({ models: [model('live')], selectedOnlyModels: [] })
      .mockRejectedValueOnce(new Error('provider model list timed out'));
    const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc });
    const request = { hostId: 'host-1', providerId: 'fake', scope: 'workspace' as const, cwd: '/work', bridgeLaunch: launch };
    await store.read(request);
    const stale = await store.read({ ...request, forceRefresh: true });
    expect(stale.models[0]?.model).toBe('live');
    expect(stale.modelLoadError?.code).toBe('timeout');
    expect(rpc.mock.calls[0]?.[0].command.cwd).toBe('/work');
  });

  it('refreshes a young catalog when validation asks for a missing model', async () => {
    const db = database(); databases.push(db);
    let now = 1_000_000;
    const rpc = vi.fn()
      .mockResolvedValueOnce({ models: [model('old')], selectedOnlyModels: [] })
      .mockResolvedValueOnce({ models: [model('new')], selectedOnlyModels: [] });
    const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
    const request = { hostId: 'host-1', providerId: 'fake', scope: 'host' as const, bridgeLaunch: launch };
    await store.read(request);
    now += 61_000;
    expect((await store.read({ ...request, requiredModel: 'new' })).models[0]?.model).toBe('new');
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('does not serve stale models across an authentication failure', async () => {
    const db = database(); databases.push(db);
    const rpc = vi.fn()
      .mockResolvedValueOnce({ models: [model('private')], selectedOnlyModels: [] })
      .mockRejectedValueOnce(Object.assign(new Error('authentication required'), { code: 'auth_required' }));
    const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc });
    const request = { hostId: 'host-1', providerId: 'fake', scope: 'host' as const, bridgeLaunch: launch };
    await store.read(request);
    const result = await store.read({ ...request, forceRefresh: true });
    expect(result.models).toEqual([]);
    expect(result.modelLoadError?.code).toBe('auth_required');
  });

  describe('refresh: infrequent', () => {
    const request = {
      hostId: 'host-1', providerId: 'fake', scope: 'host' as const,
      bridgeLaunch: launch, refresh: 'infrequent' as const
    };

    it('keeps a catalog fresh for an hour instead of five minutes', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn(async () => ({ models: [model('live')], selectedOnlyModels: [] }));
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      await store.read(request);
      now += 30 * 60_000;
      await store.read(request);
      expect(rpc).toHaveBeenCalledTimes(1);
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      await store.read(request);
      expect(rpc).toHaveBeenCalledTimes(2);
    });

    it('default refresh still re-probes after five minutes', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn(async () => ({ models: [model('live')], selectedOnlyModels: [] }));
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      const { refresh: _refresh, ...plain } = request;
      await store.read({ ...plain, refresh: 'default' });
      now += 6 * 60_000;
      await store.read(plain);
      expect(rpc).toHaveBeenCalledTimes(2);
    });

    it('serves failures from cache for five minutes, then probes once more', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      // A failure is cached only against a previous entry, so seed one.
      const seeded = vi.fn()
        .mockResolvedValueOnce({ models: [model('live')], selectedOnlyModels: [] })
        .mockRejectedValue(new Error('provider model list timed out'));
      const seededStore = new ProviderModelCatalogStore({ db, callHostOnlineRpc: seeded, now: () => now });
      await seededStore.read(request);
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS + 1;
      expect((await seededStore.read(request)).modelLoadError?.code).toBe('timeout');
      expect(seeded).toHaveBeenCalledTimes(2);
      for (const delay of [1_000, 4_000, 15_000, 30_000, 60_000, 100_000]) {
        now += delay;
        expect((await seededStore.read(request)).modelLoadError?.code).toBe('timeout');
      }
      expect(seeded).toHaveBeenCalledTimes(2);
      now += PROVIDER_MODEL_INFREQUENT_FAILURE_TTL_MS;
      await seededStore.read(request);
      expect(seeded).toHaveBeenCalledTimes(3);
    });

    it('uses a ten minute validation refresh for a missing required model', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn()
        .mockResolvedValueOnce({ models: [model('old')], selectedOnlyModels: [] })
        .mockResolvedValueOnce({ models: [model('new')], selectedOnlyModels: [] });
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      await store.read(request);
      now += 61_000;
      await store.read({ ...request, requiredModel: 'new' });
      expect(rpc).toHaveBeenCalledTimes(1);
      now += PROVIDER_MODEL_INFREQUENT_VALIDATION_REFRESH_MS;
      expect((await store.read({ ...request, requiredModel: 'new' })).models[0]?.model).toBe('new');
      expect(rpc).toHaveBeenCalledTimes(2);
    });

    it('forceRefresh and invalidate bypass the long TTLs', async () => {
      const db = database(); databases.push(db);
      const rpc = vi.fn(async () => ({ models: [model('live')], selectedOnlyModels: [] }));
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => 10_000_000 });
      await store.read(request);
      await store.read({ ...request, forceRefresh: true });
      expect(rpc).toHaveBeenCalledTimes(2);
      store.invalidate({ providerId: 'fake' });
      await store.read(request);
      expect(rpc).toHaveBeenCalledTimes(3);
    });

    it('does not re-probe after an app restart inside the TTL', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const first = vi.fn(async () => ({ models: [model('live')], selectedOnlyModels: [] }));
      await new ProviderModelCatalogStore({ db, callHostOnlineRpc: first, now: () => now }).read(request);
      now += 30 * 60_000;
      const second = vi.fn();
      const restarted = new ProviderModelCatalogStore({ db, callHostOnlineRpc: second, now: () => now });
      expect((await restarted.read(request)).models[0]?.model).toBe('live');
      expect(second).not.toHaveBeenCalled();
    });
  });
  describe('lazy (session-free) refresh', () => {
    const request = {
      hostId: 'host-1', providerId: 'fake', scope: 'host' as const,
      bridgeLaunch: launch, refresh: 'infrequent' as const
    };
    const enriched: AvailableModel = {
      ...model('a'),
      supportedReasoningEfforts: [
        { reasoningEffort: 'low', description: 'Low' },
        { reasoningEffort: 'high', description: 'High' }
      ]
    };
    const full = { models: [enriched, model('gone')], selectedOnlyModels: [], acpMode: { options: [{ value: 'build' }] } };
    const basic = (...ids: string[]) => ({
      models: ids.map((id, index) => ({ ...model(id), isDefault: index === 0 })),
      selectedOnlyModels: [],
      detail: 'basic' as const
    });
    const lazyFlags = (rpc: ReturnType<typeof vi.fn>) =>
      rpc.mock.calls.map(([call]) => (call as { command: { lazy?: boolean } }).command.lazy);

    it('first load is a full probe, a later TTL refresh is lazy and keeps enriched rows, modes and drops absent ids', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn()
        .mockResolvedValueOnce(full)
        .mockResolvedValueOnce(basic('a', 'fresh'));
      const onChanged = vi.fn();
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now, onChanged });
      await store.read(request);
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      const result = await store.read({ ...request, requiredModel: 'missing' });
      expect(lazyFlags(rpc)).toEqual([undefined, true]);
      expect(result.models.map((row) => row.id)).toEqual(['a', 'fresh']);
      expect(result.models[0]?.supportedReasoningEfforts).toHaveLength(2);
      expect(result.models[1]?.isDefault).toBe(false);
      expect(result.acpMode).toEqual({ options: [{ value: 'build' }] });
      expect(result).not.toHaveProperty('detail');
      expect(result.modelLoadError).toBeNull();
      expect(onChanged).toHaveBeenCalledTimes(2);
    });

    it('does not go lazy for forced refreshes, default-refresh providers or a changed launch', async () => {
      const db = database(); databases.push(db);
      const rpc = vi.fn(async () => full);
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => 1_000_000 });
      await store.read(request);
      await store.read({ ...request, forceRefresh: true });
      await store.read({ ...request, refresh: 'default', forceRefresh: true });
      await store.read({
        ...request,
        bridgeLaunch: { ...launch, source: { kind: 'daemon-bundled' as const, id: 'other' } }
      });
      expect(lazyFlags(rpc)).toEqual([undefined, undefined, undefined, undefined]);
    });

    it('stays lazy after a failed lazy refresh and never escalates to a session probe', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn()
        .mockResolvedValueOnce(full)
        .mockRejectedValue(new Error('timeout'));
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      await store.read(request);
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      await store.read(request); // lazy, fails
      await store.read(request); // inside failure TTL: suppressed
      expect(rpc).toHaveBeenCalledTimes(2);
      for (let i = 0; i < 3; i += 1) {
        now += PROVIDER_MODEL_INFREQUENT_FAILURE_TTL_MS;
        const result = await store.read(request);
        expect(result.models.map((row) => row.id)).toEqual(['a', 'gone']);
        expect(result.modelLoadError).not.toBeNull();
      }
      expect(lazyFlags(rpc)).toEqual([undefined, true, true, true, true]);
    });

    it('stops requesting lazy once a lazy request returns a full result, and tags later failures as full', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn()
        .mockResolvedValueOnce(full)
        .mockResolvedValueOnce(full) // lazy requested, bridge ignored it
        .mockResolvedValueOnce(full)
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValueOnce(full);
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      await store.read(request);
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      await store.read(request); // lazy -> full result
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      await store.read(request); // no lazy
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      const failed = await store.read(request); // no lazy, fails
      expect(failed.modelLoadError).not.toBeNull();
      now += PROVIDER_MODEL_INFREQUENT_FAILURE_TTL_MS;
      const recovered = await store.read(request); // still full
      expect(lazyFlags(rpc)).toEqual([undefined, true, undefined, undefined, undefined]);
      expect(recovered.modelLoadError).toBeNull();
    });

    it('forced refresh after a lazy failure is a full probe', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn()
        .mockResolvedValueOnce(full)
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValueOnce(full);
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      await store.read(request);
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      await store.read(request);
      const result = await store.read({ ...request, forceRefresh: true });
      expect(lazyFlags(rpc)).toEqual([undefined, true, undefined]);
      expect(result.modelLoadError).toBeNull();
    });

    it('retries with the full probe after a failed full refresh', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn()
        .mockResolvedValueOnce(full)
        .mockRejectedValueOnce(new Error('timeout'))
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValueOnce(full);
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      await store.read(request);
      await store.read({ ...request, forceRefresh: true }); // full, fails
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      await store.read(request); // full again, fails
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      await store.read(request);
      expect(lazyFlags(rpc)).toEqual([undefined, undefined, undefined, undefined]);
    });

    it('first load with no prior catalog is a full probe even after a failure', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn()
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValueOnce(full);
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      await store.read(request);
      now += PROVIDER_MODEL_INFREQUENT_FAILURE_TTL_MS;
      await store.read(request);
      expect(lazyFlags(rpc)).toEqual([undefined, undefined]);
    });

    it('keeps the previous catalog when the lazy listing fails', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn()
        .mockResolvedValueOnce(full)
        .mockRejectedValueOnce(new Error('lazy model list failed'));
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      await store.read(request);
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      const result = await store.read(request);
      expect(result.models.map((row) => row.id)).toEqual(['a', 'gone']);
      expect(result.modelLoadError).not.toBeNull();
    });

    it('treats an empty basic listing as a failure and keeps the catalog', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn()
        .mockResolvedValueOnce(full)
        .mockResolvedValueOnce({ models: [], selectedOnlyModels: [], detail: 'basic' });
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
      await store.read(request);
      now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
      const result = await store.read(request);
      expect(result.models).toHaveLength(2);
      expect(result.modelLoadError).not.toBeNull();
    });

    it('rejects a basic listing that was not requested lazily', async () => {
      const db = database(); databases.push(db);
      const rpc = vi.fn(async () => basic('a'));
      const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => 1_000_000 });
      const result = await store.read(request);
      expect(result.models).toEqual([]);
      expect(result.modelLoadError).not.toBeNull();
    });

    it('persists the merged catalog so a restart serves it without a probe', async () => {
      const db = database(); databases.push(db);
      let now = 1_000_000;
      const rpc = vi.fn().mockResolvedValueOnce(full).mockResolvedValueOnce(basic('a'));
      await (async () => {
        const store = new ProviderModelCatalogStore({ db, callHostOnlineRpc: rpc, now: () => now });
        await store.read(request);
        now += PROVIDER_MODEL_INFREQUENT_FRESH_MS;
        await store.read(request);
      })();
      const restarted = new ProviderModelCatalogStore({ db, callHostOnlineRpc: vi.fn(), now: () => now });
      expect((await restarted.read(request)).models.map((row) => row.id)).toEqual(['a']);
    });
  });
});
