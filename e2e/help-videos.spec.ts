import { captureElectronScreenshot } from './fixtures/native-screenshot.js';
import { moreControls, selectTitlebarControl } from './fixtures/titlebar-controls.js';
import { test, expect } from './fixtures/app.js';

test.use({ e2e: true, launchEnv: { ZCC_E2E_HELP_VIDEOS_ORIGIN: 'http://127.0.0.1:9/' }, initialConfig: { sponsorPromptDismissed: true, walkthroughCompleted: true } });

test('the title-bar Help menu keeps page hints and plays the bundled video catalogue', async ({ app }, testInfo) => {
  const page = app.window;
  const nativeWindow = await app.electron.browserWindow(page);
  await nativeWindow.evaluate((win) => { win.focus(); win.webContents.focus(); });
  const help = page.getByTestId('titlebar-help-toggle');
  await expect(help).toHaveClass(/is-active/);
  await selectTitlebarControl(page, help);
  const menu = page.getByRole('dialog', { name: 'Help' });
  await expect(menu.getByRole('switch', { name: /Page hints/ })).toHaveAttribute('aria-checked', 'true');
  const gettingStarted = menu.getByRole('button', { name: 'Getting started, 2 videos' });
  const highlights = menu.getByRole('button', { name: 'What’s new · 2.3.0, 1 video' });
  await expect(gettingStarted).toHaveAttribute('aria-expanded', 'false');
  await expect(menu.getByRole('button', { name: /^Play / })).toHaveCount(0);
  await captureElectronScreenshot(app.electron, page, testInfo.outputPath('help-menu.png'));
  await gettingStarted.focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('.help-menu-category-toggle').nth(1)).toBeFocused();
  await highlights.focus();
  await page.keyboard.press('Enter');
  await expect(highlights).toHaveAttribute('aria-expanded', 'true');
  await gettingStarted.click();
  await expect(highlights).toHaveAttribute('aria-expanded', 'false');
  await expect(gettingStarted).toHaveAttribute('aria-expanded', 'true');
  await gettingStarted.focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: 'Play Your first project in 30 seconds, 0:34' })).toBeFocused();

  // The repository seam is offline; the shipped media stays on the app origin.
  const origin = new URL(page.url()).origin;
  await menu.getByRole('button', { name: 'Play Your first project in 30 seconds, 0:34' }).click();
  await expect(menu).toHaveCount(0);
  const library = page.getByTestId('help-video-library');
  const video = library.getByTestId('help-video-player');
  await expect(video).toHaveAttribute('aria-label', 'Your first project in 30 seconds');
  // Let the player select its bundled fallback after the offline catalogue request.
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(.2);
  for (const [selector, type] of [['source', 'video/mp4'], ['track', 'text/vtt']] as const) {
    const url = await video.locator(selector).getAttribute('src');
    expect(new URL(url!, page.url()).origin).toBe(origin);
    const response = await page.request.get(new URL(url!, page.url()).href);
    expect(response.status(), new URL(response.url()).pathname).toBe(200);
    expect(response.headers()['content-type']).toContain(type);
  }
  expect(await video.evaluate((node: HTMLVideoElement) => node.duration)).toBeCloseTo(33.5, 0);
  expect(await video.evaluate((node: HTMLVideoElement) => node.error)).toBeNull();

  // Near the end the clip counts as watched, and that survives a reload.
  await video.evaluate((node: HTMLVideoElement) => { node.currentTime = 32; });
  await expect(library.getByRole('button', { name: /Your first project/ })).toContainText('Watched');
  await captureElectronScreenshot(app.electron, page, testInfo.outputPath('help-video-library.png'));

  await library.getByRole('button', { name: /How to use a Squad/ }).click();
  await expect(video).toHaveAttribute('aria-label', 'How to use a Squad');
  const squadSource = await video.locator('source').getAttribute('src');
  expect(new URL(squadSource!, page.url()).origin).toBe(origin);
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => ({
    hasMetadata: node.readyState > 0, networkState: node.networkState,
    currentSrc: node.currentSrc, error: node.error?.message ?? null
  })), { timeout: 10_000 }).toMatchObject({ hasMetadata: true });
  await library.getByRole('button', { name: /Use Zana everywhere/ }).click();
  await expect(video).toHaveAttribute('aria-label', 'Use Zana everywhere');
  expect(await video.evaluate((node: HTMLVideoElement) => node.muted)).toBe(false);

  // Wait for the final clip, including an offline fallback, before entering
  // fullscreen. The fallback replaces the video element.
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThan(0);
  // HTML video fullscreen has its own events; it need not enter native window
  // fullscreen. Observe the exact renderer window, including on macOS.
  await nativeWindow.evaluate((win) => {
    // A hidden macOS fixture cannot receive focus from a native Spaces transition.
    // Keep HTML fullscreen on the renderer in this isolated test window.
    if (process.platform === 'darwin' && !win.isVisible()) win.setFullScreenable(false);
    win.once('enter-html-full-screen', () => Reflect.set(win, 'helpEnteredFullscreen', true));
    win.once('leave-html-full-screen', () => Reflect.set(win, 'helpLeftFullscreen', true));
  });
  await library.getByRole('button', { name: 'Full screen' }).click();
  await expect.poll(() => nativeWindow.evaluate((win) => Reflect.get(win, 'helpEnteredFullscreen'))).toBe(true);
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute('data-testid') ?? null)).toBe('help-video-player');
  await page.evaluate(() => { void document.exitFullscreen(); });
  await expect.poll(() => nativeWindow.evaluate((win) => Reflect.get(win, 'helpLeftFullscreen'))).toBe(true);
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
  await expect(library).toBeVisible();
  // fullscreenElement clears before fullscreenchange restores focus. Wait for
  // that handler so Chromium's video controls do not consume the next Escape.
  await expect(library.getByRole('button', { name: 'Full screen' })).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);

  await page.keyboard.press('Escape');
  await expect(library).toHaveCount(0);
  await expect(moreControls(page)).toBeFocused();

  await page.reload();
  await selectTitlebarControl(page, help);
  await expect(gettingStarted).toHaveAttribute('aria-expanded', 'false');
  await gettingStarted.click();
  await expect(menu.getByRole('button', { name: 'Play Your first project in 30 seconds, 0:34, watched' })).toBeVisible();
  await menu.getByRole('button', { name: 'Replay walkthrough' }).click();
  const tour = page.getByTestId('walkthrough-dialog');
  await expect(tour).toHaveAttribute('data-walkthrough-step', 'intro');
  await tour.getByRole('button', { name: /Skip/ }).click();
  await expect(help).toHaveClass(/is-active/);
});
