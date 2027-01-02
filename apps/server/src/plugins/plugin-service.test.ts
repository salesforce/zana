import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPluginService as createService,
  defaultPluginDataDir,
  installBundledPlugin,
  isLegacyExtensionJsonPluginRoot,
  listBundledPluginCatalog,
  toPluginAppSnapshot
} from './plugin-service.js';
import { PluginAppSnapshotSchema } from '@zana-ai/zcc-contracts/runtime';
import { containsNativeAddon } from './plugin-api.js';
import { bridgeLaunchForProvider, getThreadProvider } from '../services/threads/thread-provider-catalog.js';
import { buildThreadExecutionOptions } from '../services/threads/thread-execution-options.js';
import { PluginHostArtifactRegistry } from './plugin-host-artifact-registry.js';
import { createPluginUninstalledStore, pluginUninstalledPath } from './plugin-uninstalled.js';

const marketplaceMaterializer = vi.hoisted(() => ({
  resolve: null as null | ((...args: Parameters<typeof import('./marketplace-source.js').materializeMarketplaceSource>) => ReturnType<typeof import('./marketplace-source.js').materializeMarketplaceSource>)
}));

const pluginBuilder = vi.hoisted(() => ({
  buildApp: null as null | ((...args: unknown[]) => Promise<void>)
}));

vi.mock('./marketplace-source.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./marketplace-source.js')>();
  return {
    ...actual,
    materializeMarketplaceSource: (...args: Parameters<typeof actual.materializeMarketplaceSource>) => (
      marketplaceMaterializer.resolve?.(...args) ?? actual.materializeMarketplaceSource(...args)
    )
  };
});

vi.mock('@zana-ai/zcc-plugin-build', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zana-ai/zcc-plugin-build')>();
  return {
    ...actual,
    buildPluginApp: (...args: Parameters<typeof actual.buildPluginApp>) =>
      pluginBuilder.buildApp?.(...args) ?? actual.buildPluginApp(...args)
  };
});

const roots: string[] = [];
const services: ReturnType<typeof createService>[] = [];
function createPluginService(...args: Parameters<typeof createService>) {
  const service = createService(...args); services.push(service); return service;
}

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-service-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const service of services.splice(0)) service.stop();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
  marketplaceMaterializer.resolve = null;
  pluginBuilder.buildApp = null;
});

function writePlugin(
  dir: string,
  id: string,
  serverSource?: string,
  zccExtra?: Record<string, unknown>
): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: `zcc-plugin-${id}`,
      version: '0.1.0',
      engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
      zcc: {
        name: id,
        description: `${id} plugin`,
        branding: { icon: 'Puzzle' },
        server: './server.mjs',
        app: './app.js',
        ...zccExtra
      }
    })
  );
  writeFileSync(
    join(dir, 'server.mjs'),
    serverSource ??
      `export default function plugin(zcc) {
        zcc.rpc.method('ping', () => ({ ok: true, id: zcc.pluginId }));
      }\n`
  );
  writeFileSync(join(dir, 'app.js'), 'export default { __zccPluginApp: true, setup() {} }\n');
  return dir;
}

function writeLegacyExtension(dir: string, id: string): string {
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: `zcc-extension-${id}`,
      version: '0.3.0',
      private: true,
      description: 'Legacy MainModule occupier'
    })
  );
  writeFileSync(
    join(dir, 'extension.json'),
    JSON.stringify({
      id,
      version: '0.3.0',
      title: 'Legacy',
      icon: 'Cloud',
      entry: { main: 'dist/main.mjs', renderer: 'dist/renderer.js' }
    })
  );
  writeFileSync(
    join(dir, 'dist/main.mjs'),
    `export default { id: ${JSON.stringify(id)}, async setup() { return { status: async () => ({ old: true }) }; } };\n`
  );
  writeFileSync(join(dir, 'dist/renderer.js'), 'export default {}\n');
  return dir;
}

