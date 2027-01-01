/**
 * The attached plugin service forwards a provider's declared model refresh
 * policy to the model catalog store, for thread defaults, explicit model
 * loads, and the startup prewarm. Collaborators are mocked so the closure
 * handed to `createPluginService` can be called directly.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const serverModels = vi.hoisted(() => vi.fn(async () => ({models:[{model:'test/first'}],selectedOnlyModels:[],modelLoadError:null})));
const recover = vi.hoisted(() => vi.fn());
vi.mock('../services/providers/server-threads.js', () => ({serverThreads: () => ({models: serverModels})}));
vi.mock('../services/threads/server-placed-thread.js', () => ({recoverServerPlacedThreads: recover}));
const captured: { options?: Record<string, any> } = {};
const providers: Array<Record<string, any>> = [];
const read = vi.fn(async (..._args: unknown[]) => ({ models: [] }));

vi.mock('@zana-ai/zcc-db', async (original) => ({
  ...await original<typeof import('@zana-ai/zcc-db')>(),
  getConversationThread: () => ({ id: 't1', hostId: 'h1', providerId: 'infrequent' }),
  getEnvironment: () => null
}));
vi.mock('../plugins/plugin-service.js', () => ({
  createPluginService: (options: Record<string, unknown>) => {
    captured.options = options;
    return { stop: () => {}, start: async () => {}, status: () => 'running' };
  },
  defaultBundledRoot: () => '/bundled',
  toPluginAppSnapshot: () => ({})
}));
vi.mock('../services/threads/thread-provider-catalog.js', () => ({
  listThreadProviders: () => providers,
  canonicalThreadProviderId: (id: string) => id,
  getThreadProvider: (id: string) => providers.find((row) => row.id === id),
  bridgeLaunchForProvider: () => null
}));
vi.mock('../services/threads/thread-last-execution.js', () => ({ readLastThreadExecution: () => ({}) }));
vi.mock('../services/threads/thread-execution-options.js', () => ({
  overlayCustomModels: (listed: unknown) => listed,
  resolvePluginDefaultExecutionOptions: () => ({ ok: true })
}));
vi.mock('../services/interactions/interaction-service.js', () => ({ InteractionService: class {} }));
vi.mock('../services/interactions/interaction-maintenance.js', () => ({ startInteractionMaintenance: () => () => {} }));

const { createAttachedProductPluginService, startAttachedProductPluginService } = await import('./product-plugins.js');

function ctx() {
  return {
    db: {},
    dataDir: '/tmp/zcc-model-refresh-missing',
    hostHub: { resolveHostId: (id?: string) => id ?? 'local', connectedHostIds: () => ['h1'] },
    modelCatalogs: { read },
    config: { getConfig: () => ({ defaultThreadProviderId: 'infrequent' }) },
    projects: { list: () => [] },
    pendingInteractions: {}
  };
}

describe('model catalog refresh policy', () => {
  beforeEach(() => {
    read.mockClear();
    providers.splice(0, providers.length,
      { id: 'infrequent', models: { scope: 'host', refresh: 'infrequent' } },
      { id: 'unchosen', models: { scope: 'host' } },
      { id: 'plain' }
    );
  });

  it('passes a declared refresh policy for defaults and model loads, and undefined otherwise', async () => {
    createAttachedProductPluginService(ctx() as never, { bundledRoot: '/bundled' });
    const options = captured.options!;
    await options.defaultExecutionOptions({ threadId: 't1' });
    await options.loadProviderModels({ providerId: 'infrequent' });
    await options.loadProviderModels({ providerId: 'plain' });
    expect(read.mock.calls.map(([arg]) => (arg as { refresh?: string }).refresh)).toEqual(['infrequent', 'infrequent', undefined]);
  });

  it('loads explicit server models and thread defaults without machine discovery or prewarm', async () => {
    const c=ctx();
    providers[0].placement = 'server';
    const plugins=createAttachedProductPluginService(c as never, {bundledRoot:'/bundled'});
    Object.assign(c, {plugins});
    await startAttachedProductPluginService(c as never,plugins);
    expect(recover).toHaveBeenCalledWith(c);
    const options=captured.options!;
    await options.defaultExecutionOptions({threadId:'t1'});
    await expect(options.loadProviderModels({providerId:'infrequent'})).resolves.toMatchObject({models:[{model:'test/first'}]});
    expect(serverModels).toHaveBeenCalledTimes(2);
    expect(read).not.toHaveBeenCalled();
  });

  it('prewarms host-scoped providers with their refresh policy', async () => {
    const c = ctx();
    const plugins = createAttachedProductPluginService(c as never, { bundledRoot: '/bundled' });
    (c as { plugins?: unknown }).plugins = plugins;
    await startAttachedProductPluginService(c as never, plugins);
    // 'unchosen' is host-scoped but nobody's default: never warmed, never launched.
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]![0]).toMatchObject({ providerId: 'infrequent', scope: 'host', refresh: 'infrequent', prewarm: true });
  });
});
