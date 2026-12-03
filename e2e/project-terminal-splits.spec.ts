import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, dismissConsentOverlays } from './fixtures/app.js';

test.use({ e2e: true, initialConfig: { sponsorPromptDismissed: true, tmuxScope: 'off' } });
test.setTimeout(180_000);

test('splits project shells on either axis and preserves each shell across zoom and restore', async ({ app, home }, info) => {
  const page = app.window;
  await dismissConsentOverlays(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const directory = join(home, 'native-shell-layout');
  mkdirSync(directory);
  const projectId = await page.evaluate(async path => {
    const project = await window.cc.projects.add(path);
    if (!project.ok) throw Error(project.message);
    history.pushState({}, '', `/projects/${project.value.id}/terminals`);
    dispatchEvent(new PopStateEvent('popstate'));
    return project.value.id;
  }, directory);
  try {
    await page.getByRole('button', { name: 'New terminal', exact: true }).last().click();
    await expect(page.getByRole('tab', { selected: true })).toBeVisible();
    await page.getByRole('button', { name: 'Split right', exact: true }).click();
    const panes = page.locator('.split-pane');
    await expect(panes).toHaveCount(2);
    await expect(page.getByRole('separator', { name: 'Resize panes left and right' })).toBeVisible();
    await panes.last().getByRole('button', { name: 'Split below', exact: true }).click();
    await expect(panes).toHaveCount(3);
    await expect(page.getByRole('separator', { name: 'Resize panes above and below' })).toBeVisible();
    const labels = ['left', 'upper', 'lower'];
    for (const [index, label] of labels.entries()) {
      const terminal = panes.nth(index).locator('.xterm:visible');
      await expect(terminal).toHaveCount(1);
      const sessionId = await terminal.evaluate(node => node.closest('.agent-session-terminal')!.id.replace('cc-terminal-anchor-agent-session-', ''));
      await terminal.click();
      await expect(terminal.locator('.xterm-helper-textarea')).toBeFocused();
      await page.keyboard.type(`echo ${label}-shell`);
      await page.keyboard.press('Enter');
      await expect.poll(() => page.evaluate(id => window.cc.terminals.backlog(id), sessionId)
      ).toMatch(new RegExp(`\\n${label}-shell\\r?\\n`));
    }
    await panes.last().getByRole('button', { name: 'Maximize pane' }).click();
    await expect(page.locator('.split-pane:visible .xterm:visible')).toHaveCount(1);
    await page.getByRole('button', { name: 'Restore pane' }).click();
    await expect(page.locator('.split-pane:visible .xterm:visible')).toHaveCount(3);
    // Wait for xterm's own backing grid to fit the restored pane. A CSS-sized
    // canvas alone can already be visible while its glyphs are still scaled.
    await expect.poll(() => page.locator('.split-pane .xterm-screen:visible').evaluateAll(nodes => nodes.every(screen => {
      const canvas = screen.querySelector('canvas');
      const host = screen.closest('.agent-session-terminal');
      if (!host) return false;
      const width = canvas ? canvas.width / devicePixelRatio : screen.getBoundingClientRect().width;
      return Math.abs(host.getBoundingClientRect().width - width) < 32;
    }))).toBe(true);
    await page.screenshot({ path: info.outputPath('native-terminal-splits.png') });
    await panes.last().getByRole('button', { name: 'Close pane', exact: true }).click();
    await expect(panes).toHaveCount(2);
    expect(await page.evaluate(async id => (await window.cc.terminals.list(id)).length, projectId)).toBe(3);
  } finally {
    await page.evaluate(async id => {
      for (const session of await window.cc.terminals.list(id)) await window.cc.terminals.close(session.id);
    }, projectId);
  }
});