describe('PluginService', () => {
  it('projects settings declarations without reading values and clears them when the runtime stops', async () => {
    const pluginDir = writePlugin(join(root(), 'settings-metadata'), 'settings-metadata', `export default api => { api.settings.define({ token: { type: 'string', label: 'Token', secret: true } }); };`);
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(pluginDir);
    expect(toPluginAppSnapshot(service.snapshot()[0])).toHaveProperty('hasSettings', true);
    expect(toPluginAppSnapshot(service.snapshot()[0])).not.toHaveProperty('values');
    await service.disable('settings-metadata');
    expect(toPluginAppSnapshot(service.snapshot()[0])).not.toHaveProperty('hasSettings');
    await service.enable('settings-metadata');
    expect(toPluginAppSnapshot(service.snapshot()[0])).toHaveProperty('hasSettings', true);
    writeFileSync(join(pluginDir, 'server.mjs'), 'export default () => {};');
    await service.reload('settings-metadata');
    expect(toPluginAppSnapshot(service.snapshot()[0])).toHaveProperty('hasSettings', false);
  });
  it('preserves coding-agent display grouping for disabled installs without exposing manifest extras', async () => {
    const dir = writePlugin(join(root(), 'custom-agent'), 'custom-agent', undefined, {
      extra: { threadProvider: true, privateSetting: '/private/plugin/path' }
    });
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(dir);
    await service.disable('custom-agent');
    const snapshot = service.snapshot()[0]!;
    expect(toPluginAppSnapshot(snapshot)).toMatchObject({ enabled: false, collection: 'coding-agents' });
    expect(toPluginAppSnapshot(snapshot)).not.toHaveProperty('experimental');
    expect(toPluginAppSnapshot(snapshot)).not.toHaveProperty('alwaysEnabled');
    expect(toPluginAppSnapshot(snapshot)).not.toHaveProperty('extra');
    expect(toPluginAppSnapshot({ ...snapshot, extra: { ptyHarness: true } })).toHaveProperty('collection', 'coding-agents');
    expect(toPluginAppSnapshot({ ...snapshot, extra: { threadProvider: false, ptyHarness: 'true' } })).not.toHaveProperty('collection');
    expect(toPluginAppSnapshot({ ...snapshot, extra: {} })).not.toHaveProperty('collection');
  });
  it('adds and removes a panel on reload without reinstalling, preserving the backend', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'evolving'), 'evolving', undefined, { app: undefined });
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    expect(service.snapshot()[0].appUrl).toBeNull();
    const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8'));
    pkg.version = '0.2.0'; pkg.zcc.app = './app.tsx';
    writeFileSync(join(pluginDir, 'app.tsx'), 'export default { __zccPluginApp: true, setup() {} };');
    writeFileSync(join(pluginDir, 'package.json'), JSON.stringify(pkg));
    await service.reload('evolving');
    expect(service.get('evolving')).toMatchObject({ version: '0.2.0', appEntry: './app.tsx', status: 'running' });
    expect(service.snapshot()[0].appUrl).toMatch(/assets\/app\.js/);
    expect(toPluginAppSnapshot(service.snapshot()[0])).toMatchObject({ sourceKind: 'path' });
    expect(toPluginAppSnapshot(service.snapshot()[0])).not.toHaveProperty('source');
    delete pkg.zcc.app;
    writeFileSync(join(pluginDir, 'package.json'), JSON.stringify(pkg));
    await service.reload('evolving');
    expect(service.snapshot()[0].appUrl).toBeNull();
    await expect(service.callRpc('evolving', 'ping', {})).resolves.toMatchObject({ ok: true });
  });

  it('surfaces the manifest peers capability on the renderer snapshot only when declared', async () => {
    const dataDir = root();
    const peerDir = writePlugin(join(root(), 'peerful'), 'peerful', undefined, { peers: true });
    const plainDir = writePlugin(join(root(), 'plain'), 'plain');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(peerDir);
    await service.install(plainDir);
    const rows = service.snapshot();
    expect(rows.find((row) => row.id === 'peerful')?.peers).toBe(true);
    expect(rows.find((row) => row.id === 'plain')?.peers).toBe(false);
    expect(toPluginAppSnapshot(rows.find((row) => row.id === 'peerful')!)).toMatchObject({ peers: true });
    expect(toPluginAppSnapshot(rows.find((row) => row.id === 'plain')!)).not.toHaveProperty('peers');
  });

  it('publishes declared zcc.cliAgents tokens on the renderer snapshot only when declared', async () => {
    const dataDir = root();
    const grantedDir = writePlugin(join(root(), 'cli-granted'), 'cli-granted', undefined, { cliAgents: ['submit', 'insert'] });
    const plainDir = writePlugin(join(root(), 'cli-plain'), 'cli-plain');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(grantedDir);
    await service.install(plainDir);
    const rows = service.snapshot();
    expect(toPluginAppSnapshot(rows.find((row) => row.id === 'cli-granted')!)).toMatchObject({ cliAgents: ['insert', 'submit'] });
    expect(toPluginAppSnapshot(rows.find((row) => row.id === 'cli-plain')!)).not.toHaveProperty('cliAgents');
    expect(rows.find((row) => row.id === 'cli-plain')).not.toHaveProperty('cliAgents');
  });

  it('publishes declared sandbox grants, the refused ones and an exception on the snapshot, and only when declared', async () => {
    const dataDir = root();
    const grantedDir = writePlugin(join(root(), 'granted'), 'granted', undefined, {
      sandbox: { fs: { read: ['~/.config/gh', '/'] }, net: true, netHosts: ['api.github.com'], exec: ['gh'] }
    });
    const excusedDir = writePlugin(join(root(), 'excused'), 'excused', undefined, { sandbox: { exception: 'Runs a downloaded binary' } });
    const plainDir = writePlugin(join(root(), 'plain-sandbox'), 'plain-sandbox');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    for (const dir of [grantedDir, excusedDir, plainDir]) await service.install(dir);
    const rows = service.snapshot();
    const granted = toPluginAppSnapshot(rows.find((row) => row.id === 'granted')!);
    expect(granted.sandboxAccess).toMatchObject({ declaresGrants: true, fsRead: ['~/.config/gh', '/'], net: true, netHosts: ['api.github.com'], exec: ['gh'] });
    expect(granted.sandboxAccess?.dropped.some((entry) => entry.startsWith('/:'))).toBe(true);
    expect(PluginAppSnapshotSchema.safeParse(granted).success).toBe(true);
    const excused = toPluginAppSnapshot(rows.find((row) => row.id === 'excused')!);
    expect(excused.sandboxAccess).toMatchObject({ declaresGrants: false, exception: 'Runs a downloaded binary', dropped: [] });
    expect(PluginAppSnapshotSchema.safeParse(excused).success).toBe(true);
    expect(toPluginAppSnapshot(rows.find((row) => row.id === 'plain-sandbox')!)).not.toHaveProperty('sandboxAccess');
  });

  it('falls back to peers=false when the installed manifest becomes unreadable', async () => {
    const peerDir = writePlugin(join(root(), 'peerful-broken'), 'peerful-broken', undefined, { peers: true });
    const service = createService({ dataDir: root(), bundledRoot: root() });
    await service.install(peerDir);
    expect(service.snapshot()[0].peers).toBe(true);
    writeFileSync(join(peerDir, 'package.json'), '{ not json');
    const row = service.snapshot()[0];
    expect(row.peers).toBe(false);
    expect(row.projectTab).toBeUndefined();
    expect(toPluginAppSnapshot(row)).not.toHaveProperty('peers');
  });

  it('dispatches peer requests to the registered handler and rejects unknown plugins or methods', async () => {
    const peerDir = writePlugin(join(root(), 'peer-echo'), 'peer-echo', `export default function plugin(zcc) {
      zcc.sdk.peers.handle('echo', (request) => ({ got: request.body, from: request.peerId }));
    }\n`, { peers: true });
    const service = createService({ dataDir: root(), bundledRoot: root() });
    await service.install(peerDir);
    const request = {
      peerId: 'app-b', body: { n: 1 }, scope: 'repo', grantEpoch: 1,
      signal: new AbortController().signal, commitSync: async (commit: () => unknown) => commit()
    } as never;
    await expect(service.dispatchPeer('peer-echo', 'echo', request)).resolves.toEqual({ got: { n: 1 }, from: 'app-b' });
    await expect(service.dispatchPeer('peer-echo', 'missing', request)).rejects.toThrow('unknown peer peer-echo missing');
    await expect(service.dispatchPeer('no-such-plugin', 'echo', request)).rejects.toThrow('unknown peer no-such-plugin echo');
  });

  it('rebuilds a stale frontend on direct reload and keeps the generation on failure', async () => {
    const pluginDir = writePlugin(join(root(), 'freshness'), 'freshness', undefined, { app: './app.tsx' });
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    writeFileSync(join(pluginDir, 'app.tsx'), 'export default { firstVersion: true };');
    await service.install(pluginDir);
    writeFileSync(join(pluginDir, 'app.tsx'), 'export default { secondVersion: true };');
    await service.reload('freshness');
    const good = readFileSync(join(pluginDir, 'app.js'), 'utf8');
    expect(good).toContain('secondVersion');
    writeFileSync(join(pluginDir, 'app.tsx'), 'export default <broken');
    await expect(service.reload('freshness')).rejects.toThrow('renderer build failed');
    expect(readFileSync(join(pluginDir, 'app.js'), 'utf8')).toBe(good);
    await expect(service.callRpc('freshness', 'ping', {})).resolves.toMatchObject({ ok: true });
  });
  it('installs a path plugin from server.ts and reloads after an edit', async () => {
    const dataDir = root();
    const pluginDir = join(root(), 'typed');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'package.json'),
      JSON.stringify({
        name: 'zcc-plugin-typed',
        version: '0.1.0',
        engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
        zcc: {
          name: 'typed',
          description: 'typed plugin',
          branding: { icon: 'Puzzle' },
          server: './server.ts'
        }
      })
    );
    writeFileSync(
      join(pluginDir, 'server.ts'),
      `export default function plugin(zcc: { pluginId: string; log: { info: (m: string) => void }; rpc: { method: (name: string, handler: () => unknown) => void } }) {
        zcc.log.info('typed-loaded');
        zcc.rpc.method('ping', () => ({ ok: true, id: zcc.pluginId, n: 1 }));
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    const row = await service.install(pluginDir);
    expect(row.status).toBe('running');
    await expect(service.callRpc('typed', 'ping', {})).resolves.toEqual({ ok: true, id: 'typed', n: 1 });
    expect((await service.readLogs('typed')).join('\n')).toMatch(/typed-loaded/);
    writeFileSync(
      join(pluginDir, 'server.ts'),
      `export default function plugin(zcc: { pluginId: string; rpc: { method: (name: string, handler: () => unknown) => void } }) {
        zcc.rpc.method('ping', () => ({ ok: true, id: zcc.pluginId, n: 2 }));
      }\n`
    );
    const reloaded = await service.reload('typed');
    expect(reloaded.status).toBe('running');
    await expect(service.callRpc('typed', 'ping', {})).resolves.toEqual({ ok: true, id: 'typed', n: 2 });
    writeFileSync(
      join(pluginDir, 'server.ts'),
      'export default function plugin() { throw new Error("reload-boom"); }\n'
    );
    await expect(service.reload('typed')).rejects.toThrow(/reload-boom/);
    expect(service.get('typed')).toMatchObject({ status: 'running', statusDetail: null });
    await expect(service.callRpc('typed', 'ping', {})).resolves.toEqual({ ok: true, id: 'typed', n: 2 });
  });

  it('reloads the live package.json server entry instead of a stale stored path', async () => {
    const dataDir = root();
    const pluginDir = join(root(), 'stale-entry');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'package.json'),
      JSON.stringify({
        name: 'zcc-plugin-stale-entry',
        version: '0.1.0',
        engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
        zcc: {
          name: 'stale-entry',
          description: 'stale entry',
          branding: { icon: 'Puzzle' },
          server: './server.ts'
        }
      })
    );
    writeFileSync(
      join(pluginDir, 'server.ts'),
      `export default function plugin(zcc: { rpc: { method: (name: string, handler: () => unknown) => void } }) {
        zcc.rpc.method('ping', () => ({ from: 'ts' }));
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    const row = await service.install(pluginDir);
    expect(row.status).toBe('running');
    expect(row.serverEntry).toBe('./server.ts');
    await expect(service.callRpc('stale-entry', 'ping', {})).resolves.toEqual({ from: 'ts' });
    writeFileSync(
      join(pluginDir, 'server.mjs'),
      `export default function plugin(zcc) {
        zcc.rpc.method('ping', () => ({ from: 'mjs' }));
      }\n`
    );
    writeFileSync(
      join(pluginDir, 'package.json'),
      JSON.stringify({
        name: 'zcc-plugin-stale-entry',
        version: '0.1.0',
        engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
        zcc: {
          name: 'stale-entry',
          description: 'stale entry',
          branding: { icon: 'Puzzle' },
          server: './server.mjs'
        }
      })
    );
    const reloaded = await service.reload('stale-entry');
    expect(reloaded.status).toBe('running');
    expect(reloaded.serverEntry).toBe('./server.mjs');
    await expect(service.callRpc('stale-entry', 'ping', {})).resolves.toEqual({ from: 'mjs' });
  });

  it('installs a path plugin, loads the factory, and answers rpc', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'echo'), 'echo');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    const row = await service.install(pluginDir);
    expect(row.id).toBe('echo');
    expect(row.sourceKind).toBe('path');
    expect(row.status).toBe('running');
    expect(row.provenance).toBe('direct');
    await expect(service.callRpc('echo', 'ping', {})).resolves.toEqual({ ok: true, id: 'echo' });
    expect(service.getSettings('echo')).toEqual({ descriptors: {}, values: {} });
  });

  it('removes a materialized copy under dataDir/plugins even for path sourceKind', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(dataDir, 'plugins', 'git', 'abc123'), 'hosted');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    expect(existsSync(pluginDir)).toBe(true);
    await service.remove('hosted');
    expect(existsSync(pluginDir)).toBe(false);
  });

  it('shims a legacy extension.json directory', async () => {
    const dataDir = root();
    const pluginDir = join(root(), 'legacy');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'extension.json'),
      JSON.stringify({
        id: 'legacy',
        version: '0.2.0',
        title: 'Legacy',
        icon: 'Box',
        entry: { renderer: 'renderer.js' }
      })
    );
    writeFileSync(join(pluginDir, 'renderer.js'), 'export default {}\n');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    const row = await service.install(pluginDir);
    expect(row.id).toBe('legacy');
    expect(row.appEntry).toBe('renderer.js');
    expect(row.status).toBe('running');
  });

  it('disables, reloads, and keeps path sources on remove', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'keep'), 'keep');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    await service.disable('keep');
    expect(service.get('keep')?.status).toBe('disabled');
    expect(service.snapshot().find((row) => row.id === 'keep')).toMatchObject({
      enabled: false,
      provenance: 'direct',
      status: 'disabled'
    });
    expect(toPluginAppSnapshot(service.snapshot().find((row) => row.id === 'keep')!)).not.toHaveProperty('rootDir');
    expect(toPluginAppSnapshot(service.snapshot().find((row) => row.id === 'keep')!)).not.toHaveProperty('source');
    await service.enable('keep');
    expect(service.get('keep')?.status).toBe('running');
    await service.remove('keep');
    expect(service.get('keep')).toBeUndefined();
    expect(existsSync(pluginDir)).toBe(true);
  });

  it('clears contributed personas/teams on disable and on remove', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'contrib'),
      'contrib',
      `export default function plugin(zcc) {
        zcc.agents.registerPersonas([{ id: 'reviewer', name: 'Reviewer', baseProfile: 'claude' }]);
        zcc.agents.registerTeams([{ name: 'Pair', slots: [] }]);
      }\n`
    );
    const personaCalls: Array<[string, readonly unknown[]]> = [];
    const teamCalls: Array<[string, readonly unknown[]]> = [];
    const service = createPluginService({
      dataDir,
      bundledRoot: root(),
      registerPersonas: (pluginId, personas) => personaCalls.push([pluginId, personas]),
      registerTeams: (pluginId, teams) => teamCalls.push([pluginId, teams])
    });
    await service.install(pluginDir);
    expect(personaCalls.at(-1)).toEqual(['contrib', [{ id: 'reviewer', name: 'Reviewer', baseProfile: 'claude' }]]);
    expect(teamCalls.at(-1)).toEqual(['contrib', [{ name: 'Pair', slots: [] }]]);

    await service.disable('contrib');
    expect(personaCalls.at(-1)).toEqual(['contrib', []]);
    expect(teamCalls.at(-1)).toEqual(['contrib', []]);

    await service.enable('contrib');
    expect(personaCalls.at(-1)).toEqual(['contrib', [{ id: 'reviewer', name: 'Reviewer', baseProfile: 'claude' }]]);

    await service.remove('contrib');
    expect(personaCalls.at(-1)).toEqual(['contrib', []]);
    expect(teamCalls.at(-1)).toEqual(['contrib', []]);
  });

  it('resolves mention providers and stamps contributions with label and triggers', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'notes'),
      'notes',
      `export default function plugin(zcc) {
        zcc.ui.registerMentionProvider({
          id: 'note',
          label: 'Notes',
          triggers: ['@', '#'],
          search: ({ query }) => [{ id: '1', label: query || 'One' }],
          resolve: (itemId) => ({ context: 'body for ' + itemId })
        });
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    expect(service.mentionProviders()).toEqual([
      { pluginId: 'notes', id: 'note', label: 'Notes', trigger: '@', triggers: ['@', '#'] }
    ]);
    await expect(
      service.resolveMention({ pluginId: 'notes', itemId: 'note:1' })
    ).resolves.toEqual({ ok: true, context: 'body for 1' });
    await expect(
      service.resolveMention({ pluginId: 'notes', itemId: 'missing:1' })
    ).resolves.toMatchObject({ ok: false });
    await expect(
      service.resolveMention({ pluginId: 'gone', itemId: 'note:1' })
    ).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/not running/) });
  });

  it('lists conversation starters from running plugins and drops them when disabled', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'starters'),
      'starters',
      `export default function plugin(zcc) {
        zcc.ui.registerStarter({ id: 'reviews', title: 'Catch up on my reviews', prompt: 'Review', order: 1,
          signal: ({ projectId }) => ({ value: '2', label: 'for ' + projectId }) });
        zcc.ui.registerStarter({ id: 'hidden', title: 'Hidden', prompt: 'x', available: () => false });
        zcc.ui.registerStarter({ id: 'broken', title: 'Broken', prompt: 'y', order: 2, signal: () => { throw new Error('offline'); } });
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    await service.install(writePlugin(join(root(), 'passive'), 'passive', 'export default function plugin() {}\n'));
    const rows = await service.conversationStarters({ projectId: 'p1' });
    expect(rows.map(row => [row.key, row.signal])).toEqual([
      ['starters:reviews', { value: '2', label: 'for p1' }],
      ['starters:broken', null]
    ]);
    await service.disable('starters');
    await expect(service.conversationStarters({ projectId: 'p1', refresh: true })).resolves.toEqual([]);
  });

  it('evaluates project tab availability: fail-open when unregistered, fail-closed with reason on error', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'soql-tab'),
      'soql-tab',
      `export default function plugin(zcc) {
        zcc.ui.registerProjectTabAvailability({
          tabId: 'soql',
          evaluate: () => { throw new Error('no org connected'); }
        });
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    await expect(
      service.evaluateProjectTabAvailability({ pluginId: 'soql-tab', tabId: 'soql', projectId: 'p1' })
    ).resolves.toEqual({ available: false, reason: 'no org connected' });
    await expect(
      service.evaluateProjectTabAvailability({ pluginId: 'soql-tab', tabId: 'other', projectId: 'p1' })
    ).resolves.toEqual({ available: true });
    await expect(
      service.evaluateProjectTabAvailability({ pluginId: 'gone', tabId: 'soql', projectId: 'p1' })
    ).resolves.toEqual({ available: true });
  });

  it('admitDispatch: a later plugin\'s reject wins even after an earlier plugin returns wait', async () => {
    const dataDir = root();
    const waiter = writePlugin(
      join(root(), 'waiter'),
      'waiter',
      `export default function plugin(zcc) {
        zcc.hooks.on(() => ({ action: 'wait', reason: 'queued', overrideable: true }));
      }\n`
    );
    const rejecter = writePlugin(
      join(root(), 'rejecter'),
      'rejecter',
      `export default function plugin(zcc) {
        zcc.hooks.on(() => ({ action: 'reject', message: 'blocked' }));
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(waiter);
    await service.install(rejecter);
    await expect(
      service.admitDispatch({ dispatchId: 'd1', threadId: 't1', projectId: 'p1', generation: 1 })
    ).resolves.toEqual({ action: 'reject', message: 'blocked', pluginId: 'rejecter' });
  });

  it.each([
    [true, '{"p":{"text":"hello","truncated":false,"attachmentCount":1}}'],
    [false, '{"p":null}']
  ])('admitDispatch: prompt text reaches a handler only with promptAccess=%s', async (granted, expected) => {
    const dir = writePlugin(
      join(root(), 'peeker'),
      'peeker',
      `export default function plugin(zcc) {
        zcc.hooks.on((request) => ({ action: 'reject', message: JSON.stringify({ p: request.prompt ?? null }) }));
      }\n`,
      granted ? { promptAccess: true } : undefined
    );
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(dir);
    await expect(
      service.admitDispatch({
        dispatchId: 'd1', projectId: 'p1', generation: 1, surface: 'modern', entry: 'initial', origin: 'user',
        prompt: { text: 'hello', truncated: false, attachmentCount: 1 }
      })
    ).resolves.toEqual({ action: 'reject', message: expected, pluginId: 'peeker' });
  });

  it.each([
    ['preview', true],
    [undefined, false]
  ])('emitToolSettled: output preview only with zcc.toolResults=%s, and only for subscribers', async (toolResults, expectPreview) => {
    const probe = (name: string, extra?: Record<string, unknown>, subscribe = true) => writePlugin(
      join(root(), name), name,
      `export default function plugin(zcc) {
        zcc.rpc.method('seen', () => globalThis.__settled_${name.replace(/-/g, '_')} ?? []);
        ${subscribe ? `zcc.events.on('tool.settled', (event) => { (globalThis.__settled_${name.replace(/-/g, '_')} ??= []).push(event); });` : ''}
      }\n`,
      extra
    );
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(probe('settled-a', toolResults ? { toolResults } : undefined));
    await service.install(probe('settled-quiet', { toolResults: 'preview' }, false));
    await service.emitToolSettled({
      invocationId: 'inv', projectId: 'p1', providerId: 'claude-code', toolName: 'Bash', state: 'succeeded', durationMs: 5,
      outputBytes: 6, output: 'hello!'
    });
    const lines = (await service.callRpc('settled-a', 'seen', {})) as Array<Record<string, unknown>>;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ invocationId: 'inv', state: 'succeeded', outputBytes: 6 });
    expect('outputPreview' in lines[0]!).toBe(expectPreview);
    if (expectPreview) expect(lines[0]!.outputPreview).toBe('hello!');
    expect(await service.callRpc('settled-quiet', 'seen', {})).toEqual([]);
  });

  it('emitToolSettled: a throwing subscriber never rejects the emit nor blocks other plugins', async () => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(writePlugin(join(root(), 'thrower'), 'thrower',
      `export default function plugin(zcc) { zcc.events.on('tool.settled', () => { throw new Error('boom'); }); }\n`));
    await expect(service.emitToolSettled({
      invocationId: 'inv', projectId: 'p1', providerId: 'claude-code', toolName: 'Bash', state: 'failed', durationMs: 0
    })).resolves.toBeUndefined();
  });

  it('admitDispatch: failure rejects even when other plugins proceed or wait', async () => {
    const dataDir = root();
    const sources = [
      `zcc.hooks.on(() => { throw new Error('broken'); });`,
      `zcc.hooks.on(() => null);`,
      `zcc.hooks.on(() => ({ action: 'wait', reason: 'queued', overrideable: true }));`,
      `zcc.hooks.on(() => ({ action: 'proceed' }));`
    ];
    const service = createPluginService({ dataDir, bundledRoot: root() });
    for (const [index, source] of sources.entries()) {
      await service.install(writePlugin(join(root(), `admission-${index}`), `admission-${index}`, `export default function plugin(zcc) { ${source} }\n`));
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(service.admitDispatch({ dispatchId: 'd', threadId: 't', projectId: 'p', generation: 1 }))
        .resolves.toEqual({ action: 'reject', message: 'Plugin dispatch admission unavailable: admission-0' });
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls.map((call) => call[0]).sort()).toEqual([
        '[plugins] dispatch admission admission-0 failed',
        '[plugins] dispatch admission admission-1 failed'
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('admitDispatch: a pending handler cannot bypass a later reject or the deadline', async () => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(writePlugin(join(root(), 'pending-admission'), 'pending-admission',
      `export default function plugin(zcc) { zcc.hooks.on(() => new Promise(() => {})); }\n`));
    await service.install(writePlugin(join(root(), 'late-reject'), 'late-reject',
      `export default function plugin(zcc) { zcc.hooks.on(() => ({ action: 'reject', message: 'blocked' })); }\n`));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const pending = service.admitDispatch({ dispatchId: 'd', threadId: 't', projectId: 'p', generation: 1 });
      await vi.advanceTimersByTimeAsync(9_000);
      await expect(pending).resolves.toEqual({ action: 'reject', message: 'Plugin dispatch admission timed out' });
    } finally { vi.useRealTimers(); warn.mockRestore(); }
  });

  it('admitDispatch: all handlers share one deadline, not serial per-handler waits', async () => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    for (const id of ['pending-first', 'pending-second']) {
      await service.install(writePlugin(join(root(), id), id,
        `export default function plugin(zcc) { zcc.hooks.on(() => new Promise(() => {})); }\n`));
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const pending = service.admitDispatch({ dispatchId: 'd', threadId: 't', projectId: 'p', generation: 1 });
      await vi.advanceTimersByTimeAsync(9_000);
      await expect(pending).resolves.toEqual({ action: 'reject', message: 'Plugin dispatch admission timed out' });
    } finally { vi.useRealTimers(); warn.mockRestore(); }
  });

  it.each([true, false])('admitDispatch: a non-overrideable wait wins in either registration order (first overrideable=%s)', async firstOverrideable => {
    const dataDir = root();
    const first = writePlugin(
      join(root(), 'first-waiter'),
      'first-waiter',
      `export default function plugin(zcc) {
        zcc.hooks.on(() => ({ action: 'wait', reason: 'queued-first', overrideable: ${firstOverrideable} }));
      }\n`
    );
    const second = writePlugin(
      join(root(), 'second-waiter'),
      'second-waiter',
      `export default function plugin(zcc) {
        zcc.hooks.on(() => ({ action: 'wait', reason: 'queued-second', overrideable: ${!firstOverrideable} }));
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(first);
    await service.install(second);
    await expect(
      service.admitDispatch({ dispatchId: 'd1', threadId: 't1', projectId: 'p1', generation: 1 })
    ).resolves.toEqual(firstOverrideable
      ? { action: 'wait', reason: 'queued-second', overrideable: false, pluginId: 'second-waiter' }
      : { action: 'wait', reason: 'queued-first', overrideable: false, pluginId: 'first-waiter' });
  });

  it('admitDispatch: keeps an overrideable wait when every plugin permits an override', async () => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    for (const id of ['first-waiter', 'second-waiter']) {
      await service.install(writePlugin(join(root(), id), id, `export default function plugin(zcc) {
        zcc.hooks.on(() => ({ action: 'wait', reason: '${id}', overrideable: true }));
      }\n`));
    }
    await expect(service.admitDispatch({ dispatchId: 'd', threadId: 't', projectId: 'p', generation: 1 }))
      .resolves.toEqual({ action: 'wait', reason: 'first-waiter', overrideable: true, pluginId: 'first-waiter' });
  });

  it('decideToolPolicy: any plugin denying wins (deny-wins fan-out)', async () => {
    const dataDir = root();
    const allower = writePlugin(
      join(root(), 'allower'),
      'allower',
      `export default function plugin(zcc) {
        zcc.hooks.onToolPolicy(() => ({ action: 'allow' }));
      }\n`,
      { toolPolicy: true }
    );
    const denier = writePlugin(
      join(root(), 'denier'),
      'denier',
      `export default function plugin(zcc) {
        zcc.hooks.onToolPolicy(() => ({ action: 'deny', reason: 'policy' }));
      }\n`,
      { toolPolicy: true }
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(allower);
    await service.install(denier);
    await expect(
      service.decideToolPolicy({
        invocationId: 'inv-1',
        threadId: 't1',
        projectId: 'p1',
        providerId: 'claude-code',
        toolName: 'bash',
        input: {}
      })
    ).resolves.toEqual({ action: 'deny', reason: 'policy' });
  });

  it('decideToolPolicy: caches a decision per invocationId instead of re-invoking handlers', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'counter'),
      'counter',
      `export default function plugin(zcc) {
        zcc.rpc.method('callCount', () => globalThis.__callCount ?? 0);
        zcc.hooks.onToolPolicy(() => {
          globalThis.__callCount = (globalThis.__callCount ?? 0) + 1;
          return { action: 'allow' };
        });
      }\n`,
      { toolPolicy: true }
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    const request = {
      invocationId: 'inv-shared',
      threadId: 't1',
      projectId: 'p1',
      providerId: 'claude-code',
      toolName: 'bash',
      input: {}
    };
    await service.decideToolPolicy(request);
    await service.decideToolPolicy(request);
    await expect(service.callRpc('counter', 'callCount', {})).resolves.toBe(1);
    // The same id on another thread is a different call, never a replay.
    await service.decideToolPolicy({ ...request, threadId: 't2' });
    await expect(service.callRpc('counter', 'callCount', {})).resolves.toBe(2);
  });

  it.each([
    [`throw new Error('broken')`, 'throw'],
    [`return null`, 'malformed'],
    [`return new Promise(() => {})`, 'timeout']
  ])('decideToolPolicy: denies and caches %s handler failures', async (body) => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(writePlugin(join(root(), 'broken-policy'), 'broken-policy',
      `export default function plugin(zcc) { zcc.hooks.onToolPolicy(() => { ${body}; }); }\n`,
      { toolPolicy: true }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const request = { invocationId: 'inv-broken', threadId: 't', projectId: 'p', providerId: 'claude-code', toolName: 'bash', input: {} };
      const pending = service.decideToolPolicy(request);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(pending).resolves.toEqual({ action: 'deny', reason: 'Plugin tool policy unavailable: broken-policy' });
      await expect(service.decideToolPolicy(request)).resolves.toMatchObject({ action: 'deny' });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it('rejects native addons and npm installs without ignore-scripts would be the spawn contract', async () => {
    expect(containsNativeAddon('/x', ['foo.node'])).toBe(true);
    expect(containsNativeAddon('/x', ['node_modules/fsevents/fsevents.node'])).toBe(false);
    expect(containsNativeAddon('/x', ['node_modules/rollup/rollup.darwin-arm64.node'])).toBe(false);
    const dataDir = root();
    const service = createPluginService({
      dataDir,
      bundledRoot: root(),
      spawnNpm: async (args) => {
        expect(args).toContain('--ignore-scripts');
        return { code: 1, stdout: '', stderr: 'nope' };
      }
    });
    await expect(service.install('npm:some-plugin')).rejects.toThrow(/nope|pnpm add failed/);
  });

  it.each([
    ['pnpm stdout when stderr is empty', { code: 1, stdout: 'ERR_PNPM_FETCH_404', stderr: '' }, /ERR_PNPM_FETCH_404/],
    ['a generic message when pnpm printed nothing', { code: 1, stdout: '', stderr: '' }, /pnpm add failed for some-plugin/],
    ['a missing package directory', { code: 0, stdout: '', stderr: '' }, /pnpm add did not produce some-plugin/]
  ])('reports %s', async (_name, result, message) => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root(), spawnNpm: async () => result });
    await expect(service.install('npm:some-plugin')).rejects.toThrow(message);
  });

  it('records no npm integrity when pnpm wrote no lockfile entry', async () => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root(), spawnNpm: async (_args, dest) => {
      writePlugin(join(dest, 'node_modules', 'some-plugin'), 'some');
      writeFileSync(join(dest, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
      return { code: 0, stdout: '', stderr: '' };
    } });
    const row = await service.install('npm:some-plugin', { enable: false });
    expect(row.npmIntegrity ?? null).toBeNull();
    const withoutLock = createPluginService({ dataDir: root(), bundledRoot: root(), spawnNpm: async (_args, dest) => {
      writePlugin(join(dest, 'node_modules', 'some-plugin'), 'some');
      return { code: 0, stdout: '', stderr: '' };
    } });
    expect((await withoutLock.install('npm:some-plugin', { enable: false })).npmIntegrity ?? null).toBeNull();
  });

  it('degrades a plugin that ships a native addon in its own tree', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'native'), 'native');
    writeFileSync(join(pluginDir, 'binding.node'), '');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    const row = await service.install(pluginDir);
    expect(row.status).toBe('degraded');
    expect(row.statusDetail).toBe('native addons are not allowed');
  });

  it('loads a plugin whose node_modules contains a native addon', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'devtools'), 'devtools');
    mkdirSync(join(pluginDir, 'node_modules', 'fsevents'), { recursive: true });
    writeFileSync(join(pluginDir, 'node_modules', 'fsevents', 'fsevents.node'), '');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    const row = await service.install(pluginDir);
    expect(row.status).toBe('running');
  });

  it('degrades when the factory throws', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'boom'),
      'boom',
      'export default function plugin() { throw new Error("boom"); }\n'
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    const row = await service.install(pluginDir);
    expect(row.status).toBe('degraded');
    expect(row.statusDetail).toMatch(/boom/);
  });

  it('keeps the previous running generation when a reload factory throws', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'sticky'), 'sticky');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    expect(service.get('sticky')?.status).toBe('running');
    writeFileSync(
      join(pluginDir, 'server.mjs'),
      'export default function plugin() { throw new Error("reload-boom"); }\n'
    );
    await expect(service.reload('sticky')).rejects.toThrow(/reload-boom/);
    expect(service.get('sticky')).toMatchObject({ status: 'running', statusDetail: null });
    await expect(service.callRpc('sticky', 'ping', {})).resolves.toEqual({ ok: true, id: 'sticky' });
  });

  it('rejects a reload whose manifest changes plugin identity', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'stable-id'), 'stable-id');
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8')) as {
      name: string;
    };
    pkg.name = 'zcc-plugin-changed-id';
    writeFileSync(join(pluginDir, 'package.json'), JSON.stringify(pkg));

    await expect(service.reload('stable-id')).rejects.toThrow(/identity changed/);
    expect(service.get('changed-id')).toBeUndefined();
    await expect(service.callRpc('stable-id', 'ping', {})).resolves.toEqual({ ok: true, id: 'stable-id' });
  });

  it('degrades a fresh plugin when its renderer cannot compile without activating its server', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'broken-app'), 'broken-app');
    const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8')) as {
      zcc: { app: string };
    };
    pkg.zcc.app = './app.tsx';
    writeFileSync(join(pluginDir, 'package.json'), JSON.stringify(pkg));
    rmSync(join(pluginDir, 'app.js'));
    writeFileSync(join(pluginDir, 'app.tsx'), 'export default {}\n');
    pluginBuilder.buildApp = async () => {
      throw new Error('missing lucide-react');
    };

    const service = createPluginService({ dataDir, bundledRoot: root() });
    const row = await service.install(pluginDir);

    expect(row).toMatchObject({ status: 'degraded' });
    expect(row.statusDetail).toMatch(/renderer build failed.*missing lucide-react/i);
    expect(service.snapshot()[0]?.appUrl).toBeNull();
    await expect(service.callRpc('broken-app', 'ping', {})).rejects.toThrow(/unknown rpc/);
  });

  it('keeps a registered thread provider after a successful reload', async () => {
    const { getThreadProvider } = await import('../services/threads/thread-provider-catalog.js');
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'provider-acp'),
      'provider-acp',
      `export default function plugin(zcc) {
        zcc.agents.experimental_registerProvider({
          id: 'acp-opencode',
          displayName: 'OpenCode',
          capabilities: {
            supportsServiceTier: true,
            fork: 'tip',
            supportsManualCompaction: true,
            supportsThreadArchive: false,
            supportsThreadRename: false,
            permissionModes: ['accept-edits', 'full']
          },
          composerActions: []
        });
      }\n`
    );
    const service = createPluginService({ watchBuiltinPluginSources: true, dataDir, bundledRoot: root() });
    try {
      await service.install(pluginDir);
      expect(getThreadProvider('acp-opencode')?.displayName).toBe('OpenCode');
      writeFileSync(
        join(pluginDir, 'server.mjs'),
        `export default function plugin(zcc) {
          zcc.agents.experimental_registerProvider({
            id: 'acp-opencode',
            displayName: 'OpenCode reloaded',
            capabilities: {
              supportsServiceTier: true,
              fork: 'tip',
              supportsManualCompaction: true,
              supportsThreadArchive: false,
              supportsThreadRename: false,
              permissionModes: ['accept-edits', 'full']
            },
            composerActions: []
          });
        }\n`
      );
      const reloaded = await service.reload('provider-acp');
      expect(reloaded.status).toBe('running');
      expect(getThreadProvider('acp-opencode')?.displayName).toBe('OpenCode reloaded');
    } finally {
      await service.remove('provider-acp').catch(() => undefined);
    }
  });

  it('restores the active thread provider when a candidate fails after registration', async () => {
    const { getThreadProvider } = await import('../services/threads/thread-provider-catalog.js');
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'provider-rollback'),
      'provider-rollback',
      `export default function plugin(zcc) {
        zcc.agents.experimental_registerProvider({
          id: 'rollback-provider', displayName: 'Active', capabilities: { fork: 'tip', permissionModes: ['full'] }, composerActions: []
        });
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    try {
      await service.install(pluginDir);
      writeFileSync(
        join(pluginDir, 'server.mjs'),
        `export default function plugin(zcc) {
          zcc.agents.experimental_registerProvider({
            id: 'rollback-provider', displayName: 'Candidate', capabilities: { fork: 'tip', permissionModes: ['full'] }, composerActions: []
          });
          throw new Error('candidate-provider-boom');
        }\n`
      );

      await expect(service.reload('provider-rollback')).rejects.toThrow(/candidate-provider-boom/);
      expect(getThreadProvider('rollback-provider')?.displayName).toBe('Active');
    } finally {
      await service.remove('provider-rollback').catch(() => undefined);
    }
  });

  it('adds a marketplace catalog of provenance pointers', async () => {
    const dataDir = root();
    const service = createPluginService({
      dataDir,
      bundledRoot: root(),
      fetchJson: async () => ({
        schemaVersion: 1,
        name: 'official',
        displayName: 'Official',
        plugins: [
          {
            id: 'from-catalog',
            displayName: 'From Catalog',
            description: 'pointer',
            author: { name: 'zana' },
            source: { npm: { package: '@zana/from-catalog', range: '1.0.0' } }
          }
        ]
      })
    });
    const row = await service.addMarketplace('https://example.test/index.json');
    expect(row.name).toBe('official');
    expect(service.listMarketplaces()).toHaveLength(1);
    const hits = await service.searchCatalog('from');
    expect(hits.some((h) => h.id === 'from-catalog' && h.marketplace === 'official')).toBe(true);
  });

  it('persists Git source when bare HTTPS catalog falls back from manifest fetch', async () => {
    const dataDir = root();
    const source = 'https://example.test/team/catalog';
    let materializations = 0;
    const fetchJson = vi.fn(async () => {
      throw new Error('manifest unavailable');
    });
    marketplaceMaterializer.resolve = async (parsed, fetch) => {
      await expect(fetch('https://example.test/team/catalog')).rejects.toThrow('manifest unavailable');
      expect(parsed).toEqual({ kind: 'https', manifestUrl: source });
      materializations += 1;
      return {
        source: { kind: 'git', url: source, ref: 'HEAD' },
        index: {
          schemaVersion: 1,
          name: 'community',
          displayName: materializations === 1 ? 'Community' : 'Community refreshed',
          plugins: []
        }
      };
    };
    const service = createPluginService({ dataDir, bundledRoot: root(), fetchJson });

    const row = await service.addMarketplace(source);

    expect(fetchJson).toHaveBeenCalledWith(source);
    expect(row).toMatchObject({ source: `git:${source}`, sourceKind: 'git' });
    expect(service.listMarketplaces()).toEqual([expect.objectContaining({ source: `git:${source}` })]);

    const refreshed = await service.refreshMarketplace(source);

    expect(materializations).toBe(2);
    expect(refreshed).toMatchObject({
      source: `git:${source}`,
      sourceKind: 'git',
      displayName: 'Community refreshed'
    });
  });

  it('keeps the last-good catalog when refresh fails', async () => {
    const dataDir = root();
    let fail = false;
    const service = createPluginService({
      dataDir,
      bundledRoot: root(),
      fetchJson: async () => {
        if (fail) throw new Error('catalog unreachable');
        return {
          schemaVersion: 1,
          name: 'community',
          displayName: 'Community',
          plugins: [
            {
              id: 'kept',
              displayName: 'Kept',
              description: 'cached',
              author: { name: 'zana' },
              source: { npm: { package: '@zana/kept', range: '1.0.0' } }
            }
          ]
        };
      }
    });
    await service.addMarketplace('https://example.test/community.json');
    fail = true;
    const refreshed = await service.refreshMarketplace('https://example.test/community.json');
    expect(refreshed.lastError).toMatch(/unreachable/);
    expect(refreshed.cachedIndex?.plugins[0]?.id).toBe('kept');
    const hits = await service.searchCatalog('kept');
    expect(hits.some((h) => h.id === 'kept')).toBe(true);
  });

  it('refreshes out-of-date catalogs as part of an update check and leaves fresh ones alone', async () => {
    const dataDir = root();
    let clock = Date.now();
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      let fail = false;
      const fetchJson = vi.fn(async () => {
        if (fail) throw new Error('HTTP 429 rate limited');
        return { schemaVersion: 1, name: 'community', displayName: 'Community', plugins: [] };
      });
      const service = createPluginService({ dataDir, bundledRoot: root(), fetchJson, now: () => clock });
      await service.addMarketplace('https://example.test/community.json');
      const added = fetchJson.mock.calls.length;

      await service.checkUpdates();
      expect(fetchJson.mock.calls.length).toBe(added);

      clock += 48 * 60 * 60 * 1000;
      await service.checkUpdates();
      // One refresh re-materializes the catalog exactly as adding it did.
      expect(fetchJson.mock.calls.length).toBe(2 * added);

      clock += 48 * 60 * 60 * 1000;
      fail = true;
      await expect(service.checkUpdates()).resolves.toEqual([]);
      expect(service.listMarketplaces().find(row => row.source === 'https://example.test/community.json')?.lastError).toMatch(/429/);
    } finally {
      dateNow.mockRestore();
    }
  });

  it.each([
    ['manual', false, false], ['automatic', false, false],
    ['manual', true, false], ['automatic', true, false],
    ['manual', false, true], ['automatic', false, true],
    ['manual', true, true], ['automatic', true, true]
  ] as const)('discards %s refresh after removal (re-add: %s, failure: %s)', async (mode, readd, fail) => {
    const dataDir = root();
    const source = 'https://example.test/removed.json';
    const clock = Date.now();
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(clock);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetching = new Promise<void>(resolve => { started = resolve; });
    let block = false;
    const index = { schemaVersion: 1, name: 'original', displayName: 'Original', plugins: [] };
    marketplaceMaterializer.resolve = async parsed => {
      const inFlight = block;
      if (inFlight) {
        started();
        await gate;
        if (fail) throw new Error('Old refresh failed');
      }
      return { source: parsed, index: { ...index, schemaVersion: 1, displayName: inFlight ? 'Original' : 'Replacement' } };
    };
    const service = createPluginService({
      dataDir, bundledRoot: root(), now: () => clock + 48 * 60 * 60 * 1000
    });
    try {
      await service.addMarketplace(source);
      block = true;
      // Attach the rejection handler before releasing the request.
      const pending = (mode === 'manual' ? service.refreshMarketplace(source) : service.checkUpdates())
        .then(value => ({ value }), error => ({ error }));
      await fetching;
      expect(await service.removeMarketplace(source)).toBe(true);
      block = false;
      if (readd) await service.addMarketplace(source);
      const before = service.listMarketplaces();
      release();
      const result = await pending;
      if (mode === 'manual') expect(result).toMatchObject({
        error: expect.objectContaining({ message: fail ? 'Old refresh failed' : 'Marketplace was removed or replaced during refresh' })
      });
      expect(service.listMarketplaces()).toEqual(before);
      const persisted = JSON.parse(readFileSync(join(dataDir, 'plugins', 'marketplaces.json'), 'utf8'));
      expect(persisted.catalogs).toEqual(JSON.parse(JSON.stringify(before)));
    } finally {
      release();
      dateNow.mockRestore();
    }
  });

  it('refuses a refresh of an unregistered marketplace before fetching', async () => {
    const fetchJson = vi.fn();
    const service = createPluginService({ dataDir: root(), bundledRoot: root(), fetchJson });
    await expect(service.refreshMarketplace('https://example.test/missing.json')).rejects.toThrow(/Unknown marketplace/);
    expect(fetchJson).not.toHaveBeenCalled();
  });

  it('installs a catalog git plugin from subdir and refuses an escaping subdir', async () => {
    const dataDir = root();
    const service = createPluginService({
      dataDir,
      bundledRoot: root(),
      fetchJson: async () => ({
        schemaVersion: 1,
        name: 'official',
        displayName: 'Official',
        plugins: [
          {
            id: 'notes',
            displayName: 'Notes',
            description: 'notes plugin',
            author: { name: 'zana' },
            source: {
              git: {
                url: 'https://example.test/zana.git',
                subdir: 'plugins/notes',
                ref: 'HEAD'
              }
            }
          },
          {
            id: 'evil',
            displayName: 'Evil',
            description: 'escape',
            author: { name: 'zana' },
            source: {
              git: {
                url: 'https://example.test/zana.git',
                subdir: '../outside',
                ref: 'HEAD'
              }
            }
          }
        ]
      }),
      cloneGit: async (_url, dest) => {
        mkdirSync(dest, { recursive: true });
        writePlugin(join(dest, 'plugins', 'notes'), 'notes');
        return { commit: 'abc1234' };
      }
    });
    await service.addMarketplace('https://example.test/marketplace.json');
    const row = await service.install('notes@official');
    expect(row.id).toBe('notes');
    expect(row.provenance).toBe('catalog');
    expect(row.rootDir).toMatch(/plugins[\\/]notes$/);
    expect(row.gitResolvedCommit).toBe('abc1234');
    await expect(service.install('evil@official')).rejects.toThrow(/not contained/);
  });

  it('keeps the active catalog generation when an update fails activation', async () => {
    const dataDir = root();
    let generation = 0;
    const service = createPluginService({
      dataDir,
      bundledRoot: root(),
      fetchJson: async () => ({
        schemaVersion: 1,
        name: 'official',
        displayName: 'Official',
        plugins: [{
          id: 'notes',
          displayName: 'Notes',
          description: 'notes plugin',
          author: { name: 'zana' },
          source: { git: { url: 'https://example.test/notes.git', ref: 'HEAD' } }
        }]
      }),
      updateResolver: { gitRefs: async () => `${'b'.repeat(40)}\tHEAD\n`, gitManifest: async () => ({ id: 'notes', version: '1.0.0', engines: {} }) },
      cloneGit: async (_url, dest) => {
        generation += 1;
        writePlugin(
          dest,
          'notes',
          generation === 1
            ? `export default function plugin(zcc) { zcc.rpc.method('version', () => 1); }\n`
            : `export default function plugin() { throw new Error('candidate-boom'); }\n`
        );
        return { commit: (generation === 1 ? 'a' : 'b').repeat(40) };
      }
    });
    await service.addMarketplace('https://example.test/marketplace.json');
    await service.install('notes@official');
    const active = service.get('notes')!;

    await expect(service.applyUpdate('notes')).rejects.toThrow(/candidate-boom/);

    expect(service.get('notes')).toEqual({ ...active,
      lastActivationFailure: { version: active.version, at: expect.any(Number), detail: 'candidate-boom' },
      statusDetail: `Update to ${active.version} failed: candidate-boom` });
    expect(existsSync(active.rootDir)).toBe(true);
    await expect(service.callRpc('notes', 'version', {})).resolves.toBe(1);
  });

  it('seeds an official marketplace from ZCC_OFFICIAL_MARKETPLACE_URL and stays up if fetch fails', async () => {
    const dataDir = root();
    const previous = process.env.ZCC_OFFICIAL_MARKETPLACE_URL;
    process.env.ZCC_OFFICIAL_MARKETPLACE_URL = 'https://example.test/marketplace/v1/marketplace.json';
    try {
      const ok = createPluginService({
        dataDir,
        bundledRoot: root(),
        fetchJson: async () => ({
          schemaVersion: 1,
          name: 'official',
          displayName: 'Zana official plugins',
          plugins: [
            {
              id: 'tasks',
              displayName: 'Tasks',
              description: 'tasks',
              author: { name: 'Zana' },
              source: { git: { url: 'https://github.com/salesforce/zana', subdir: 'plugins/tasks', ref: 'HEAD' } }
            }
          ]
        })
      });
      await ok.start();
      const catalogs = ok.listMarketplaces();
      expect(catalogs).toHaveLength(1);
      expect(catalogs[0]?.official).toBe(true);
      expect(catalogs[0]?.name).toBe('official');
      await expect(ok.removeMarketplace(catalogs[0]!.source)).rejects.toThrow(/cannot be removed/);

      const failing = createPluginService({
        dataDir: root(),
        bundledRoot: root(),
        fetchJson: async () => {
          throw new Error('unreachable');
        }
      });
      await expect(failing.start()).resolves.toBeUndefined();
      expect(failing.listMarketplaces()).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.ZCC_OFFICIAL_MARKETPLACE_URL;
      else process.env.ZCC_OFFICIAL_MARKETPLACE_URL = previous;
    }
  });

  it('seeds the default public official feed when ZCC_OFFICIAL_MARKETPLACE_URL is unset', async () => {
    const previous = process.env.ZCC_OFFICIAL_MARKETPLACE_URL;
    delete process.env.ZCC_OFFICIAL_MARKETPLACE_URL;
    try {
      const { DEFAULT_OFFICIAL_MARKETPLACE_URL } = await import('./default-marketplaces.js');
      const fetched: string[] = [];
      const service = createPluginService({
        dataDir: root(),
        bundledRoot: root(),
        fetchJson: async (url) => {
          fetched.push(url);
          if (url.endsWith('/view-profiles.json') || url.endsWith('/profile-bot-suggestions.json')) return { schemaVersion: 1, profiles: [] };
          if (url.endsWith('/packs.json')) return { schemaVersion: 1, packs: [] };
          return {
            schemaVersion: 1,
            name: 'official',
            displayName: 'Zana official plugins',
            plugins: []
          };
        }
      });
      await service.start();
      expect(fetched).toEqual([
        DEFAULT_OFFICIAL_MARKETPLACE_URL,
        new URL('packs.json', DEFAULT_OFFICIAL_MARKETPLACE_URL).toString(),
        new URL('view-profiles.json', DEFAULT_OFFICIAL_MARKETPLACE_URL).toString(),
        new URL('profile-bot-suggestions.json', DEFAULT_OFFICIAL_MARKETPLACE_URL).toString()
      ]);
      const catalogs = service.listMarketplaces();
      expect(catalogs).toHaveLength(1);
      expect(catalogs[0]?.official).toBe(true);
      expect(catalogs[0]?.source).toBe(DEFAULT_OFFICIAL_MARKETPLACE_URL);
    } finally {
      if (previous === undefined) delete process.env.ZCC_OFFICIAL_MARKETPLACE_URL;
      else process.env.ZCC_OFFICIAL_MARKETPLACE_URL = previous;
    }
  });

  it('seeds the internal marketplace as official and stays up if it is unreachable', async () => {
    const previous = process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE;
    const fixture = mkdtempSync(join(tmpdir(), 'zcc-internal-mp-'));
    roots.push(fixture);
    writeFileSync(join(fixture, 'marketplace.json'), JSON.stringify({
      schemaVersion: 1,
      name: 'internal',
      displayName: 'Salesforce internal plugins',
      plugins: [
        {
          id: 'sf-notes',
          displayName: 'SF Notes',
          description: 'internal',
          author: { name: 'Salesforce' },
          source: { npm: { package: '@sf/notes', range: '1.0.0' } }
        }
      ]
    }));
    try {
      process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE = `path:${fixture}`;
      const ok = createPluginService({ dataDir: root(), bundledRoot: root() });
      await ok.start();
      const catalogs = ok.listMarketplaces();
      expect(catalogs).toHaveLength(1);
      expect(catalogs[0]?.official).toBe(true);
      expect(catalogs[0]?.name).toBe('internal');
      expect(catalogs[0]?.lastError).toBeNull();
      await expect(ok.removeMarketplace(catalogs[0]!.source)).rejects.toThrow(/cannot be removed/);

      process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE = `path:${join(root(), 'missing-catalog')}`;
      const failing = createPluginService({ dataDir: root(), bundledRoot: root() });
      await expect(failing.start()).resolves.toBeUndefined();
      expect(failing.listMarketplaces()).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE;
      else process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE = previous;
    }
  });

  it('still seeds the public official catalog when an internal official catalog already exists', async () => {
    const previousOfficial = process.env.ZCC_OFFICIAL_MARKETPLACE_URL;
    const previousInternal = process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE;
    const dataDir = root();
    const fixture = mkdtempSync(join(tmpdir(), 'zcc-internal-mp-'));
    roots.push(fixture);
    writeFileSync(join(fixture, 'marketplace.json'), JSON.stringify({
      schemaVersion: 1,
      name: 'internal',
      displayName: 'Salesforce internal plugins',
      plugins: []
    }));
    try {
      process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE = `path:${fixture}`;
      process.env.ZCC_OFFICIAL_MARKETPLACE_URL = 'https://example.test/marketplace/v1/marketplace.json';
      const service = createPluginService({
        dataDir,
        bundledRoot: root(),
        fetchJson: async () => ({
          schemaVersion: 1,
          name: 'official',
          displayName: 'Zana official plugins',
          plugins: [
            {
              id: 'tasks',
              displayName: 'Tasks',
              description: 'tasks',
              author: { name: 'Zana' },
              source: { git: { url: 'https://github.com/salesforce/zana', subdir: 'plugins/tasks', ref: 'HEAD' } }
            }
          ]
        })
      });
      await service.start();
      const catalogs = service.listMarketplaces();
      expect(catalogs.map((row) => row.name).sort()).toEqual(['internal', 'official']);
      expect(catalogs.every((row) => row.official)).toBe(true);
    } finally {
      if (previousOfficial === undefined) delete process.env.ZCC_OFFICIAL_MARKETPLACE_URL;
      else process.env.ZCC_OFFICIAL_MARKETPLACE_URL = previousOfficial;
      if (previousInternal === undefined) delete process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE;
      else process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE = previousInternal;
    }
  });

  it('promotes a previously manual internal catalog to official without recloning', async () => {
    const previous = process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE;
    const fixture = mkdtempSync(join(tmpdir(), 'zcc-internal-mp-'));
    roots.push(fixture);
    writeFileSync(join(fixture, 'marketplace.json'), JSON.stringify({
      schemaVersion: 1,
      name: 'internal',
      displayName: 'Salesforce internal plugins',
      plugins: []
    }));
    try {
      process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE = 'off';
      const service = createPluginService({ dataDir: root(), bundledRoot: root() });
      await service.addMarketplace(`path:${fixture}`);
      expect(service.listMarketplaces()[0]?.official).toBe(false);
      process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE = `path:${fixture}`;
      await service.start();
      const catalogs = service.listMarketplaces();
      expect(catalogs).toHaveLength(1);
      expect(catalogs[0]?.official).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE;
      else process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE = previous;
    }
  });

  it('exposes skill names, mcpServers without env values, and extra on snapshot', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'docs'), 'docs');
    mkdirSync(join(pluginDir, 'skills', 'hello'), { recursive: true });
    writeFileSync(join(pluginDir, 'skills', 'hello', 'SKILL.md'), '# Hello\n');
    writeFileSync(
      join(pluginDir, 'package.json'),
      JSON.stringify({
        name: 'zcc-plugin-docs',
        version: '0.1.0',
        engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
        zcc: {
          name: 'Docs',
          description: 'Docs plugin',
          branding: { icon: 'Library' },
          server: './server.mjs',
          app: './app.js',
          skills: ['skills'],
          mcpServers: {
            library: {
              type: 'stdio',
              command: 'node',
              args: ['./server.mjs'],
              env: { TOKEN: 'secret' },
              alwaysOn: true
            }
          },
          extra: { notes: 'Host route, not a plugin MCP.' }
        }
      })
    );
    const seen: unknown[] = [];
    const service = createPluginService({
      watchBuiltinPluginSources: true,
      dataDir,
      bundledRoot: root(),
      onAgentCapabilitiesChanged: (contribs) => {
        seen.push(contribs);
      }
    });
    await service.install(pluginDir);
    const snap = service.snapshot()[0];
    expect(snap?.skillNames).toEqual(['hello']);
    expect(snap?.mcpServers).toEqual([
      {
        name: 'library',
        type: 'stdio',
        command: 'node',
        args: ['./server.mjs'],
        envKeys: ['TOKEN'],
        alwaysOn: true
      }
    ]);
    expect(snap).not.toHaveProperty('mcpServers.0.env');
    expect(snap?.extra).toEqual({ notes: 'Host route, not a plugin MCP.' });
    expect(service.agentContributions()[0]?.mcpServers[0]?.env?.TOKEN).toBe('secret');
    expect(seen.length).toBeGreaterThan(0);
  });

  it('keeps nested app entry paths in the static asset URL', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'nested'), 'nested');
    mkdirSync(join(pluginDir, 'dist'), { recursive: true });
    writeFileSync(join(pluginDir, 'dist', 'app.js'), 'export default { __zccPluginApp: true, setup() {} }\n');
    writeFileSync(
      join(pluginDir, 'package.json'),
      JSON.stringify({
        name: 'zcc-plugin-nested',
        version: '0.1.0',
        engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
        zcc: {
          name: 'Nested',
          description: 'Nested plugin',
          branding: { icon: 'Puzzle' },
          app: './dist/app.js'
        }
      })
    );
    const service = createPluginService({ dataDir, bundledRoot: root(), now: () => 42 });
    await service.install(pluginDir);

    expect(service.snapshot()[0]?.appUrl).toBe('/plugins/nested/assets/dist/app.js?v=42');
    expect(service.snapshot()[0]?.provenance).toBe('direct');
    expect(toPluginAppSnapshot(service.snapshot()[0]!)).toMatchObject({
      id: 'nested',
      name: 'Nested',
      description: 'Nested plugin',
      icon: 'Puzzle',
      enabled: true,
      provenance: 'direct',
      status: 'running',
      appUrl: '/plugins/nested/assets/dist/app.js?v=42'
    });
    expect(toPluginAppSnapshot(service.snapshot()[0]!)).not.toHaveProperty('rootDir');
    expect(toPluginAppSnapshot(service.snapshot()[0]!)).not.toHaveProperty('source');
    expect(toPluginAppSnapshot({
      ...service.snapshot()[0]!,
      availableVersion: '9.9.9'
    })).toMatchObject({ availableVersion: '9.9.9' });
  });

  it('serves a compiled JS sibling for app.tsx and never a raw TypeScript URL', async () => {
    const dataDir = root();
    const pluginDir = join(root(), 'tsx-app');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'package.json'),
      JSON.stringify({
        name: 'zcc-plugin-tsx-app',
        version: '0.1.0',
        engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
        zcc: {
          name: 'tsx-app',
          description: 'tsx app',
          branding: { icon: 'Puzzle' },
          app: './app.tsx'
        }
      })
    );
    writeFileSync(join(pluginDir, 'app.tsx'), 'export default { __zccPluginApp: true, setup() {} }\n');
    const service = createPluginService({ dataDir, bundledRoot: root(), now: () => 7 });
    await service.install(pluginDir);
    expect(existsSync(join(pluginDir, 'app.js'))).toBe(true);
    expect(service.snapshot()[0]?.appUrl).toBe('/plugins/tsx-app/assets/app.js?v=7');
    expect(service.snapshot()[0]?.appUrl).not.toMatch(/\.tsx(\?|$)/);
  });

  it('reads name and description from the live manifest, not a stale install snapshot', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(join(root(), 'claude'), 'provider-claude-code');
    const service = createPluginService({ watchBuiltinPluginSources: true, dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    expect(service.snapshot()[0]?.description).toBe('provider-claude-code plugin');

    const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8')) as {
      zcc: { name: string; description: string };
    };
    pkg.zcc.name = 'Claude Code provider';
    pkg.zcc.description = 'Run Zana threads with Claude Code.';
    writeFileSync(join(pluginDir, 'package.json'), JSON.stringify(pkg));

    expect(service.snapshot()[0]).toMatchObject({
      name: 'Claude Code provider',
      description: 'Run Zana threads with Claude Code.'
    });
    expect(service.get('provider-claude-code')?.description).toBe('provider-claude-code plugin');
  });

  it('pre-installs Slack and preserves disable and uninstall choices on reconciliation', async () => {
    const dataDir = root(), bundled = root();
    writePlugin(join(bundled, 'slack-bridge-2ff2'), 'slack-bridge-2ff2');
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    const installed = await service.reconcileBuiltins();
    expect(installed.map(row => row.id)).toEqual(['slack-bridge-2ff2']);
    expect(service.get('slack-bridge-2ff2')).toMatchObject({ sourceKind: 'builtin', provenance: 'builtin', enabled: true });
    await service.disable('slack-bridge-2ff2');
    expect(await service.reconcileBuiltins()).toEqual([]);
    expect(service.get('slack-bridge-2ff2')).toMatchObject({ enabled: false, status: 'disabled' });
    await service.remove('slack-bridge-2ff2');
    expect(await service.reconcileBuiltins()).toEqual([]);
    expect(service.get('slack-bridge-2ff2')).toBeUndefined();
  });

  it('keeps an existing Slack path installation and its stored account settings', async () => {
    const dataDir = root(), bundled = root();
    writePlugin(join(bundled, 'slack-bridge-2ff2'), 'slack-bridge-2ff2');
    const devDir = writePlugin(join(root(), 'slack-dev'), 'slack-bridge-2ff2', `export default function plugin(zcc) {
      zcc.rpc.method('save', () => zcc.storage.kv.set('link', { owner: 'fixture-owner', inbox: false }));
      zcc.rpc.method('load', () => zcc.storage.kv.get('link'));
    }`);
    const service = createPluginService({ watchBuiltinPluginSources: true, dataDir, bundledRoot: bundled });
    await service.install(devDir);
    await service.callRpc('slack-bridge-2ff2', 'save', {});
    expect(await service.reconcileBuiltins()).toEqual([]);
    expect(service.get('slack-bridge-2ff2')).toMatchObject({ sourceKind: 'path', rootDir: devDir });
    expect(service.snapshot().filter(row => row.id === 'slack-bridge-2ff2')).toHaveLength(1);
    await expect(service.callRpc('slack-bridge-2ff2', 'load', {})).resolves.toEqual({ owner: 'fixture-owner', inbox: false });
  });

  it('reconcileBuiltins auto-installs docs from bundledRoot/docs', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    const installed = await service.reconcileBuiltins();
    expect(installed.map((row) => row.id)).toEqual(['docs']);
    expect(service.get('docs')?.provenance).toBe('builtin');
    expect(service.get('docs')?.sourceKind).toBe('builtin');
    expect(service.snapshot()[0]?.provenance).toBe('builtin');
    expect(service.snapshot()[0]?.enabled).toBe(true);
  });

  it('rejects a server entry that escapes the plugin root', async () => {
    const { resolveContainedEntry } = await import('./plugin-api.js');
    const dir = root();
    writeFileSync(join(dir, 'ok.mjs'), 'export default function plugin() {}\n');
    expect(() => resolveContainedEntry(dir, '../outside.mjs')).toThrow(/escapes/);
    expect(resolveContainedEntry(dir, 'ok.mjs')).toContain('ok.mjs');
  });

  it('registers zcc CLI contributions, writes plugin-commands, and runs by name', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'hello'),
      'hello',
      `export default function plugin(zcc) {
        zcc.cli.register({
          name: 'hello',
          summary: 'Say hello',
          commands: [{ name: 'world', summary: 'Greet', usage: 'zcc hello world' }],
          async run(argv) {
            return { exitCode: 0, stdout: 'hello ' + argv.join(' ') + '\\n' };
          }
        });
        zcc.agents.contributeInstructions('Be kind.');
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    expect(service.cliContributions()).toEqual([
      {
        pluginId: 'hello',
        name: 'hello',
        summary: 'Say hello',
        commands: [{ name: 'world', summary: 'Greet', usage: 'zcc hello world' }]
      }
    ]);
    await expect(service.runCliCommand('hello', ['world'])).resolves.toMatchObject({
      exitCode: 0,
      stdout: 'hello world\n'
    });
    const generated = join(dataDir, 'skills-generated', 'plugin-commands', 'SKILL.md');
    expect(existsSync(generated)).toBe(true);
    expect(readFileSync(generated, 'utf8')).toContain('zcc hello');
    expect(readFileSync(join(dataDir, 'skills-generated', 'plugin-instructions', 'SKILL.md'), 'utf8')).toContain(
      'Be kind.'
    );
    await service.disable('hello');
    expect(existsSync(join(dataDir, 'skills-generated', 'plugin-commands'))).toBe(false);
  });

  it('evaluates live contributeInstructions providers per thread', async () => {
    const pluginDir = writePlugin(
      join(root(), 'tunnel'),
      'tunnel',
      `export default function plugin(zcc) {
        zcc.agents.contributeInstructions((ctx) => 'url for ' + ctx.threadId);
      }\n`
    );
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(pluginDir);
    const session = await service.sessionTools({ threadId: 'thr-9', projectId: 'proj-1' });
    expect(session.instructions).toBe('url for thr-9');
  });

  describe('sessionInstructions', () => {
    const args = { surface: 'pty' as const, sessionId: 'sess-1', threadId: 'sess-1', projectId: 'proj-1', harness: 'claude-code' };

    it('evaluates configure() with the session context and labels each plugin', async () => {
      const dataDir = root();
      const pluginDir = writePlugin(
        join(root(), 'ctx-probe'),
        'ctx-probe',
        `export default function plugin(zcc) {
          zcc.agents.contributeInstructions('static note');
          zcc.agents.configure((ctx) => ({
            instructions: [ctx.surface, ctx.sessionId, ctx.threadId, ctx.projectId, ctx.project?.id, ctx.provider?.id].join('|')
          }));
        }\n`
      );
      const service = createPluginService({ dataDir, bundledRoot: root() });
      await service.install(pluginDir);
      const text = await service.sessionInstructions(args);
      expect(text).toContain('Instructions from the ZCC plugin "ctx-probe":\nstatic note');
      expect(text).toContain('pty|sess-1|sess-1|proj-1|proj-1|claude-code');
    });

    it('logs a throwing configure() to that plugin and keeps the others', async () => {
      const dataDir = root();
      const bad = writePlugin(
        join(root(), 'bad-one'),
        'bad-one',
        `export default function plugin(zcc) {
          zcc.agents.configure(() => { throw new Error('kaput'); });
          zcc.agents.contributeInstructions(() => { throw new Error('provider kaput'); });
        }\n`
      );
      const good = writePlugin(
        join(root(), 'good-one'),
        'good-one',
        `export default function plugin(zcc) {
          zcc.agents.configure(() => ({ instructions: 'still here' }));
        }\n`
      );
      const service = createPluginService({ dataDir, bundledRoot: root() });
      await service.install(bad);
      await service.install(good);
      const text = await service.sessionInstructions(args);
      expect(text).toContain('still here');
      expect(text).not.toContain('kaput');
      const log = (await service.readLogs('bad-one', 50)).join('\n');
      expect(log).toContain('configure failed for a PTY session: kaput');
      expect(log).toContain('contributeInstructions failed for a PTY session: provider kaput');
    });

    it('bounds one contribution and the total, and logs the truncation', async () => {
      const dataDir = root();
      const pluginDir = writePlugin(
        join(root(), 'wordy'),
        'wordy',
        `export default function plugin(zcc) {
          zcc.agents.contributeInstructions('${'a'.repeat(100)}');
          zcc.agents.configure(() => ({ instructions: 'b'.repeat(50000) }));
        }\n`
      );
      const small = writePlugin(join(root(), 'wordy2'), 'wordy2', `export default function plugin(zcc) { zcc.agents.configure(() => ({ instructions: 'c'.repeat(4096) })); }\n`);
      const small2 = writePlugin(join(root(), 'wordy3'), 'wordy3', `export default function plugin(zcc) { zcc.agents.configure(() => ({ instructions: 'd'.repeat(4096) })); }\n`);
      const small3 = writePlugin(join(root(), 'wordy4'), 'wordy4', `export default function plugin(zcc) { zcc.agents.configure(() => ({ instructions: 'e'.repeat(4096) })); }\n`);
      const service = createPluginService({ dataDir, bundledRoot: root() });
      for (const dir of [pluginDir, small, small2, small3]) await service.install(dir);
      const text = await service.sessionInstructions(args);
      expect(text.length).toBeLessThanOrEqual(16_000);
      expect(text).not.toContain('b'.repeat(4097));
      expect((await service.readLogs('wordy', 50)).join('\n')).toContain('truncated');
    });

    it('answers empty when no plugin contributes', async () => {
      const service = createPluginService({ dataDir: root(), bundledRoot: root() });
      await expect(service.sessionInstructions(args)).resolves.toBe('');
    });
  });

  it('logs a configure() failure behind the machine-wide skill and Modern session tools', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'flaky'),
      'flaky',
      `export default function plugin(zcc) {
        zcc.agents.configure(() => { throw new Error('flaky configure'); });
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    await service.sessionTools({ threadId: 'thr-1', projectId: 'proj-1' });
    expect((await service.readLogs('flaky', 50)).join('\n')).toContain('configure failed for a session: flaky configure');
    expect((await service.readLogs('flaky', 50)).join('\n')).toContain('configure failed for the machine-wide instructions skill: flaky configure');
  });

  it('reconcileBuiltins skips official autoInstall:false plugins such as tasks', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    writePlugin(join(bundled, 'tasks'), 'tasks');
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    const installed = await service.reconcileBuiltins();
    expect(installed.map((row) => row.id)).toContain('docs');
    expect(installed.map((row) => row.id)).not.toContain('tasks');
    expect(service.get('tasks')).toBeUndefined();
  });

  it('replaces a leftover extension.json occupier of an official id with the bundled plugin', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    writePlugin(join(bundled, 'memory'), 'memory');
    const legacyDir = writeLegacyExtension(join(root(), 'zcc-extension-memory'), 'memory');
    const service = createPluginService({ watchBuiltinPluginSources: true, dataDir, bundledRoot: bundled });
    await service.install(legacyDir);
    expect(service.get('memory')?.sourceKind).toBe('path');
    await expect(service.callRpc('memory', 'ping', {})).rejects.toThrow(/unknown rpc/);
    await service.reconcileBuiltins();
    expect(service.get('memory')).toMatchObject({
      id: 'memory',
      sourceKind: 'builtin',
      source: 'builtin:memory',
      enabled: true,
      status: 'running'
    });
    expect(service.get('memory')?.rootDir).toBe(join(bundled, 'memory'));
    await expect(service.callRpc('memory', 'ping', {})).resolves.toEqual({
      ok: true,
      id: 'memory'
    });
    expect(existsSync(legacyDir)).toBe(true);
  });

  it('does not replace a path install of a real zcc plugin that occupies an official id', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    writePlugin(join(bundled, 'memory'), 'memory');
    const devDir = writePlugin(join(root(), 'memory-dev'), 'memory', `export default function plugin(zcc) {
        zcc.rpc.method('ping', () => ({ ok: true, from: 'path-dev' }));
      }\n`);
    const service = createPluginService({ watchBuiltinPluginSources: true, dataDir, bundledRoot: bundled });
    await service.install(devDir);
    await service.reconcileBuiltins();
    expect(service.get('memory')?.sourceKind).toBe('path');
    expect(service.get('memory')?.rootDir).toBe(devDir);
    await expect(service.callRpc('memory', 'ping', {})).resolves.toEqual({
      ok: true,
      from: 'path-dev'
    });
  });

  it('preserves enabled=false when replacing a leftover official occupier', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    writePlugin(join(bundled, 'memory'), 'memory');
    const legacyDir = writeLegacyExtension(join(root(), 'legacy-memory'), 'memory');
    const service = createPluginService({ watchBuiltinPluginSources: true, dataDir, bundledRoot: bundled });
    await service.install(legacyDir);
    await service.disable('memory');
    await service.reconcileBuiltins();
    expect(service.get('memory')).toMatchObject({
      sourceKind: 'builtin',
      enabled: false,
      status: 'disabled'
    });
  });

  it('rebases a builtin plugin onto the current bundledRoot', async () => {
    const dataDir = root();
    const firstBundled = root();
    const nextBundled = root();
    writePlugin(join(firstBundled, 'docs'), 'docs');
    writePlugin(join(nextBundled, 'docs'), 'docs');
    const first = createPluginService({ dataDir, bundledRoot: firstBundled });
    await first.reconcileBuiltins();
    expect(first.get('docs')?.rootDir).toBe(join(firstBundled, 'docs'));
    const next = createPluginService({ dataDir, bundledRoot: nextBundled });
    await next.reconcileBuiltins();
    expect(next.get('docs')?.rootDir).toBe(join(nextBundled, 'docs'));
  });

  it('does not auto-reinstall a builtin after uninstall', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.reconcileBuiltins();
    expect(service.get('docs')?.id).toBe('docs');
    await service.remove('docs');
    expect(service.get('docs')).toBeUndefined();
    const again = await service.reconcileBuiltins();
    expect(again).toEqual([]);
    expect(service.get('docs')).toBeUndefined();
    await service.install('builtin:docs');
    expect(service.get('docs')?.id).toBe('docs');
  });

  it('reclaims leftover uninstall tombstones for promoted Claude, Codex, and Memory once', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    writePlugin(join(bundled, 'provider-claude-code'), 'provider-claude-code');
    writePlugin(join(bundled, 'provider-codex'), 'provider-codex');
    writePlugin(join(bundled, 'memory'), 'memory');
    const tombstones = createPluginUninstalledStore({ file: pluginUninstalledPath(dataDir) });
    await tombstones.add('provider-claude-code');
    await tombstones.add('provider-codex');
    await tombstones.add('memory');
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.reconcileBuiltins();
    expect(service.get('provider-claude-code')?.id).toBe('provider-claude-code');
    expect(service.get('provider-codex')?.id).toBe('provider-codex');
    expect(service.get('memory')?.id).toBe('memory');
    await service.remove('memory');
    const again = await service.reconcileBuiltins();
    expect(again.map((row) => row.id)).not.toContain('memory');
    expect(service.get('memory')).toBeUndefined();
    expect(service.get('provider-claude-code')?.id).toBe('provider-claude-code');
    expect(service.get('provider-codex')?.id).toBe('provider-codex');
  });

  it('auto-uninstalls retired first-party leftovers instead of migrating them', async () => {
    const dataDir = root();
    const sidecar = join(dataDir, 'extensions', 'zana');
    writePlugin(sidecar, 'zana');
    const leftover = writePlugin(join(root(), 'consensus'), 'consensus');
    const keep = writePlugin(join(root(), 'keep'), 'keep');
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.install(leftover);
    await service.install(keep);
    await service.start();
    expect(service.get('zana')).toBeUndefined();
    expect(service.get('consensus')).toBeUndefined();
    expect(existsSync(sidecar)).toBe(false);
    expect(service.get('keep')?.id).toBe('keep');
  });

  it('start uninstalls leftover native Thread plugins even if their tree is gone', async () => {
    const dataDir = root();
    const leftover = writePlugin(join(root(), 'consensus'), 'consensus');
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.install(leftover);
    rmSync(leftover, { recursive: true, force: true });
    await service.start();
    expect(service.get('consensus')).toBeUndefined();
  });

  it('leaves a local-authored retired id in place', async () => {
    const dataDir = root();
    const sidecar = join(dataDir, 'extensions', 'zana');
    writePlugin(sidecar, 'zana');
    mkdirSync(join(dataDir, 'extensions'), { recursive: true });
    writeFileSync(
      join(dataDir, 'extensions', 'local.json'),
      JSON.stringify({ zana: { workingDir: sidecar } })
    );
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.start();
    expect(existsSync(sidecar)).toBe(true);
    expect(service.get('zana')).toBeUndefined();
  });
});

