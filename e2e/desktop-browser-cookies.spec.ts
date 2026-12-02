import { createServer } from 'node:http';
import { closeApp, expect, launchApp, test, type AppHandle } from './fixtures/app.js';

const threadId = 'thr_abcdefghij';
const agentTabId = 'browser:cookie-agent';

async function attachTab(app: AppHandle, tabId: string, url: string): Promise<void> {
  await app.window.evaluate(input => window.cc.browser.attach({
    ...input,
    bounds: { x: 0, y: 0, width: 640, height: 480 },
    visible: false
  }), { tabId, threadId, url });
}

async function createAgentTab(app: AppHandle, url: string): Promise<void> {
  await app.electron.evaluate(async (_electron, input) => {
    const broker = (globalThis as { __zccDesktopBrowserBroker?: {
      listInstances(): Array<{ instanceId: string; generation: string }>;
      execute(command: Record<string, unknown>): Promise<unknown>;
    } }).__zccDesktopBrowserBroker;
    const instance = broker?.listInstances()[0];
    if (!broker || !instance) throw new Error('Missing desktop broker instance');
    await broker.execute({
      ...instance,
      ...input,
      type: 'desktop.browser.create_tab',
      profile: { kind: 'automation', id: `thread:${input.threadId}` },
      presentation: 'hidden'
    });
  }, { tabId: agentTabId, threadId, url });
}

function titleAt(app: AppHandle, url: string): Promise<string | null> {
  return app.electron.evaluate(({ webContents }, url) => {
    return webContents.getAllWebContents().find(contents => contents.getURL() === url)?.getTitle() ?? null;
  }, url);
}

test('manual and agent browser tabs share a sign-in that survives desktop relaunch', async ({ home }) => {
  test.setTimeout(120_000);
  const fixtureCookie = 'e2e_browser_sign_in=fixture';
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    response.setHeader('cache-control', 'no-store');
    if (request.url === '/login') {
      response.setHeader('set-cookie', `${fixtureCookie}; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax`);
      response.end('<!doctype html><title>Login complete</title>');
      return;
    }
    const signedIn = request.headers.cookie?.split('; ').includes(fixtureCookie);
    response.end(`<!doctype html><title>${signedIn ? 'Signed in' : 'Signed out'}</title>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let app: AppHandle | undefined;
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing cookie fixture port');
    const origin = `http://127.0.0.1:${address.port}`;
    const loginUrl = `${origin}/login`;
    const agentUrl = `${origin}/agent`;
    const reopenedUrl = `${origin}/reopened`;

    const first = await launchApp(home, { e2e: true });
    app = first;
    await expect(first.window.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    await attachTab(first, 'manual-login', loginUrl);
    await expect.poll(() => titleAt(first, loginUrl)).toBe('Login complete');
    await createAgentTab(first, agentUrl);
    await expect.poll(() => titleAt(first, agentUrl)).toBe('Signed in');

    const closed = first.electron.waitForEvent('close');
    await first.electron.evaluate(({ app }) => app.quit());
    await closed;
    app = undefined;

    const reopened = await launchApp(home, { e2e: true });
    app = reopened;
    await expect(reopened.window.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    // A restored panel creates its missing native view through the same attach path.
    await attachTab(reopened, agentTabId, agentUrl);
    await expect.poll(() => titleAt(reopened, agentUrl)).toBe('Signed in');
    await attachTab(reopened, 'manual-reopened', reopenedUrl);
    await expect.poll(() => titleAt(reopened, reopenedUrl)).toBe('Signed in');
  } finally {
    if (app) await closeApp(app.electron);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
