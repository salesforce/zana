import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginAppEntry } from '@zana-ai/zcc-domain/product';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';

/**
 * #1214 PR 8: plugin workers are sandboxed by default. The e2e fixture pins `pluginSandbox: 'off'`; these specs clear it
 * (an unset config is what a user build has) or set the rollback switches, then read what the host did with a worker.
 */
test.skip(process.platform === 'win32', 'No sandbox backend on Windows');

type Row = { id: string; status: string; statusDetail?: string | null; sandbox?: PluginAppEntry['sandbox']; sandboxAccess?: PluginAppEntry['sandboxAccess'] };

const canEnforce = process.platform === 'darwin' || process.env.ZCC_E2E_PLUGIN_SANDBOX_LINUX === '1';
const source = process.env.ZCC_E2E_APP_ROOT ?? fileURLToPath(new URL('../', import.meta.url));
const workerId = readdirSync(join(source, 'plugins'), { withFileTypes: true })
  .find(entry => entry.isDirectory() && ['server.ts', 'server.mjs'].some(file => existsSync(join(source, 'plugins', entry.name, file))))?.name;
const baseEnv = { ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off', ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off' };

async function rowAfterInstall(win: import('@playwright/test').Page): Promise<Row | undefined> {
  expect(workerId, 'a bundled plugin with a server worker').toBeTruthy();
  await win.evaluate(pluginId => window.cc.extensions.install({ kind: 'bundled', id: pluginId }), workerId!);
  let row: Row | undefined;
  await expect.poll(async () => {
    const rows = await win.evaluate(async () => (await (await fetch('/api/v1/plugin-apps')).json()).apps as Row[]);
    row = rows.find(entry => entry.id === workerId);
    return Boolean(row?.sandbox) || /Plugin sandbox unavailable/.test(row?.statusDetail ?? '');
  }, { timeout: 90_000 }).toBe(true);
  return row;
}

test('unset config enforces the sandbox (or refuses where it cannot start)', async ({ home }) => {
  test.setTimeout(180_000);
  const app = await launchApp(home, { env: baseEnv, initialConfig: { sponsorPromptDismissed: true, pluginSandbox: undefined } });
  try {
    const row = await rowAfterInstall(app.window);
    if (canEnforce) expect(row?.sandbox?.mode).toBe('enforced');
    else expect(row?.statusDetail).toMatch(/Plugin sandbox unavailable/);
  } finally {
    await closeApp(app.electron);
  }
});

test("pluginSandbox 'off' in config runs workers unsandboxed", async ({ home }) => {
  test.setTimeout(180_000);
  const app = await launchApp(home, { env: baseEnv, initialConfig: { sponsorPromptDismissed: true, pluginSandbox: 'off' } });
  try {
    const row = await rowAfterInstall(app.window);
    expect(row?.sandbox?.mode).toBe('off');
    expect(row?.statusDetail ?? '').not.toMatch(/Plugin sandbox unavailable/);
  } finally {
    await closeApp(app.electron);
  }
});

test('ZCC_PLUGIN_SANDBOX=off overrides an unset config', async ({ home }) => {
  test.setTimeout(180_000);
  const app = await launchApp(home, { env: { ...baseEnv, ZCC_PLUGIN_SANDBOX: 'off' }, initialConfig: { sponsorPromptDismissed: true, pluginSandbox: undefined } });
  try {
    const row = await rowAfterInstall(app.window);
    expect(row?.sandbox?.mode).toBe('off');
  } finally {
    await closeApp(app.electron);
  }
});

test('a plugin that declares a sandbox exception exposes it for the hub label', async ({ home }) => {
  test.setTimeout(180_000);
  const app = await launchApp(home, { env: { ...baseEnv, ZCC_PLUGIN_SANDBOX: 'off' }, initialConfig: { sponsorPromptDismissed: true } });
  try {
    const win = app.window;
    await win.evaluate(() => window.cc.extensions.install({ kind: 'bundled', id: 'storage-retention' }));
    await expect.poll(async () => {
      const rows = await win.evaluate(async () => (await (await fetch('/api/v1/plugin-apps')).json()).apps as Row[]);
      return rows.find(entry => entry.id === 'storage-retention')?.sandboxAccess?.exception ?? '';
    }, { timeout: 90_000 }).not.toBe('');
  } finally {
    await closeApp(app.electron);
  }
});
