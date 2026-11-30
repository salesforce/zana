import { captureElectronScreenshot } from './fixtures/native-screenshot.js';
import { moreControls, selectTitlebarControl } from './fixtures/titlebar-controls.js';
import { test, expect } from './fixtures/app.js';

test.use({ e2e: true, tutorialDiscovery: true, launchEnv: { ZCC_E2E_HELP_VIDEOS_ORIGIN: 'http://127.0.0.1:9/' },
  initialConfig: { sponsorPromptDismissed: true, walkthroughCompleted: true, setupDismissed: true } });

test.describe('after upgrade setup', () => {
  test.use({ initialConfig: { onboarding: { version: 2, audience: 'general',
    steps: { harness: 'todo', workplace: 'skipped', bundle: 'skipped', advanced: 'done' } }, sponsorPromptDismissed: true,
    walkthroughCompleted: true, setupDismissed: true } });

  test('waits for onboarding, plays tutorials with hints off, and retires the invitation', async ({ app }, testInfo) => {
    const page = app.window;
    const hint = page.getByRole('region', { name: 'Discover video tutorials' });
    const setup = page.getByRole('complementary', { name: 'Set up Zana', exact: true });
    await expect(setup).toBeVisible();
    await expect(hint).toHaveCount(0);
    await page.evaluate(() => { localStorage.setItem('zcc.contextualHelp.enabled', '0'); window.dispatchEvent(new Event('zcc-prefs')); });
    await setup.getByRole('button', { name: 'Skip for now', exact: true }).click();
    await expect(setup).toBeHidden({ timeout: 15_000 });
    await expect(hint).toBeVisible();
    await captureElectronScreenshot(app.electron, page, testInfo.outputPath('tutorial-discovery.png'));
    const help = page.getByTestId('titlebar-help-toggle');
    await expect(help).not.toHaveClass(/is-active/);
    await hint.getByRole('button', { name: 'Watch tutorials' }).click();
    const library = page.getByRole('dialog', { name: 'Video tutorials', exact: true });
    await expect(hint).toHaveCount(0);
    await expect(library).toBeVisible();
    const player = library.getByTestId('help-video-player');
    await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(.2);
    await library.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(moreControls(page)).toBeFocused();
    await page.reload();
    await expect(moreControls(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('zcc.helpVideos.discoveryDismissed'))).toBe('1');
    await expect(hint).toHaveCount(0);
    await selectTitlebarControl(page, help);
    await expect(page.getByRole('dialog', { name: 'Help', exact: true })).toContainText('Video tutorials');
  });
});

test('dismisses without stealing focus and keeps tutorials in Help after reload', async ({ app }) => {
  const page = app.window;
  const help = page.getByTestId('titlebar-help-toggle');
  const hint = page.getByRole('region', { name: 'Discover video tutorials' });
  await expect(hint).toBeVisible();
  expect(await hint.evaluate(node => node.contains(document.activeElement))).toBe(false);
  const nativeWindow = await app.electron.browserWindow(page);
  await nativeWindow.evaluate(win => { win.focus(); win.webContents.focus(); });
  await hint.getByRole('button', { name: 'Not now' }).focus();
  await page.keyboard.press('Escape');
  await expect(hint).toHaveCount(0);
  await expect(moreControls(page)).toBeFocused();
  await page.reload();
  await expect(moreControls(page)).toBeVisible();
  await expect(hint).toHaveCount(0);
  await selectTitlebarControl(page, help);
  await page.getByRole('button', { name: 'All videos', exact: false }).click();
  await expect(page.getByTestId('help-video-library')).toBeVisible();
});
