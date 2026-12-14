/**
 * Electron production-boundary: a plugin worker thread gets an allowlisted `process.env`, and children it
 * spawns get the allowlist plus tool variables, with Zana credentials, tokens and unlisted variables removed. The host enroll token and an unlisted launch variable are
 * visible to neither, while HOME and PATH still reach the worker. Specs assert on variable NAMES only.
 */
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect } from './fixtures/app.js';
import { rpcOn, waitForRunning, writeHomeConfig } from './fixtures/aida-p2.js';

const PLUGIN = 'plugin-env-probe';
const TOKEN_KEY = 'ZCC_HOST_ENROLL_TOKEN';
const UNLISTED_KEY = 'ZCC_E2E_UNLISTED_SECRET';
const VENDOR_KEY = 'E2E_VENDOR_API_KEY';
const GH_TOKEN_KEY = 'GH_TOKEN';
const TOOL_KEY = 'GIT_E2E_TOOL_SETTING';
const PROBE_DIR = fileURLToPath(new URL('./fixtures/plugins/plugin-env-probe', import.meta.url));
const lower = (keys: string[]) => keys.map((key) => key.toLowerCase());

const test = base.extend<{ outDir: string }>({
  outDir: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-env-'));
    try { await use(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  },
  launchEnv: async ({ home }, use) => {
    const rootDir = join(home, 'env-plugins', PLUGIN);
    cpSync(PROBE_DIR, rootDir, { recursive: true });
    mkdirSync(join(home, '.zcc/plugins'), { recursive: true });
    writeFileSync(join(home, '.zcc/plugins/installed.json'), JSON.stringify({
      version: 1,
      plugins: [{
        id: PLUGIN, version: '0.1.0', name: 'Plugin Env Probe', enabled: true, status: 'running', provenance: 'direct',
        sourceKind: 'path', source: `path:${rootDir}`, rootDir, serverEntry: './server.ts', appEntry: null,
        installedAt: Date.now(), updatedAt: Date.now()
      }]
    }));
    writeHomeConfig(home, {});
    await use({ [TOKEN_KEY]: randomBytes(24).toString('hex'), [UNLISTED_KEY]: randomBytes(24).toString('hex'),
      [VENDOR_KEY]: randomBytes(24).toString('hex'), [GH_TOKEN_KEY]: randomBytes(24).toString('hex'), [TOOL_KEY]: 'on' });
  }
});
test.setTimeout(120_000);

test('plugin worker env is allowlisted and children lose Zana credentials', async ({ app, outDir }) => {
  await waitForRunning(app.window, [PLUGIN]);
  const rpc = rpcOn(app.window, PLUGIN);

  const workerKeys = lower(await rpc<string[]>('workerEnvKeys'));
  expect(workerKeys).not.toContain(TOKEN_KEY.toLowerCase());
  expect(workerKeys).not.toContain(UNLISTED_KEY.toLowerCase());
  expect(workerKeys).toContain(process.platform === 'win32' ? 'userprofile' : 'home');
  expect(workerKeys).toContain('path');

  if (process.platform === 'win32') return; // the child probe needs `sh`
  const file = join(outDir, 'child-env-keys.txt');
  expect(await rpc('spawnEnvChild', { file })).toMatchObject({ ok: true });
  await expect.poll(() => existsSync(file) && readFileSync(file, 'utf8').includes('PATH'), { timeout: 15_000 }).toBe(true);
  const childKeys = lower(readFileSync(file, 'utf8').split('\n').filter(Boolean));
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(childKeys).not.toContain(TOKEN_KEY.toLowerCase());
  expect(childKeys).toContain('path');
  // Unlisted names and registry tokens are dropped; a tool-family variable passes.
  for (const key of [UNLISTED_KEY, VENDOR_KEY, GH_TOKEN_KEY]) expect(childKeys).not.toContain(key.toLowerCase());
  expect(childKeys).toContain(TOOL_KEY.toLowerCase());
});

test('the plugin legacy environment setting restarts the worker with the unlisted variable, never the credentials', async ({ app }) => {
  await waitForRunning(app.window, [PLUGIN]);
  const rpc = rpcOn(app.window, PLUGIN);
  expect(lower(await rpc<string[]>('workerEnvKeys'))).not.toContain(UNLISTED_KEY.toLowerCase());

  await app.window.evaluate(() => window.cc.config.set({ pluginLegacyEnv: true }));
  await expect.poll(async () => lower(await rpc<string[]>('workerEnvKeys')), { timeout: 30_000 }).toContain(UNLISTED_KEY.toLowerCase());
  expect(lower(await rpc<string[]>('workerEnvKeys'))).not.toContain(TOKEN_KEY.toLowerCase());

  await app.window.evaluate(() => window.cc.config.set({ pluginLegacyEnv: false }));
  await expect.poll(async () => lower(await rpc<string[]>('workerEnvKeys')), { timeout: 30_000 }).not.toContain(UNLISTED_KEY.toLowerCase());
});