describe('isLegacyExtensionJsonPluginRoot', () => {
  it('detects leftover MainModule dirs and ignores real zcc plugins', () => {
    const legacy = writeLegacyExtension(join(root(), 'legacy-root'), 'salesforce');
    const modern = writePlugin(join(root(), 'modern-root'), 'salesforce');
    expect(isLegacyExtensionJsonPluginRoot(legacy)).toBe(true);
    expect(isLegacyExtensionJsonPluginRoot(modern)).toBe(false);
    expect(isLegacyExtensionJsonPluginRoot(join(root(), 'empty'))).toBe(false);
  });
});

describe('defaultPluginDataDir', () => {
  const prevData = process.env.ZCC_DATA_DIR;
  const prevCenter = process.env.ZCC_CENTER_DIR;

  afterEach(() => {
    if (prevData === undefined) delete process.env.ZCC_DATA_DIR;
    else process.env.ZCC_DATA_DIR = prevData;
    if (prevCenter === undefined) delete process.env.ZCC_CENTER_DIR;
    else process.env.ZCC_CENTER_DIR = prevCenter;
  });

  it('prefers ZCC_DATA_DIR so Browse joins the same store the host writes', () => {
    process.env.ZCC_DATA_DIR = '/tmp/zcc-data-dir';
    process.env.ZCC_CENTER_DIR = '/tmp/zcc-center-dir';
    expect(defaultPluginDataDir()).toBe('/tmp/zcc-data-dir');
  });
});

