import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixtures/app.js';

test.use({
  launchEnv: { ZCC_FAKE_PROVIDER: '1' },
  isolateBundledCatalog: true,
  initialConfig: { sponsorPromptDismissed: true }
});

test('the project picker remembers recent thread starts across reloads', async ({ app }) => {
  const { window, home } = app;
  const paths = ['first-project', 'second-project', 'next-project'].map(name => join(home, name));
  paths.forEach(path => mkdirSync(path));
  await window.evaluate(async paths => {
    for (const [index, path] of paths.entries()) {
      const project = await window.cc.projects.add(path);
      if (!project.ok) throw new Error('Could not register ' + path);
      if (index === paths.length - 1) continue;
      const response = await fetch('/api/v1/threads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: project.value.id, providerId: 'fake', input: 'A previous test thread' })
      });
      if (!response.ok) throw new Error(await response.text());
    }
  }, paths);

  const newThread = new URL('/threads/new', window.url()).href;
  const picker = window.getByRole('button', { name: 'Machine and project', exact: true });
  const recents = window.getByRole('group', { name: 'Recents', exact: true });
  const recentNames = () => recents.getByRole('option').locator('.desktop-project-picker-project-copy > span');
  await window.goto(newThread);
  await picker.click();
  await expect(recentNames()).toHaveText(['second-project', 'first-project']);

  const search = window.getByRole('combobox', { name: 'Search machines or projects…' });
  await search.fill('next-project');
  await expect(recents).toHaveCount(0);
  await search.press('Enter');
  await expect(picker).toContainText('next-project');
  await picker.click();
  await expect(recentNames()).toHaveText(['second-project', 'first-project']);
  await search.press('Escape');

  await window.getByTestId('thread-command-input').fill('Start a new test thread here');
  await window.getByTestId('thread-command-send').click();
  await expect(window).toHaveURL(/\/threads\/(?!new(?:$|\?))[^/?]+$/);
  await window.goto(newThread);
  await picker.click();
  await expect(recentNames()).toHaveText(['next-project', 'second-project', 'first-project']);
  await recents.getByRole('option', { name: /^first-project, / }).click();
  await expect(picker).toContainText('first-project');
});
