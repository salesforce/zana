import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPluginService } from './plugin-service.js';
import { OPEN_POLICY_TEST_FLAG } from './install-policy.js';

const roots: string[] = [];
const services: ReturnType<typeof createPluginService>[] = [];
function root() { const dir = mkdtempSync(join(tmpdir(), 'plugin-install-policy-')); roots.push(dir); return dir; }
function plugin(dir: string, id = 'fixture') {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `zcc-plugin-${id}`, version: '1.0.0',
    engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: id, description: 'policy fixture', branding: { icon: 'Puzzle' }, server: './server.mjs' } }));
  writeFileSync(join(dir, 'server.mjs'), `export default zcc => { zcc.rpc.method('read', () => 'ok'); };`);
  return dir;
}
function service(config: { pluginFolderInstallEnabled?: boolean } = {}, bundledRoot = root()) {
  const subject = createPluginService({ dataDir: root(), bundledRoot, getAppConfig: () => config });
  services.push(subject);
  return { subject, config };
}
beforeEach(() => {
  (globalThis as Record<symbol, unknown>)[OPEN_POLICY_TEST_FLAG] = false;
  vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off');
  vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off');
  vi.stubEnv('ZCC_COMMUNITY_MARKETPLACE_SOURCE', 'off');
});
afterEach(() => {
  (globalThis as Record<symbol, unknown>)[OPEN_POLICY_TEST_FLAG] = true;
  services.splice(0).forEach(s => s.stop());
  roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
  vi.unstubAllEnvs();
});

it('refuses a folder install by default and names the experimental opt-in', async () => {
  const { subject } = service();
  await expect(subject.install(plugin(root()))).rejects.toThrow(/Install plugins from a local folder/);
  expect(subject.list()).toEqual([]);
});

it('allows a folder install once the opt-in is on, read at call time', async () => {
  const { subject, config } = service();
  const dir = plugin(root());
  await expect(subject.install(dir)).rejects.toThrow(/disabled by policy/);
  config.pluginFolderInstallEnabled = true;
  await expect(subject.install(dir)).resolves.toMatchObject({ id: 'fixture', sourceKind: 'path' });
});

it('keeps git and npm blocked even with the opt-in', async () => {
  const { subject } = service({ pluginFolderInstallEnabled: true });
  await expect(subject.install('git:https://example.test/x.git')).rejects.toThrow(/Git repository/);
  await expect(subject.install('npm:zcc-plugin-x@1.0.0')).rejects.toThrow(/npm package/);
});

it('refuses a custom marketplace catalog before fetching it', async () => {
  const { subject } = service({ pluginFolderInstallEnabled: true });
  await expect(subject.addMarketplace('https://evil.example/marketplace.json')).rejects.toThrow(/custom plugin catalog/);
  expect(subject.listMarketplaces()).toEqual([]);
});

it('refuses a catalog install whose catalog is unknown or untrusted', async () => {
  const { subject } = service();
  await expect(subject.install('gus@internal')).rejects.toThrow(/disabled by policy/);
});

it('still installs a plugin shipped inside the bundled root from its path', async () => {
  const bundled = root();
  const shipped = plugin(join(bundled, 'shipped'), 'shipped');
  const { subject } = service({}, bundled);
  await expect(subject.install(shipped)).resolves.toMatchObject({ id: 'shipped' });
});

it('refuses an unknown parsed source kind instead of failing open', async () => {
  const mod = await import('@zana-ai/zcc-domain');
  const spy = vi.spyOn(mod, 'parsePluginSource').mockReturnValue({ kind: 'weird' } as never);
  try {
    const { subject } = service({ pluginFolderInstallEnabled: true });
    await expect(subject.install('whatever')).rejects.toThrow(/disabled by policy/);
  } finally { spy.mockRestore(); }
});

function catalogDir(pluginId = 'notes') {
  const dir = root();
  writeFileSync(join(dir, 'marketplace.json'), JSON.stringify({ schemaVersion: 1, name: 'test', displayName: 'Test Catalog', plugins: [{
    id: pluginId, displayName: 'Notes', description: 'Notes', author: { name: 'Author' }, source: { git: { url: 'https://example.test/notes.git', ref: 'v1.0.0' } }
  }] }));
  return `path:${dir}`;
}
const cloneGit = async (_url: string, dest: string) => { plugin(dest, 'notes'); return { commit: 'a'.repeat(40), refKind: 'tag' as const }; };
const open = (value: boolean) => { (globalThis as Record<symbol, unknown>)[OPEN_POLICY_TEST_FLAG] = value; };

it.each(['test', 'Test Catalog'])('refuses a known but untrusted catalog matched by %s', async (marketplace) => {
  const { subject } = service();
  open(true);
  await subject.addMarketplace(catalogDir());
  open(false);
  await expect(subject.install(`notes@${marketplace}`)).rejects.toThrow(/disabled by policy/);
  expect(subject.list()).toEqual([]);
});

it('refuses a known untrusted catalog matched by its source', async () => {
  const { subject } = service();
  const source = catalogDir();
  open(true);
  await subject.addMarketplace(source);
  open(false);
  await expect(subject.install(`notes@${source}`)).rejects.toThrow(/disabled by policy/);
});

it('installs from a catalog whose source is the seeded community catalog', async () => {
  const source = catalogDir();
  vi.stubEnv('ZCC_COMMUNITY_MARKETPLACE_SOURCE', source);
  const subject = createPluginService({ dataDir: root(), bundledRoot: root(), getAppConfig: () => ({}), cloneGit });
  services.push(subject);
  await subject.addMarketplace(source);
  await expect(subject.install('notes@test')).resolves.toMatchObject({ id: 'notes' });
});

it('refuses a folder path that does not exist (shipped-path check fails closed)', async () => {
  const { subject } = service({}, root());
  await expect(subject.install(join(root(), 'missing'))).rejects.toThrow(/disabled by policy|local folder/);
});
