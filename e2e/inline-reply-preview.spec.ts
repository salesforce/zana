import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixtures/app.js';

test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1' }, initialConfig: { sponsorPromptDismissed: true } });

test('assistant replies preserve interactive HTML and open a project file in its own preview', async ({ app }) => {
  test.setTimeout(120_000);
  const root = join(realpathSync(app.home), 'inline-project');
  mkdirSync(root);
  writeFileSync(join(root, 'report.html'), '<h1>Saved report</h1><script src="./report.js"></script>');
  writeFileSync(join(root, 'report.js'), 'document.querySelector("h1").textContent = "Report ready";');
  const reply = [
    'Counter', '', '```inline-vis',
    '<button onclick="this.textContent = Number(this.textContent) + 1">0</button>',
    '```', '', '::inline-vis{file="report.html"}'
  ].join('\n');

  const threadId = await app.window.evaluate(async (projectRoot) => {
    const project = await window.cc.projects.add(projectRoot);
    if (!project.ok) throw new Error(project.message);
    const response = await fetch('/api/v1/threads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.value.id, providerId: 'fake', input: 'Interactive report' })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(body));
    return (body.thread ?? body.value).id as string;
  }, root);
  await app.window.route((url) => url.pathname === `/api/v1/threads/${threadId}/timeline`, async (route) => {
    await route.fulfill({ json: {
      rows: [{
        id: 'inline-reply', threadId, turnId: 'inline-reply-turn', sourceSeqStart: 1, sourceSeqEnd: 1,
        startedAt: Date.now(), createdAt: Date.now(), completedAt: Date.now(), kind: 'conversation',
        role: 'assistant', attachments: null, turnRequest: null, text: reply
      }], maxSeq: 1, status: 'idle', activeThinking: null
    } });
  });
  await app.window.evaluate((id) => {
    history.pushState({}, '', `/threads/${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, threadId);

  const message = app.window.getByTestId('thread-assistant-text').first();
  const counter = message.frameLocator('iframe[title="Inline HTML"]').getByRole('button');
  await expect(counter).toHaveText('0');
  await expect(message.locator('iframe[title="Inline HTML"]')).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  await expect(message.frameLocator('iframe[title="report.html"]').getByRole('heading')).toHaveText('Report ready');
  const source = await message.locator('iframe[title="Inline HTML"]').getAttribute('src');
  await counter.click();
  await expect(counter).toHaveText('1');
  await expect(message.locator('iframe[title="Inline HTML"]')).toHaveAttribute('src', source!);
  await message.getByRole('button', { name: 'Show code' }).first().click();
  await expect(message.locator('pre')).toContainText('onclick');
  await expect(message.locator('iframe[title="Inline HTML"]')).toHaveAttribute('src', source!);
  await message.getByRole('button', { name: 'Hide code' }).click();
  await expect(counter).toHaveText('1');
  await message.getByRole('button', { name: 'Open report.html in side panel' }).click();
  const panel = app.window.getByTestId('thread-secondary-panel');
  await expect(panel.frameLocator('iframe[title="report.html"]').getByRole('heading')).toHaveText('Report ready');
  await expect(counter).toHaveText('1');
});
