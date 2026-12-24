import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPluginService, loadManifestFromDir } from './plugin-service.js';
import { createPluginStore, pluginStorePath, type InstalledPluginRow, type PluginSourceKind } from './plugin-store.js';

const DECLARED = 'ZCC_TEST_DECLARED_WIRING';
const roots: string[] = [];
const services: ReturnType<typeof createPluginService>[] = [];
function root() { const dir = mkdtempSync(join(tmpdir(), 'declared-env-')); roots.push(dir); return dir; }
/** A plugin whose manifest declares `serverEnv` and whose worker reports what it can see. */
function plugin(dir: string, id: string, sandbox?: unknown, sdkRange: string | null = '>=0.2.0') {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: `zcc-plugin-${id}`, version: '1.0.0', engines: { zcc: '>=1.0.0', ...(sdkRange ? { zccPluginSdk: sdkRange } : {}) },
    zcc: { name: id, description: 'Declared env fixture', branding: { icon: 'Puzzle' }, server: './server.mjs', extra: { serverEnv: [DECLARED, 'ZCC_HOST_ENROLL_TOKEN'] }, ...(sandbox ? { sandbox } : {}) }
  }));
  writeFileSync(join(dir, 'server.mjs'), `export default zcc => { zcc.rpc.method('env', async () => ({ declared: process.env.${DECLARED} ?? null, token: process.env.ZCC_HOST_ENROLL_TOKEN ?? null, filled: process.env.ZCC_TEST_FILLED ?? null })); zcc.rpc.method('hostService', async () => { try { return { value: await zcc.sandbox.hostService('calendar', 'status') }; } catch (error) { return { error: String(error?.message ?? error) }; } }); zcc.rpc.method('hostFile', async () => { try { return { value: await zcc.sandbox.hostFile('bridge') }; } catch (error) { return { error: String(error?.message ?? error) }; } }); };`);
  return dir;
}
async function seed(dataDir: string, dir: string, sourceKind: PluginSourceKind, source = 'git:https://example.test/plugin@HEAD') {
  const m = loadManifestFromDir(dir);
  const row: InstalledPluginRow = {
    id: m.id, version: m.version, name: m.name, description: m.description, icon: 'Puzzle', enabled: true, status: 'running', statusDetail: null,
    provenance: 'catalog', sourceKind, source, rootDir: dir,
    serverEntry: m.serverEntry, appEntry: m.appEntry, npmResolvedVersion: null, npmIntegrity: null,
    gitResolvedCommit: 'old-commit', catalogMarketplace: 'official', catalogEntryId: m.id, installedAt: 1, updatedAt: 2
  };
  await createPluginStore({ file: pluginStorePath(dataDir) }).upsert(row);
}

beforeEach(() => {
  vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off'); vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off');
  vi.stubEnv(DECLARED, 'declared-value'); vi.stubEnv('ZCC_HOST_ENROLL_TOKEN', 'e'.repeat(32));
});
afterEach(() => { services.splice(0).forEach(s => s.stop()); roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); vi.unstubAllEnvs(); });

