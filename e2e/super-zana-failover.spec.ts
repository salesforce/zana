import { writeBotOwnerTestConfig } from './fixtures/app-config.js';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { openContinuityCoordinator } from '../website/connect/continuity-service.mjs';
import type { ContinuityView } from '../plugins/bots/src/continuity-types.js';
import { requestOwner } from '../plugins/bots/src/owner-transport.js';
import { closeApp, expect, launchApp, test, type AppHandle } from './fixtures/app.js';
import { captureElectronScreenshot } from './fixtures/native-screenshot.js';

const exec = promisify(execFile);
const installer = fileURLToPath(new URL('../scripts/continuity-device.mjs', import.meta.url));
const owner = fileURLToPath(new URL('../scripts/bot-owner.mjs', import.meta.url));
const bot = 'zana-assistant';
const laptop = 'Test laptop';
const backup = 'Test backup';

async function rpcRequest(page: Page, method: string, args: Record<string, unknown> = {}) {
  return page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
    data: { method, args: { bot, ...args } }
  });
}

async function rpc<T>(page: Page, method: string): Promise<T> {
  const response = await rpcRequest(page, method);
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).value;
}

async function openZanaSettings(page: Page) {
  await page.getByRole('button', { name: 'Organize bots', exact: true }).click();
  await page.getByRole('dialog', { name: 'Organize bots' }).getByRole('link', { name: 'All bots', exact: true }).click();
  const directory = page.getByRole('navigation', { name: 'Bots', exact: true });
  await directory.getByRole('button').filter({ has: page.getByText('Zana', { exact: true }) }).click();
  const panel = page.locator('.bt-page').filter({ has: page.getByRole('heading', { name: 'Zana', exact: true }) });
  await panel.getByRole('tab', { name: 'Settings', exact: true }).click();
  return panel;
}

function deviceEnv(home: string) {
  return { HOME: home, USERPROFILE: home, ZCC_E2E_HOME: home, ZCC_FAKE_PROVIDER: '1', PATH: process.env.PATH };
}

async function enroll(home: string, grant: { role: string; deviceId: string }) {
  const source = join(home, 'grant.json');
  const checkout = join(home, 'checkout');
  const env = deviceEnv(home);
  await mkdir(checkout, { recursive: true, mode: 0o700 });
  if (grant.role === 'standby') {
    await exec(process.execPath, [owner, 'install', '--project', checkout], { env, timeout: 20_000 });
    writeBotOwnerTestConfig(home);
  }
  await writeFile(source, JSON.stringify(grant), { mode: 0o600, flag: 'wx' });
  try {
    const { stdout } = await exec(process.execPath, [installer, 'install', '--file', source, '--project', checkout], {
      env, timeout: 20_000
    });
    expect(JSON.parse(stdout)).toMatchObject({ installed: true, deviceId: grant.deviceId, role: grant.role, project: true });
  } finally {
    await rm(source, { force: true });
  }
}

const launchLaptop = (home: string) => launchApp(home, {
  e2e: true,
  env: { ZCC_FAKE_PROVIDER: '1', ZCC_FAKE_PERMISSION_MODES: 'all' },
  initialConfig: { sponsorPromptDismissed: true }
});

async function stopOwner(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'exit');
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 24_000);
  try {
    await exit;
  } finally {
    clearTimeout(timer);
  }
}

