import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeApp, expect, launchApp, test } from './fixtures/app.js';

test('Machines filters interactive workspace rows and shows only opted-in plugin settings', async ({ home }) => {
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
    function MachineRows({ filter, refreshKey }) {
      const [selected, setSelected] = useState('');
      const name = 'Example cloud workspace';
      if (!name.toLowerCase().includes(filter.trim().toLowerCase())) return null;
      return createElement('button', {
        onClick: () => setSelected(name), 'aria-pressed': selected === name, 'data-refresh-key': refreshKey
      }, name);
    }
    export default { __zccPluginApp: true, setup(app) {
      app.slots.settingsSection({ id: 'jobs', title: 'Remote jobs fixture', experimental_showInMachines: true, experimental_machineRows: MachineRows, component: Jobs });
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
    const local = join(home, 'local-project');
    mkdirSync(local);
    await page.evaluate(async path => {
      const added = await window.cc.projects.add(path);
      if (!added.ok) throw new Error(added.message);
    }, local);
    const heading = page.getByTestId('sidebar-projects-heading');
    await expect(heading).toHaveText('Machines', { timeout: 40_000 });
    if (await heading.getAttribute('aria-expanded') === 'false') await heading.click();
    const row = page.locator('#sidebar-projects-tree').getByRole('button', { name: 'Example cloud workspace' });
    await expect(row).toBeVisible();
    const filter = page.getByRole('textbox', { name: 'Filter machines, projects or chats' });
    await filter.fill('local-project');
    await expect(row).toHaveCount(0);
    await filter.fill('cloud workspace');
    await expect(row).toBeVisible();
    await row.click();
    await expect(row).toHaveAttribute('aria-pressed', 'true');
    await filter.press('Escape');
    await expect(filter).toHaveValue('');
    const refreshKey = await row.getAttribute('data-refresh-key');
    expect(refreshKey).toMatch(/^\d+$/);
    await page.getByRole('button', { name: 'Reload project list' }).click();
    await expect(row).not.toHaveAttribute('data-refresh-key', refreshKey!);

    await page.goto(new URL('/settings/machines', page.url()).href);
    await expect(page.getByRole('heading', { name: 'Remote jobs fixture' })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText('Plugin-only preferences')).toHaveCount(0);
    await page.getByRole('button', { name: 'Open remote jobs' }).click();
    await expect(page.getByRole('button', { name: id })).toBeVisible();
  } finally {
    await closeApp(app.electron);
  }
});
