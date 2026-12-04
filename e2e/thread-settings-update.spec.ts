import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixtures/app.js';
import { nativeDialogCalls } from './sdk/native-dialog.js';
import { APPROVAL_ID, chooseMode, logRows, policyStatus, readPolicy, script, seedApproval, startThread, stubFullAccessDialog } from './fixtures/thread-settings-helpers.js';
import type { FakeThreadSettingsScenario } from '../apps/host-daemon/src/fake-runtime.js';

// zana#772: changing the permission policy of an existing thread without a prompt.
// The fake provider's answer to `thread/settings` is scripted per test through
// `$HOME/.zcc/fake-thread-settings.json` (apps/host-daemon/src/fake-runtime.ts); everything
// else (UI -> Electron main proof -> server route -> host command -> provider -> UI) is real.
test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1', ZCC_FAKE_PERMISSION_MODES: 'all' }, initialConfig: { sponsorPromptDismissed: true } });


test.beforeEach(({ app }) => {
  mkdirSync(join(app.home, '.zcc'), { recursive: true });
});


test('widening to Full with an approval pending cancels exactly that approval and the host gets the full policy', async ({ app }) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'widen-project');
  const interactionId = await seedApproval(window, home, id);
  script(home, { outcome: 'applied', cancelledRequestIds: [APPROVAL_ID] });
  await stubFullAccessDialog(app, 1);
  await chooseMode(window, 'Full');
  // One prompt only: the native dialog, no in-app confirm card.
  await expect(window.getByTestId('permission-policy-confirm')).toHaveCount(0);
  await expect.poll(() => nativeDialogCalls(app.electron)).toEqual([expect.objectContaining({
    message: 'Switch to Full Access?', buttons: ['Cancel', 'Switch to Full Access'], defaultId: 0, cancelId: 0
  })]);
  await expect(window.getByTestId('permission-policy-status')).toContainText('1 pending approval was cancelled');
  await expect.poll(() => readPolicy(window, id)).toMatchObject({ applied: 'full', requested: 'full', status: 'applied' });
  // Provider-observed policy: the host sent the whole option set, not just a mode.
  expect(logRows(home).find((row) => row.event === 'settings')).toMatchObject({ threadId: id, mode: 'full', fromMode: 'accept-edits' });
  // The approval row is settled (deny/cancel), not left waiting.
  await expect.poll(() => window.evaluate(async ({ threadId, interactionId }) => {
    const response = await fetch(`/api/v1/threads/${threadId}/interactions/${interactionId}`);
    if (!response.ok) return `http-${response.status}`;
    const body = await response.json();
    return (body.interaction ?? body).status as string;
  }, { threadId: id, interactionId })).not.toBe('pending');
});

test('cancelling the native Full Access prompt changes nothing and shows no error', async ({ app }) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'cancel-full-project');
  await stubFullAccessDialog(app, 0);
  await chooseMode(window, 'Full');
  await expect.poll(async () => (await nativeDialogCalls(app.electron)).length).toBe(1);
  await expect(window.getByTestId('permission-policy-error')).toHaveCount(0);
  expect(logRows(home).filter((row) => row.event === 'settings')).toHaveLength(0);
  const policy = await readPolicy(window, id);
  expect(policy?.applied ?? 'accept-edits').toBe('accept-edits');
  expect(policy?.status ?? 'applied').not.toBe('applying');
});

test('a message after the change runs under the acknowledged mode', async ({ app }) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'inherit-project');
  script(home, { outcome: 'applied' });
  await chooseMode(window, 'Approve for me');
  await expect.poll(() => readPolicy(window, id)).toMatchObject({ applied: 'auto', status: 'applied' });
  const composer = window.getByTestId('thread-detail').locator('.thread-command-composer');
  await composer.getByTestId('thread-command-input').fill('report_execution_snapshot after change');
  await composer.getByTestId('thread-command-input').press('Enter');
  await expect(window.getByTestId('thread-timeline')).toContainText('"permissionMode":"auto"');
});

