import { test, expect } from './fixtures/app.js';

test.use({
  initialConfig: { customViewsEnabled: true, defaultThreadProviderId: 'fake', sponsorPromptDismissed: true },
  launchEnv: { ZCC_FAKE_PROVIDER: '1' },
});

test('undoes an Agent proposal in a duplicate View and persists the accepted copy', async ({ app }) => {
  const page = app.window;
  await page.setViewportSize({ width: 1440, height: 900 });
  const switcher = (name: string) => page.locator(`summary[aria-label="View: ${name}"]`);
  await expect(switcher('Engineering')).toBeVisible({ timeout: 30_000 });
  await switcher('Engineering').click();
  await page.getByRole('button', { name: 'Duplicate view', exact: true }).click();
  const layout = page.getByTestId('view-editor-panel-layout');
  const editor = layout.getByRole('region', { name: 'Duplicate view', exact: true });
  const field = editor.getByRole('textbox', { name: 'Name', exact: true });
  const panel = layout.getByTestId('thread-secondary-panel');
  const review = panel.getByRole('region', { name: 'Proposed View changes', exact: true });
  const undo = panel.getByRole('button', { name: 'Undo AI changes', exact: true });
  await expect(field).toHaveValue('Engineering copy');
  await field.fill('My unsaved draft');
  await editor.getByRole('button', { name: 'Customize with AI', exact: true }).click();

  async function proposeRename(request: string) {
    await panel.getByTestId('thread-command-input').fill(request);
    await panel.getByTestId('thread-command-send').click();
    await expect(review).toContainText('Focus desk', { timeout: 30_000 });
    await expect(field).toHaveValue('My unsaved draft');
    await review.getByRole('button', { name: 'Apply to draft', exact: true }).click();
  }

  await proposeRename('Rename this draft to Focus desk. view_draft_fixture:save');
  await expect(field).toHaveValue('Focus desk');
  await undo.click();
  await expect(field).toHaveValue('My unsaved draft');
  await proposeRename('Use the name Focus desk after all. view_draft_fixture:save');
  await editor.getByRole('button', { name: 'Create view', exact: true }).click();
  await expect(switcher('Focus desk')).toBeVisible();
  await page.reload();
  await expect(switcher('Focus desk')).toBeVisible();
  await switcher('Focus desk').click();
  await expect(page.getByRole('button', { name: 'Engineering', exact: true })).toBeVisible();
});
