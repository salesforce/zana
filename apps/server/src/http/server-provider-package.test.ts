import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { preparePluginRuntime } from '../../../../packages/plugin-build/src/prepare-plugin-runtime.js';
import { startProductServer } from './product-server.js';
import { attachProductPluginService } from './product-plugins.js';
import { getThreadProvider } from '../services/threads/thread-provider-catalog.js';
import { serverThreads } from '../services/providers/server-threads.js';
import { BUILTIN_PLUGINS } from '../plugins/builtin-registry.js';

it('registers an opt-in server provider from its shipped bytes, then removes its authority on disable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zcc-server-provider-package-'));
  const dataDir = join(root, 'product'),
    bundledRoot = join(root, 'bundled');
  const entry = BUILTIN_PLUGINS.find((p) => p.serverProvider);
  expect(entry).toBeDefined();
  const { name, pluginId, serverProvider } = entry!;
  const id = serverProvider!.id;
  for (const key of serverProvider!.environment) vi.stubEnv(key, '');
  vi.stubEnv('OPENAI_API_KEY', 'sk-synthetic-catalog-only');
  vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off');
  vi.stubEnv('ZCC_COMMUNITY_MARKETPLACE_SOURCE', 'off');
  vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off');
  let server: Awaited<ReturnType<typeof startProductServer>> | undefined;
  try {
    await preparePluginRuntime(resolve('plugins', name), join(bundledRoot, name), '1.0.0');
    server = await startProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    server.ctx.pluginDeviceKey = async () => new Uint8Array(32).fill(17);
    const plugins = await attachProductPluginService(server.ctx, { bundledRoot });
    expect(server.ctx.hostHub.connectedHostIds()).toEqual([]);
    expect(plugins.get(pluginId)).toMatchObject({ enabled: false });
    expect(getThreadProvider(id)).toBeUndefined();
    await plugins.enable(pluginId);
    expect(plugins.get(pluginId)).toMatchObject({ enabled: true, status: 'running' });
    expect(getThreadProvider(id)).toMatchObject({ id, placement: 'server' });
    const catalog = await serverThreads(server.ctx).models(id);
    expect(catalog.models.some((m) => m.id.startsWith('openai/') && m.isDefault)).toBe(true);
    expect(JSON.stringify(catalog)).not.toContain('synthetic-catalog-only');
    const res = await fetch(new URL('/api/v1/system/execution-options?providerId=' + id, server.url));
    expect(res.status).toBe(200);
    const data = (await res.json()) as { models: { id: string }[] };
    expect(data.models.map((row) => row.id)).toEqual(catalog.models.map((row) => row.id));
    // Use the same worker boundary as the desktop, never a real credential or endpoint.
    const accounts = async () =>
      (await plugins.callRpc(pluginId, 'desktop.accountsList', {})) as {
        revision: string;
        accounts: { id: string; label: string }[];
        models: string[];
        canSave: boolean;
      };
    const pending = (await plugins.callRpc(pluginId, 'desktop.chatgptStart', {})) as {
      id: string;
      url: string;
    };
    expect(new URL(pending.url).origin).toBe('https://auth.openai.com');
    expect(
      await plugins.callRpc(pluginId, 'desktop.chatgptStatus', { id: pending.id, cancel: true }),
    ).toEqual({ status: 'cancelled' });
    const initial = await accounts();
    expect(initial.canSave).toBe(true);
    const key = 'synthetic-account-for-package-test';
    await plugins.callRpc(pluginId, 'desktop.accountsUpdate', {
      action: 'add',
      revision: initial.revision,
      provider: 'anthropic',
      label: 'Fixture',
      key,
    });
    const saved = await accounts();
    expect(saved.accounts).toMatchObject([{ label: 'Fixture' }]);
    expect(JSON.stringify(saved)).not.toContain(key);
    expect(saved.models.some((m) => m.startsWith('anthropic/'))).toBe(true);
    const bound = (await serverThreads(server.ctx).models(id)).models.find((m) =>
      m.id.endsWith('@' + saved.accounts[0]!.id),
    );
    expect(bound?.displayName).toContain('Fixture');
    expect(JSON.stringify(bound)).not.toContain(key);
    const pick = saved.models.find((m) => m.startsWith('anthropic/'))!;
    await plugins.callRpc(pluginId, 'desktop.accountsUpdate', {
      action: 'model',
      revision: saved.revision,
      model: pick,
    });
    expect((await serverThreads(server.ctx).models(id)).models.find((m) => m.isDefault)?.id).toBe(pick);
    await plugins.disable(pluginId);
    await plugins.enable(pluginId);
    const restored = await accounts();
    expect(restored.accounts).toEqual(saved.accounts);
    await plugins.callRpc(pluginId, 'desktop.accountsUpdate', {
      action: 'remove',
      revision: restored.revision,
      id: restored.accounts[0]!.id,
    });
    expect((await accounts()).models.some((m) => m.startsWith('anthropic/'))).toBe(false);
    await plugins.disable(pluginId);
    expect(getThreadProvider(id)).toBeUndefined();
    await expect(serverThreads(server.ctx).models(id)).rejects.toThrow(/unavailable/);
  } finally {
    await server?.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

it('keeps the Harness settings worker sandboxed with only the network grant', () => {
  const manifest = JSON.parse(readFileSync(resolve('plugins/zana-harness/package.json'), 'utf8'));
  expect(manifest.zcc.sandbox).toEqual({ net: true });
});