describe('declared worker environment through PluginService', () => {
  it('gives a bundled plugin the names it declares, but never a Zana credential', async () => {
    const dataDir = root(), bundled = root();
    plugin(join(bundled, 'tasks'), 'tasks');
    const subject = createPluginService({ dataDir, bundledRoot: bundled }); services.push(subject);
    await subject.install('builtin:tasks', { enable: true });
    await expect(subject.callRpc('tasks', 'env', {})).resolves.toEqual({ declared: 'declared-value', token: null, filled: null });
  });

  it('ignores the same declaration from a user-added (non-builtin) plugin', async () => {
    const dataDir = root();
    await seed(dataDir, plugin(root(), 'tasks'), 'git');
    const subject = createPluginService({ dataDir, bundledRoot: root() }); services.push(subject);
    await subject.start();
    await expect(subject.callRpc('tasks', 'env', {})).resolves.toEqual({ declared: null, token: null, filled: null });
  });

  const fill = { envFrom: [{ name: 'ZCC_TEST_FILLED', command: 'echo', args: ['filled-by-host'] }] };
  it('fills envFrom for a bundled plugin by running the command in the host', async () => {
    const dataDir = root(), bundled = root();
    plugin(join(bundled, 'tasks'), 'tasks', fill);
    const subject = createPluginService({ dataDir, bundledRoot: bundled }); services.push(subject);
    await subject.install('builtin:tasks', { enable: true });
    await expect(subject.callRpc('tasks', 'env', {})).resolves.toMatchObject({ filled: 'filled-by-host' });
  });

  it('ignores envFrom from a user-added plugin', async () => {
    const dataDir = root();
    await seed(dataDir, plugin(root(), 'tasks', fill), 'git');
    const subject = createPluginService({ dataDir, bundledRoot: root() }); services.push(subject);
    await subject.start();
    await expect(subject.callRpc('tasks', 'env', {})).resolves.toMatchObject({ filled: null });
  });

  const hostFiles = { hostFiles: [{ name: 'bridge', file: 'bridge.json', keys: ['port', 'token'] }] };
  it('reads a declared host file for a bundled plugin: null when missing, declared keys when present, a rejection when unusable', async () => {
    const dataDir = root(), bundled = root();
    plugin(join(bundled, 'tasks'), 'tasks', hostFiles);
    const subject = createPluginService({ dataDir, bundledRoot: bundled }); services.push(subject);
    await subject.install('builtin:tasks', { enable: true });
    await expect(subject.callRpc('tasks', 'hostFile', {})).resolves.toEqual({ value: null });
    mkdirSync(join(dataDir, 'plugin-host-files'));
    writeFileSync(join(dataDir, 'plugin-host-files', 'bridge.json'), JSON.stringify({ port: 7, token: 't', other: 'hidden' }));
    await expect(subject.callRpc('tasks', 'hostFile', {})).resolves.toEqual({ value: { port: 7, token: 't' } });
    writeFileSync(join(dataDir, 'plugin-host-files', 'bridge.json'), 'not json');
    await expect(subject.callRpc('tasks', 'hostFile', {})).resolves.toMatchObject({ error: expect.stringContaining('Host file') });
  });

  it('refuses host files to a user-added plugin even when the file exists', async () => {
    const dataDir = root();
    mkdirSync(join(dataDir, 'plugin-host-files'));
    writeFileSync(join(dataDir, 'plugin-host-files', 'bridge.json'), JSON.stringify({ port: 7, token: 't' }));
    await seed(dataDir, plugin(root(), 'tasks', hostFiles), 'git');
    const subject = createPluginService({ dataDir, bundledRoot: root() }); services.push(subject);
    await subject.start();
    await expect(subject.callRpc('tasks', 'hostFile', {})).resolves.toMatchObject({ error: expect.stringContaining('not declared') });
  });
  describe('host services', () => {
    const CANARY = 'canary-token-svc';
    const calendar = (method: 'GET' | 'POST', path = '/status') => ({
      name: 'calendar', hostFile: 'bridge', portKey: 'port', tokenKey: 'token',
      actions: [{ name: 'status', method, path, timeoutMs: 2000 }]
    });
    const grants = (service = calendar('POST')) => ({ ...hostFiles, hostServices: [service] });
    let listener: Server | undefined;
    let seen: Array<{ method?: string; url?: string; auth?: string }> = [];
    afterEach(() => { listener?.close(); listener = undefined; seen = []; });
    async function serve(dataDir: string) {
      listener = createServer((req, res) => { seen.push({ method: req.method, url: req.url, auth: req.headers.authorization }); res.setHeader('content-type', 'application/json'); res.end('{"state":"connected"}'); });
      await new Promise<void>((resolve) => listener!.listen(0, '127.0.0.1', resolve));
      mkdirSync(join(dataDir, 'plugin-host-files'), { recursive: true });
      writeFileSync(join(dataDir, 'plugin-host-files', 'bridge.json'), JSON.stringify({ port: (listener!.address() as AddressInfo).port, token: CANARY }));
    }

    it('lets a bundled plugin call its declared service through the worker bridge, with no token and no net grant', async () => {
      const dataDir = root(), bundled = root();
      plugin(join(bundled, 'tasks'), 'tasks', grants());
      await serve(dataDir);
      const subject = createPluginService({ dataDir, bundledRoot: bundled }); services.push(subject);
      await subject.install('builtin:tasks', { enable: true });
      const reply = await subject.callRpc('tasks', 'hostService', {});
      expect(reply).toEqual({ value: { ok: true, status: 200, body: { state: 'connected' } } });
      expect(JSON.stringify(reply)).not.toContain(CANARY);
      expect(seen).toEqual([{ method: 'POST', url: '/status', auth: `Bearer ${CANARY}` }]);
    });

    it('never hands the worker the host file a service reads its token from', async () => {
      const dataDir = root(), bundled = root();
      plugin(join(bundled, 'tasks'), 'tasks', grants());
      await serve(dataDir);
      const subject = createPluginService({ dataDir, bundledRoot: bundled }); services.push(subject);
      await subject.install('builtin:tasks', { enable: true });
      const reply = await subject.callRpc('tasks', 'hostFile', {});
      expect(reply).toMatchObject({ error: expect.stringContaining('not declared') });
      expect(JSON.stringify(reply)).not.toContain(CANARY);
    });

    it('answers disconnected when the desktop has not written its file', async () => {
      const dataDir = root(), bundled = root();
      plugin(join(bundled, 'tasks'), 'tasks', grants());
      const subject = createPluginService({ dataDir, bundledRoot: bundled }); services.push(subject);
      await subject.install('builtin:tasks', { enable: true });
      await expect(subject.callRpc('tasks', 'hostService', {})).resolves.toEqual({ value: { ok: false, reason: 'disconnected' } });
    });

    it.each([['>=0.1.0'], [null]])('refuses host services when engines.zccPluginSdk is %s', async (range) => {
      const dataDir = root(), bundled = root();
      plugin(join(bundled, 'tasks'), 'tasks', grants(), range);
      await serve(dataDir);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const subject = createPluginService({ dataDir, bundledRoot: bundled }); services.push(subject);
      try {
        await subject.install('builtin:tasks', { enable: true });
        await expect(subject.callRpc('tasks', 'hostService', {})).resolves.toMatchObject({ error: expect.stringContaining('not declared') });
        expect(seen).toEqual([]);
        expect(warn).toHaveBeenCalledWith('[plugins] tasks: host services refused');
      } finally { warn.mockRestore(); }
    });

    it('refuses a plugin that declares none, and a user-added plugin that declares one', async () => {
      const dataDir = root(), bundled = root();
      plugin(join(bundled, 'tasks'), 'tasks');
      const subject = createPluginService({ dataDir, bundledRoot: bundled }); services.push(subject);
      await subject.install('builtin:tasks', { enable: true });
      await expect(subject.callRpc('tasks', 'hostService', {})).resolves.toMatchObject({ error: expect.stringContaining('not declared') });
      const otherData = root();
      await serve(otherData);
      await seed(otherData, plugin(root(), 'tasks', grants()), 'git');
      const other = createPluginService({ dataDir: otherData, bundledRoot: root() }); services.push(other);
      await other.start();
      await expect(other.callRpc('tasks', 'hostService', {})).resolves.toMatchObject({ error: expect.stringContaining('not declared') });
      expect(seen).toEqual([]);
    });
  });
});
