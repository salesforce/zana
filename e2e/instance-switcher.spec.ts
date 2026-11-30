import { captureElectronScreenshot } from './fixtures/native-screenshot.js';
import { test, expect, launchApp } from './fixtures/app.js';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharedChromePage, sharedInstancePage, visitComputerMenu } from './fixtures/shared-instance.js';

type App = Awaited<ReturnType<typeof launchApp>>;
// Both documents are driven with real renderer input; the remote page never
// receives a preload or an action bridge.
async function chromeText(app: App) {
  // A command can replace the toolbar document twice (loading, then ready).
  // Sample the current DOM once per poll, including during the handoff.
  return (await sharedChromePage(app)).evaluate(() => document.body?.innerText ?? '').catch(error => {
    if (/execution context was destroyed/i.test(String(error))) return '';
    throw error;
  });
}
async function chromeClick(app: App, label: string) {
  // Main consumes these custom-scheme actions; there is no document navigation to await.
  await (await sharedChromePage(app)).getByRole('button', { name: label, exact: true }).click({ noWaitAfter: true });
}
async function chromeToggle(app: App) {
  const chrome = await sharedChromePage(app);
  await chrome.getByRole('button', { name: /^Zana switcher:/ }).click({ noWaitAfter: true });
  try {
    await expect(chrome.getByRole('button', { name: 'Return to this computer', exact: true })).toBeVisible();
  } catch (error) {
    console.error('Switcher page identities', app.electron.windows().map(page => {
      const url = page.url();
      if (!url.startsWith('data:')) return new URL(url).origin;
      const html = decodeURIComponent(url);
      return { switcher: html.match(/aria-label="Zana switcher: ([^"]*)"/)?.[1], expanded: html.includes('aria-expanded="true"'), controlled: page === chrome };
    }));
    throw error;
  }
}
async function capture(app: App, file: string) {
  // Capture both surfaces through Electron's compositor. A CDP screenshot
  // of a child WebContentsView can stall the next renderer action under Xvfb.
  const chromeUrl = (await sharedChromePage(app)).url();
  const captures = await app.electron.evaluate(async ({ BrowserWindow, webContents }, url) => {
    const chrome = webContents.getAllWebContents().find(contents => contents.getURL() === url);
    const win = BrowserWindow.getAllWindows().find(row => row.webContents.getURL().startsWith('https://studio-fixture.'));
    if (!chrome || !win) throw new Error('Shared window and toolbar must both be open');
    const options = { stayHidden: true, stayAwake: true };
    const toolbar = await chrome.capturePage(undefined, options);
    const content = await win.webContents.capturePage(undefined, options);
    return { toolbar: toolbar.toPNG().toString('base64'), content: content.toPNG().toString('base64') };
  }, chromeUrl);
  writeFileSync(file.replace('.png', '-controls.png'), Buffer.from(captures.toolbar, 'base64'));
  writeFileSync(file, Buffer.from(captures.content, 'base64'));
}

