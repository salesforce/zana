import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';

// #867: the main window remembers which display it was on, so a zoomed window
// reopens on its own monitor. CI has one display, so this proves the real
// Electron wiring (move -> persisted display -> restore); the multi-display
// selection rules are covered by bounds-state unit tests.

type App = Awaited<ReturnType<typeof launchApp>>;

const mainWindowState = (app: App) => app.electron.evaluate(({ BrowserWindow, screen }) => {
  const win = BrowserWindow.getAllWindows().find(candidate => !candidate.isDestroyed() && candidate.webContents.getURL().startsWith('http://127.0.0.1:'));
  if (!win) throw new Error('Main window not found');
  const display = screen.getDisplayMatching(win.getBounds());
  return {
    maximized: win.isMaximized(),
    fullscreen: win.isFullScreen(),
    normal: win.getNormalBounds(),
    display: { id: display.id, bounds: display.bounds },
    workArea: display.workArea
  };
});

const readConfig = (home: string) => JSON.parse(readFileSync(join(home, '.zcc', 'config.json'), 'utf8'));

for (const maximized of [false, true]) {
  test(`main window persists its display and reopens on it (${maximized ? 'zoomed' : 'windowed'})`, async () => {
    test.skip(maximized && process.platform === 'linux' && !!process.env.CI,
      'Linux CI runs bare Xvfb without a window manager; native maximize is verified on macOS.');
    const home = mkdtempSync(join(tmpdir(), 'zcc-e2e-window-display-'));
    const opts = {
      initialConfig: {
        sponsorPromptDismissed: true,
        windowBounds: { x: 0, y: 0, width: 1000, height: 650 },
        windowMaximized: maximized
      }
    };
    let app: App | undefined;
    try {
      app = await launchApp(home, opts);
      const first = await mainWindowState(app);
      // A move (also fired for a zoomed window) schedules the display write.
      await app.electron.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find(candidate => !candidate.isDestroyed() && candidate.webContents.getURL().startsWith('http://127.0.0.1:'));
        win?.emit('move');
      });
      await expect.poll(() => readConfig(home).windowDisplay, { timeout: 10_000 }).toEqual(first.display);
      await closeApp(app.electron);
      app = undefined;

      // Stale pre-zoom bounds far from any display: the saved display still wins.
      const config = readConfig(home);
      expect(config.windowDisplay).toEqual(first.display);
      app = await launchApp(home, {
        initialConfig: { ...config, windowBounds: { x: -20000, y: -20000, width: 1000, height: 650 } }
      });
      const second = await mainWindowState(app);
      expect(second.display).toEqual(first.display);
      expect(second.maximized).toBe(maximized);
      expect(second.fullscreen).toBe(false);
      expect(second.normal.x).toBeGreaterThanOrEqual(second.workArea.x);
      expect(second.normal.y).toBeGreaterThanOrEqual(second.workArea.y);
      expect(second.normal.x + second.normal.width).toBeLessThanOrEqual(second.workArea.x + second.workArea.width);
    } finally {
      if (app) await closeApp(app.electron);
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

test('a saved display that no longer exists falls back to a visible display', async () => {
  const home = mkdtempSync(join(tmpdir(), 'zcc-e2e-window-display-gone-'));
  let app: App | undefined;
  try {
    app = await launchApp(home, {
      initialConfig: {
        sponsorPromptDismissed: true,
        windowBounds: { x: 100, y: 100, width: 1000, height: 650 },
        windowDisplay: { id: 987654321, bounds: { x: 9000, y: 9000, width: 2560, height: 1440 } }
      }
    });
    const state = await mainWindowState(app);
    expect(state.normal.x).toBeGreaterThanOrEqual(state.workArea.x);
    expect(state.normal.y).toBeGreaterThanOrEqual(state.workArea.y);
  } finally {
    if (app) await closeApp(app.electron);
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
