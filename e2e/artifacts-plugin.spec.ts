import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, expect } from './fixtures/app.js';
import { stubNativeDialogs, stubOpenDialog } from './sdk/native-dialog.js';

test.use({ initialConfig: { sponsorPromptDismissed: true }, launchEnv: { ZCC_SKIP_PLUGIN_NPM: '1', ZCC_FAKE_PROVIDER: '1' } });

test('saves and reopens artifact versions without connecting an account', async ({ app, home }) => {
  test.setTimeout(120_000);
  const plugin = resolve('plugins/artifacts');
  const source = join(home, 'artifacts-plugin');
  cpSync(plugin, source, { recursive: true, filter: path => !path.includes('node_modules') });
  symlinkSync(join(plugin, 'node_modules'), join(source, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await stubOpenDialog(app.electron, [[source]]);
  await stubNativeDialogs(app.electron, [0, 0, 0]);
  const win = app.window;
  expect(await win.evaluate(() => window.cc.extensions.install({ kind: 'localDir' }))).toMatchObject({ ok: true });
  await expect.poll(() => win.evaluate(async () => (await window.cc.pluginApps.list()).find(plugin => plugin.id === 'artifacts')?.status)).toBe('running');

  const projectPath = join(home, 'artifact-project');
  mkdirSync(projectPath);
  const projectId = await win.evaluate(async path => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
    return result.value.id;
  }, projectPath);
  const open = () => win.evaluate(projectId => {
    history.pushState({}, '', '/projects/' + encodeURIComponent(projectId) + '/artifacts');
    dispatchEvent(new PopStateEvent('popstate'));
  }, projectId);
  await open();
  const input = win.locator('input[aria-label="Artifact file"]');
  await expect(win.getByRole('button', { name: 'Import file' })).toBeVisible();
  const sourceVersion = (text: string) => ({ name: 'Orbit.html', mimeType: 'text/html', buffer: Buffer.from('<h1>' + text + '</h1>') });
  await input.setInputFiles(sourceVersion('First orbit'));
  await expect(win.frameLocator('iframe[title="Orbit"]').getByRole('heading', { name: 'First orbit' })).toBeVisible();
  const chooser = win.waitForEvent('filechooser');
  await win.getByRole('button', { name: 'Import revision' }).click();
  await (await chooser).setFiles(sourceVersion('Second orbit'));
  await expect(win.frameLocator('iframe[title="Orbit"]').getByRole('heading', { name: 'Second orbit' })).toBeVisible();
  await win.getByRole('button', { name: 'Artifact version' }).click();
  await win.getByRole('option', { name: 'Version 1' }).click();
  await expect(win.frameLocator('iframe[title="Orbit"]').getByRole('heading', { name: 'First orbit' })).toBeVisible();
  await win.reload();
  await open();
  await expect(win.frameLocator('iframe[title="Orbit"]').getByRole('heading', { name: 'Second orbit' })).toBeVisible();

  const downloaded = join(home, 'orbit-export.html');
  await (await app.electron.browserWindow(win)).evaluate((window, target) => {
    window.webContents.session.once('will-download', (_event, item) => item.setSavePath(target));
  }, downloaded);
  await win.getByRole('button', { name: 'Export file' }).click();
  await expect.poll(() => existsSync(downloaded) && readFileSync(downloaded, 'utf8')).toBe('<h1>Second orbit</h1>');

  const threadId = await win.evaluate(async (projectId) => {
    const response = await fetch('/api/v1/threads', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, providerId: 'fake', input: 'Artifacts regression' }) });
    const data = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(data));
    const id = (data.thread ?? data.value).id as string;
    history.pushState({}, '', `/threads/${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
    return id;
  }, projectId);
  await expect(win.getByTestId('thread-detail')).toBeVisible();
  const threadStorage = join(home, '.zcc', 'thread-storage', threadId);
  mkdirSync(threadStorage, { recursive: true });
  writeFileSync(join(threadStorage, 'Field notes.md'), '# Notes from the thread');
  expect(await win.evaluate(async (threadId) => (await fetch(`/api/v1/threads/${threadId}/open`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file: { source: 'thread-storage', path: 'Field notes.md' } })
  })).status, threadId)).toBe(200);
  await win.getByRole('button', { name: 'Open with' }).click();
  await win.getByRole('option', { name: 'Artifacts', exact: true }).click();
  await win.getByRole('button', { name: 'Save as artifact' }).click();
  await win.getByRole('button', { name: 'Open in Artifacts' }).click();
  await expect(win.getByRole('heading', { name: 'Notes from the thread' })).toBeVisible();
});
