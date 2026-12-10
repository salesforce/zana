import { test, expect, dismissConsentOverlays } from './fixtures/app.js';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expectPicklistValue } from './fixtures/picklist.js';
import { expectComposerSetting } from './fixtures/composer-settings.js';

test.use({
  launchEnv: { ZCC_FAKE_PROVIDER: '1' },
  initialConfig: { sponsorPromptDismissed: true }
});

for (const surface of ['home', 'dialog'] as const) {
  test(`${surface} keeps the latest draft through CLI Agent, Modern, and Squad switches`, async ({ app }) => {
    const { window } = app;
    await dismissConsentOverlays(window);
    await window.getByTestId('nav-home').click();
    if (surface === 'dialog') {
      await window.getByTestId('nav-agents').click();
      await window.getByTestId('agents-board-new-thread').click();
    }
    const composer = surface === 'dialog' ? window.getByTestId('launch-modal') : window.locator('.home-agent-composer');
    const modes = composer.getByRole('group', { name: 'Launch mode' });
    await modes.getByRole('button', { name: 'CLI Agent', exact: true }).click();
    const cli = composer.getByTestId('legacy-agent-command-input');
    await cli.fill('Keep this draft');
    await cli.press('Shift+Enter');
    await cli.pressSequentially('and this second line');
    const original = await cli.innerText();
    await modes.getByRole('button', { name: 'Modern', exact: true }).click();
    const modern = composer.getByTestId('thread-command-input');
    await expect.poll(() => modern.innerText()).toBe(original);
    await modern.fill('Edited in Modern');
    await modes.getByRole('button', { name: 'Squad', exact: true }).click();
    const squad = composer.getByTestId('team-command-input');
    await expect(squad).toHaveText('Edited in Modern');
    await squad.fill('Edited in Squad');
    await modes.getByRole('button', { name: 'CLI Agent', exact: true }).click();
    await expect(cli).toHaveText('Edited in Squad');
    // Exercise the editor's deletion transaction; an empty fill can bypass it on Linux.
    await cli.press('ControlOrMeta+A');
    await cli.press('Backspace');
    await expect(cli).toHaveText('');
    await modes.getByRole('button', { name: 'Modern', exact: true }).click();
    await expect(modern).toHaveText('');
  });
}

async function expectPermissionFor(window: Page, mode: string, permission: 'auto' | 'full') {
  if (mode === 'Modern') {
    await expectComposerSetting(window, window, 'permission', permission === 'auto' ? 'Approve for me' : 'Full Access');
  } else {
    await expectPicklistValue(window.getByRole('button', { name: 'Permission mode', exact: true }), permission);
  }
}

test('Both agent composers use the default permission setting', async ({ app }) => {
  const { window, home } = app;
  const binary = join(home, 'composer-claude');
  writeFileSync(binary, '#!/bin/sh\nprintf "2.1.220 (Claude Code)\\n"\n');
  chmodSync(binary, 0o755);
  await window.evaluate(async (claudeBinary) => {
    await window.cc.config.set({ claudeBinary, defaultHarness: 'claude', defaultThreadProviderId: 'claude-code' });
    await window.cc.harness.verify();
  }, binary);
  await dismissConsentOverlays(window);
  await window.getByTestId('nav-home').click();
  const modes = window.getByRole('group', { name: 'Launch mode' });
  for (const mode of ['Modern', 'CLI Agent']) {
    await modes.getByRole('button', { name: mode, exact: true }).click();
    await window.getByTestId('model-reasoning-picker-trigger').click();
    await window.getByTestId('model-reasoning-provider-claude-code').click();
    await window.getByTestId('model-reasoning-picker-trigger').click();
    await expectPermissionFor(window, mode, 'auto');
  }
  // Settings → Composer → Default permissions applies to both agent composers.
  const chooseDefault = async (option: RegExp) => {
    await window.getByRole('link', { name: 'Settings', exact: true }).click();
    await window.getByTestId('settings-nav-composer').click();
    await window.getByRole('button', { name: 'Default permissions', exact: true }).click();
    await window.getByRole('option', { name: option }).click();
    await window.reload();
    await window.getByRole('link', { name: 'Back to app' }).click();
    await window.getByTestId('nav-home').click();
  };
  await chooseDefault(/^Full Access/);
  for (const mode of ['CLI Agent', 'Modern']) {
    await modes.getByRole('button', { name: mode, exact: true }).click();
    await expectPermissionFor(window, mode, 'full');
  }
  await chooseDefault(/^Keep existing defaults/);
  for (const mode of ['Modern', 'CLI Agent']) {
    await modes.getByRole('button', { name: mode, exact: true }).click();
    await expectPermissionFor(window, mode, 'auto');
  }
});