describe('listBundledPluginCatalog', () => {
  it('returns [] when the root is missing', () => {
    expect(listBundledPluginCatalog(join(root(), 'no-such'))).toEqual([]);
  });

  it('enumerates package.json zcc plugins and skips junk dirs', () => {
    const bundled = root();
    writePlugin(join(bundled, 'echo'), 'echo');
    mkdirSync(join(bundled, 'empty'), { recursive: true });
    writeFileSync(join(bundled, 'README.md'), 'not a plugin\n');
    const out = listBundledPluginCatalog(bundled);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: 'echo',
      version: '0.1.0',
      title: 'echo',
      icon: 'Puzzle',
      description: 'echo plugin',
      apiRange: '',
      permissions: []
    });
  });

  it('skips a dir whose package name derives a different id', () => {
    const bundled = root();
    const dir = join(bundled, 'other');
    writePlugin(dir, 'echo');
    expect(listBundledPluginCatalog(bundled)).toEqual([]);
  });

  it('never throws on a malformed package.json', () => {
    const bundled = root();
    mkdirSync(join(bundled, 'broken'), { recursive: true });
    writeFileSync(join(bundled, 'broken', 'package.json'), '{not json');
    expect(listBundledPluginCatalog(bundled)).toEqual([]);
  });

  it('catalogues first-party plugins from the repo plugins/ tree', () => {
    const pluginsRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../../plugins');
    const out = listBundledPluginCatalog(pluginsRoot);
    expect(out.some((entry) => entry.id === 'docs' && entry.title === 'Library')).toBe(true);
    expect(out.find((entry) => entry.id === 'docs')?.overview).toContain('## What you get');
    expect(out.find(entry => entry.id === 'provider-codex')?.iconUrl).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(out.find(entry => entry.id === 'slack-bridge-2ff2')?.iconUrl).toMatch(/^data:image\/png;base64,/);
    expect(out.map(entry => entry.id)).not.toContain('posthog-analytics');
    expect(out.map(entry => entry.id)).not.toContain('salesforce');
    expect(out.find((entry) => entry.id === 'tasks')?.category).toBe('Workflow management');
    expect(out.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(['docs', 'tasks', 'custom-instructions', 'ask-user-question', 'pr-monitor', 'plugin-guide'])
    );
  });

  it('auto-installs plugin-guide from the repo plugins tree with a compiled app', async () => {
    const pluginsRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../../plugins');
    // Exercise the shipped guide without starting every bundled provider/service.
    const bundledRoot = root();
    cpSync(join(pluginsRoot, 'plugin-guide'), join(bundledRoot, 'plugin-guide'), { recursive: true });
    const service = createPluginService({ dataDir: root(), bundledRoot });
    try {
      await service.start();
      const snap = service.snapshot().find((row) => row.id === 'plugin-guide');
      expect(snap?.status).toBe('running');
      expect(snap?.appUrl).toMatch(/\/plugins\/plugin-guide\/assets\/app\.js/);
    } finally {
      service.stop();
    }
  });

  it('lists and invokes plugin agent tools after configure()', async () => {
    const dataDir = root();
    const pluginDir = writePlugin(
      join(root(), 'sf-tools'),
      'sf-tools',
      `export default function plugin(zcc) {
        zcc.agents.registerTool({
          name: 'echo_tool',
          description: 'Echo',
          parameters: { type: 'object', properties: { text: { type: 'string' } } },
          execute: async (input) => ({ ok: true, input })
        });
        zcc.agents.registerTool({
          name: 'hidden_tool',
          description: 'Hidden',
          parameters: { type: 'object' },
          execute: async () => ({ ok: true })
        });
        zcc.agents.configure(({ projectId }) => {
          if (projectId === 'skip') return {};
          return { tools: ['echo_tool'], instructions: 'Use echo_tool.' };
        });
      }\n`
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(pluginDir);
    const configured = await service.sessionTools({ threadId: 'thr-1', projectId: 'proj-1' });
    expect(configured.tools.map((row) => row.name)).toEqual(['echo_tool']);
    expect(configured.instructions).toBe('Use echo_tool.');
    const skipped = await service.sessionTools({ threadId: 'thr-1', projectId: 'skip' });
    expect(skipped.tools).toEqual([]);
    const invoked = await service.invokeAgentTool({
      name: 'echo_tool',
      input: { text: 'hi' },
      ctx: { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    });
    expect(invoked.success).toBe(true);
    expect(invoked.contentItems[0]?.text).toContain('"text":"hi"');
    const configuration = { threadId: 'thr-1', projectId: 'proj-1' };
    const scoped = {
      name: 'echo_tool', input: { text: 'bound' },
      ctx: { ...configuration, signal: new AbortController().signal },
      binding: { tool: configured.tools[0]!, configuration }
    };
    expect((await service.invokeAgentTool(scoped)).success).toBe(true);
    // A tool offered directly doesn't automatically grant program access.
    expect((await service.invokeAgentTool({
      ...scoped, program: { namespace: 'reads', configuration }
    })).success).toBe(false);
    expect((await service.invokeAgentTool({
      ...scoped, binding: { ...scoped.binding, tool: { ...scoped.binding.tool } }
    })).success).toBe(false);
    const missing = await service.invokeAgentTool({
      name: 'hidden_tool',
      input: {},
      ctx: { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    });
    expect(missing.success).toBe(true);
    const unknown = await service.invokeAgentTool({
      name: 'nope',
      input: {},
      ctx: { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    });
    expect(unknown.success).toBe(false);
  });
});

describe('host agent-tool source', () => {
  it('prepends ACP-safe owner execution names into sessionTools', async () => {
    const { createModernTeamLaunchSource } = await import('../services/agents/modern-team-launch-tools.js');
    const dataDir = root();
    const service = createPluginService({
      dataDir,
      bundledRoot: root(),
      hostAgentToolSource: createModernTeamLaunchSource({
        getConfig: () => ({
          mcpBaseUrl: 'http://127.0.0.1:9',
          teamLaunchEnabled: false,
          teamJobLaunchEnabled: true
        }),
        callMcpTool: async () => ({ ok: true, text: '{}' })
      })
    });
    const session = await service.sessionTools({ threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.tools.map((row) => row.name)).toEqual(expect.arrayContaining([
      'execution_start',
      'execution_snapshot',
      'execution_resume_binding'
    ]));
  });
});

describe('PTY session plugin tools', () => {
  it('offers live plugin tools only, honours configure(), and runs only those tools', async () => {
    const { createModernTeamLaunchSource } = await import('../services/agents/modern-team-launch-tools.js');
    const pluginDir = writePlugin(
      join(root(), 'pty-tools'),
      'pty-tools',
      `export default function plugin(zcc) {
        zcc.agents.registerTool({ name: 'echo_tool', description: 'Echo', parameters: { type: 'object' }, execute: async (input) => ({ ok: true, input }) });
        zcc.agents.registerTool({ name: 'hidden_tool', description: 'Hidden', parameters: { type: 'object' }, execute: async () => ({ ok: true }) });
        zcc.agents.configure(({ surface, projectId }) => (projectId === 'skip' ? {} : { tools: surface === 'pty' ? ['echo_tool'] : ['echo_tool', 'hidden_tool'] }));
      }\n`
    );
    const service = createPluginService({
      dataDir: root(),
      bundledRoot: root(),
      hostAgentToolSource: createModernTeamLaunchSource({
        getConfig: () => ({ mcpBaseUrl: 'http://127.0.0.1:9', teamLaunchEnabled: false, teamJobLaunchEnabled: true }),
        callMcpTool: async () => ({ ok: true, text: '{}' })
      })
    });
    await service.install(pluginDir);
    const pty = await service.ptySessionTools({ surface: 'pty', sessionId: 's1', threadId: 's1', projectId: 'proj-1' });
    expect(pty.tools.map((row) => row.name)).toEqual(['echo_tool']);
    expect((await service.sessionTools({ threadId: 't', projectId: 'proj-1' })).tools.map((row) => row.name)).toContain('execution_start');
    expect((await service.ptySessionTools({ surface: 'pty', sessionId: 's1', threadId: 's1', projectId: 'skip' })).tools).toEqual([]);
    const ctx = { threadId: 's1', projectId: 'proj-1', signal: new AbortController().signal };
    const ran = await service.invokePtySessionTool({ name: 'echo_tool', input: { a: 1 }, ctx });
    expect(ran.success).toBe(true);
    const hostTool = await service.invokePtySessionTool({ name: 'execution_start', input: {}, ctx });
    expect(hostTool).toMatchObject({ success: false, contentItems: [{ text: 'Unsupported tool: execution_start' }] });
    await service.disable('pty-tools');
    expect((await service.ptySessionTools({ surface: 'pty', sessionId: 's1', threadId: 's1', projectId: 'proj-1' })).tools).toEqual([]);
    service.stop();
  });
});

describe('installBundledPlugin', () => {
  it('retains unavailable provider identity, blocks launch, recovers and cleans up on disable', async () => {
    const bundled = root();
    const pluginDir = writePlugin(join(bundled, 'docs'), 'docs', `export default function(zcc) {
      zcc.agents.experimental_registerProvider({ id: 'unavailable-fixture', displayName: 'Fixture',
        capabilities: { fork: 'none', permissionModes: ['full'] },
        models: { scope: 'host', fallback: [{ id: 'stale', displayName: 'Stale', supportedReasoningEfforts: [] }] }
      });
      zcc.rpc.method('must-not-run', () => true);
    }`, { host: './host.ts' });
    writeFileSync(join(pluginDir, 'host.ts'), 'export default { shipped: true };');
    const { buildPluginHost } = await import('@zana-ai/zcc-plugin-build');
    await buildPluginHost(pluginDir, '1.0.0');
    const shipped = readFileSync(join(pluginDir, 'dist/host.js'));
    writeFileSync(join(pluginDir, 'dist/host.js'), 'corrupted');
    const artifacts = new PluginHostArtifactRegistry();
    const service = createPluginService({ dataDir: root(), bundledRoot: bundled, pluginHostArtifacts: artifacts });
    try {
      expect((await service.install('builtin:docs')).status).toBe('degraded');
      expect(getThreadProvider('unavailable-fixture')?.unavailableReason).toContain('digest');
      expect(() => bridgeLaunchForProvider('unavailable-fixture', artifacts)).toThrow('Open Plugins');
      const options = buildThreadExecutionOptions({ providerId: 'unavailable-fixture', availability: [] });
      expect(options.providers).toContainEqual(expect.objectContaining({ id: 'unavailable-fixture', available: false }));
      expect(options.models).toEqual([]);
      expect(options.modelLoadError).toMatchObject({ code: 'provider_unavailable', detail: expect.stringContaining('Open Plugins') });
      await service.reload('docs');
      expect(getThreadProvider('unavailable-fixture')?.unavailableReason).toBeTruthy();
      writeFileSync(join(pluginDir, 'dist/host.js'), shipped);
      await service.reload('docs');
      expect(service.get('docs')?.status).toBe('running');
      expect(getThreadProvider('unavailable-fixture')?.unavailableReason).toBeUndefined();
      expect(bridgeLaunchForProvider('unavailable-fixture', artifacts).source.kind).toBe('artifact');
      // A bad replacement preserves the running provider generation.
      writeFileSync(join(pluginDir, 'dist/host.js'), 'broken replacement');
      await expect(service.reload('docs')).rejects.toThrow('digest');
      expect(getThreadProvider('unavailable-fixture')?.unavailableReason).toBeUndefined();
    } finally {
      await service.disable('docs');
      service.stop();
    }
    expect(getThreadProvider('unavailable-fixture')).toBeUndefined();
  });

  it('returns null when the id is not a plugin package in the bundled root', async () => {
    expect(await installBundledPlugin('echo', { dataDir: root(), bundledRoot: root() })).toBeNull();
  });

  it('rejects a retired plugin even when its old bundled package is still present', async () => {
    const bundled = root();
    writePlugin(join(bundled, 'posthog-analytics'), 'posthog-analytics');
    expect(listBundledPluginCatalog(bundled)).toEqual([]);
    expect(await installBundledPlugin('posthog-analytics', { dataDir: root(), bundledRoot: bundled }))
      .toEqual({ ok: false, code: 'NOT_FOUND', message: 'Plugin "posthog-analytics" is retired' });
  });

  it('installs a bundled plugin and is idempotent once installed', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'echo'), 'echo');
    const first = await installBundledPlugin('echo', { dataDir, bundledRoot: bundled });
    expect(first).toEqual({ ok: true, value: { id: 'echo' } });
    const second = await installBundledPlugin('echo', { dataDir, bundledRoot: bundled });
    expect(second).toEqual({ ok: true, value: { id: 'echo' } });
  });

  it('installs a registered builtin by builtin: source', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const res = await installBundledPlugin('docs', { dataDir, bundledRoot: bundled });
    expect(res).toEqual({ ok: true, value: { id: 'docs' } });
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    expect(service.get('docs')?.sourceKind).toBe('builtin');
  });

  it('publishes a packed host artifact on load and drops it on disable', async () => {
    const dataDir = root();
    const pluginDir = join(root(), 'hosty');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'package.json'),
      JSON.stringify({
        name: 'zcc-plugin-hosty',
        version: '0.1.0',
        engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
        zcc: {
          name: 'hosty',
          description: 'host plugin',
          branding: { icon: 'Puzzle' },
          server: './server.mjs',
          host: './host.ts'
        }
      })
    );
    writeFileSync(join(pluginDir, 'server.mjs'), 'export default function plugin() {}\n');
    writeFileSync(join(pluginDir, 'host.ts'), 'export default { ready: true };\n');
    const pluginHostArtifacts = new PluginHostArtifactRegistry();
    const service = createPluginService({ dataDir, bundledRoot: root(), pluginHostArtifacts });
    const row = await service.install(pluginDir);
    expect(row.status).toBe('running');
    const snapshot = pluginHostArtifacts.get('hosty');
    expect(snapshot?.digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(snapshot?.path).toBe(join(pluginDir, 'dist', 'host.js'));
    await service.disable('hosty');
    expect(pluginHostArtifacts.get('hosty')).toBeUndefined();
  });

  it.each([false, true])('respects builtin source development on activation (enabled=%s)', async (watchBuiltinPluginSources) => {
    const bundled = root();
    const pluginDir = writePlugin(join(bundled, 'docs'), 'docs', undefined, { host: './host.ts' });
    const { buildPluginHost } = await import('@zana-ai/zcc-plugin-build');
    writeFileSync(join(pluginDir, 'host.ts'), 'export default { shipped: true };\n');
    const built = await buildPluginHost(pluginDir, '1.0.0');
    writeFileSync(join(pluginDir, 'host.ts'), watchBuiltinPluginSources
      ? 'export default { development: true };\n'
      : 'import value from "missing-build-dependency"; export default value;\n');
    const pluginHostArtifacts = new PluginHostArtifactRegistry();
    const service = createPluginService({ dataDir: root(), bundledRoot: bundled, pluginHostArtifacts, watchBuiltinPluginSources });
    try {
      const row = await service.install('builtin:docs');
      expect(row.status).toBe('running');
      const snapshot = pluginHostArtifacts.get('docs');
      expect(snapshot).toBeDefined();
      if (watchBuiltinPluginSources) expect(snapshot!.digest).not.toBe(built.artifactDigest);
      else expect(snapshot!.digest).toBe(built.artifactDigest);
      await service.reload('docs');
      expect(service.get('docs')?.status).toBe('running');
    } finally {
      service.stop();
    }
  });

  // The reload chain is a real fs.watch → 300ms debounce → esbuild buildApp/
  // buildServer → reload. Under the full parallel `vitest run` those esbuild
  // builds contend for CPU, so the wall-clock latency is irreducible and can
  // spike well past a few seconds. Poll a generous deadline (not a fixed
  // sleep), and keep a scoped retry as a floor for the worst contention — the
  // assertion itself is unchanged.
  it('hot-reloads a watched builtin plugin when a source file changes', { retry: 2, timeout: 35_000 }, async () => {
    const dataDir = root();
    const bundled = root();
    const pluginDir = writePlugin(join(bundled, 'docs'), 'docs');
    writeFileSync(join(pluginDir, 'notes.md'), 'v1\n');
    const service = createPluginService({
      dataDir,
      bundledRoot: bundled,
      watchBuiltinPluginSources: true
    });
    await service.start();
    const before = service.get('docs')?.updatedAt ?? 0;
    writeFileSync(join(pluginDir, 'notes.md'), 'v2\n');
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && (service.get('docs')?.updatedAt ?? 0) <= before) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(service.get('docs')?.updatedAt ?? 0).toBeGreaterThan(before);
    service.stop();
  });
});

