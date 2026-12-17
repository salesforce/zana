import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, expect } from './fixtures/app.js';

test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1' }, initialConfig: { sponsorPromptDismissed: true } });

// Recording runs (ZCC_E2E_RECORD_VIDEO) pause between steps so a reviewer can follow them.
const beat = () => new Promise(resolve => setTimeout(resolve, process.env.ZCC_E2E_RECORD_VIDEO ? 1200 : 0));

test('Changes stays closed until opened and can be closed again', async ({ app }) => {
  const { window, home } = app;
  await app.electron.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(candidate => !candidate.webContents.getURL().startsWith('devtools:'))!;
    main.webContents.setZoomFactor(1);
    main.setContentSize(1440, 900);
  });
  const projectPath = join(home, 'changes-optional');
  mkdirSync(projectPath);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: projectPath, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Changes E2E');
  git('config', 'user.email', 'changes@example.test');
  writeFileSync(join(projectPath, 'notes.md'), '# Notes\n\nFirst draft.\n');
  git('add', '.');
  git('commit', '-m', 'Initial');
  writeFileSync(join(projectPath, 'notes.md'), '# Notes\n\nFirst draft.\n\nA second paragraph from the agent.\n');

  const threadId = await window.evaluate(async path => {
    const post = async (url: string, body: unknown) => {
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = await response.json();
      if (!response.ok) throw new Error(JSON.stringify(json));
      return json;
    };
    const { project } = await post('/api/v1/projects', { path });
    const result = await post('/api/v1/threads', { projectId: project.id, providerId: 'fake', title: 'Changes demo', input: 'Edit the notes' });
    return (result.thread ?? result.value).id as string;
  }, projectPath);
  await window.evaluate(id => {
    localStorage.setItem(`zcc.secondaryPanel.${id}`, JSON.stringify({ version: 1, isOpen: true, isMaximized: false, widthPx: 720, activeId: 'info', tabs: [] }));
    history.pushState({}, '', `/threads/${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, threadId);

  const panel = window.getByTestId('thread-secondary-panel');
  await expect(panel).toBeVisible();
  // Closed by default: no Changes tab in the panel.
  await expect(window.getByTestId('thread-diff-pin')).toHaveCount(0);
  await beat();

  const openFromAddMenu = async () => {
    await window.getByTestId('thread-secondary-new-tab').first().click();
    await beat();
    await window.getByRole('menuitem', { name: 'Changes', exact: true }).click();
    await expect(window.getByTestId('thread-diff-pin')).toBeVisible();
    await expect(window.getByTestId('thread-diff-panel').getByTestId('thread-diff-card')).toHaveCount(1);
    await beat();
  };

  await openFromAddMenu();
  // Close from the tab's ×.
  await window.getByTestId('thread-diff-pin-close').click();
  await expect(window.getByTestId('thread-diff-pin')).toHaveCount(0);
  await beat();

  // Open again, then close from the panel actions menu.
  await openFromAddMenu();
  await window.getByRole('button', { name: 'Right panel actions' }).click();
  await beat();
  await window.getByRole('menuitem', { name: 'Close Changes' }).click();
  await expect(window.getByTestId('thread-diff-pin')).toHaveCount(0);
  await beat();

  // The choice survives a reload of the thread.
  await window.reload();
  await expect(window.getByTestId('thread-secondary-panel')).toBeVisible();
  await expect(window.getByTestId('thread-diff-pin')).toHaveCount(0);
});
