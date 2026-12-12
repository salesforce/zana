import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';

const isMacOS = process.platform === 'darwin';

function readSavedConfig(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, '.zcc', 'config.json'), 'utf8')) as Record<string, unknown>;
}

async function mainWindowState(app: import('./fixtures/app.js').AppHandle) {
  return app.electron.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('index.html') || /^http:\/\/127\.0\.0\.1:\d+\//.test(candidate.webContents.getURL()));
    return {
      normal: win?.isNormal() ?? false,
      maximized: win?.isMaximized() ?? false,
      fullscreen: win?.isFullScreen() ?? false,
      simpleFullscreen: win?.isSimpleFullScreen() ?? false,
      bounds: win?.getBounds()
    };
  });
}

async function zoomToWorkArea(app: import('./fixtures/app.js').AppHandle) {
  const normal = await app.electron.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('index.html') || /^http:\/\/127\.0\.0\.1:\d+\//.test(candidate.webContents.getURL()));
    if (!win) throw new Error('main window not found');
    return win.getNormalBounds();
  });
  await app.electron.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('index.html') || /^http:\/\/127\.0\.0\.1:\d+\//.test(candidate.webContents.getURL()));
    if (!win) throw new Error('main window not found');
    // Electron maps maximize() to native fullscreen while fullscreenable. Disable
    // that mapping only for this call to exercise macOS zoom/maximize instead.
    win.setFullScreenable(false);
    win.maximize();
    win.setFullScreenable(true);
  });
  await expect.poll(() => app.electron.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('index.html') || /^http:\/\/127\.0\.0\.1:\d+\//.test(candidate.webContents.getURL()));
    if (!win) return false;
    const bounds = win.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    return bounds.x === area.x && bounds.y === area.y && bounds.width === area.width && bounds.height === area.height;
  })).toBe(true);
  const state = await mainWindowState(app);
  expect(state.fullscreen).toBe(false);
  expect(state.normal).toBe(false);
  return normal;
}

