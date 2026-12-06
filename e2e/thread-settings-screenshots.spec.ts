import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { test, expect } from './fixtures/app.js';
import { chooseMode, policyStatus, script, seedApproval, startThread, stubFullAccessDialog } from './fixtures/thread-settings-helpers.js';

// zana#772 visual capture of each permission-policy state. Opt-in only: ZCC_CAPTURE_SHOTS=1.
// PNGs go to $ZCC_THREAD_STORAGE/772-shots (else <tmpdir>/zana-772-shots) and are attached to the report.
// ZCC_SHOT_THEME=light captures the light theme (files get a -light suffix).
const shotTheme = process.env.ZCC_SHOT_THEME === 'light' ? 'light' : 'dark';
test.skip(process.env.ZCC_CAPTURE_SHOTS !== '1', 'screenshot capture is opt-in (ZCC_CAPTURE_SHOTS=1)');
test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1', ZCC_FAKE_PERMISSION_MODES: 'all' }, initialConfig: { sponsorPromptDismissed: true, ...(shotTheme === 'light' ? { theme: 'light' as const } : {}) } });

const shotDir = process.env.ZCC_THREAD_STORAGE ? join(process.env.ZCC_THREAD_STORAGE, '772-shots') : join(tmpdir(), 'zana-772-shots');

async function shot(window: Page, testInfo: TestInfo, name: string) {
  mkdirSync(shotDir, { recursive: true });
  const path = join(shotDir, `${name}${shotTheme === 'light' ? '-light' : ''}.png`);
  await window.screenshot({ path });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

test.beforeEach(({ app }) => {
  mkdirSync(join(app.home, '.zcc'), { recursive: true });
});

const openMenu = async (window: Page) => {
  const menu = window.getByTestId('composer-settings-menu');
  if (!(await menu.isVisible())) await window.getByTestId('thread-detail').getByTestId('composer-settings-pill').click();
  await expect(menu).toBeVisible();
};

test('idle: picker open on a running thread', async ({ app }, testInfo) => {
  await startThread(app.window, app.home, 'shot-idle');
  await openMenu(app.window);
  await shot(app.window, testInfo, '01-idle-menu-open');
});

test('applying', async ({ app }, testInfo) => {
  const { window, home } = app;
  await startThread(window, home, 'shot-applying');
  const release = join(home, 'release-settings');
  rmSync(release, { force: true });
  script(home, { outcome: 'applied', holdUntilFile: release });
  await chooseMode(window, 'Approve for me');
  await expect(policyStatus(window)).toContainText('Waiting for the provider to confirm');
  await shot(window, testInfo, '02-applying-status');
  await openMenu(window);
  await shot(window, testInfo, '02-applying-menu-disabled');
  await window.keyboard.press('Escape');
  appendFileSync(release, '');
});

test('applied', async ({ app }, testInfo) => {
  const { window, home } = app;
  await startThread(window, home, 'shot-applied');
  script(home, { outcome: 'applied' });
  await chooseMode(window, 'Approve for me');
  await expect(window.getByTestId('thread-detail').getByTestId('composer-settings-pill')).toBeVisible();
  await window.waitForTimeout(400);
  await shot(window, testInfo, '03-applied');
  await openMenu(window);
  await shot(window, testInfo, '03-applied-menu');
});

test('applied-next-turn fallback (unsupported provider)', async ({ app }, testInfo) => {
  const { window, home } = app;
  await startThread(window, home, 'shot-fallback');
  script(home, { outcome: 'unsupported' });
  await chooseMode(window, 'Approve for me');
  await expect(policyStatus(window)).toContainText('applies on your next message');
  await shot(window, testInfo, '04-next-message-fallback');
});

test('applied-next-turn (agent narrowing)', async ({ app }, testInfo) => {
  const { window, home } = app;
  await startThread(window, home, 'shot-next-turn');
  script(home, { outcome: 'applied-next-turn' });
  await chooseMode(window, 'Approve for me');
  await expect(policyStatus(window)).toContainText('Takes effect at the next turn.');
  await shot(window, testInfo, '05-applied-next-turn');
});

test('cancelled approval after widening to Full (post-confirm)', async ({ app }, testInfo) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'shot-cancelled');
  await seedApproval(window, home, id);
  await shot(window, testInfo, '06-approval-pending');
  script(home, { outcome: 'applied', cancelledRequestIds: ['settings-approval-1'] });
  await stubFullAccessDialog(app, 1);
  await chooseMode(window, 'Full');
  await expect(policyStatus(window)).toContainText('1 pending approval was cancelled');
  await shot(window, testInfo, '06-cancelled-approval');
});

test('failed / cannot change now', async ({ app }, testInfo) => {
  const { window, home } = app;
  await startThread(window, home, 'shot-failed');
  script(home, { outcome: 'failed', reason: 'provider refused' });
  await chooseMode(window, 'Approve for me');
  await expect(window.getByTestId('permission-policy-error')).toBeVisible();
  await shot(window, testInfo, '07-failed');
});

