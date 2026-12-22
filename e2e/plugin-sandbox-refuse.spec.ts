import { readdirSync, existsSync } from 'node:fs';
import { addProject } from './fixtures/aida-p2.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';

/**
 * #1214 PR 1: with `pluginSandbox: 'enforce'` on a Linux host where bubblewrap cannot start, a plugin worker is refused
 * (degraded, with the probe's reason) instead of running unsandboxed. The Playwright CI container (default seccomp,
 * masked /proc) is exactly such a host; the bare-runner job that opts into the working-bwrap harness is not.
 * Also pins that `pluginSandbox` cannot be changed over `PATCH /api/v1/config`.
 */
test.skip(process.platform !== 'linux' || process.env.ZCC_E2E_PLUGIN_SANDBOX_LINUX === '1',
  'Linux hosts without a usable bubblewrap only (the Playwright container)');

type Row = { id: string; status: string; statusDetail?: string | null };

test('refuses a plugin worker when bubblewrap is unusable, and the config API cannot turn the sandbox off', async ({ home }) => {
  test.setTimeout(180_000);
  const source = process.env.ZCC_E2E_APP_ROOT ?? fileURLToPath(new URL('../', import.meta.url));
  const id = readdirSync(join(source, 'plugins'), { withFileTypes: true })
    .find(entry => entry.isDirectory() && ['server.ts', 'server.mjs'].some(file => existsSync(join(source, 'plugins', entry.name, file))))?.name;
  expect(id, 'a bundled plugin with a server worker').toBeTruthy();
  const app = await launchApp(home, { env: {
    ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off', ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off'
  }, initialConfig: { sponsorPromptDismissed: true, pluginSandbox: 'enforce' } });
  try {
    const win = app.window;
    await win.evaluate(pluginId => window.cc.extensions.install({ kind: 'bundled', id: pluginId }), id!);
    await expect.poll(async () => {
      const rows = await win.evaluate(async () => (await (await fetch('/api/v1/plugin-apps')).json()).apps as Row[]);
      return rows.find(row => row.id === id)?.statusDetail ?? '';
    }, { timeout: 90_000 }).toMatch(/Plugin sandbox unavailable/);

    const config = await win.evaluate(async () => {
      const response = await fetch('/api/v1/config', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pluginSandbox: 'off' }) });
      return (await response.json()).config as { pluginSandbox?: string };
    });
    expect(config.pluginSandbox).toBe('enforce');
  } finally {
    await closeApp(app.electron);
  }
});

test('a default (unset) config refuses too, and posts one plain-language Inbox notice', async ({ home }) => {
  test.setTimeout(180_000);
  const source = process.env.ZCC_E2E_APP_ROOT ?? fileURLToPath(new URL('../', import.meta.url));
  const id = readdirSync(join(source, 'plugins'), { withFileTypes: true })
    .find(entry => entry.isDirectory() && ['server.ts', 'server.mjs'].some(file => existsSync(join(source, 'plugins', entry.name, file))))?.name;
  const app = await launchApp(home, { env: {
    ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off', ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off'
  }, initialConfig: { sponsorPromptDismissed: true, pluginSandbox: undefined } });
  try {
    const win = app.window;
    // The notice needs a project to land in; the server has no global Inbox scope.
    await addProject(win, join(home, 'notice-project'));
    await win.evaluate(pluginId => window.cc.extensions.install({ kind: 'bundled', id: pluginId }), id!);
    await expect.poll(async () => {
      const rows = await win.evaluate(async () => (await (await fetch('/api/v1/plugin-apps')).json()).apps as Row[]);
      return rows.find(row => row.id === id)?.statusDetail ?? '';
    }, { timeout: 90_000 }).toMatch(/Plugin sandbox unavailable/);
    await expect.poll(async () => win.evaluate(async () => JSON.stringify(await (await fetch('/api/v1/inbox')).json())), { timeout: 30_000 })
      .toContain('Plugins are turned off on this computer');
  } finally {
    await closeApp(app.electron);
  }
});