describe('plugin services registry', () => {
  it('lets a consumer call a provider SDK and follows reload', async () => {
    const dataDir = root();
    const providerDir = writePlugin(
      join(root(), 'alpha'),
      'alpha',
      `export default function plugin(zcc) {
        zcc.services.provide({ ping: () => 'v1' });
        zcc.rpc.method('ping', () => zcc.services.use('alpha').ping());
      }`
    );
    const consumerDir = writePlugin(
      join(root(), 'beta'),
      'beta',
      `export default function plugin(zcc) {
        const alpha = zcc.services.use('alpha');
        zcc.rpc.method('fromAlpha', () => alpha.ping());
      }`,
      { requires: ['alpha'] }
    );
    const service = createPluginService({ dataDir, bundledRoot: root() });
    await service.install(consumerDir);
    await service.install(providerDir);
    await expect(service.callRpc('beta', 'fromAlpha', {})).resolves.toBe('v1');
    writeFileSync(
      join(providerDir, 'server.mjs'),
      `export default function plugin(zcc) {
        zcc.services.provide({ ping: () => 'v2' });
        zcc.rpc.method('ping', () => zcc.services.use('alpha').ping());
      }\n`
    );
    await service.reload('alpha');
    await expect(service.callRpc('beta', 'fromAlpha', {})).resolves.toBe('v2');
  });

  it('loads providers before dependents on start so factory-time use() works', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const providerDir = writePlugin(
      join(root(), 'alpha'),
      'alpha',
      `export default function plugin(zcc) {
        zcc.services.provide({ ping: () => 'ok' });
      }`
    );
    const consumerDir = writePlugin(
      join(root(), 'beta'),
      'beta',
      `export default function plugin(zcc) {
        const value = zcc.services.use('alpha').ping();
        zcc.rpc.method('fromAlpha', () => value);
      }`,
      { requires: ['alpha'] }
    );
    const setup = createPluginService({ dataDir, bundledRoot: bundled });
    await setup.install(consumerDir);
    await setup.install(providerDir);
    setup.stop();
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.start();
    expect(service.get('alpha')?.status).toBe('running');
    expect(service.get('beta')?.status).toBe('running');
    await expect(service.callRpc('beta', 'fromAlpha', {})).resolves.toBe('ok');
    service.stop();
  });

  it('throws service_unavailable when the provider has not provided', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const providerDir = writePlugin(
      join(root(), 'alpha'),
      'alpha',
      `export default function plugin(zcc) {
        zcc.rpc.method('ping', () => 'silent');
      }`
    );
    const consumerDir = writePlugin(
      join(root(), 'beta'),
      'beta',
      `export default function plugin(zcc) {
        const alpha = zcc.services.use('alpha');
        zcc.rpc.method('fromAlpha', () => alpha.ping());
      }`,
      { requires: ['alpha'] }
    );
    const setup = createPluginService({ dataDir, bundledRoot: bundled });
    await setup.install(consumerDir);
    await setup.install(providerDir);
    setup.stop();
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.start();
    expect(service.get('alpha')?.status).toBe('running');
    expect(service.get('beta')?.status).toBe('running');
    await expect(service.callRpc('beta', 'fromAlpha', {})).rejects.toThrow(/unavailable/);
    service.stop();
  });

  it('degrades plugins in a requires cycle at start', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const aDir = writePlugin(
      join(root(), 'alpha'),
      'alpha',
      `export default function plugin(zcc) { zcc.rpc.method('ping', () => 'a'); }`,
      { requires: ['beta'] }
    );
    const bDir = writePlugin(
      join(root(), 'beta'),
      'beta',
      `export default function plugin(zcc) { zcc.rpc.method('ping', () => 'b'); }`,
      { requires: ['alpha'] }
    );
    const setup = createPluginService({ dataDir, bundledRoot: bundled });
    await setup.install(aDir);
    await setup.install(bDir);
    setup.stop();
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.start();
    expect(service.get('alpha')?.status).toBe('degraded');
    expect(service.get('alpha')?.statusDetail).toMatch(/cycle/);
    expect(service.get('beta')?.status).toBe('degraded');
    service.stop();
  });

  it('marks a consumer needs-configuration when a required plugin is not running', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const consumerDir = writePlugin(
      join(root(), 'beta'),
      'beta',
      `export default function plugin(zcc) {
        zcc.rpc.method('hasAlpha', () => zcc.services.has('alpha'));
      }`,
      { requires: ['alpha'] }
    );
    const setup = createPluginService({ dataDir, bundledRoot: bundled });
    await setup.install(consumerDir);
    setup.stop();
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.start();
    expect(service.get('beta')?.status).toBe('needs-configuration');
    expect(service.get('beta')?.statusDetail).toBe('needs plugin: alpha');
    await expect(service.callRpc('beta', 'hasAlpha', {})).resolves.toBe(false);
    service.stop();
  });
});