test('restart-required card', async ({ app }, testInfo) => {
  const { window, home } = app;
  await startThread(window, home, 'shot-restart');
  script(home, { outcome: 'restart-required', reason: 'needs restart' });
  await chooseMode(window, 'Approve for me');
  await expect(window.getByTestId('permission-policy-action-restart')).toBeVisible();
  await shot(window, testInfo, '08-restart-required');
  await window.getByTestId('permission-policy-action-restart').click();
  await expect(window.getByTestId('permission-policy-confirm')).toBeVisible();
  await shot(window, testInfo, '08-restart-confirm');
});

test('next-message fallback with an approval pending (A5)', async ({ app }, testInfo) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'shot-fallback-pending');
  await seedApproval(window, home, id);
  script(home, { outcome: 'unsupported' });
  await chooseMode(window, 'Approve for me');
  await expect(policyStatus(window)).toContainText('Answer the pending approval first');
  await shot(window, testInfo, '04b-resolve-approval-first');
});

test('narrowing that stops the step (A8)', async ({ app }, testInfo) => {
  const { window, home } = app;
  await startThread(window, home, 'shot-interrupted');
  script(home, { outcome: 'applied' });
  await chooseMode(window, 'Approve for me');
  await window.waitForTimeout(400);
  script(home, { outcome: 'applied', interrupted: true });
  await chooseMode(window, 'Edits');
  await expect(policyStatus(window)).toContainText('Current step stopped');
  await shot(window, testInfo, '10-interrupted-narrowing');
});

test('host ceiling blocks widening (A11)', async ({ app }, testInfo) => {
  const { window, home } = app;
  await startThread(window, home, 'shot-ceiling');
  const auth = JSON.parse(readFileSync(join(home, '.zcc', 'auth.json'), 'utf8'));
  await window.evaluate(async (hostId) => {
    const response = await fetch(`/api/v1/hosts/${hostId}/permission-ceiling`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ maxPermissionMode: 'accept-edits' })
    });
    if (!response.ok) throw new Error(await response.text());
  }, auth.hostId as string);
  script(home, { outcome: 'applied' });
  await chooseMode(window, 'Approve for me');
  await expect(policyStatus(window)).toContainText('This host allows up to');
  await shot(window, testInfo, '11-ceiling');
});

test('Settings > Composer > Default permissions copy (A14)', async ({ app }, testInfo) => {
  const { window } = app;
  await window.getByRole('link', { name: 'Settings', exact: true }).click();
  await window.getByTestId('settings-nav-composer').click();
  await expect(window.getByText('Applies to new threads only', { exact: false })).toBeVisible();
  await shot(window, testInfo, '14-settings-default-permissions');
});

// A2/A3: the Full Access confirm is a native main-process dialog (D7), so a page screenshot cannot see it.
// Wrap the real showMessageBox, record and assert its exact copy while it is up (macOS), then abort it.
test('Full Access native confirm dialog (A2)', async ({ app }, testInfo) => {
  test.skip(process.platform !== 'darwin', 'native dialog capture uses macOS screencapture');
  const { window, home, electron } = app;
  const { id } = await startThread(window, home, 'shot-native-confirm');
  await seedApproval(window, home, id);
  await electron.evaluate(({ dialog }) => {
    const root = globalThis as typeof globalThis & { __zccShotDialog?: { options: unknown } };
    const real = dialog.showMessageBox.bind(dialog) as (...a: unknown[]) => Promise<unknown>;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = (args.length === 2 ? args[1] : args[0]) as Record<string, unknown>;
      root.__zccShotDialog = { options: JSON.parse(JSON.stringify(options)) };
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 6_000);
      const next = { ...options, signal: controller.signal };
      return real(...(args.length === 2 ? [args[0], next] : [next])).catch(() => ({ response: 0, checkboxChecked: false }));
    }) as typeof dialog.showMessageBox;
  });
  script(home, { outcome: 'applied' });
  const pick = chooseMode(window, 'Full');
  await expect.poll(() => electron.evaluate(() => Boolean((globalThis as { __zccShotDialog?: unknown }).__zccShotDialog))).toBe(true);
  await window.waitForTimeout(1_200);
  mkdirSync(shotDir, { recursive: true });
  // The exact copy is always recorded and asserted; the picture needs macOS Screen Recording permission.
  const recorded = await electron.evaluate(() => (globalThis as { __zccShotDialog?: { options: unknown } }).__zccShotDialog?.options) as Record<string, unknown>;
  writeFileSync(join(shotDir, '02-full-access-native-dialog.json'), JSON.stringify(recorded, null, 2));
  expect(recorded).toMatchObject({ message: 'Switch to Full Access?', buttons: ['Cancel', 'Switch to Full Access'], defaultId: 0, cancelId: 0 });
  expect(String(recorded.detail)).toContain('The approval waiting now will be cancelled.');
  // No screen capture: it would grab the whole desktop, not just the dialog. The look of the real
  // dialog is a "go look" item for the person running the pass.
  await pick.catch(() => undefined);
});

test('offline host', async ({ app }, testInfo) => {
  const { window, home } = app;
  await startThread(window, home, 'shot-offline');
  script(home, { outcome: 'offline' });
  await chooseMode(window, 'Approve for me');
  await expect(window.getByTestId('permission-policy-error')).toContainText('Host is offline or updating');
  await shot(window, testInfo, '09-offline');
});
