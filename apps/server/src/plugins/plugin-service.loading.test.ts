import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginAppSnapshotSchema } from '@zana-ai/zcc-contracts/runtime';
import { createPluginService, toPluginAppSnapshot } from './plugin-service.js';
import { pluginStorePath, type InstalledPluginRow } from './plugin-store.js';

const reads = vi.hoisted(() => new Map<string, number>());
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      const file = String(args[0]);
      if (reads.has(file)) reads.set(file, reads.get(file)! + 1);
      return fs.readFileSync(...args);
    }
  };
});
const dirs: string[] = [];
const services: ReturnType<typeof createPluginService>[] = [];
function fixture(size: number) {
  vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off');
  vi.stubEnv('ZCC_COMMUNITY_MARKETPLACE_SOURCE', 'off');
  vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off');
  const dataDir = mkdtempSync(join(tmpdir(), 'catalogue-reads-'));
  dirs.push(dataDir);
  const bundledRoot = join(dataDir, 'bundled');
  mkdirSync(bundledRoot);
  mkdirSync(join(dataDir, 'plugins'));
  const rows = Array.from({ length: size }, (_, n): InstalledPluginRow => {
    const id = 'panel-' + n;
    const rootDir = join(dataDir, id);
    mkdirSync(rootDir);
    const pkg = join(rootDir, 'package.json');
    reads.set(pkg, 0);
    writeFileSync(pkg, JSON.stringify({
      name: 'zcc-plugin-' + id, version: '1.0.0', type: 'module',
      zcc: { name: id, description: 'Synthetic panel', branding: { icon: 'Puzzle' }, app: './app.js' }
    }));
    writeFileSync(join(rootDir, 'app.js'), 'export default {__zccPluginApp:true,setup(){}}');
    return {
      id, rootDir, version: '1.0.0', name: id, description: 'Synthetic panel', icon: 'Puzzle', enabled: true,
      sourceKind: 'path', source: 'path:' + rootDir, provenance: 'direct', serverEntry: null, appEntry: './app.js',
      status: 'running', statusDetail: null, installedAt: 1, updatedAt: 1, npmResolvedVersion: null,
      npmIntegrity: null, gitResolvedCommit: null, catalogMarketplace: null, catalogEntryId: null
    };
  });
  writeFileSync(pluginStorePath(dataDir), JSON.stringify({ version: 1, plugins: rows }));
  const getAppConfig = vi.fn(() => ({ pluginDevelopmentEnabled: false }));
  const service = createPluginService({ dataDir, bundledRoot, getAppConfig });
  services.push(service);
  return { rows, service, getAppConfig, dataDir };
}

afterEach(() => {
  for (const service of services.splice(0)) service.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  reads.clear();
  vi.unstubAllEnvs();
});

it('reads each shared source once per snapshot and picks up changes at the next snapshot', () => {
  const { rows, service, getAppConfig } = fixture(20);
  getAppConfig.mockClear();
  expect(service.snapshot()).toHaveLength(20);
  expect(getAppConfig).toHaveBeenCalledTimes(1);
  expect([...reads.values()]).toEqual(Array(20).fill(1));
  const path = join(rows[0]!.rootDir, 'package.json');
  writeFileSync(path, 'not json');
  expect(service.snapshot()[0]?.sourceRecovery?.canLocate).toBe(true);
  expect(reads.get(path)).toBe(2);
});

it('bounds manifest work per plugin as the startup catalogue grows', async () => {
  const { service } = fixture(24);
  await service.start();
  const perPlugin = [...reads.values()];
  expect(service.snapshot().every(row => row.status === 'running' && row.appUrl)).toBe(true);
  // No per-activation sweep of every previously activated plugin.
  expect(Math.max(...perPlugin)).toBeLessThanOrEqual(12);
});

it('checks the original source separately from the active copy when their paths differ', () => {
  const { rows, service, dataDir } = fixture(1);
  rows[0]!.source = 'path:' + join(dataDir, 'missing-source');
  writeFileSync(pluginStorePath(dataDir), JSON.stringify({ version: 1, plugins: rows }));
  expect(service.snapshot()[0]).toMatchObject({ name: 'panel-0', sourceRecovery: { canLocate: true } });
});

it('exposes a stable activation marker even without a renderer URL and replaces it only on a new activation', async () => {
  const { service, rows } = fixture(1);
  const row = rows[0]!;
  const manifest = { name: 'zcc-plugin-' + row.id, version: '1.0.0', type: 'module',
    zcc: { name: row.id, description: 'Server fixture', branding: { icon: 'Puzzle' }, server: './server.mjs' } };
  writeFileSync(join(row.rootDir, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(row.rootDir, 'server.mjs'), 'export default function plugin(api) { api.rpc.method("read", () => 1); }');
  await service.start();
  const snapshot = () => PluginAppSnapshotSchema.parse(toPluginAppSnapshot(service.snapshot()[0]!));
  const first = snapshot();
  expect(first.appUrl).toBeNull();
  expect(first.generation).toBeTruthy();
  expect(snapshot().generation).toBe(first.generation);
  expect(PluginAppSnapshotSchema.parse({ ...first, starting: true }).starting).toBe(true);
  await service.reload(row.id);
  expect(snapshot().generation).toBeTruthy();
  expect(snapshot().generation).not.toBe(first.generation);
  await service.disable(row.id);
  expect(snapshot().generation).toBeUndefined();
});

it('reads registry metadata once for every new session regardless of the number of live plugins', async () => {
  const { service, dataDir } = fixture(24);
  await service.start();
  const file = pluginStorePath(dataDir);
  reads.set(file, 0);
  await service.sessionTools({ threadId: 'first', projectId: 'project' });
  expect(reads.get(file)).toBe(1);
  await service.ptySessionTools({ threadId: 'second', projectId: 'project' });
  expect(reads.get(file)).toBe(2);
});