test.describe('window bounds persistence and restoration', () => {
  test('persists displayId on move/resize and restores exact bounds after restart', async ({ app }) => {
    const primary = await app.electron.evaluate(({ screen }) => {
      const display = screen.getPrimaryDisplay();
      return { id: display.id, workArea: display.workArea };
    });
    const width = Math.min(960, primary.workArea.width);
    const height = Math.min(640, primary.workArea.height);
    const target = {
      x: primary.workArea.x + Math.min(60, Math.max(0, primary.workArea.width - width)),
      y: primary.workArea.y + Math.min(48, Math.max(0, primary.workArea.height - height)),
      width,
      height
    };

    await app.electron.evaluate(({ BrowserWindow }, next) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('index.html') || /^http:\/\/127\.0\.0\.1:\d+\//.test(candidate.webContents.getURL()));
      if (!win) throw new Error('main window not found');
      win.setBounds(next);
    }, target);

    await expect.poll(() => readSavedConfig(app.home).windowBounds).toEqual({
      ...target,
      displayId: primary.id
    });

    const appClosed = app.electron.waitForEvent('close');
    await app.electron.evaluate(({ app: electronApp }) => electronApp.quit());
    await appClosed;

    const relaunched = await launchApp(app.home);
    try {
      await expect.poll(() => mainWindowState(relaunched).then((state) => state.bounds)).toEqual(target);
    } finally {
      await closeApp(relaunched.electron);
    }
  });

  test('nudges partly off-screen bounds into work area and relocates missing-display negative bounds to primary', async () => {
    const missingDisplayHome = mkdtempSync(join(tmpdir(), 'zcc-e2e-bounds-missing-'));
    let missingApp: Awaited<ReturnType<typeof launchApp>> | undefined;
    let primary: { id: number; workArea: { x: number; y: number; width: number; height: number } };
    try {
      missingApp = await launchApp(missingDisplayHome, {
        initialConfig: {
          sponsorPromptDismissed: true,
          // Far-negative coordinates stay outside all connected displays even on multi-monitor hosts.
          windowBounds: { x: -40000, y: -40000, width: 960, height: 640, displayId: 999999999 }
        }
      });
      primary = await missingApp.electron.evaluate(({ screen }) => {
        const display = screen.getPrimaryDisplay();
        return { id: display.id, workArea: display.workArea };
      });
      const area = primary.workArea;
      const expectedWidth = Math.min(960, area.width);
      const expectedHeight = Math.min(640, area.height);
      await expect.poll(() => mainWindowState(missingApp!).then((state) => state.bounds)).toEqual({
        x: area.x,
        y: area.y,
        width: expectedWidth,
        height: expectedHeight
      });
    } finally {
      if (missingApp) await closeApp(missingApp.electron);
      rmSync(missingDisplayHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }

    const area = primary.workArea;
    const width = Math.min(960, area.width);
    const height = Math.min(640, area.height);
    const targetY = area.y + Math.min(48, Math.max(0, area.height - height));
    const overhangX = area.x + area.width - Math.floor(width / 2);

    const nudgeHome = mkdtempSync(join(tmpdir(), 'zcc-e2e-bounds-nudge-'));
    let nudgeApp: Awaited<ReturnType<typeof launchApp>> | undefined;
    try {
      nudgeApp = await launchApp(nudgeHome, {
        initialConfig: {
          sponsorPromptDismissed: true,
          windowBounds: { x: overhangX, y: targetY, width, height, displayId: primary.id }
        }
      });
      await expect.poll(() => mainWindowState(nudgeApp!).then((state) => state.bounds)).toEqual({
        x: area.x + area.width - width,
        y: targetY,
        width,
        height
      });
    } finally {
      if (nudgeApp) await closeApp(nudgeApp.electron);
      rmSync(nudgeHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

test.describe('macOS native-window behavior', () => {
  test.skip(!isMacOS, 'macOS native-window behavior');

  test('Option-green maximize is restored after quit', async ({ app }) => {
    await zoomToWorkArea(app);
    const zoomedDisplayId = await app.electron.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('index.html') || /^http:\/\/127\.0\.0\.1:\d+\//.test(candidate.webContents.getURL()));
      if (!win) throw new Error('main window not found');
      return screen.getDisplayMatching(win.getBounds()).id;
    });

    const appClosed = app.electron.waitForEvent('close');
    await app.electron.evaluate(({ app: electronApp }) => electronApp.quit());
    await appClosed;

    expect((readSavedConfig(app.home).windowBounds as { displayId?: number } | undefined)?.displayId).toBe(zoomedDisplayId);

    const relaunched = await launchApp(app.home);
    try {
      await expect.poll(() => mainWindowState(relaunched)).toMatchObject({
        fullscreen: false,
        simpleFullscreen: false,
        maximized: true
      });
    } finally {
      await closeApp(relaunched.electron);
    }
  });

test('Option-green maximize is restored after close and reactivate', async ({ app }) => {
  test.skip(!isMacOS, 'macOS native-window behavior');
  await zoomToWorkArea(app);
  const reopenedPromise = app.electron.waitForEvent('window');
  const windowClosed = app.window.waitForEvent('close');
  await app.electron.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('index.html') || /^http:\/\/127\.0\.0\.1:\d+\//.test(candidate.webContents.getURL()))?.close();
  });
  await windowClosed;
  await app.electron.evaluate(({ app: electronApp }) => electronApp.emit('activate'));
  const reopened = await reopenedPromise;
  await reopened.waitForLoadState('domcontentloaded');

  await expect.poll(() => mainWindowState(app)).toMatchObject({
    normal: false,
    maximized: true
  });
});

test('native fullscreen relaunches as a regular window', async ({ app }) => {
  test.skip(!isMacOS, 'macOS native-window behavior');
  await app.electron.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('index.html') || /^http:\/\/127\.0\.0\.1:\d+\//.test(candidate.webContents.getURL()));
    if (!win) throw new Error('main window not found');
    win.setFullScreen(true);
  });
  await expect.poll(() => mainWindowState(app).then((state) => state.fullscreen)).toBe(true);

  const appClosed = app.electron.waitForEvent('close');
  await app.electron.evaluate(({ app: electronApp }) => electronApp.quit());
  await appClosed;

  const relaunched = await import('./fixtures/app.js').then(({ launchApp }) => launchApp(app.home));
  try {
    await expect.poll(() => mainWindowState(relaunched)).toMatchObject({
      normal: true,
      maximized: false,
      fullscreen: false
    });
  } finally {
    await relaunched.electron.close();
  }
});

});
