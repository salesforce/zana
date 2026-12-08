import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { viewProfileCatalogSchema } from '../packages/domain/src/view-profile-catalog.js';
import { join } from 'node:path';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';

test('adds a profile catalog, installs offline, and keeps a personal edit across template updates', async ({ home }) => {
  test.setTimeout(120_000);
  const directory = join(home, 'profiles-catalog');
  mkdirSync(directory);
  writeFileSync(join(directory, 'marketplace.json'), JSON.stringify({
    schemaVersion: 1, name: 'team-profiles', displayName: 'Team Profiles', plugins: []
  }));
  const publish = (version: string) => writeFileSync(join(directory, 'view-profiles.json'), JSON.stringify({
    schemaVersion: 1, profiles: [{ id: 'review-desk', version, name: 'Review Desk', description: 'Triage incoming reviews',
      provider: 'review-manager/desk', requires: [{ pluginId: 'review-manager', name: 'Review Manager' }],
      destinations: [{ id: 'queue', label: 'Review queue', visible: true }, { id: 'app:inbox', label: 'Inbox', visible: true }],
      home: 'queue', showContext: true }]
  }));
  writeFileSync(join(directory, 'profile-bot-suggestions.json'), JSON.stringify({ schemaVersion: 1, profiles: [{
    id: 'review-desk', version: '1.0.0', bots: [{ contributorId: 'review-manager', templateKey: 'triage', label: 'Review Triage' }]
  }] }));
  publish('1.0.0');
  const app = await launchApp(home, { initialConfig: { theme: 'light', sponsorPromptDismissed: true },
    env: { ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off', // Custom catalogs are refused by policy (#1053); trust the fixture catalog as the seeded community source.
    ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'path:' + directory, ZCC_SKIP_PLUGIN_NPM: '1' } });
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1360, height: 850 });
    const switcher = page.locator('.work-mode-switch > summary');
    const openProfiles = async () => {
      await switcher.click();
      await page.getByRole('button', { name: 'Browse views', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Views', exact: true })).toBeVisible();
    };
    const sources = page.getByRole('dialog', { name: 'Manage marketplaces' });
    await openProfiles();
    const search = page.locator('.profile-templates > .ext-market-search');
    await expect.poll(async () => (await search.boundingBox())?.height ?? Infinity).toBeLessThan(60);
    await page.getByRole('button', { name: 'Catalog sources' }).click();
    await expect(sources.getByRole('textbox', { name: 'Marketplace catalog source' })).toHaveCount(0);
    await expect(sources.getByRole('button', { name: 'Add catalog' })).toHaveCount(0);
    await expect(sources.getByText('Team Profiles', { exact: true })).toBeVisible();
    await sources.getByRole('button', { name: 'Close' }).click();
    const preview = page.getByRole('button', { name: 'Preview Review Desk', exact: true });
    const review = page.getByRole('dialog', { name: 'Review Desk', exact: true });
    await preview.click();
    await expect(review).toContainText('Review Manager · Setup needed');
    await expect(review.getByRole('button', { name: 'Connection' })).toHaveText('Choose later');
    await expect(review.getByRole('group', { name: 'Suggested bots' })).toContainText('Review Triage');
    await expect(review.getByText('No installed match')).toBeVisible();
    await review.getByRole('button', { name: 'Install and open' }).click();
    await expect(page.getByRole('heading', { name: 'Set up Review Desk' })).toBeVisible();

    await switcher.click();
    await page.getByRole('button', { name: 'Customize view' }).click();
    const editor = page.getByRole('region', { name: 'Customize view' });
    await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('My Review Desk');
    await editor.getByRole('button', { name: 'Save view' }).click();
    await expect(switcher).toHaveAccessibleName('View: My Review Desk');
    publish('2.0.0');
    await openProfiles();
    await page.getByRole('button', { name: 'Catalog sources' }).click();
    await sources.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(sources.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
    await sources.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByText(/v2\.0\.0 · Update available/)).toBeVisible();
    await preview.click();
    await expect(review.getByRole('group', { name: 'Suggested bots' })).toHaveCount(0);
    await review.getByRole('button', { name: 'Install update as new copy' }).click();
    await expect(switcher).toHaveAccessibleName('View: Review Desk');
    await page.reload();
    await switcher.click();
    await expect(page.getByRole('button', { name: 'Review Desk', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'My Review Desk', exact: true }).click();
    await expect(switcher).toHaveAccessibleName('View: My Review Desk');
    await expect.poll(() => page.evaluate(async () => (await window.cc.pluginApps.list()).some(p => p.id === 'review-manager'))).toBe(false);

    await openProfiles();
    await page.getByRole('button', { name: 'Export a view', exact: true }).click();
    const exporting = page.getByRole('dialog', { name: 'Export a view', exact: true });
    const selected = exporting.getByRole('button', { name: 'View', exact: true });
    await expect(selected).toHaveText('My Review Desk');
    await selected.press('ArrowDown');
    const choices = page.getByRole('listbox', { name: 'View', exact: true });
    await expect(choices.getByRole('option', { name: 'My Review Desk', selected: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(selected).toBeFocused();
    await exporting.getByLabel('Description').fill('Shared review layout');
    const target = join(home, 'exported-profiles.json');
    const native = await app.electron.browserWindow(page);
    await native.evaluate((window, destination) => {
      window.webContents.session.once('will-download', (_event, item) => item.setSavePath(destination));
    }, target);
    await exporting.getByRole('button', { name: 'Download template' }).click();
    await expect.poll(() => existsSync(target) && readFileSync(target, 'utf8').endsWith('\n')).toBe(true);
    const exported = readFileSync(target, 'utf8');
    expect(viewProfileCatalogSchema.parse(JSON.parse(exported)).profiles[0]).toMatchObject({ name: 'My Review Desk', id: 'review-desk', version: '1.0.0', provider: 'review-manager/desk' });
    expect(exported).not.toContain(directory);
  } finally {
    await closeApp(app.electron);
  }
});