test('switching from Settings, offline return and Dock return keep local work intact', async ({ home }, testInfo) => {
  test.setTimeout(180_000);
  const app = await launchApp(home);
  const rows = ['Studio Mac', 'Travel Mac'].map((name, index) => ({ id: randomUUID(), instanceId: randomUUID(), name, browserUrl: `https://${index ? 'travel' : 'studio'}-fixture.zana-ide.com`, live: true }));
  try {
    const original = await app.window.evaluate(() => window.cc.projects.list());
    await expect(app.window.locator('.titlebar .instance-menu')).toHaveCount(0);
    const summary = await visitComputerMenu(app.window);
    await expect(summary).toBeVisible();
    await app.electron.evaluate(({ session }, rows) => {
      const state = { unavailable: false }; (globalThis as any).__switcherFixture = state;
      session.fromPartition('persist:zcc-shared-account').protocol.handle('https', async request => {
        const url = new URL(request.url);
        if (url.hostname === 'zana-ide.com' && url.pathname === '/api/connect/account') return state.unavailable ? new Response('Offline', { status: 503 }) : Response.json({ servers: rows });
        if (url.hostname === 'zana-ide.com' && url.pathname === '/api/connect/browser/open/') {
          const { serverId } = await request.json();
          const selected = rows.find(row => row.id === serverId);
          if (!selected || !selected.live) return new Response('Unavailable', { status: 403 });
          return Response.json({ location: `${selected.browserUrl}/_connect/login?intent=1790000000000.${'i'.repeat(43)}` });
        }
        if (url.pathname === '/_connect/login') return new Response(null, { status: 303, headers: { location: url.origin + '/' } });
        const row = rows.find(row => row.browserUrl === url.origin);
        if (!row || state.unavailable) return new Response('Offline', { status: 503 });
        return new Response(`<!doctype html><title>${row.name}</title><style>body{font:16px system-ui;background:#f7f9fc;padding:60px 40px}header{position:absolute;top:0;right:10px;height:38px;display:flex;gap:18px;align-items:center;color:#68778a}</style><header><span>?</span><span>☆</span><span>♧</span></header><h1>${row.name}</h1><textarea aria-label="Draft"></textarea><script>const field=document.querySelector('textarea');field.value=localStorage.getItem('draft')||'';field.oninput=()=>localStorage.setItem('draft',field.value)</script>`, { headers: { 'content-type': 'text/html' } });
      });
    }, rows);
    await summary.click();
    await captureElectronScreenshot(app.electron, app.window, testInfo.outputPath('settings-computer-menu.png'));
    await app.window.getByRole('button', { name: 'Open another computer…', exact: true }).click();
    await app.window.getByRole('region', { name: 'Zana instances' }).getByRole('listitem').filter({ hasText: 'Studio Mac' }).getByRole('button', { name: 'Open computer' }).click();
    const studio = await sharedInstancePage(app, rows[0]!.browserUrl); await expect(studio.getByRole('heading', { name: 'Studio Mac' })).toBeVisible();
    await expect.poll(() => chromeText(app)).toContain('Connected to Studio Mac');
    expect(await studio.evaluate(() => typeof window.cc)).toBe('undefined');
    await studio.getByRole('textbox', { name: 'Draft' }).fill('Keep my Studio draft');
    // Remote attempts to imitate the action scheme cannot switch local authority.
    await studio.evaluate(() => { location.href = 'zcc-instance://local'; });
    expect(JSON.parse(readFileSync(join(home, '.zcc/shared-target.json'), 'utf8')).kind).toBe('connect');
    await chromeToggle(app);
    await capture(app, testInfo.outputPath('remote-document-only.png'));
    await chromeClick(app, 'Open another computer…');
    await expect.poll(() => chromeText(app)).toContain('Travel Mac');
    await chromeClick(app, 'Travel Mac');
    const travel = await sharedInstancePage(app, rows[1]!.browserUrl); await expect(travel.getByRole('heading', { name: 'Travel Mac' })).toBeVisible();
    await expect(travel.getByRole('textbox')).toHaveValue('');
    await chromeToggle(app); await chromeClick(app, 'Return to this computer');
    await expect(summary).toBeVisible();
    expect(await app.window.evaluate(() => window.cc.projects.list())).toEqual(original);
    expect(JSON.parse(readFileSync(join(home, '.zcc/shared-target.json'), 'utf8'))).toEqual({ kind: 'local' });
    // Go back to Studio; browser-origin storage is preserved across switching.
    await app.window.evaluate(id => window.cc.sharedClient.select(id), rows[0]!.id);
    const restored = await sharedInstancePage(app, rows[0]!.browserUrl); await expect(restored.getByRole('textbox')).toHaveValue('Keep my Studio draft');
    if (process.platform === 'darwin') {
      const dockLabels = await app.electron.evaluate(({ app }) => app.dock!.getMenu()!.items.map(row => row.label));
      expect(dockLabels).toContain('Return to this computer'); expect(dockLabels).toContain('Quit Zana');
      await app.electron.evaluate(({ app }) => app.dock!.getMenu()!.items.find(row => row.label === 'Return to this computer')!.click());
      await expect(summary).toBeVisible();
      expect(await app.electron.evaluate(({ app }) => app.dock!.getMenu()!.items.length)).toBe(0);
      await app.window.evaluate(id => window.cc.sharedClient.select(id), rows[0]!.id); await sharedInstancePage(app, rows[0]!.browserUrl);
      await expect.poll(() => chromeText(app)).toContain('Connected to Studio Mac');
    }
    // A fresh unavailable/expired state still presents desktop-owned return.
    await app.electron.evaluate(() => { (globalThis as any).__switcherFixture.unavailable = true; });
    await chromeToggle(app); await chromeClick(app, 'Open another computer…');
    await expect.poll(() => chromeText(app)).toContain('Check your connection');
    await chromeClick(app, 'Return to this computer'); await expect(summary).toBeVisible();
    expect(await app.window.evaluate(() => window.cc.projects.list())).toEqual(original);
  } finally { await app.electron.close(); }
});

test('Quit Zana in Remote access settings exits the desktop app', async ({ home }) => {
  test.setTimeout(180_000);
  const app = await launchApp(home);
  try {
    // Keep the existing live-work confirmation: approve its native OS dialog
    // if the activity probe cannot finish while other suites load the machine.
    await app.electron.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox; });
    const summary = await visitComputerMenu(app.window);
    await summary.click();
    const closed = app.electron.waitForEvent('close');
    await app.window.getByRole('button', { name: 'Quit Zana', exact: true }).click();
    await closed;
  } finally { await app.electron.close().catch(() => {}); }
});
