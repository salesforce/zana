import { openThreadToolLauncher } from './fixtures/thread-tool-panel.js';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, dismissConsentOverlays, isAppRendererUrl } from './fixtures/app.js';
import { captureElectronScreenshot } from './fixtures/native-screenshot.js';

test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1' }, initialConfig: { sponsorPromptDismissed: true }, isolateBundledCatalog: true });
test.setTimeout(180_000);

async function route(page: Page, path: string) {
  await page.evaluate(next => { history.pushState({}, '', next); dispatchEvent(new PopStateEvent('popstate')); }, path);
}

test('thread tabs use project icons and colors in the strip and overflow, including live changes and reload', async ({ app }, testInfo) => {
  const { window: page, electron, home } = app;
  await dismissConsentOverlays(page);
  const roots = ['Design System', 'Website'].map(name => join(home, name));
  roots.forEach(root => mkdirSync(root));
  const rows = await page.evaluate(async roots => {
    const rows: Array<{ id: string; projectId: string }> = [];
    for (const [index, root] of roots.entries()) {
      const added = await window.cc.projects.add(root);
      if (!added.ok) throw new Error(added.message);
      await window.cc.projects.update(added.value.id, index === 0
        ? { icon: 'Rocket', color: '#f85149' } : { color: '#2f81f7' });
      const response = await fetch('/api/v1/threads', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: added.value.id, providerId: 'fake', title: index === 0 ? 'Fix App Shell Bug' : 'Landing page', input: 'Hello' })
      });
      if (!response.ok) throw new Error(await response.text());
      rows.push({ id: (await response.json()).thread.id, projectId: added.value.id });
    }
    return rows;
  }, roots);
  for (const row of rows) await route(page, `/threads/${row.id}`);
  const strip = page.getByTestId('application-tabs');
  const design = strip.getByRole('tab', { name: /Fix App Shell Bug/ });
  const website = strip.getByRole('tab', { name: /Landing page/ });
  await expect(design.locator('[data-project-icon="Rocket"]')).toHaveCSS('color', 'rgb(248, 81, 73)');
  await expect(design.locator('svg.lucide-rocket')).toBeVisible();
  await expect(website.locator('.project-dot')).toHaveCSS('background-color', 'rgb(47, 129, 247)');
  await expect(website.locator('[data-project-icon]')).toHaveCount(0);

  await strip.getByLabel('All open tabs').click();
  const result = strip.locator('.titlebar-threads-results').getByRole('button', { name: /Fix App Shell Bug/ });
  await expect(result.locator('[data-project-icon="Rocket"]')).toHaveCSS('color', 'rgb(248, 81, 73)');
  await page.evaluate(id => window.cc.projects.update(id, { icon: 'Cloud', color: '#3fb950' }), rows[0]!.projectId);
  for (const item of [design, result]) {
    await expect(item.locator('[data-project-icon="Cloud"]')).toHaveCSS('color', 'rgb(63, 185, 80)');
    await expect(item.locator('svg.lucide-cloud')).toBeVisible();
    await expect(item.locator('[data-project-icon="Rocket"]')).toHaveCount(0);
  }
  await result.click();
  await expect(design).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(new RegExp(`/threads/${rows[0]!.id}$`));

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(value => window.cc.config.set({ theme: value }), theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const marker = design.locator('.project-dot');
    await expect(marker).toBeVisible();
    const box = await marker.boundingBox();
    // Stacked tabs fit the Project icon above a separate harness mark.
    const iconSize = await design.locator('.application-tab-marks .project-dot').count() ? 9 : 12;
    expect(box?.width).toBeCloseTo(iconSize, 1);
    expect(box?.height).toBeCloseTo(iconSize, 1);
    await captureElectronScreenshot(electron, page, testInfo.outputPath(`project-thread-tabs-${theme}.png`));
  }
  await page.reload();
  await expect(design.locator('[data-project-icon="Cloud"]')).toHaveCSS('color', 'rgb(63, 185, 80)');
  await expect(website.locator('.project-dot')).toHaveCSS('background-color', 'rgb(47, 129, 247)');
  await page.evaluate(id => window.cc.projects.update(id, { icon: 'Circle' }), rows[0]!.projectId);
  await expect(design.locator('[data-project-icon]')).toHaveCount(0);
  await expect(design.locator('.project-dot')).toHaveCSS('background-color', 'rgb(63, 185, 80)');
});

