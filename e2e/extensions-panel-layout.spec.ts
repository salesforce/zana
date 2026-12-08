/**
 * Top-level Extensions view layout — regression for the "cramped middle column"
 * bug. `ListPane` returns null for the 'extensions' nav, so without the
 * `.extensions-panel { grid-column: 2 / -1 }` span the shell grid auto-places
 * the panel in the narrow --col-list track (280px) and leaves column 3 empty.
 *
 * This drives the SIDEBAR Extensions entry (the standalone ExtensionsPanel).
 */
import { test, expect } from './fixtures/app.js';
import { captureElectronScreenshot } from './fixtures/native-screenshot.js';

test('top-level Extensions view fills the content area, not the narrow list column', async ({
  app,
}) => {
  const win = app.window;

  // Sidebar "Extensions" rail entry → the standalone top-level view.
  await win.locator('.nav-item').filter({ hasText: 'Plugins' }).first().click();

  // The panel mounts with the layout-fix modifier class.
  const panel = win.locator('.settings-panel.extensions-panel');
  await panel.waitFor({ state: 'visible', timeout: 15_000 });

  // The hub (its toolbar) is inside it.
  await win.waitForSelector('.ext-hub-shell', { timeout: 15_000 });

  await win.getByTestId('extensions-nav-installed').click();
  await expect(win.getByRole('heading', { name: 'Plugins', level: 3 })).toBeVisible();
  await expect(win.getByLabel('Search installed plugins')).toBeVisible();
  await expect(win.getByRole('button', { name: 'Add plugin' })).toBeVisible();

  const docsRow = win.getByTestId('plugin-row-docs');
  await expect(docsRow).toBeVisible({ timeout: 15_000 });
  await expect(docsRow.getByText('Bundled')).toBeVisible();

  await win.getByRole('button', { name: /^Coding agents/ }).click();
  const pluginApps = await win.evaluate(() => window.cc.pluginApps.list());
  for (const plugin of pluginApps) {
    const row = win.getByTestId(`plugin-row-${plugin.id}`);
    await expect(row).toBeVisible();
    // Always-enabled built-ins (e.g. Bots) have no enable switch by design.
    const toggle = row.getByRole('switch', { name: new RegExp(plugin.name, 'i') });
    if ((plugin as { alwaysEnabled?: boolean }).alwaysEnabled) await expect(toggle).toHaveCount(0);
    else await expect(toggle).toBeVisible();
  }

  // The --col-list track is 280px (see .app-shell in global.css). A panel stuck
  // in that track would be ~280px wide; the spanned panel takes the remaining
  // width. Assert it's far wider than the list column — proof it spans cols 2..end.
  const panelBox = await panel.boundingBox();
  const shellWidth = await win.evaluate(() => window.innerWidth);
  expect(panelBox, 'extensions panel has a layout box').toBeTruthy();
  // Well past the 280px list track — should be most of the window minus the nav rail.
  expect(panelBox!.width).toBeGreaterThan(600);
  expect(panelBox!.width).toBeGreaterThan(shellWidth * 0.5);

  // And it must not leave a dead gutter: the panel's right edge reaches (near)
  // the window's right edge rather than stopping at the old col-2 boundary.
  expect(panelBox!.x + panelBox!.width).toBeGreaterThan(shellWidth - 40);

  // Installed must fill the inner the way Browse does — not shrink-to-fit a
  // narrow column with empty space on either side of the plugin list.
  const innerBox = await win.locator('.extensions-panel .settings-inner').boundingBox();
  const listBox = await win.locator('.ext-installed-panel').first().boundingBox();
  expect(innerBox, 'settings inner has a layout box').toBeTruthy();
  expect(listBox, 'installed list has a layout box').toBeTruthy();
  expect(innerBox!.width).toBeGreaterThan(panelBox!.width * 0.9);
  expect(listBox!.width).toBeGreaterThan(innerBox!.width * 0.85);
});