test('downgrade reports the stopped step', async ({ app }) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'narrow-project');
  script(home, { outcome: 'applied' });
  await chooseMode(window, 'Approve for me');
  await expect.poll(() => readPolicy(window, id)).toMatchObject({ applied: 'auto' });
  script(home, { outcome: 'applied', interrupted: true });
  await chooseMode(window, 'Edits');
  await expect(window.getByTestId('permission-policy-status')).toContainText('Current step stopped');
  await expect.poll(() => readPolicy(window, id)).toMatchObject({ applied: 'accept-edits', status: 'applied' });
});

for (const [label, scenario] of [
  ['provider without threadSettings', { outcome: 'unsupported' }],
  ['old host answering unknown_command', { outcome: 'unknown-command' }]
] as Array<[string, FakeThreadSettingsScenario]>) {
  test(`${label} falls back to "Applies on your next message"`, async ({ app }) => {
    const { window, home } = app;
    const { id } = await startThread(window, home, `fallback-${scenario.outcome}`);
    script(home, scenario);
    await chooseMode(window, 'Approve for me');
    await expect(policyStatus(window)).toContainText('applies on your next message');
    // No row is written for a fallback (G2), so the next send is not a mode mismatch.
    expect(await readPolicy(window, id)).toBeNull();
  });

  test(`${label} with an approval pending asks to resolve it first`, async ({ app }) => {
    const { window, home } = app;
    const { id } = await startThread(window, home, `fallback-pending-${scenario.outcome}`);
    await seedApproval(window, home, id);
    script(home, scenario);
    await chooseMode(window, 'Approve for me');
    await expect(policyStatus(window)).toContainText('Answer the pending approval first');
  });
}

test('agent narrowing result applies on the next turn', async ({ app }) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'next-turn-project');
  script(home, { outcome: 'applied-next-turn' });
  await chooseMode(window, 'Approve for me');
  await expect(policyStatus(window)).toContainText('Takes effect at the next turn.');
  await expect.poll(() => readPolicy(window, id)).toMatchObject({ status: 'applied-next-turn' });
});

test('offline host is reported and nothing is retried', async ({ app }) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'offline-project');
  script(home, { outcome: 'offline' });
  await chooseMode(window, 'Approve for me');
  await expect(window.getByTestId('permission-policy-error')).toContainText('Host is offline or updating');
  await window.waitForTimeout(500);
  expect(logRows(home).filter((row) => row.event === 'settings' && row.threadId === id)).toHaveLength(1);
});

test('the host ceiling blocks widening before the provider is asked', async ({ app }) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'ceiling-project');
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
  expect(logRows(home).filter((row) => row.event === 'settings' && row.threadId === id)).toHaveLength(0);
});

test('a change during applying disables the picker; a message sent meanwhile is held, then runs under the new mode', async ({ app }) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'applying-project');
  const release = join(home, 'release-settings');
  rmSync(release, { force: true });
  script(home, { outcome: 'applied', holdUntilFile: release });
  await chooseMode(window, 'Approve for me');
  await expect(policyStatus(window)).toContainText('Waiting for the provider to confirm');
  await window.getByTestId('thread-detail').getByTestId('composer-settings-pill').click();
  const menu = window.getByTestId('composer-settings-menu');
  await expect(menu.getByRole('radiogroup', { name: 'Permission mode' }).getByRole('radio', { name: 'Edits' })).toHaveAttribute('aria-disabled', 'true');
  await expect(window.getByTestId('composer-settings-permission-status')).toHaveText('Applying…');
  await window.keyboard.press('Escape');
  const composer = window.getByTestId('thread-detail').locator('.thread-command-composer');
  await composer.getByTestId('thread-command-input').fill('report_execution_snapshot held send');
  await composer.getByTestId('thread-command-input').press('Enter');
  await expect(window.getByTestId('thread-timeline')).not.toContainText('Execution snapshot', { timeout: 1_500 });
  appendFileSync(release, '');
  await expect.poll(() => readPolicy(window, id)).toMatchObject({ applied: 'auto', status: 'applied' });
  await expect(window.getByTestId('thread-timeline')).toContainText('"permissionMode":"auto"');
});

