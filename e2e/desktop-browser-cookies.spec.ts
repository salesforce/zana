import { createServer } from 'node:http';
import { automationProfileForThread } from '../packages/host-daemon-contract/src/desktop-browser.js';
import { closeApp, expect, launchApp, test, type AppHandle } from './fixtures/app.js';

// Only the loopback fixture sees its synthetic HttpOnly cookies. Check what the
// server actually receives, including on the first request after a restart.
test('manual and agent tabs share sign-ins across threads, tab closes and restarts', async ({ home }) => {
  test.setTimeout(120_000);
  const server = createServer((request, response) => {
    const cookies = new Set(request.headers.cookie?.split(/; */));
    const seed = request.url === '/seed-personal';
    if (seed) response.setHeader('Set-Cookie', [
      'fixture_session=yes; Path=/; HttpOnly; SameSite=Lax',
      'fixture_persistent=yes; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600'
    ]);
    if (request.url === '/agent-sign-in') {
      response.setHeader('Set-Cookie', 'fixture_agent=yes; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600');
    }
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end(`<!doctype html><title>Cookie fixture</title><script>
      if (${!!seed}) {
        localStorage.setItem('fixture', 'yes');
        sessionStorage.setItem('fixture', 'yes');
      }
      window.observed = {
        agent: ${cookies.has('fixture_agent=yes')},
        session: ${cookies.has('fixture_session=yes')},
        persistent: ${cookies.has('fixture_persistent=yes')},
        local: localStorage.getItem('fixture') === 'yes',
        tab: sessionStorage.getItem('fixture') === 'yes'
      };
    </script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing cookie fixture port');
  const origin = `http://127.0.0.1:${address.port}`;
  const read = (app: AppHandle, url: string) => app.electron.evaluate(({ webContents }, url) =>
    webContents.getAllWebContents().find(page => page.getURL() === url)?.executeJavaScript('window.observed'), url);
  const empty = { agent: false, session: false, persistent: false, local: false, tab: false };
  const seeded = { ...empty, local: true, tab: true };
  const reopened = { agent: false, session: true, persistent: true, local: true, tab: false };
  const signedIn = { ...reopened, agent: true };
  const restarted = { ...signedIn, session: false };
  const threadId = 'thr_abcdefghij';

  async function personal(app: AppHandle, path: string, expected: typeof empty) {
    const page = app.window;
    const url = origin + path;
    const input = page.getByTestId('thread-browser-address');
    // Restoring the dock on relaunch can dismiss an already open menu.
    // Reopen it only if needed, and never repeat navigation or cookie setup.
    const add = page.getByTestId('thread-secondary-new-tab').first();
    const browser = page.getByRole('menuitem', { name: 'Browser', exact: true });
    const show = page.getByTestId('thread-secondary-show');
    await expect(async () => {
      if (await input.isVisible()) return;
      if (await show.isVisible()) await show.click({ timeout: 2_000 });
      if (!(await browser.isVisible())) await add.click({ timeout: 2_000 });
      await browser.click({ timeout: 2_000 });
      await expect(input).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    await input.fill(url);
    await input.press('Enter');
    await expect.poll(() => read(app, url)).toEqual(expected);
    await page.getByTestId('thread-secondary-panel').locator('.thread-secondary-tab.is-active .thread-secondary-tab-close').click();
    await expect.poll(() => read(app, url)).toBeUndefined();
  }

  async function agent(app: AppHandle, owner: string, path: string, expected: typeof empty) {
    const url = origin + path;
    const command = (type: string) => app.electron.evaluate(async (_electron, input) => {
      const broker = (globalThis as { __zccDesktopBrowserBroker?: {
        listInstances(): Array<{ instanceId: string; generation: string }>;
        execute(command: Record<string, unknown>): Promise<unknown>;
      } }).__zccDesktopBrowserBroker!;
      await broker.execute({ ...broker.listInstances()[0], ...input });
    }, { type, threadId: owner, tabId: 'browser:' + path.slice(1), profile: automationProfileForThread(owner), url, presentation: 'hidden' });
    await command('desktop.browser.create_tab');
    await expect.poll(() => read(app, url)).toEqual(expected);
    await command('desktop.browser.close_tab');
    await expect.poll(() => read(app, url)).toBeUndefined();
  }

  async function run(restart: boolean) {
    const app = await launchApp(home, { e2e: true });
    try {
      await expect(app.window.getByRole('navigation', { name: 'Main navigation' })).toBeVisible({ timeout: 20_000 });
      await app.window.evaluate(id => {
        history.pushState({}, '', '/threads/' + id);
        dispatchEvent(new PopStateEvent('popstate'));
      }, threadId);
      await expect(app.window.getByTestId('thread-detail')).toBeVisible();
      if (restart) {
        await personal(app, '/after-restart', restarted);
        await agent(app, threadId, '/agent-after-restart', restarted);
      } else {
        await personal(app, '/seed-personal', seeded);
        await personal(app, '/new-tab', reopened);
        await agent(app, threadId, '/agent-sign-in', reopened);
        await agent(app, threadId, '/agent-new-tab', signedIn);
        await agent(app, 'thr_klmnopqrst', '/another-thread', signedIn);
        await personal(app, '/back-to-manual', signedIn);
      }
    } finally {
      await closeApp(app.electron);
    }
  }

  try {
    await run(false);
    await run(true);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
