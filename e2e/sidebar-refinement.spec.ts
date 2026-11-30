import { test, expect } from './fixtures/app.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureElectronScreenshot } from './fixtures/native-screenshot.js';

test('Projects header refresh reloads out-of-band changes without an overflow menu', async ({ app, home }) => {
  const win = app.window;
  const path = join(home, 'refresh-project');
  mkdirSync(path);
  const result = await win.evaluate((dir) => window.cc.projects.add(dir), path);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  await win.getByTestId('nav-inbox').click();
  const rail = win.locator('.sidebar--global');
  await expect(rail.getByRole('button', { name: 'Open refresh-project', exact: true })).toBeVisible();
  const refresh = rail.getByRole('button', { name: 'Reload project list', exact: true });
  await expect(refresh).toBeVisible();
  await expect(refresh).toHaveAttribute('title', 'Refresh projects');
  await expect(rail.getByRole('button', { name: 'Project menu', exact: true })).toHaveCount(0);

  // Editing the isolated project store bypasses the usual onChanged push.
  const projectsFile = join(home, '.zcc', 'projects.json');
  const stored = JSON.parse(readFileSync(projectsFile, 'utf8'));
  stored.projects.find((project: { id: string }) => project.id === result.value.id).name = 'refreshed-project';
  writeFileSync(projectsFile, JSON.stringify(stored));
  await rail.getByRole('button', { name: 'Organize projects', exact: true }).click();
  await refresh.click();
  await expect(rail.getByRole('menu', { name: 'Organize projects', exact: true })).toHaveCount(0);
  await expect(rail.getByRole('button', { name: 'Open refreshed-project', exact: true })).toBeVisible();
  await expect(rail.getByRole('button', { name: 'Open refresh-project', exact: true })).toHaveCount(0);
  await expect(refresh).toBeEnabled();

  await rail.getByRole('button', { name: 'Collapse Machines section' }).click();
  await expect(refresh).toBeVisible();
  await refresh.focus();
  await refresh.press('Enter');
  await expect(refresh).toBeEnabled();
  await expect(rail.getByRole('button', { name: 'Project menu', exact: true })).toHaveCount(0);
});

test('sidebar project search, keyboard actions, and Settings stay usable in both themes', async ({ app, home }, testInfo) => {
  const win = app.window;
  for (const name of ['design-system', 'commerce-app', 'mobile-client']) {
    const path = join(home, name);
    mkdirSync(path);
    const result = await win.evaluate((dir) => window.cc.projects.add(dir), path);
    expect(result.ok).toBe(true);
  }
  await win.getByTestId('nav-inbox').click();
  const rail = win.locator('.sidebar--global');
  const filter = rail.getByRole('textbox', { name: 'Filter machines, projects or chats' });
  await expect(filter).toBeVisible();
  await filter.fill('commerce');
  await expect(rail.getByRole('button', { name: 'Open commerce-app', exact: true })).toBeVisible();
  await expect(rail.getByRole('button', { name: 'Open design-system', exact: true })).toHaveCount(0);
  await filter.press('ArrowDown');
  await expect(filter).toHaveValue('commerce');
  await rail.getByRole('button', { name: 'Collapse Machines section' }).click();
  await expect(filter).toHaveCount(0);
  await rail.getByRole('button', { name: 'Expand Machines section' }).click();
  await expect(filter).toHaveValue('commerce');
  await filter.press('Escape');
  await expect(filter).toHaveValue('');
  await expect(rail.getByRole('button', { name: 'Open design-system', exact: true })).toBeVisible();
  await filter.fill('missing-project-xyz');
  await expect(rail.locator('.list-empty[role="status"]')).toContainText('No machines, projects or chats match');
  await rail.getByRole('button', { name: 'Clear filter', exact: true }).click();
  await expect(rail.locator('.list-empty[role="status"]')).toHaveCount(0);

  const project = rail.locator('.project-item').filter({ has: win.getByRole('button', { name: 'Open commerce-app', exact: true }) });
  await filter.focus();
  await win.keyboard.press('Tab');
  const spawn = project.locator('.project-spawn');
  await spawn.focus();
  await expect(spawn).toBeFocused();
  await expect(spawn).toHaveCSS('visibility', 'visible');
  await expect(spawn).toHaveCSS('opacity', '1');
  await expect(project.locator('.project-actions')).toHaveCSS('opacity', '1');
  await project.locator('.project-actions').press('Enter');
  await expect(win.getByRole('button', { name: 'Rename', exact: true })).toBeVisible();
  await win.keyboard.press('Escape');

  await win.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });
  for (const theme of ['light', 'dark'] as const) {
    await win.evaluate((value) => window.cc.config.set({ theme: value }), theme);
    await expect(win.locator('html')).toHaveAttribute('data-theme', theme);
    const settings = rail.getByRole('link', { name: 'Settings', exact: true });
    await expect(settings).toHaveText('');
    await expect(settings.locator('svg')).toBeVisible();
    await expect(settings).toBeInViewport();
    await expect(settings.locator('+ button')).toHaveAccessibleName('New Window');
    await expect(rail.getByLabel('Sidebar utilities').locator(':scope > :last-child')).toHaveAccessibleName('More');
    // The resize handle intentionally extends into the gutter. Measure sidebar content on its own.
    const contentFits = await rail.locator(':scope > .sidebar-resizer').evaluate((handle: HTMLElement) => {
      const sidebar = handle.parentElement!;
      handle.hidden = true;
      try {
        return sidebar.scrollWidth <= sidebar.clientWidth;
      } finally {
        handle.hidden = false;
      }
    });
    expect(contentFits).toBe(true);
    await captureElectronScreenshot(app.electron, win, testInfo.outputPath(`sidebar-${theme}.png`));
  }
  await rail.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(win.getByRole('navigation', { name: 'Settings navigation' })).toBeVisible();
  await win.getByRole('link', { name: 'Back to app' }).click();
  await expect(filter).toBeVisible();
});