test('two windows show the same applied state', async ({ app }) => {
  const { window, home } = app;
  const { id } = await startThread(window, home, 'two-windows-project');
  const opened = app.electron.waitForEvent('window', { predicate: (page) => !page.url().startsWith('devtools:'), timeout: 15_000 });
  await window.evaluate(() => window.cc.windows.openNew());
  const second = await opened;
  await second.waitForLoadState('domcontentloaded');
  await second.goto(window.url());
  script(home, { outcome: 'applied' });
  await chooseMode(window, 'Approve for me');
  await expect.poll(() => readPolicy(window, id)).toMatchObject({ applied: 'auto', status: 'applied' });
  // The second window renders the same acknowledged mode in its own picker.
  await expect(second.getByTestId('thread-detail')).toBeVisible({ timeout: 30_000 });
  await second.getByTestId('thread-detail').getByTestId('composer-settings-pill').click();
  await expect(second.getByTestId('composer-settings-menu').getByRole('radiogroup', { name: 'Permission mode' }).getByRole('radio', { name: 'Approve for me' }))
    .toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });
});

test.describe('restart-class change through IPC to UI', () => {
  // "Restart and apply" stops the thread first, so the host holds no live session when the
  // settings command arrives and the server records `applied-next-turn`; the next message spawns
  // the child under the new mode. The fake's `restart-child` scenario is therefore not reachable
  // from this flow (see report), and the spawn itself is covered by the other fake-provider specs.
  test('restart-required: Restart and apply stops the thread and the next message runs under the new mode', async ({ app }) => {
    const { window, home } = app;
    const { id } = await startThread(window, home, 'restart-ok-project');
    script(home, { outcome: 'restart-required', reason: 'needs restart' });
    await chooseMode(window, 'Approve for me');
    await expect(window.getByTestId('permission-policy-action-restart')).toBeVisible();
    await window.getByTestId('permission-policy-action-restart').click();
    await expect(window.getByTestId('permission-policy-confirm')).toHaveAttribute('data-kind', 'restart');
    await window.getByTestId('permission-policy-confirm-ok').click();
    await expect.poll(async () => (await readPolicy(window, id))?.applied).toBe('auto');
    const composer = window.getByTestId('thread-detail').locator('.thread-command-composer');
    await composer.getByTestId('thread-command-input').fill('report_execution_snapshot after restart');
    await composer.getByTestId('thread-command-input').press('Enter');
    await expect(window.getByTestId('thread-timeline')).toContainText('"permissionMode":"auto"');
  });

  test('restart into Full Access asks once: the native confirmation carries over to Restart and apply', async ({ app }) => {
    const { window, home } = app;
    const { id } = await startThread(window, home, 'restart-full-once-project');
    script(home, { outcome: 'restart-required', reason: 'needs restart' });
    await stubFullAccessDialog(app, 1);
    await chooseMode(window, 'Full');
    await expect(window.getByTestId('permission-policy-action-restart')).toBeVisible();
    await window.getByTestId('permission-policy-action-restart').click();
    await window.getByTestId('permission-policy-confirm-ok').click();
    await expect.poll(async () => (await readPolicy(window, id))?.applied).toBe('full');
    expect(await nativeDialogCalls(app.electron)).toHaveLength(1);
  });

  test('restart into Full Access: declining the native prompt stops nothing', async ({ app }) => {
    const { window, home } = app;
    const { id } = await startThread(window, home, 'restart-full-decline-project');
    script(home, { outcome: 'restart-required', reason: 'needs restart' });
    await stubFullAccessDialog(app, 0);
    await chooseMode(window, 'Full');
    await window.waitForTimeout(500);
    expect(await nativeDialogCalls(app.electron)).toHaveLength(1);
    expect(logRows(home).filter((row) => row.event === 'settings' && row.threadId === id)).toHaveLength(0);
    const status = await window.evaluate(async (threadId) => (await (await fetch(`/api/v1/threads/${threadId}`)).json()).thread.status as string, id);
    expect(status).not.toBe('stopped');
  });

  test('failure: a provider failure leaves the old mode and offers a retry', async ({ app }) => {
    const { window, home } = app;
    const { id } = await startThread(window, home, 'restart-fail-project');
    script(home, { outcome: 'failed', reason: 'provider refused' });
    await chooseMode(window, 'Approve for me');
    await expect(window.getByTestId('permission-policy-error')).toBeVisible();
    await expect(window.getByTestId('permission-policy-action-retry')).toBeVisible();
    expect(await readPolicy(window, id)).not.toMatchObject({ applied: 'auto' });
  });
});
