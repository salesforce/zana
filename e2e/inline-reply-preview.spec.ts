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

  const threadId = await app.window.evaluate(async ({ projectRoot, input }) => {
    const project = await window.cc.projects.add(projectRoot);
    if (!project.ok) throw new Error(project.message);
    const response = await fetch('/api/v1/threads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.value.id, providerId: 'fake', input })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(body));
    return (body.thread ?? body.value).id as string;
  }, { projectRoot: root, input: reply });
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
  // As in html-file-preview.spec.ts, xvfb can drop input while Chromium
  // starts routing pointer events into a newly loaded out-of-process frame.
  // Only retry an undelivered click. Never increment an already changed value.
  await expect(async () => {
    if (await counter.textContent({ timeout: 2_000 }) === '0') {
      await counter.click({ timeout: 2_000 });
    }
    await expect(counter).toHaveText('1', { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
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