describe('plugin-reported status', () => {
  const statusPlugin = (id: string, extra?: Record<string, unknown>) => writePlugin(
    join(root(), id),
    id,
    `export default function plugin(zcc) {
      zcc.status.needsConfiguration('Sign in first.');
      zcc.rpc.method('signIn', () => { zcc.status.configured(); return true; });
      zcc.rpc.method('signOut', (args) => { zcc.status.needsConfiguration(args?.message ?? 'Signed out.'); return true; });
    }\n`,
    extra
  );

  it('marks and clears needs-configuration live without a reload', async () => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(statusPlugin('status-live'));
    expect(service.get('status-live')).toMatchObject({ status: 'needs-configuration', statusDetail: 'Sign in first.' });

    await service.callRpc('status-live', 'signIn', {});
    await vi.waitFor(() => expect(service.get('status-live')).toMatchObject({ status: 'running', statusDetail: null }));

    await service.callRpc('status-live', 'signOut', { message: `  ${'x'.repeat(600)}  ` });
    await vi.waitFor(() => expect(service.status('status-live')).toBe('needs-configuration'));
    expect(service.get('status-live')?.statusDetail).toHaveLength(500);

    await service.callRpc('status-live', 'signOut', { message: '   ' });
    await vi.waitFor(() => expect(service.get('status-live')?.statusDetail).toBe('This plugin needs configuration.'));

    // The status resets with the next load.
    await service.callRpc('status-live', 'signIn', {});
    await vi.waitFor(() => expect(service.status('status-live')).toBe('running'));
    await service.reload('status-live');
    expect(service.get('status-live')).toMatchObject({ status: 'needs-configuration', statusDetail: 'Sign in first.' });
  });

  it('ignores status calls once the plugin is disabled', async () => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    await service.install(writePlugin(join(root(), 'status-late'), 'status-late', `export default function plugin(zcc) {
      zcc.rpc.method('later', () => { setTimeout(() => zcc.status.needsConfiguration('Too late.'), 20); return true; });
    }\n`));
    await service.callRpc('status-late', 'later', {});
    await service.disable('status-late');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(service.get('status-late')).toMatchObject({ status: 'disabled' });
  });

  it('keeps a missing required plugin ahead of plugin-reported status, then restores it', async () => {
    const dataDir = root();
    const bundled = root();
    writePlugin(join(bundled, 'docs'), 'docs');
    const setup = createPluginService({ dataDir, bundledRoot: bundled });
    await setup.install(writePlugin(join(root(), 'status-needs'), 'status-needs', `export default function plugin(zcc) {
      zcc.rpc.method('signOut', () => { zcc.status.needsConfiguration('Signed out.'); return true; });
    }\n`, { requires: ['absent'] }));
    setup.stop();
    const service = createPluginService({ dataDir, bundledRoot: bundled });
    await service.start();
    expect(service.get('status-needs')?.statusDetail).toBe('needs plugin: absent');
    await service.callRpc('status-needs', 'signOut', {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(service.get('status-needs')).toMatchObject({ status: 'needs-configuration', statusDetail: 'needs plugin: absent' });

    await service.install(writePlugin(join(root(), 'absent'), 'absent'));
    await vi.waitFor(() => expect(service.get('status-needs')).toMatchObject({ status: 'needs-configuration', statusDetail: 'Signed out.' }));
  });

  it('does not let configured() clear a core tool-name conflict', async () => {
    const service = createPluginService({ dataDir: root(), bundledRoot: root() });
    const tool = `zcc.agents.registerTool({ name: 'shared_status_tool', description: 'x', parameters: { type: 'object' }, execute: async () => null });`;
    await service.install(writePlugin(join(root(), 'tool-owner'), 'tool-owner', `export default function plugin(zcc) { ${tool} }\n`));
    await service.install(writePlugin(join(root(), 'tool-second'), 'tool-second', `export default function plugin(zcc) {
      ${tool}
      zcc.rpc.method('signIn', () => { zcc.status.configured(); return true; });
    }\n`));
    expect(service.get('tool-second')?.statusDetail).toMatch(/already registered by plugin "tool-owner"/);
    await service.callRpc('tool-second', 'signIn', {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(service.get('tool-second')).toMatchObject({ status: 'needs-configuration' });
    expect(service.get('tool-second')?.statusDetail).toMatch(/already registered/);
  });
});

describe('isolated plugin service return semantics', () => {
  it('reaches provider values, unsubscribe handles and async methods asynchronously', async () => {
    const provider = writePlugin(join(root(), 'provider'), 'sync-provider', `export default api => {
      let changed = 0;
      api.services.provide({ version: 1, lazy: () => Promise.resolve('lazy'), label: () => 'ready', async delayed() { await new Promise(r => setTimeout(r, 5)); return 'async'; }, subscribe() { changed++; return () => { changed--; }; }, count: () => changed });
    }`);
    const consumer = writePlugin(join(root(), 'consumer'), 'sync-consumer', `export default api => {
      const sdk = api.services.use('sync-provider');
      api.rpc.method('check', async () => {
        const label = 'prefix ' + await sdk.label(); const unsubscribe = await sdk.subscribe(); const during = await sdk.count(); await unsubscribe();
        return { label, during, after: await sdk.count(), delayed: await sdk.delayed(), lazy: await sdk.lazy(), version: await sdk.version(), hasVersion: 'version' in sdk };
      });
    }`);
    const service = createPluginService({ dataDir: root(), bundledRoot: root() }); await service.install(provider); await service.install(consumer);
    expect(await service.callRpc('sync-consumer', 'check', {})).toEqual({ label: 'prefix ready', during: 1, after: 0, delayed: 'async', lazy: 'lazy', version: 1, hasVersion: true });
  });
});

it('legacy env opt-in restarts third-party plugins so the worker sees the unlisted variable, and only on change', async () => {
 const key='ZCC_TEST_LEGACY_ENV_SVC';const saved=process.env[key];process.env[key]='visible';
 try {
  let legacy=false;
  const dir=writePlugin(join(root(),'legacy-env'),'legacy-env',`export default function plugin(zcc) { zcc.rpc.method('env', () => ({ value: process.env.${key} ?? null })); }\n`);
  const service=createPluginService({dataDir:root(),bundledRoot:root(),getAppConfig:()=>({pluginLegacyEnv:legacy})});
  await service.install(dir);
  expect(await service.callRpc('legacy-env','env',{})).toEqual({value:null});
  await service.refreshLegacyEnv();expect(await service.callRpc('legacy-env','env',{})).toEqual({value:null});
  legacy=true;await service.refreshLegacyEnv();expect(await service.callRpc('legacy-env','env',{})).toEqual({value:'visible'});
  legacy=false;await service.refreshLegacyEnv();expect(await service.callRpc('legacy-env','env',{})).toEqual({value:null});
 } finally { if(saved===undefined) delete process.env[key]; else process.env[key]=saved; }
});

it('safe mode suspends non-bundled RPC and preserves enabled preferences across reload and restore', async () => {
 let safeMode=false;
 const dir=writePlugin(join(root(),'safe-mode'),'safe-mode');
 const service=createPluginService({dataDir:root(),bundledRoot:root(),getAppConfig:()=>({pluginSafeMode:safeMode})});
 await service.install(dir);expect(await service.callRpc('safe-mode','ping',{})).toMatchObject({ok:true});
 safeMode=true;await service.refreshSafeMode();expect(service.get('safe-mode')).toMatchObject({enabled:true,status:'disabled',statusDetail:'Suspended by plugin safe mode'});
 await expect(service.callRpc('safe-mode','ping',{})).rejects.toThrow();await service.reload('safe-mode');expect(service.status('safe-mode')).toBe('disabled');
 safeMode=false;await service.refreshSafeMode();expect(service.status('safe-mode')).toBe('running');expect(await service.callRpc('safe-mode','ping',{})).toMatchObject({ok:true});
 await service.disable('safe-mode');safeMode=true;await service.refreshSafeMode();safeMode=false;await service.refreshSafeMode();expect(service.get('safe-mode')).toMatchObject({enabled:false,status:'disabled',statusDetail:null});
});
