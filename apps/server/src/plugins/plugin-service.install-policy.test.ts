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
