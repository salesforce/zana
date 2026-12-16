import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixtures/app.js';

test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1' }, initialConfig: { sponsorPromptDismissed: true } });

// #886: the Markdown preview filled only 42rem of a wide panel, and the open panel kept a stale pixel width.
test('markdown preview fills the secondary panel and the panel scales with the window', async ({ app }) => {
  test.setTimeout(120_000);
  const home = realpathSync(app.home);
  const root = join(home, 'preview-width-project');
  mkdirSync(join(root, 'docs'), { recursive: true });
  const header = `| ${Array.from({ length: 8 }, (_, i) => `Column ${i + 1}`).join(' | ')} |`;
  const rule = `| ${Array.from({ length: 8 }, () => '---').join(' | ')} |`;
  const row = `| ${Array.from({ length: 8 }, (_, i) => `value ${i + 1} wide cell text`).join(' | ')} |`;
  const report = join(root, 'docs', 'wide.md').replace(/\\/gu, '/');
  writeFileSync(report, `# Wide report\n\n${header}\n${rule}\n${row}\n`);

  await app.electron.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.unmaximize();
    win.setSize(2000, 900);
  });

  const threadId = await app.window.evaluate(async (projectRoot) => {
    const project = await window.cc.projects.add(projectRoot);
    if (!project.ok) throw new Error(project.message);
    const response = await fetch('/api/v1/threads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.value.id, providerId: 'fake', input: 'Preview width' })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(body));
    return (body.thread ?? body.value).id as string;
  }, root);
  await app.window.route((url) => url.pathname === `/api/v1/threads/${threadId}/timeline`, async (route) => {
    await route.fulfill({ json: {
      rows: [{
        id: 'wide-link', threadId, turnId: 'wide-link-turn', sourceSeqStart: 1, sourceSeqEnd: 1,
        startedAt: Date.now(), createdAt: Date.now(), completedAt: Date.now(), kind: 'conversation',
        role: 'assistant', attachments: null, turnRequest: null, text: `[Wide](${report})`
      }], maxSeq: 1, status: 'idle', activeThinking: null
    } });
  });
  await app.window.evaluate((id) => {
    history.pushState({}, '', `/threads/${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, threadId);

  await app.window.getByTestId('thread-assistant-text').getByText('Wide', { exact: true }).click();
  const panel = app.window.getByTestId('thread-secondary-panel');
  await expect(panel.getByRole('heading', { name: 'Wide report', exact: true })).toBeVisible();

  const width = (selector: string) => panel.locator(selector).first().evaluate((node) => node.getBoundingClientRect().width);
  const preview = '[data-testid="thread-file-preview"]';
  const markdown = `${preview} .inbox-md`;
  const pane = `${preview} .explorer-md-preview`;
  // The document body must fill the preview pane (minus its 28px side padding), not stay at the old 672px column.
  await expect.poll(async () => (await width(pane)) - (await width(markdown))).toBeLessThan(58);
  expect(await width(markdown)).toBeGreaterThan(672);

  const before = await width(':scope');
  await app.electron.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(2400, 900); });
  await expect.poll(() => width(':scope')).toBeGreaterThan(before + 100);
  await expect.poll(async () => (await width(pane)) - (await width(markdown))).toBeLessThan(58);
});
