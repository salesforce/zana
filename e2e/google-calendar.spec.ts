import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures/app.js';

// Enforcement needs a working sandbox backend. Linux CI containers cannot run bubblewrap; the plugin-sandbox-linux job covers it there.
const enforce = process.platform === 'darwin';

test.use({
  initialConfig: { sponsorPromptDismissed: true, ...(enforce ? { pluginSandbox: 'enforce' as const } : {}) },
  launchEnv: { ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_FAKE_PROVIDER: '1' }
});

test('Zana Google Connector installs without authorizing Google Calendar on its own', async ({ app, home }) => {
  test.setTimeout(90_000);
  const page = app.window;
  const packaged = await app.electron.evaluate(({ app }) => app.isPackaged);
  expect(packaged).toBe(Boolean(process.env.ZCC_E2E_EXECUTABLE_PATH));
  await app.electron.evaluate(({ session, shell }) => {
    const activity = { external: [] as string[], signIn: [] as string[] };
    Object.assign(globalThis, { googleConnectorAuthActivity: activity });
    shell.openExternal = async url => { activity.external.push(url); };
    session.fromPartition('persist:zcc-shared-account').protocol.handle('https', request => {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/api/connect/desktop/')) activity.signIn.push(url.pathname);
      return new Response(null, { status: 401 });
    });
  });

  await expect.poll(() => page.evaluate(async () =>
    (await window.cc.pluginApps.list()).find(plugin => plugin.id === 'zana-google-connector')
  ), { timeout: 30_000 }).toMatchObject({ enabled: true, status: 'running', ...(enforce ? { sandbox: { mode: 'enforced' } } : {}) });
  // No exception and no net grant: the host makes the loopback call and holds the token (hostServices).
  const access = await page.evaluate(async () => (await window.cc.pluginApps.list()).find(plugin => plugin.id === 'zana-google-connector')?.sandboxAccess);
  expect(access).toMatchObject({ declaresGrants: true, hostFiles: [expect.stringContaining('google-calendar-desktop.json')] });
  expect(access).not.toHaveProperty('exception');
  expect(access?.net).not.toBe(true);

  await page.goto(new URL('/extensions/plugins', page.url()).href);
  const row = page.getByTestId('plugin-row-zana-google-connector');
  await row.getByRole('button', { name: 'Zana Google Connector plugin details', exact: true }).click();
  await page.getByRole('region', { name: 'Installed plugin' }).getByRole('link', { name: 'Settings →' }).click();
  await expect(page).toHaveURL(/\/settings\/plugins\/zana-google-connector$/);
  const settings = page.locator('.settings-panel--plugin');
  await expect(settings.getByRole('button', { name: 'Authorize Google Calendar', exact: true })).toBeEnabled();

  // An absent broker would also produce a disconnected response. Confirm that
  // this launch initializes its own broker, then exercise it through the plugin.
  await expect.poll(() => existsSync(join(home, '.zcc', 'plugin-host-files', 'google-calendar-desktop.json'))).toBe(true);
  const status = await page.evaluate(() => window.cc.pluginApps.callRpc('zana-google-connector', 'desktop.status'));
  expect(status).toEqual({ state: 'disconnected' });
  const start = Date.now();
  const agenda = await page.evaluate(async start => window.cc.pluginApps.callRpc('zana-google-connector', 'desktop.calendarAgenda', {
    start, end: start + 86_400_000
  }), start);
  expect(agenda).toEqual({ state: 'disconnected' });
  const project = join(home, 'calendar-test');
  mkdirSync(project);
  const api = new URL('/api/v1/', page.url()).href;
  const registration = await page.request.post(api + 'projects', { data: { path: project } });
  expect(registration.ok(), await registration.text()).toBe(true);
  const { project: { id: projectId } } = await registration.json();
  const toolArgs = Buffer.from(JSON.stringify({
    start: new Date(start).toISOString(),
    end: new Date(start + 86_400_000).toISOString()
  })).toString('base64url');
  const response = await page.request.post(api + 'threads', { data: {
    projectId,
    providerId: 'fake',
    title: 'Calendar tool E2E',
    input: `report_tool_result call_tool:google_calendar_events tool_args:${toolArgs}`
  } });
  expect(response.ok(), await response.text()).toBe(true);
  const { value: { id: threadId } } = await response.json();
  await page.goto(new URL(`/threads/${threadId}`, page.url()).href);
  await expect(page.getByTestId('thread-assistant-text').first()).toContainText('To authorize Calendar', { timeout: 30_000 });

  const disconnect = await page.evaluate(() => window.cc.pluginApps.callRpc('zana-google-connector', 'desktop.disconnect'));
  expect(disconnect).toEqual({ state: 'disconnected' });
  await page.goto(new URL('/settings/plugins/zana-google-connector', page.url()).href);
  await expect(settings.getByRole('button', { name: 'Authorize Google Calendar', exact: true })).toBeEnabled();
  await expect(settings.getByRole('button', { name: 'Disconnect', exact: true })).toHaveCount(0);
  expect(await app.electron.evaluate(() => Reflect.get(globalThis, 'googleConnectorAuthActivity'))).toEqual({
    external: [], signIn: []
  });
});
