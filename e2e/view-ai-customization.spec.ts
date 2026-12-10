import { test, expect } from './fixtures/app.js';

test.use({
  launchEnv: { ZCC_FAKE_PROVIDER: '1' },
  initialConfig: { customViewsEnabled: true, sponsorPromptDismissed: true },
});

test('reviews a thread proposal beside the View editor and persists the accepted copy', async ({ app }) => {
  const page = app.window;
  await page.setViewportSize({ width: 1360, height: 900 });
  const switcher = (name: string) => page.locator(`summary[aria-label="View: ${name}"]`);
  await expect(switcher('Engineering')).toBeVisible({ timeout: 30_000 });
  await switcher('Engineering').click();
  await page.getByRole('button', { name: 'Duplicate view' }).click();
  const editor = page.getByRole('region', { name: 'Duplicate view' });
  const field = editor.getByRole('textbox', { name: 'Name', exact: true });
  const assistant = editor.getByTestId('thread-secondary-panel');
  await expect(page.getByRole('main').getByRole('region', { name: 'Duplicate view' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Duplicate view' })).toHaveCount(0);
  await expect(assistant).toBeHidden();
  await editor.getByRole('button', { name: 'Customize with AI' }).click();
  await expect(assistant).toBeVisible();
  const fieldBounds = await field.boundingBox();
  const assistantBounds = await assistant.boundingBox();
  expect(fieldBounds!.x + fieldBounds!.width).toBeLessThan(assistantBounds!.x);
  const resize = (await assistant.getByRole('separator', { name: 'Resize right panel' }).boundingBox())!;
  await page.mouse.move(resize.x + 3, resize.y + 100);
  await page.mouse.down();
  await page.mouse.move(resize.x - 70, resize.y + 100, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await assistant.boundingBox())!.width).toBeGreaterThan(assistantBounds!.width);
  const instruction = assistant.getByTestId('thread-command-input');
  await instruction.fill('Rename this view to Focus desk.');
  await assistant.getByTestId('thread-secondary-hide').click();
  await expect(assistant).toBeHidden();
  await editor.getByRole('button', { name: 'Customize with AI' }).click();
  await expect(instruction).toHaveText('Rename this view to Focus desk.');
  await assistant.getByTestId('thread-command-send').click();
  await expect(assistant.getByTestId('panel-agent-tab-chat')).toBeVisible();
  await expect(assistant.getByText('Here is the update I suggest.', { exact: true })).toBeVisible();
  await expect(assistant.getByText(/Current View inventory/)).toHaveCount(0);
  const suggestion = assistant.getByRole('article').filter({ hasText: 'Here is the update I suggest.' });
  const review = suggestion.getByTestId('thread-chat-message-action-review-view-changes');
  await suggestion.hover();
  await review.click();
  await expect(assistant.getByRole('list', { name: 'Proposed changes' })).toContainText('Focus desk');
  await expect(field).toHaveValue('Engineering copy');
  await editor.getByRole('button', { name: 'Apply to editor' }).click();
  await expect(field).toHaveValue('Focus desk');
  await editor.getByRole('button', { name: 'Undo AI changes' }).click();
  await expect(field).toHaveValue('Engineering copy');
  await suggestion.hover();
  await review.click();
  await editor.getByRole('button', { name: 'Apply to editor' }).click();
  await editor.getByRole('button', { name: 'Create view' }).click();
  await expect(switcher('Focus desk')).toBeVisible();
  await page.reload();
  await expect(switcher('Focus desk')).toBeVisible();
});

test('keeps View editor actions below the settings pane as the AI panel opens and maximizes', async ({ app }) => {
  const page = app.window;
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.locator('.titlebar').getByLabel('View: Default', { exact: true }).click();
  await page.getByRole('button', { name: 'Customize view', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Customize view', exact: true });
  const save = editor.getByRole('button', { name: 'Save view', exact: true });
  const cancel = editor.getByRole('button', { name: 'Cancel', exact: true });
  const assistant = editor.getByTestId('thread-secondary-panel');
  const toggle = editor.getByRole('button', { name: 'Customize with AI' });
  await expect(save).toBeVisible();
  const unsplitSave = (await save.boundingBox())!;

  await toggle.click();
  await expect(assistant).toBeVisible();
  const panel = (await assistant.boundingBox())!;
  for (const control of [save, cancel]) {
    const bounds = (await control.boundingBox())!;
    expect(bounds.x + bounds.width).toBeLessThan(panel.x);
  }
  expect(panel.y + panel.height).toBeGreaterThan((await save.boundingBox())!.y);

  const maximize = assistant.getByTestId('thread-secondary-maximize');
  await maximize.click();
  await expect(save).toBeHidden();
  await expect(cancel).toBeHidden();
  await maximize.click();
  await expect(save).toBeVisible();

  await assistant.getByTestId('thread-secondary-hide').click();
  await expect(assistant).toBeHidden();
  await expect(save).toBeVisible();
  expect(Math.abs((await save.boundingBox())!.x - unsplitSave.x)).toBeLessThan(2);
});
