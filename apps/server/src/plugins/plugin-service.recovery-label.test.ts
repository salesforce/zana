import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPluginService, loadManifestFromDir, type PluginServiceOptions } from './plugin-service.js';
import { createPluginStore, pluginStorePath, type InstalledPluginRow } from './plugin-store.js';

// #1256: a failed bundled recovery over a non-bundled occupant must not relabel the restored row `builtin`.
const DECLARED = 'ZCC_TEST_RECOVERY_LABEL';
const roots: string[] = [], services: ReturnType<typeof createPluginService>[] = [];
function root() { const path = mkdtempSync(join(tmpdir(), 'recovery-label-')); roots.push(path); return path; }
const sandbox = { envFrom: [{ name: 'ZCC_TEST_FILLED', command: 'echo', args: ['filled-by-host'] }] };
function plugin(path: string, opts: { privileged?: boolean; broken?: boolean } = {}) {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'package.json'), JSON.stringify({
    name: 'zcc-plugin-tasks', version: '1.0.0', engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: 'tasks', description: 'Recovery label fixture', branding: { icon: 'Puzzle' }, server: './server.mjs',
      ...(opts.privileged ? { extra: { serverEnv: [DECLARED] }, sandbox } : {}) }
  }));
  writeFileSync(join(path, 'server.mjs'), opts.broken
    ? 'export default () => { throw new Error("candidate boom"); };'
    : `export default zcc => { zcc.rpc.method('env', async () => ({ declared: process.env.${DECLARED} ?? null, filled: process.env.ZCC_TEST_FILLED ?? null })); };`);
  return path;
}
function make(options: Partial<PluginServiceOptions> = {}) {
  const dataDir = options.dataDir ?? root(), bundledRoot = options.bundledRoot ?? root();
  const opts = { dataDir, bundledRoot, hostVersion: '2.3.1', activationStabilizationMs: 0, ...options };
  const service = createPluginService(opts); services.push(service);
  return { service, dataDir, bundledRoot, opts };
}
async function recover(service: ReturnType<typeof createPluginService>) {
  await service.hardReload();
  await vi.waitFor(() => expect(service.recoveryStatus().phase).toBe('complete'), { timeout: 10_000 });
}
beforeEach(() => {
  vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off'); vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off'); vi.stubEnv('ZCC_COMMUNITY_MARKETPLACE_SOURCE', 'off');
  vi.stubEnv(DECLARED, 'declared-value');
});
afterEach(() => { services.splice(0).forEach(s => s.stop()); roots.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('failed bundled recovery over a local occupant (#1256)', () => {
  it('keeps the real source kind and grants no bundled-only worker input, across a restart', async () => {
    let development = true;
    const { service, bundledRoot, opts } = make({ getAppConfig: () => ({ pluginDevelopmentEnabled: development }) });
    plugin(join(bundledRoot, 'tasks'), { broken: true });
    await service.install(plugin(root(), { privileged: true }));
    expect(service.get('tasks')?.sourceKind).toBe('path');
    await expect(service.callRpc('tasks', 'env', {})).resolves.toEqual({ declared: null, filled: null });
    development = false;
    await recover(service);
    expect(service.recoveryStatus().failed.length + service.recoveryStatus().restored.length).toBeGreaterThan(0);
    const row = service.get('tasks')!;
    expect(row.sourceKind).toBe('path');
    expect(row.source).not.toMatch(/^builtin:/);
    await expect(service.callRpc('tasks', 'env', {})).resolves.toEqual({ declared: null, filled: null });
    service.stop();
    const restarted = createPluginService({ ...opts, getAppConfig: () => ({ pluginDevelopmentEnabled: false }) }); services.push(restarted);
    await restarted.start();
    expect(restarted.get('tasks')?.sourceKind).toBe('path');
    await expect(restarted.callRpc('tasks', 'env', {})).resolves.toEqual({ declared: null, filled: null });
  });

  it('pins the intended behavior change: a restored real-kind occupant on a bundled id is reserved on reload', async () => {
    let development = true;
    const { service, bundledRoot } = make({ getAppConfig: () => ({ pluginDevelopmentEnabled: development }) });
    plugin(join(bundledRoot, 'tasks'), { broken: true });
    await service.install(plugin(root(), { privileged: true }), { enable: true });
    development = false;
    await recover(service);
    expect(service.get('tasks')?.sourceKind).toBe('path');
    await expect(service.reload('tasks')).rejects.toThrow(/reserved/);
  });

  it('control: a genuine bundled plugin keeps declared env and envFrom', async () => {
    const { service, bundledRoot } = make();
    plugin(join(bundledRoot, 'tasks'), { privileged: true });
    await service.install('builtin:tasks', { enable: true });
    await expect(service.callRpc('tasks', 'env', {})).resolves.toEqual({ declared: 'declared-value', filled: 'filled-by-host' });
  });
});

describe('startup repair of an already-persisted relabelled rollback row (#1256)', () => {
  async function seedMislabelled(dataDir: string, rootDir: string, withFailure: boolean) {
    const m = loadManifestFromDir(rootDir);
    const row: InstalledPluginRow = {
      id: 'tasks', version: m.version, name: m.name, description: m.description, icon: 'Puzzle', enabled: true, status: 'running', statusDetail: null,
      provenance: 'builtin', sourceKind: 'builtin', source: 'builtin:tasks', rootDir,
      serverEntry: m.serverEntry, appEntry: m.appEntry, npmResolvedVersion: null, npmIntegrity: null, gitResolvedCommit: null,
      catalogMarketplace: null, catalogEntryId: null, installedAt: 1, updatedAt: 2, bundledRecoveryVersion: '2.3.1',
      ...(withFailure ? { lastActivationFailure: { version: '1.0.0', at: 3, detail: 'boom' } } : {})
    };
    await createPluginStore({ file: pluginStorePath(dataDir) }).upsert(row);
  }

  it('reconciles a restored rollback row to genuine bundled code once', async () => {
    const { service, dataDir, bundledRoot, opts } = make();
    plugin(join(bundledRoot, 'tasks'));
    await seedMislabelled(dataDir, plugin(root(), { privileged: true }), true);
    await service.start();
    const row = service.get('tasks')!;
    expect(row.rootDir).toBe(join(bundledRoot, 'tasks'));
    expect(row.bundledRecoveryVersion).toBeUndefined();
    expect(row.lastActivationFailure).toBeUndefined();
    service.stop();
    const restarted = createPluginService(opts); services.push(restarted);
    await restarted.start();
    expect(restarted.get('tasks')?.rootDir).toBe(join(bundledRoot, 'tasks'));
  });

  it('control: a recovery row without a recorded failure is left alone', async () => {
    const { service, dataDir, bundledRoot } = make();
    plugin(join(bundledRoot, 'tasks'));
    const recoveryRoot = plugin(join(dataDir, 'plugins/generations', randomUUID(), 'builtin'));
    await seedMislabelled(dataDir, recoveryRoot, false);
    await service.start();
    expect(service.get('tasks')?.bundledRecoveryVersion).toBe('2.3.1');
  });
});