test('Zana activates failover, mirrors one reminder into Home and returns to laptop scheduling', async ({ home: tempHome }, info) => {
  test.skip(!['darwin', 'linux'].includes(process.platform), 'Device enrollment requires Unix permissions.');
  test.setTimeout(210_000);
  const home = await realpath(tempHome);
  const coordinator = await openContinuityCoordinator({ databaseUrl: join(home, 'continuity.sqlite'), production: false });
  try {
    const [controller] = await coordinator.provision({
      accountId: randomUUID(), url: await coordinator.listen(), names: [laptop, backup]
    });
    await enroll(home, controller);
    const app = await launchLaptop(home);
    const page = app.window;
    const shot = async (filename: string) => {
      if (process.env.ZCC_CAPTURE_SHOTS === '1') {
        await captureElectronScreenshot(app.electron, page, info.outputPath(filename));
      }
    };
    const status = () => rpc<ContinuityView>(page, 'continuityStatus');
    try {
      const panel = await openZanaSettings(page);
      // The built-in bot otherwise uses project-default harness routing, which
      // intentionally only resolves real harnesses.
      const configured = await rpcRequest(page, 'update', { patch: { providerId: 'fake' } });
      expect(configured.ok(), await configured.text()).toBe(true);
      const settings = panel.getByRole('tabpanel', { name: 'Settings', exact: true });
      const enable = settings.getByRole('button', { name: 'Enable failover', exact: true });
      await settings.getByRole('button', { name: 'Refresh failover status', exact: true }).click();
      await expect(enable).toBeEnabled({ timeout: 60_000 });
      const before = await status();
      expect(before).toMatchObject({ installed: true, activated: false, connected: true });
      expect(before.binding).toBeTruthy();
      const forged = await rpcRequest(page, 'desktop.continuityControl', { action: 'activate', binding: before.binding });
      expect(forged.status()).toBe(403);
      expect((await status()).activated).toBe(false);

      await enable.click();
      const confirmation = settings.getByRole('group', { name: 'Confirm activation', exact: true });
      await expect(confirmation).toBeVisible();
      await shot('01-confirm-failover.png');
      await confirmation.getByRole('button', { name: 'Confirm activation', exact: true }).click();
      await expect(settings.getByText(laptop + ' is active', { exact: true })).toBeVisible({ timeout: 45_000 });
      await expect(settings.getByText(backup, { exact: true })).toBeVisible();
      expect(await status()).toMatchObject({ phase: 'active', ownerId: controller.deviceId, active: true });
      await shot('02-failover-active.png');

      await panel.getByRole('tab', { name: 'Monitor', exact: true }).click();
      const monitor = panel.getByRole('tabpanel', { name: 'Monitor', exact: true });
      await expect(monitor.getByText('Failover activated', { exact: false }).first()).toBeVisible();
      const form = monitor.getByRole('form', { name: 'New shared request' });
      await form.getByRole('button', { name: 'Request type' }).click();
      await page.getByRole('option', { name: 'Reminder', exact: true }).click();
      const reminder = 'Review the release checklist';
      await form.getByRole('textbox', { name: 'Reminder text' }).fill(reminder);
      // Round up because the desktop editor uses a minute-resolution local
      // field. The coordinator receives the equivalent UTC millisecond value.
      const runAt = Math.ceil((Date.now() + 25_000) / 60_000) * 60_000;
      const localTime = await page.evaluate(at => {
        const date = new Date(at);
        return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
      }, runAt);
      await form.getByLabel('Run at', { exact: true }).fill(localTime);
      await form.getByRole('button', { name: 'Schedule reminder', exact: true }).click();
      const ledger = monitor.getByRole('region', { name: 'Work across machines', exact: true });
      const entry = ledger.locator('details').filter({ has: page.getByText('Reminder', { exact: true }) });
      await expect(entry.getByText('Queued', { exact: true })).toBeVisible({ timeout: 15_000 });
      expect((await status()).items).toMatchObject([{ kind: 'reminder', message: reminder, runAt, status: 'queued' }]);
      await entry.scrollIntoViewIfNeeded();
      await shot('03-reminder-queued.png');
      await expect(entry.getByText('Completed', { exact: true })).toBeVisible({ timeout: 120_000 });
      await entry.locator('summary').click();
      await expect(entry.getByText('Result', { exact: true })).toBeVisible();
      await shot('04-reminder-completed.png');

      const { threadId } = await rpc<{ threadId: string }>(page, 'openThread');
      const agentPanel = page.getByRole('complementary', { name: 'Agent panel' });
      await panel.getByRole('button', { name: 'Open Home', exact: true }).click();
      const delivered = agentPanel.getByRole('region', { name: 'Bot conversation', exact: true })
        .getByText(reminder, { exact: true });
      await expect(delivered).toBeVisible({ timeout: 30_000 });
      await expect(delivered).toHaveCount(1);
      await shot('05-reminder-in-home.png');
      await agentPanel.getByRole('button', { name: 'Hide right panel', exact: true }).click();

      await panel.getByRole('tab', { name: 'Settings', exact: true }).click();
      await settings.getByRole('button', { name: 'Pause automation', exact: true }).click();
      await settings.getByRole('button', { name: 'Confirm pause', exact: true }).click();
      await expect(settings.getByText('Automation paused', { exact: true })).toBeVisible();
      expect((await status()).paused).toBe(true);
      await settings.getByRole('button', { name: 'Return to laptop only', exact: true }).click();
      await settings.getByRole('button', { name: 'End failover', exact: true }).click();
      await expect(settings.getByText('Laptop only', { exact: true })).toBeVisible({ timeout: 30_000 });
      expect(await status()).toMatchObject({ retired: true, activated: false, ownerId: null });
      await shot('06-laptop-only.png');

      await page.locator('.sidebar--global').getByRole('button', { name: 'Zana', exact: true }).click();
      await expect(page).toHaveURL(new RegExp('/threads/' + threadId + '$'));
      const detail = page.getByTestId('thread-detail');
      const reminderInHome = detail.getByRole('region', { name: 'Bot conversation', exact: true })
        .getByText(reminder, { exact: true });
      await expect(reminderInHome).toHaveCount(1);
      const composer = detail.locator('.thread-command-composer');
      await expect(composer.getByTestId('thread-command-input')).toBeEditable();
      await composer.getByTestId('thread-command-input').fill('Check laptop chat');
      await composer.getByRole('button', { name: 'Send to thread', exact: true }).click();
      await expect(page.getByText('Response to: Check laptop chat', { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(reminderInHome).toHaveCount(1);
    } finally {
      await closeApp(app.electron);
    }
  } finally {
    await coordinator.close();
  }
});

test('a headless backup completes one reminder while Electron is closed and returns control to Zana Home', async ({ home: tempHome }, info) => {
  test.skip(process.env.ZCC_CONTINUITY_RECOVERY !== '1' || !['darwin', 'linux'].includes(process.platform),
    'Requires the opt-in recovery suite and Unix device enrollment.');
  test.setTimeout(300_000);
  const home = await realpath(tempHome);
  // The owner daemon has its own short path for its local control socket.
  const spareHome = await realpath(await mkdtemp(join('/tmp', 'zcc-ha-')));
  let coordinator: Awaited<ReturnType<typeof openContinuityCoordinator>> | undefined;
  let app: AppHandle | undefined;
  let ownerProcess: ChildProcess | undefined;
  try {
    coordinator = await openContinuityCoordinator({ databaseUrl: join(home, 'continuity.sqlite'), production: false, leaseMs: 22_000 });
    const [controller, standby] = await coordinator.provision({
      accountId: randomUUID(), url: await coordinator.listen(), names: [laptop, backup]
    });
    await enroll(home, controller);
    await enroll(spareHome, standby);
    const child = spawn(process.execPath, [owner, 'serve'], { env: deviceEnv(spareHome), stdio: ['ignore', 'pipe', 'pipe'] });
    ownerProcess = child;
    child.stdout.resume();
    child.stderr.resume();
    await expect.poll(async () => {
      const ready = await requestOwner(join(spareHome, '.zcc-bot-owner'), { operator: 'status' }, AbortSignal.timeout(1_200)).catch(() => null);
      return (ready as { status?: string } | null)?.status;
    }, { timeout: 90_000 }).toBe('ready');

    const sessionId = randomUUID();
    const authority = async () => {
      const state = await coordinator!.request(controller.token, {
        op: 'status', assistantId: controller.assistantId, deviceId: controller.deviceId, sessionId
      });
      return {
        ownerId: state.ownerId, epoch: state.epoch, retired: state.retired,
        items: state.items.map(({ id, status }: { id: string; status: string }) => ({ id, status })),
        backupReady: state.devices.find(({ id }: { id: string }) => id === standby.deviceId)?.ready
      };
    };
    await expect.poll(async () => (await authority()).backupReady, { timeout: 30_000 }).toBe(true);
    app = await launchLaptop(home);
    let page = app.window;
    const status = () => rpc<ContinuityView>(page, 'continuityStatus');
    const panel = await openZanaSettings(page);
    const settings = panel.getByRole('tabpanel', { name: 'Settings', exact: true });
    const configured = await rpcRequest(page, 'update', { patch: { providerId: 'fake' } });
    expect(configured.ok(), await configured.text()).toBe(true);
    await settings.getByRole('button', { name: 'Refresh failover status', exact: true }).click();
    await settings.getByRole('button', { name: 'Enable failover', exact: true }).click({ timeout: 60_000 });
    await settings.getByRole('button', { name: 'Confirm activation', exact: true }).click();
    await expect(settings.getByText(laptop + ' is active', { exact: true })).toBeVisible({ timeout: 45_000 });
    const marker = join(home, '.zcc-continuity', 'activation.json');
    expect((await stat(marker)).mode & 0o777).toBe(0o600);
    const activation = await readFile(marker, 'utf8');
    expect(JSON.parse(activation)).toMatchObject({ assistantId: controller.assistantId, deviceId: controller.deviceId });
    await settings.getByRole('button', { name: 'Return policy', exact: true }).click();
    await page.getByRole('option', { name: 'Wait for me', exact: true }).click();
    await settings.getByRole('button', { name: 'Save return policy', exact: true }).click();
    await expect.poll(async () => (await status()).returnMode).toBe('manual');

    const { threadId } = await rpc<{ threadId: string }>(page, 'openThread');
    const primary = () => rpc<{ bot: { instanceId: string; mainThreadId: string } }>(page, 'get');
    const identity = (await primary()).bot.instanceId;
    const active = await authority();
    expect(active.ownerId).toBe(controller.deviceId);
    const reminder = 'Review the checkout while Zana is closed';
    const { binding } = await status();
    const runAt = Date.now() + 35_000;
    const queued = await page.evaluate(input => window.cc.pluginApps.callRpc('bots', 'desktop.continuityControl', input), {
      bot, binding, action: 'submit', kind: 'reminder', requestId: randomUUID(), message: reminder, runAt
    }) as ContinuityView;
    expect(queued.items).toMatchObject([{ kind: 'reminder', status: 'queued', runAt }]);
    const itemId = queued.items[0]!.id;
    await closeApp(app.electron);
    app = undefined;
    expect(Date.now()).toBeLessThan(runAt);
    await expect.poll(authority, { timeout: 95_000, intervals: [500, 1_000] }).toMatchObject({
      ownerId: standby.deviceId, items: [{ id: itemId, status: 'completed' }]
    });
    expect((await authority()).epoch).toBeGreaterThan(active.epoch);

    app = await launchLaptop(home);
    page = app.window;
    const restored = await openZanaSettings(page);
    const restoredSettings = restored.getByRole('tabpanel', { name: 'Settings', exact: true });
    await expect(restoredSettings.getByText(backup + ' is active', { exact: true })).toBeVisible({ timeout: 45_000 });
    expect(await readFile(marker, 'utf8')).toBe(activation);
    expect((await primary()).bot).toMatchObject({ instanceId: identity, mainThreadId: threadId });
    expect(await status()).toMatchObject({
      ownerId: standby.deviceId, active: false, returnMode: 'manual',
      items: [{ id: itemId, deviceId: standby.deviceId, status: 'completed', result: reminder }]
    });
    const screenshot = async (name: string) => {
      if (process.env.ZCC_CAPTURE_SHOTS === '1') {
        await captureElectronScreenshot(app!.electron, page, info.outputPath(name));
      }
    };
    await screenshot('handoff-01-backup-active.png');

    await restored.getByRole('tab', { name: 'Monitor', exact: true }).click();
    const monitor = restored.getByRole('tabpanel', { name: 'Monitor', exact: true });
    const ledger = monitor.getByRole('region', { name: 'Work across machines', exact: true });
    const item = ledger.locator('details');
    await expect(item).toHaveCount(1);
    await expect(item).toContainText(backup);
    await expect(item).toContainText('Completed');
    await item.locator('summary').click();
    await screenshot('handoff-02-backup-monitor.png');

    await restored.getByRole('button', { name: 'Open Home', exact: true }).click();
    const agentPanel = page.getByRole('complementary', { name: 'Agent panel' });
    const post = agentPanel.getByRole('region', { name: 'Bot conversation', exact: true }).getByText(reminder, { exact: true });
    await expect(post).toBeVisible({ timeout: 30_000 });
    await expect(post).toHaveCount(1);
    await screenshot('handoff-03-home.png');
    await agentPanel.getByRole('button', { name: 'Hide right panel', exact: true }).click();
    await monitor.getByRole('button', { name: 'Transfer to ' + laptop, exact: true }).click();
    await monitor.getByRole('button', { name: 'Confirm transfer', exact: true }).click();
    await expect(monitor.getByText(laptop + ' is active', { exact: true })).toBeVisible({ timeout: 60_000 });
    expect(await authority()).toMatchObject({ ownerId: controller.deviceId, items: [{ id: itemId, status: 'completed' }] });
    await restored.getByRole('tab', { name: 'Settings', exact: true }).click();
    await restoredSettings.getByRole('button', { name: 'Pause automation', exact: true }).click();
    await restoredSettings.getByRole('button', { name: 'Confirm pause', exact: true }).click();
    await restoredSettings.getByRole('button', { name: 'Return to laptop only', exact: true }).click();
    await restoredSettings.getByRole('button', { name: 'End failover', exact: true }).click();
    await expect(restoredSettings.getByText('Laptop only', { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await authority()).toMatchObject({ retired: true, ownerId: null, items: [{ id: itemId, status: 'completed' }] });
    await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });

    await page.locator('.sidebar--global').getByRole('button', { name: 'Zana', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/threads/' + threadId + '$'));
    const homeFeed = page.getByTestId('thread-detail').getByRole('region', { name: 'Bot conversation', exact: true });
    await expect(homeFeed.getByText(reminder, { exact: true })).toHaveCount(1);
  } finally {
    if (app) await closeApp(app.electron);
    await stopOwner(ownerProcess);
    await coordinator?.close();
    await rm(spareHome, { recursive: true, force: true, maxRetries: 3 });
  }
});
