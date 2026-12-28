import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeApp, expect, launchApp, test } from './fixtures/app.js';

test('Machines renders interactive opted-in plugin settings only', async ({ home }) => {
  test.setTimeout(120_000);
  const id = 'machine-section-fixture';
  const rootDir = join(home, id);
  const plugins = join(home, '.zcc', 'plugins');
  mkdirSync(rootDir);
  mkdirSync(plugins, { recursive: true });
  writeFileSync(join(rootDir, 'package.json'), JSON.stringify({
    name: `zcc-plugin-${id}`, version: '1.0.0', type: 'module',
    zcc: { name: 'Cloud fixture', description: 'Test remote jobs', branding: { icon: 'Cloud' }, app: './app.js' }
  }));
  writeFileSync(join(rootDir, 'app.js'), `
    const { createElement, useState } = globalThis.__ZCC_HOST_REACT__;
    function Jobs({ pluginId }) {
      const [open, setOpen] = useState(false);
      return createElement('button', { onClick: () => setOpen(true) }, open ? pluginId : 'Open remote jobs');
    }
    export default { __zccPluginApp: true, setup(app) {
      app.slots.settingsSection({ id: 'jobs', title: 'Remote jobs fixture', experimental_showInMachines: true, component: Jobs });
      app.slots.settingsSection({ id: 'private', title: 'Plugin-only preferences', component: Jobs });
    }};
  `);
  writeFileSync(join(plugins, 'installed.json'), JSON.stringify({ version: 1, plugins: [{
    id, rootDir, name: 'Cloud fixture', version: '1.0.0', description: 'Test remote jobs', icon: 'Cloud',
    enabled: true, status: 'running', provenance: 'direct', statusDetail: null, sourceKind: 'path',
    source: `path:${rootDir}`, serverEntry: null, appEntry: './app.js', npmResolvedVersion: null,
    npmIntegrity: null, gitResolvedCommit: null, catalogMarketplace: null, catalogEntryId: null,
    installedAt: Date.now(), updatedAt: Date.now()
  }] }));
  const app = await launchApp(home, {
    initialConfig: { pluginFolderInstallEnabled: true, sponsorPromptDismissed: true },
    env: { ZCC_FAKE_PROVIDER: '1', ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_SKIP_PLUGIN_NPM: '1' }
  });
  try {
    const page = app.window;
    await page.addLocatorHandler(page.getByRole('button', { name: 'Dismiss tutorial hint', exact: true }), hint => hint.click());
    await page.goto(new URL('/settings/machines', page.url()).href);
    await expect(page.getByRole('heading', { name: 'Remote jobs fixture' })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText('Plugin-only preferences')).toHaveCount(0);
    await page.getByRole('button', { name: 'Open remote jobs' }).click();
    await expect(page.getByRole('button', { name: id })).toBeVisible();
  } finally {
    await closeApp(app.electron);
  }
});