test('thread tabs: default, project context, drafts, close safety, settings, reload and scoped windows', async ({ app }, testInfo) => {
  const { window: page, electron, home } = app;
  await dismissConsentOverlays(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const paths = ['Interface', 'Website'].map(name => join(home, name));
  paths.forEach(path => mkdirSync(path));
  const threads = await page.evaluate(async (roots) => {
    const result: Array<{ id: string; projectId: string }> = [];
    for (const [index, root] of roots.entries()) {
      const project = await window.cc.projects.add(root);
      if (!project.ok) throw new Error(project.message);
      const response = await fetch('/api/v1/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: project.value.id, providerId: 'fake', title: index === 0 ? 'Navigation experiment' : 'Landing page', input: 'delay:60000 tab safety probe' }) });
      if (!response.ok) throw new Error(await response.text());
      result.push({ id: (await response.json()).thread.id, projectId: project.value.id });
    }
    return result;
  }, paths);
  const [first, second] = threads;
  const strip = page.getByTestId('application-tabs');
  await expect(strip).toBeVisible();
  await expect(strip.getByRole('tab')).toHaveCount(0);
  await route(page, '/agents');
  await page.locator('.agent-card[data-kind="thread"]').filter({ hasText: 'Navigation experiment' }).click();
  await expect(page).toHaveURL(new RegExp(`/threads/${first!.id}$`));
  await expect(page.getByTestId('thread-modal')).toHaveCount(0);
  const detail = page.getByTestId('thread-detail').first();
  await expect(detail).toBeVisible();
  const input = detail.getByTestId('thread-command-input');
  await input.fill('Keep my unsent navigation notes');
  await route(page, `/threads/${second!.id}`);
  await expect(strip.getByRole('tab')).toHaveCount(2);
  await expect(strip.getByRole('tab', { name: /Navigation experiment/ })).toContainText('Interface');
  await expect(strip.getByRole('tab', { name: /Landing page/ })).toContainText('Website');
  const firstTab = strip.getByRole('tab', { name: /Navigation experiment/ });
  await expect(firstTab.getByRole('img', { name: 'Working' })).toBeVisible();
  await expect(strip.locator('.titlebar-thread-context i, .titlebar-thread-unread')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(firstTab.locator('.titlebar-thread-status svg')).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(firstTab.locator('.titlebar-thread-status svg')).toHaveCSS('animation-name', 'titlebar-thread-spin');
  await page.evaluate(async id => {
    const response = await fetch(`/api/v1/threads/${id}/unread`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
    });
    if (!response.ok) throw new Error(await response.text());
  }, first!.id);
  await expect(firstTab.locator('.titlebar-thread-unread-label')).toHaveText('/New');
  await expect(firstTab.locator('.titlebar-thread-name')).toHaveCSS('font-weight', '700');
  await strip.getByRole('tab', { name: /Navigation experiment/ }).click();
  await expect(firstTab.locator('.titlebar-thread-unread-label')).toHaveCount(0);
  await expect(firstTab.locator('.titlebar-thread-name')).toHaveCSS('font-weight', '500');
  await expect(input).toHaveText('Keep my unsent navigation notes');
  await expect(strip.getByRole('tab', { name: /Navigation experiment/ })).toHaveAttribute('aria-selected', 'true');

  await strip.getByRole('button', { name: 'Close tab: Navigation experiment', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/threads/${second!.id}$`));
  await expect(strip.getByRole('tab')).toHaveCount(1);
  const stillRunning = await page.evaluate(async id => (await (await fetch(`/api/v1/threads/${id}`)).json()).thread, first!.id);
  expect(stillRunning.archivedAt).toBeNull();
  expect(stillRunning.status).toBe('active');
  await strip.getByLabel('All open tabs').click();
  await strip.getByRole('button', { name: 'Reopen closed tab' }).click();
  await expect(input).toHaveText('Keep my unsent navigation notes');

  // Native titlebar controls remain clear in both themes.
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(value => window.cc.config.set({ theme: value }), theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const geometry = await page.evaluate(() => {
      const tabs = document.querySelector('.titlebar-threads')!.getBoundingClientRect();
      const history = document.querySelector('.sidebar-trigger-overlay')?.getBoundingClientRect();
      const help = document.querySelector('.titlebar-controls')!.getBoundingClientRect();
      return { left: tabs.left, right: tabs.right, historyRight: history?.right ?? 0, helpLeft: help.left };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(geometry.historyRight);
    expect(geometry.right).toBeLessThanOrEqual(geometry.helpLeft);
    await captureElectronScreenshot(electron, page, testInfo.outputPath(`thread-tabs-${theme}.png`));
  }

  await route(page, '/settings/experimental');
  const toggle = page.getByRole('switch', { name: 'Thread tabs', exact: true });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(strip).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await window.cc.config.get()).threadTabsEnabled)).toBe(false);
  await page.reload();
  await expect(strip).toHaveCount(0);
  await route(page, '/settings/experimental');
  // Disabling the experiment restores the existing inspector click behavior.
  await route(page, '/agents');
  await page.locator('.agent-card[data-kind="thread"]').filter({ hasText: 'Navigation experiment' }).click();
  await expect(page.getByTestId('thread-modal')).toBeVisible();
  await expect(page).toHaveURL(/\/agents$/);
  await page.getByTestId('thread-modal-close').click();
  await route(page, '/settings/experimental');
  await page.getByRole('switch', { name: 'Thread tabs', exact: true }).click();
  await expect(strip.getByRole('tab')).toHaveCount(2);
  await strip.getByRole('tab', { name: /Landing page/ }).click();
  await page.reload();
  await expect(strip.getByRole('tab')).toHaveCount(2);

  // A dedicated project window has an independent, project-scoped strip.
  await page.evaluate(id => window.cc.windows.openProject(id), first!.projectId);
  let projectWindow: Page | undefined;
  await expect.poll(() => {
    projectWindow = electron.windows().find(candidate => candidate !== page && isAppRendererUrl(candidate.url()));
    return Boolean(projectWindow);
  }).toBe(true);
  const scoped = projectWindow!;
  // Wait for the new window's boot-time route restoration before navigating.
  await expect(scoped.getByTestId('application-tabs')).toBeVisible();
  await expect(scoped.getByTestId('project-nav-agents')).toBeVisible();
  await route(scoped, `/projects/${first!.projectId}/threads/${first!.id}`);
  const scopedStrip = scoped.getByTestId('application-tabs');
  await expect(scopedStrip.getByRole('tab')).toHaveCount(1);
  await expect(scopedStrip).toContainText('Interface');
  await expect(scopedStrip).not.toContainText('Website');
  await scopedStrip.getByRole('button', { name: 'New thread', exact: true }).click();
  await expect(scoped).toHaveURL(new RegExp(`/projects/${first!.projectId}/threads/new`));
  await expect(strip.getByRole('tab')).toHaveCount(2);

  // A focused Project in the main window shows both controls. The separate
  // Project window above has its own navigation without the View picker.
  await route(page, `/projects/${first!.projectId}`);
  const projectButton = strip.locator('.work-mode-switch + .titlebar-project');
  await expect(projectButton).toBeVisible();
  await expect(projectButton.locator('.titlebar-project-name')).toHaveText('Interface');
  const projectFit = await projectButton.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    const label = button.querySelector('.titlebar-project-name')!;
    const icon = button.querySelector('.titlebar-project-chevron')!.getBoundingClientRect();
    return {
      labelWidth: label.clientWidth,
      labelFits: label.scrollWidth <= label.clientWidth,
      pickerGap: bounds.left - button.previousElementSibling!.querySelector('summary')!.getBoundingClientRect().right,
      labelGap: icon.left - label.getBoundingClientRect().right,
      iconWidth: icon.width,
      rightInset: bounds.right - icon.right
    };
  });
  expect(projectFit.labelWidth).toBeGreaterThan(0);
  expect(projectFit.labelFits).toBe(true);
  // Adjacent controls can round to different device pixels.
  expect(projectFit.pickerGap).toBeGreaterThanOrEqual(-1);
  expect(projectFit.labelGap).toBeGreaterThanOrEqual(0);
  expect(projectFit.iconWidth).toBeGreaterThan(0);
  expect(projectFit.rightInset).toBeGreaterThanOrEqual(0);

  // Opening a new tab beyond the visible strip scrolls it into view. Overflow
  // stays searchable without overlapping native window or utility controls.
  await electron.evaluate(({ BrowserWindow }, url) => {
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url)!.setSize(980, 800);
  }, page.url());
  const overflowIds = await page.evaluate(async projectId => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const response = await fetch('/api/v1/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId, providerId: 'fake', title: `Overflow ${i}`, input: 'Hello' }) });
      if (!response.ok) throw new Error(await response.text());
      ids.push((await response.json()).thread.id);
    }
    return ids;
  }, first!.projectId);
  for (const id of overflowIds) await route(page, `/threads/${id}`);
  await expect(strip.getByRole('tab', { name: /Overflow 3/ })).toBeInViewport();
  await expect(strip.getByRole('tab', { name: /Overflow 3/ }).locator('.titlebar-thread-status')).toHaveCount(0);
  const picker = strip.locator('.work-mode-switch > summary');
  await expect(picker).toHaveAccessibleName('View: Default');
  const spacing = await picker.evaluate(summary => {
    const name = summary.querySelector('span:last-of-type')!;
    const chevron = summary.querySelector('svg:last-of-type')!;
    return {
      nameFits: name.clientWidth >= name.scrollWidth,
      inset: summary.getBoundingClientRect().right - chevron.getBoundingClientRect().right,
      padding: parseFloat(getComputedStyle(summary).paddingRight)
    };
  });
  expect(spacing.nameFits).toBe(true);
  expect(spacing.inset).toBeGreaterThanOrEqual(spacing.padding);
  await strip.getByLabel('All open tabs').click();
  await expect(strip.locator('.titlebar-threads-popover')).toBeInViewport();
  await strip.getByRole('textbox', { name: 'Find an open tab' }).fill('Landing');
  await strip.locator('.titlebar-threads-results').getByRole('button', { name: /Landing page/ }).click();
  await expect(strip.getByRole('tab', { name: /Landing page/ })).toBeInViewport();
  await captureElectronScreenshot(electron, page, testInfo.outputPath('thread-tabs-narrow.png'));
  await electron.evaluate(({ BrowserWindow }, url) => {
    const win = BrowserWindow.getAllWindows().find(candidate => candidate.webContents.getURL() === url)!;
    // Normalize the desktop zoom so the viewport is exactly 780 CSS pixels.
    win.webContents.setZoomFactor(1);
    win.setMinimumSize(780, 600);
    win.setSize(780, 800);
  }, page.url());
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(780);
  await expect.poll(() => strip.locator('.titlebar-threads-strip').evaluate(row =>
    row.clientWidth > 0 && row.scrollWidth > row.clientWidth
  )).toBe(true);
  expect(errors).toEqual([]);
});

test('thread tab context actions keep work running and support keyboard access', async ({ app }, testInfo) => {
  const { window: page, electron, home } = app;
  await dismissConsentOverlays(page);
  const roots = ['Context Alpha', 'Context Beta', 'Context Gamma'].map(title => ({ title, path: join(home, title) }));
  roots.forEach(root => mkdirSync(root.path));
  const rows = await page.evaluate(async roots => {
    const rows: Array<{ id: string; projectId: string }> = [];
    for (const root of roots) {
      const project = await window.cc.projects.add(root.path);
      if (!project.ok) throw new Error(project.message);
      const response = await fetch('/api/v1/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: project.value.id, providerId: 'fake', title: root.title, input: 'delay:60000 context menu safety' }) });
      if (!response.ok) throw new Error(await response.text());
      rows.push((await response.json()).thread);
    }
    return rows;
  }, roots);
  const strip = page.getByTestId('application-tabs');
  for (const [index, row] of rows.entries()) {
    await route(page, `/threads/${row.id}`);
    await expect(strip.getByRole('tab')).toHaveCount(index + 1);
  }
  const alpha = strip.getByRole('tab', { name: /Context Alpha/ });
  const menu = page.getByRole('menu', { name: 'Tab actions' });
  await alpha.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/threads/${rows[2]!.id}$`));
  await expect(menu).toBeInViewport();
  await expect(menu).toHaveCSS('-webkit-app-region', 'no-drag');
  await expect(menu.getByRole('menuitem', { name: 'Reopen closed tab' })).toBeDisabled();
  await page.getByTestId('thread-detail').first().dispatchEvent('scroll');
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Copy thread link' }).click();
  await expect.poll(() => electron.evaluate(({ clipboard }) => clipboard.readText())).toContain(`/threads/${rows[0]!.id}`);
  await alpha.focus(); await alpha.press('Shift+F10');
  await expect(menu).toBeVisible();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: 'Archive', exact: true })).toBeFocused();
  await page.keyboard.press('Escape'); await expect(alpha).toBeFocused();
  await expect(menu).toBeHidden();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await alpha.evaluate((element, viewport) => element.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: viewport.width - 1, clientY: viewport.height - 1
  })), viewport);
  await expect(menu).toBeVisible();
  // Use the same CSS coordinates as the mouse event and menu placement.
  const bounds = await menu.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { right: rect.right, bottom: rect.bottom, height: rect.height, style: element.getAttribute('style'), scrollY };
  });
  expect(bounds.right, JSON.stringify(bounds)).toBeLessThanOrEqual(viewport.width - 7);
  expect(bounds.bottom, JSON.stringify(bounds)).toBeLessThanOrEqual(viewport.height - 7);
  await page.keyboard.press('Escape');
  await alpha.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await menu.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await captureElectronScreenshot(electron, page, testInfo.outputPath('thread-tab-context-menu.png'));
  await menu.getByRole('menuitem', { name: 'Close tabs to the right' }).click();
  await expect(strip.getByRole('tab')).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`/threads/${rows[0]!.id}$`));
  const running = await page.evaluate(async ids => Promise.all(ids.map(async id => (await (await fetch(`/api/v1/threads/${id}`)).json()).thread)), rows.map(row => row.id));
  for (const thread of running) { expect(thread.archivedAt).toBeNull(); expect(thread.status).toBe('active'); }
  await alpha.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Reopen closed tab' }).click();
  await expect(strip.getByRole('tab')).toHaveCount(2);
  await expect(page).toHaveURL(new RegExp(`/threads/${rows[2]!.id}$`));
  await alpha.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Close other tabs' }).click();
  await expect(strip.getByRole('tab')).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`/threads/${rows[0]!.id}$`));
  await expect(alpha).toHaveAttribute('aria-selected', 'true');
  await alpha.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Open project', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${rows[0]!.projectId}$`));
  await expect(alpha).toHaveAttribute('aria-selected', 'false');
  await alpha.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Close all tabs' }).click();
  await expect(strip.getByRole('tab')).toHaveCount(0);
  await strip.getByLabel('All open tabs').click();
  await strip.getByRole('button', { name: 'Reopen closed tab' }).click();
  await expect(alpha).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/threads/${rows[0]!.id}$`));
  page.once('dialog', dialog => dialog.accept());
  await alpha.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(strip.getByRole('tab')).toHaveCount(0);
  await expect(page).toHaveURL(/\/agents$/);
  await expect.poll(() => page.evaluate(async id => Boolean((await (await fetch(`/api/v1/threads/${id}`)).json()).thread.archivedAt), rows[0]!.id)).toBe(true);
  await strip.getByLabel('All open tabs').click();
  await strip.getByRole('button', { name: 'Reopen closed tab' }).click();
  await expect(alpha).toHaveCount(0);
  await expect(strip.getByRole('tab', { name: /Context Gamma/ })).toBeVisible();
});

test('the thread switcher appears above native browser content and restores the same page', async ({ app }) => {
  const { window: page, electron } = app;
  await dismissConsentOverlays(page);
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<h1>Thread tabs browser probe</h1>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No local server port');
  const url = `http://127.0.0.1:${address.port}/`;
  try {
    const id = await page.evaluate(async () => {
      const { projects } = await (await fetch('/api/v1/projects')).json();
      const response = await fetch('/api/v1/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: projects[0].id, providerId: 'fake', title: 'Browser tab', input: 'Hello' }) });
      if (!response.ok) throw new Error(await response.text());
      return (await response.json()).thread.id;
    });
    await route(page, `/threads/${id}`);
    const detail = page.getByTestId('thread-detail');
    await expect(detail).toBeVisible();
    if (!(await detail.getByTestId('thread-secondary-panel').isVisible())) await detail.getByTestId('thread-secondary-show').click();
    await openThreadToolLauncher(detail);
    await detail.getByTestId('thread-new-tab-browser').click();
    const location = detail.getByTestId('thread-browser-address');
    await location.fill(url);
    await location.press('Enter');
    const native = await electron.browserWindow(page);
    const nativeState = () => native.evaluate(async (win, targetUrl) => {
      const view = win.contentView.children.find(child => 'webContents' in child && (child as Electron.WebContentsView).webContents.getURL() === targetUrl) as Electron.WebContentsView | undefined;
      if (!view) return null;
      const marker = await view.webContents.executeJavaScript('window.threadTabProbe ??= Math.random()');
      return { visible: view.getVisible(), marker };
    }, url);
    await expect.poll(nativeState).toMatchObject({ visible: true });
    const before = await nativeState();
    const strip = page.getByTestId('application-tabs');
    await strip.getByLabel('All open tabs').click();
    await expect(strip.getByRole('textbox', { name: 'Find an open tab' })).toBeVisible();
    await expect.poll(nativeState).toMatchObject({ visible: false, marker: before!.marker });
    await page.keyboard.press('Escape');
    await expect.poll(nativeState).toMatchObject({ visible: true, marker: before!.marker });
    await strip.getByRole('tab', { name: /Browser tab/ }).click({ button: 'right' });
    await expect(page.getByRole('menu', { name: 'Tab actions' })).toBeVisible();
    await expect.poll(nativeState).toMatchObject({ visible: false, marker: before!.marker });
    await page.keyboard.press('Escape');
    await expect.poll(nativeState).toMatchObject({ visible: true, marker: before!.marker });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
