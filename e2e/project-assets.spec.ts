import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, closeApp, launchApp, type AppHandle } from './fixtures/app.js';
import { captureElectronScreenshot } from './fixtures/native-screenshot.js';
import { openConnectDatabase } from '../website/connect/database.mjs';
import { createConnectApi } from '../website/connect/http.mjs';
import { createRegistry } from '../website/connect/registry.mjs';
import { createOrganizations } from '../website/connect/organizations.mjs';

async function connectFixture(client: AppHandle, local: string, source: string, sessionCookie: string) {
  await client.electron.evaluate(
    ({ session, dialog }, args) => {
      const original = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === 'https://zana-ide.com' && url.pathname.startsWith('/api/connect/collaboration/'))
          return original(new URL(url.pathname + url.search, args.local), init);
        return original(input, init);
      };
      const partition = session.fromPartition('persist:zcc-shared-account');
      partition.protocol.handle('https', (request) =>
        new URL(request.url).pathname === '/api/auth/session/'
          ? Response.json({ user: { username: 'Test account', providers: ['github'] } })
          : new Response(null, { status: 404 })
      );
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [args.source] });
      return session.fromPartition('persist:zcc-shared-account').cookies.set({
        url: 'https://zana-ide.com',
        name: 'zcc_session',
        value: args.cookie,
        secure: true,
        httpOnly: true
      });
    },
    { local, source, cookie: sessionCookie }
  );
}

test.use({
  isolateBundledCatalog: true,
  launchEnv: { ZCC_FAKE_PROVIDER: '1' },
  initialConfig: { sponsorPromptDismissed: true }
});

