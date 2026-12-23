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

test('Authorize Google Calendar returns at once, shows signing-in, then connected; the worker holds no token or net', async ({ app, home }) => {
  test.setTimeout(120_000);
  const page = app.window;
  const code = (n: number) => 'A'.repeat(n);
  await app.electron.evaluate(({ session, shell }, { user, device, cookieValue, ticket }) => {
    const seen = { external: [] as string[], polls: 0, authorize: 0, connected: false };
    Object.assign(globalThis, { googleConnectSeen: seen });
    shell.openExternal = async url => { seen.external.push(url); };
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    // Browser sign-in: pending on the first poll, approved on the second.
    session.fromPartition('persist:zcc-shared-account').protocol.handle('https', async request => {
      const path = new URL(request.url).pathname;
      if (path.startsWith('/api/connect/desktop/start')) return json({ userCode: user, deviceCode: device, expiresAt: Date.now() + 300_000 });
      if (path.startsWith('/api/connect/desktop/poll')) {
        return ++seen.polls < 2 ? json({ pending: true }) : json({ cookieValue, expiresAt: Date.now() + 86_400_000 });
      }
      return new Response(null, { status: 404 });
    });
    // Account calendar API (main-process fetch).
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (url.origin !== 'https://zana-ide.com' || !url.pathname.startsWith('/api/connectors/google/calendar')) return realFetch(input, init);
      if (url.searchParams.get('action') === 'authorize') { seen.authorize++; seen.connected = true; return json({ ticket }); }
      return json(seen.connected ? { state: 'connected', account: 'e2e@example.com', items: [] } : { state: 'disconnected' });
    }) as typeof fetch;
  }, { user: code(22), device: code(43), cookieValue: `${code(43)}.${code(43)}`, ticket: `${Date.now()}.${code(43)}` });

  await expect.poll(() => page.evaluate(async () =>
    (await window.cc.pluginApps.list()).find(plugin => plugin.id === 'zana-google-connector')?.status
  ), { timeout: 30_000 }).toBe('running');
  // The connector worker has no net grant and no bridge token on disk it can read or in its environment.
  const access = await page.evaluate(async () => (await window.cc.pluginApps.list()).find(plugin => plugin.id === 'zana-google-connector')?.sandboxAccess);
  expect(access?.net).not.toBe(true);
  expect(access).not.toHaveProperty('exception');

  await page.goto(new URL('/settings/plugins/zana-google-connector', page.url()).href);
  const settings = page.locator('.settings-panel--plugin');
  const authorize = settings.getByRole('button', { name: 'Authorize Google Calendar', exact: true });
  await expect(authorize).toBeEnabled();

  const clickedAt = Date.now();
  await authorize.click();
  // Not signed in: connect answers signing-in immediately instead of blocking on the browser.
  await expect(settings.getByRole('status')).toContainText('Finish signing in to Zana in your browser');
  expect(Date.now() - clickedAt).toBeLessThan(5_000);
  await expect(authorize).toBeDisabled();
  expect(await page.evaluate(() => window.cc.pluginApps.callRpc('zana-google-connector', 'desktop.status'))).toEqual({ state: 'signing-in' });

  // The settings page polls status; once sign-in and authorization finish it shows connected.
  await expect(settings.getByText('Connected as e2e@example.com')).toBeVisible({ timeout: 45_000 });
  await expect(settings.getByRole('button', { name: 'Reconnect Google Calendar', exact: true })).toBeEnabled();
  await expect(settings.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible();
  const seen = await app.electron.evaluate(() => Reflect.get(globalThis, 'googleConnectSeen') as { external: string[]; authorize: number });
  expect(seen.authorize).toBe(1);
  expect(seen.external.some(url => url.includes('/connect/google-calendar/?ticket='))).toBe(true);
  expect(home).toBeTruthy();
});
