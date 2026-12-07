import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures/app.js';

test.use({
  initialConfig: { sponsorPromptDismissed: true },
  launchEnv: { ZCC_OFFICIAL_MARKETPLACE_URL: 'off' }
});

test('Google Calendar is installed on first launch and keeps the signed-out agenda empty', async ({ app, home }) => {
  const page = app.window;
  const packaged = await app.electron.evaluate(({ app }) => app.isPackaged);
  expect(packaged).toBe(Boolean(process.env.ZCC_E2E_EXECUTABLE_PATH));
  await expect.poll(() => page.evaluate(async () =>
    (await window.cc.pluginApps.list()).find(plugin => plugin.id === 'google-calendar')
  ), { timeout: 30_000 }).toMatchObject({ enabled: true, status: 'running' });

  await page.goto(new URL('/extensions/plugins', page.url()).href);
  const row = page.getByTestId('plugin-row-google-calendar');
  await row.getByRole('button', { name: 'Google Calendar plugin details', exact: true }).click();
  await page.getByRole('region', { name: 'Installed plugin' }).getByRole('link', { name: 'Settings →' }).click();
  await expect(page).toHaveURL(/\/settings\/plugins\/google-calendar$/);
  const settings = page.locator('.settings-panel--plugin');
  await expect(settings.getByText(/Connect your Google account/)).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Connect Google Calendar', exact: true })).toBeEnabled();

  // An absent broker would also produce a disconnected response. Confirm that
  // this launch initializes its own broker, then exercise it through the plugin.
  await expect.poll(() => existsSync(join(home, '.zcc', 'google-calendar-desktop.json'))).toBe(true);
  const status = await page.evaluate(() => window.cc.pluginApps.callRpc('google-calendar', 'desktop.status'));
  expect(status).toEqual({ state: 'disconnected' });
  const start = Date.now();
  const agenda = await page.evaluate(async start => window.cc.pluginApps.callRpc('google-calendar', 'desktop.calendarAgenda', {
    start, end: start + 86_400_000
  }), start);
  expect(agenda).toEqual({ state: 'disconnected' });
});