test('Plugins hides Create a plugin while plugin installs are restricted', async ({ app }) => {
  // Issue #1053: Create a plugin is only offered when folder install is opted in.
  const win = app.window;
  await win.locator('.nav-item').filter({ hasText: 'Plugins' }).first().click();
  await win.waitForSelector('.ext-hub-shell', { timeout: 15_000 });
  await win.getByTestId('extensions-nav-installed').click();
  const add = win.getByRole('button', { name: 'Add plugin' });
  if (await add.isVisible()) {
    await add.click();
    await expect(win.getByRole('menuitem', { name: 'Create a plugin', exact: true })).toHaveCount(0);
  }
  await expect(win.getByRole('button', { name: 'Create a plugin' })).toHaveCount(0);
});

test('Browse hides Create a plugin while plugin installs are restricted', async ({ app }) => {
  const win = app.window;
  await win.locator('.nav-item').filter({ hasText: 'Plugins' }).first().click();
  await win.waitForSelector('.ext-hub-shell', { timeout: 15_000 });
  await win.getByTestId('extensions-nav-marketplace').click();
  const add = win.getByRole('button', { name: 'Add plugin', exact: true });
  if (await add.isVisible()) {
    await add.click();
    await expect(win.getByRole('menuitem', { name: 'Create a plugin', exact: true })).toHaveCount(0);
  }
  await expect(win.getByRole('button', { name: 'Create a plugin' })).toHaveCount(0);
});

test('Browse fills wide screens with readable cards and adapts to smaller windows', async ({ app }, testInfo) => {
  const win = app.window;
  const browserWindow = await app.electron.browserWindow(win);
  await browserWindow.evaluate((window) => {
    window.webContents.setZoomFactor(1);
    window.setMinimumSize(600, 600);
    window.setContentSize(1920, 1000);
  });
  await win.locator('.nav-item').filter({ hasText: 'Plugins' }).first().click();
  await win.getByTestId('extensions-nav-marketplace').click();
  const marketplace = win.locator('.ext-market');
  const grid = win.getByTestId('plugin-browse-grid').first();
  await expect(grid.locator('.ext-browse-card').first()).toBeVisible();
  const columnCounts: number[] = [];

  for (const width of [1920, 1440, 1000, 700]) {
    await browserWindow.evaluate((window, size) => window.setContentSize(size, 1000), width);
    await expect.poll(() => win.evaluate(() => window.innerWidth)).toBe(width);

    const panelBox = (await win.locator('.extensions-panel').boundingBox())!;
    const marketBox = (await marketplace.boundingBox())!;
    // The catalogue fills the panel up to its 1200px readable cap (plugin-workbench.css),
    // then centres; gutters stay small below the cap. Chromium may round just above 1200.
    expect(marketBox.width).toBeLessThan(1201);
    expect(marketBox.width).toBeGreaterThan(Math.min(panelBox.width - 100, 1150));

    const layout = await grid.evaluate((el) => {
      const style = getComputedStyle(el);
      const columns = style.gridTemplateColumns.split(' ').map(Number.parseFloat);
      return {
        columns,
        width: el.clientWidth,
        fits: el.scrollWidth <= el.clientWidth,
      };
    });
    expect(layout.fits).toBe(true);
    expect(Math.min(...layout.columns)).toBeGreaterThanOrEqual(Math.min(layout.width, 300));
    columnCounts.push(layout.columns.length);
    expect(await marketplace.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    if (width === 1920) {
      expect(marketBox.width).toBeGreaterThan(1150);
      await expect(win.locator('.ext-browse-hero-hook')).toHaveCount(0);
      await captureElectronScreenshot(app.electron, win, testInfo.outputPath('plugins-browse-wide.png'));
    }
  }
  expect(columnCounts[0]).toBeGreaterThan(2);
  expect(columnCounts.at(-1)).toBe(1);
  expect(columnCounts).toEqual([...columnCounts].sort((a, b) => b - a));
});
