import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, launchApp } from './fixtures/app.js';

test('opens the startup View before a stalled plugin activates and preserves its cockpit state', async ({ home }) => {
  test.setTimeout(90_000);
  const pluginId = 'deferred-startup';
  const pluginDir = join(home, pluginId);
  const pluginsDir = join(home, '.zcc', 'plugins');
  mkdirSync(pluginDir, { recursive: true });
  mkdirSync(pluginsDir, { recursive: true });
  writeFileSync(join(pluginDir, 'package.json'), JSON.stringify({
    name: `zcc-plugin-${pluginId}`,
    version: '0.1.0',
    type: 'module',
    engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: 'Deferred startup', description: 'E2E delayed activation fixture', branding: { icon: 'Puzzle' }, app: './app.tsx' }
  }));
  writeFileSync(join(pluginDir, 'app.tsx'), 'export default { __zccPluginApp: true, setup() {} };\n');
  // This independent panel is already compiled. It should be usable while
  // the other plugin is still waiting for its build.
  const fastId = 'ready-cockpit';
  const fastDir = join(home, fastId);
  mkdirSync(fastDir);
  writeFileSync(join(fastDir, 'package.json'), JSON.stringify({
    name: `zcc-plugin-${fastId}`, version: '0.1.0', type: 'module',
    zcc: { name: 'Ready cockpit', description: 'Ready panel fixture', branding: { icon: 'Puzzle' }, app: './app.js' }
  }));
  writeFileSync(join(fastDir, 'app.js'), `
    const { createElement, useState } = globalThis.__ZCC_HOST_REACT__;
    function Panel() {
      const [count, setCount] = useState(0);
      return createElement('button', { onClick: () => setCount(count + 1) }, 'Cockpit clicks ' + count);
    }
    export default { __zccPluginApp: true, setup(app) {
      app.slots.navPanel({
        id: 'main', title: 'Ready cockpit', icon: 'Puzzle', component: Panel,
        placement: 'unlisted', experimental_basicHomeFor: 'engineering'
      });
    }};
  `);
  const installed = (id: string, rootDir: string, appEntry: string) => ({
    id, rootDir, appEntry, version: '0.1.0', name: id, description: 'Startup fixture', icon: 'Puzzle',
    enabled: true, status: 'running', statusDetail: null, provenance: 'direct',
    sourceKind: 'path', source: `path:${rootDir}`, serverEntry: null, npmResolvedVersion: null,
    npmIntegrity: null, gitResolvedCommit: null, catalogMarketplace: null, catalogEntryId: null,
    installedAt: Date.now(), updatedAt: Date.now()
  });
  writeFileSync(join(pluginsDir, 'installed.json'), JSON.stringify({
    version: 1, plugins: [installed(pluginId, pluginDir, './app.tsx'), installed(fastId, fastDir, './app.js')]
  }));

  const app = await launchApp(home, {
    initialConfig: {
      sponsorPromptDismissed: true,
      viewProfilePreferences: { version: 2, defaultId: 'engineering', entries: {} }
    },
    env: { ZCC_E2E_PLUGIN_BUILD_DELAY_MS: '15100' }
  });
  try {
    // No sidebar click. The configured View should open its Home automatically.
    await expect(app.window).toHaveURL(/\/plugins\/ready-cockpit\/main$/);
    await app.window.getByRole('button', { name: 'Cockpit clicks 0' }).click();
    await expect(app.window.getByRole('button', { name: 'Cockpit clicks 1' })).toBeVisible();
    const before = await app.window.evaluate(async (id) =>
      (await window.cc.pluginApps.list()).find((plugin) => plugin.id === id), pluginId);
    expect(before).toMatchObject({ starting: true, status: 'degraded', appUrl: null });

    let latest = before;
    try {
      await expect.poll(async () => {
        latest = await app.window.evaluate(async (id) =>
          (await window.cc.pluginApps.list()).find((plugin) => plugin.id === id), pluginId);
        return latest;
      }, { timeout: 45_000 }).toMatchObject({ status: 'running', appUrl: expect.stringMatching(/\/plugins\/deferred-startup\/assets\/app\.js/) });
    } catch (error) {
      throw new Error(`plugin did not activate: ${JSON.stringify(latest)}`, { cause: error });
    }
    // The registry's final update must not remount the active panel.
    await expect(app.window.getByRole('button', { name: 'Cockpit clicks 1' })).toBeVisible();
  } finally {
    await app.electron.close();
  }
});