test('shares a registered project and a thread file with an independent viewer, then creates a project without a folder', async ({
  app
}, testInfo) => {
  test.setTimeout(100_000);
  const origin = 'https://zana-ide.com',
    secret = 'disposable-project-assets-fixture';
  const db = await openConnectDatabase(':memory:', { production: false });
  await db.migrate();
  await db.query('CREATE TABLE users(id TEXT PRIMARY KEY,github_login TEXT)');
  await db.query('CREATE TABLE sessions(id TEXT PRIMARY KEY,user_id TEXT,expires_at BIGINT)');
  for (const id of ['owner', 'teammate']) {
    await db.query('INSERT INTO users VALUES($1,$1)', [id]);
    await db.query('INSERT INTO sessions VALUES($1,$1,$2)', [id, Date.now() + 600_000]);
  }
  const orgs = createOrganizations({ db });
  const org = await orgs.createOrganization('owner', 'Commercial team');
  const invite = await orgs.invite('owner', org.id, { userId: 'teammate', role: 'viewer' });
  await orgs.respond('teammate', invite.id, true);
  const api = createConnectApi({
    db,
    registry: createRegistry(db, { domain: 'zana-ide.com', accountUrl: origin }),
    sessionSecret: secret
  });
  const proxy = createServer(async (req, res) => {
    try {
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(part);
      const headers = new Headers();
      for (const k of ['cookie', 'origin', 'content-type'])
        if (typeof req.headers[k] === 'string') headers.set(k, req.headers[k] as string);
      const result = await api.dispatch(
        new Request(origin + req.url, {
          method: req.method,
          headers,
          body: parts.length ? Buffer.concat(parts) : undefined
        })
      );
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  let teammate: AppHandle | undefined;
  try {
    const local = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
    const cookie = (id: string) => id + '.' + createHmac('sha256', secret).update(id).digest('base64url');
    const page = app.window;
    const checkout = join(app.home, 'Northstar Retail');
    mkdirSync(checkout);
    const source = join(checkout, 'pilot.md');
    writeFileSync(source, 'Approved pilot milestones');
    await connectFixture(app, local, source, cookie('owner'));
    const info = await page.evaluate(async (checkout) => {
      const p = await window.cc.projects.add(checkout);
      if (!p.ok) throw Error(p.message);
      const resp = await fetch('/api/v1/threads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: p.value.id, providerId: 'fake', input: 'Private discovery call' })
      });
      const body = await resp.json();
      if (!resp.ok) throw Error(JSON.stringify(body));
      return { id: p.value.id, threadId: (body.thread ?? body.value).id as string };
    }, checkout);
    await page.reload();
    const row = page.getByRole('button', { name: 'Open Northstar Retail', exact: true }).first();
    await expect(row).toBeVisible();
    await row.click({ button: 'right' });
    await page.getByRole('button', { name: 'Share project…', exact: true }).click();
    const share = page.getByRole('dialog', { name: 'Share Northstar Retail' });
    await share.getByRole('button', { name: 'Share with' }).click();
    await page.getByRole('option', { name: 'teammate viewer', exact: true }).click();
    await share.getByRole('button', { name: 'Share project', exact: true }).click();
    const assets = page.getByRole('region', { name: 'Northstar Retail assets' });
    await expect(assets).toBeVisible();
    await assets.getByRole('button', { name: 'Upload file' }).click();
    await expect(assets.getByRole('button', { name: /pilot.md/ })).toBeVisible();
    const storage = join(app.home, '.zcc', 'thread-storage', info.threadId);
    mkdirSync(storage, { recursive: true });
    const brief = join(storage, 'brief.md');
    writeFileSync(brief, 'Shared notes only');
    await page.route(
      (url) => url.pathname === '/api/v1/threads/' + info.threadId + '/timeline',
      (route) =>
        route.fulfill({
          json: {
            rows: [
              {
                id: 'asset-brief',
                threadId: info.threadId,
                turnId: 'demo',
                sourceSeqStart: 1,
                sourceSeqEnd: 1,
                startedAt: 1,
                createdAt: 1,
                completedAt: 2,
                kind: 'conversation',
                role: 'assistant',
                attachments: null,
                turnRequest: null,
                text: '[Read brief](' + brief + ')'
              }
            ],
            maxSeq: 1,
            status: 'idle',
            activeThinking: null
          }
        })
    );
    const threadPath = `/api/v1/threads/${info.threadId}`;
    const resolvePath = `${threadPath}/preview-path/resolve`;
    // Let the brief link resolve while thread details are still loading.
    const resolutionStarted = page.waitForRequest((request) => new URL(request.url()).pathname === resolvePath);
    await page.route((url) => url.pathname === threadPath, async (route) => {
      await resolutionStarted;
      await route.continue();
    });
    await page.route((url) => url.pathname === resolvePath, async (route) => {
      await expect(page.getByRole('heading', { name: 'Private discovery call', exact: true })).toBeVisible();
      await route.continue();
    });
    await page.evaluate((id) => {
      history.pushState({}, '', '/threads/' + id);
      dispatchEvent(new PopStateEvent('popstate'));
    }, info.threadId);
    const [resolved] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === resolvePath),
      page.getByRole('link', { name: 'Preview brief.md', exact: true }).click()
    ]);
    expect(resolved.request().postDataJSON()).not.toHaveProperty('projectId');
    expect(await resolved.json()).toMatchObject({ kind: 'resolved' });
    const preview = page.getByTestId('thread-secondary-panel');
    await expect(preview.getByTestId('thread-file-preview')).toContainText('Shared notes only');
    await preview.getByRole('button', { name: 'Add to Assets', exact: true }).click();
    await expect(preview.getByRole('button', { name: 'Added to Assets', exact: true })).toBeVisible();
    const sharedId = (await orgs.desktopProjects('owner'))[0].id;
    await page.getByRole('button', { name: 'Assets in Northstar Retail', exact: true }).click();
    await expect(assets.getByRole('button', { name: /brief.md/ })).toBeVisible();
    await captureElectronScreenshot(app.electron, page, testInfo.outputPath('owner-assets.png'));
    await page.getByRole('button', { name: 'New shared project', exact: true }).click();
    const blank = page.getByRole('dialog', { name: 'New shared project' });
    await blank.getByLabel('Project name').fill('Account without checkout');
    await blank.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('region', { name: 'Account without checkout assets' })).toBeVisible();
    expect(
      await page.evaluate(() =>
        window.cc.projects.list().then((rows) => rows.some((p) => p.name === 'Account without checkout'))
      )
    ).toBe(false);
    await closeApp(app.electron);
    const teammateHome = join(app.home, 'teammate-home');
    mkdirSync(teammateHome);
    teammate = await launchApp(teammateHome, {
      initialConfig: { sponsorPromptDismissed: true },
      env: {
        ZCC_FAKE_PROVIDER: '1',
        ZCC_BUNDLED_PLUGINS_DIR: join(app.home, 'empty-bundled-catalog'),
        ZCC_BUNDLED_EXTENSIONS_DIR: join(app.home, 'empty-bundled-catalog'),
        ZCC_OFFICIAL_MARKETPLACE_URL: 'off',
        ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off'
      }
    });
    await connectFixture(teammate, local, '', cookie('teammate'));
    await teammate.window.reload();
    const viewerAssets = teammate.window.getByRole('region', { name: 'Northstar Retail assets' });
    const received = teammate.window.getByRole('region', { name: 'Shared with me' });
    await received.getByRole('button', { name: 'Assets in Northstar Retail' }).click();
    await expect(viewerAssets.getByRole('button', { name: /brief.md/ })).toBeVisible();
    await expect(viewerAssets.getByRole('button', { name: /pilot.md/ })).toBeVisible();
    await expect(viewerAssets.getByRole('button', { name: 'Upload file' })).toHaveCount(0);
    await expect(teammate.window.getByRole('button', { name: 'Open Northstar Retail', exact: true })).toHaveCount(
      0
    );
    await expect(teammate.window.locator('.sidebar')).not.toContainText('Private discovery call');
    await expect(received).not.toContainText('Account without checkout');
    await captureElectronScreenshot(
      teammate.electron,
      teammate.window,
      testInfo.outputPath('teammate-assets.png')
    );
    await orgs.revokeProject('owner', sharedId, 'teammate');
    await viewerAssets.getByRole('button', { name: 'Refresh assets' }).click();
    await expect(received.getByRole('button', { name: 'Assets in Northstar Retail' })).toHaveCount(0);
    await expect(teammate.window.getByText('This project is unavailable for your account.')).toBeVisible();
  } finally {
    if (teammate) await closeApp(teammate.electron);
    proxy.closeAllConnections();
    await new Promise<void>((done) => proxy.close(() => done()));
    await db.close();
  }
});
