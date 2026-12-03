import { test, expect } from './fixtures/app.js';

test.use({
  initialConfig: { customViewsEnabled: true, defaultThreadProviderId: 'fake', sponsorPromptDismissed: true },
  launchEnv: { ZCC_FAKE_PROVIDER: '1' },
});

test('the View editor agent proposes changes to the current draft and Save alone commits them', async ({ app }) => {
  const page = app.window;
  await page.setViewportSize({ width: 1440, height: 900 });
  const switcher = page.locator('.work-mode-switch > summary:visible').first();
  await expect(switcher).toHaveAccessibleName('View: Engineering');
  await page.getByTestId('nav-inbox').click();
  await expect(page).toHaveURL(/\/inbox(?:[?#]|$)/);
  const inboxUrl = page.url();
  const layout = page.getByTestId('view-editor-panel-layout');
  const editor = layout.getByRole('region', { name: 'Customize view', exact: true });
  const field = editor.getByRole('textbox', { name: 'Name', exact: true });
  const launcher = editor.getByRole('button', { name: 'Customize with AI', exact: true });
  const panel = layout.getByTestId('thread-secondary-panel');
  const chat = panel.getByTestId('panel-agent-tab-chat');
  const review = panel.getByRole('region', { name: 'Proposed View changes', exact: true });
  const savedName = () => page.evaluate(async () =>
    (await window.cc.config.get()).viewProfilePreferences?.entries?.engineering?.name ?? 'Engineering'
  );

  async function openEditor() {
    await switcher.click();
    await page.getByRole('button', { name: 'Customize view', exact: true }).click();
    await expect(page.locator('main.shell-main')).toHaveAttribute('data-view-editor-open', 'true');
    await expect(editor.getByRole('heading', { name: 'Customize view', level: 1 })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Customize view', exact: true })).toHaveCount(0);
    await expect(page).toHaveURL(inboxUrl);
  }

  async function askAgent(request: string, name: string) {
    await launcher.click();
    await expect(panel).toBeVisible();
    await expect(editor.getByRole('textbox', { name: 'What would you like to change?' })).toHaveCount(0);
    const send = panel.getByTestId('thread-command-send');
    await panel.getByTestId('thread-command-input').fill(request);
    await expect(send).toBeEnabled();
    await send.click();
    await expect(chat).toBeVisible();
    await expect(chat.getByTestId('thread-user-text').last()).toHaveText(request);
    await expect(review).toContainText(name, { timeout: 30_000 });
  }

  await openEditor();
  await expect(panel).toHaveCount(0);
  await expect(field).toHaveValue('Engineering');
  await field.fill('My unsaved draft');
  const renameRequest = 'Suggest a better name. view_draft_fixture:save';
  await askAgent(renameRequest, 'Focus desk');
  await panel.getByTestId('thread-secondary-new-tab').click();
  await expect(panel.getByTestId('thread-new-tab-page')).toBeVisible();
  await launcher.click();
  await expect(chat.getByTestId('thread-user-text').last()).toHaveText(renameRequest);
  await panel.getByTestId('thread-secondary-hide').click();
  await expect(panel).toHaveCount(0);
  await launcher.click();
  await expect(chat.getByTestId('thread-user-text').last()).toHaveText(renameRequest);
  await expect(field).toHaveValue('My unsaved draft');
  await review.getByRole('button', { name: 'Apply to draft', exact: true }).click();
  await expect(field).toHaveValue('Focus desk');
  expect(await savedName()).toBe('Engineering');
  await editor.getByRole('button', { name: 'Save view', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page).toHaveURL(inboxUrl);
  await expect(switcher).toHaveAccessibleName('View: Focus desk');
  await expect.poll(savedName).toBe('Focus desk');

  await openEditor();
  await expect(review).toHaveCount(0);
  await askAgent('Suggest a temporary rename. view_draft_fixture:cancel', 'Discarded desk');
  await expect(field).toHaveValue('Focus desk');
  await review.getByRole('button', { name: 'Apply to draft', exact: true }).click();
  await expect(field).toHaveValue('Discarded desk');
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(layout).toHaveCount(0);
  await expect(page).toHaveURL(inboxUrl);
  await expect(switcher).toHaveAccessibleName('View: Focus desk');
  expect(await savedName()).toBe('Focus desk');
});
