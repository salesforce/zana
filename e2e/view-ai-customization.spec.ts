import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixtures/app.js';

test('reviews a provider suggestion in the view editor and persists the accepted copy', async ({ app }) => {
  const page = app.window;
  const binary = join(app.home, 'view-customization-provider');
  // Exercise the built renderer, host, prompt service and real child process with a deterministic reply.
  writeFileSync(binary, `#!${process.execPath}
const args = process.argv.slice(2);
const prompt = args.at(-1);
const editingView = prompt.includes('Focus desk') && prompt.includes('Engineering copy') && prompt.includes('destinations');
const toolFlag = args.indexOf('--tools');
if (!editingView || toolFlag === -1 || args[toolFlag + 1] !== '' || !args.includes('--strict-mcp-config')) process.exit(2);
process.stdout.write(JSON.stringify({name:'Focus desk'}));\n`, { mode: 0o700 });
  await page.evaluate(binary => window.cc.config.set({ customViewsEnabled: true, claudeBinary: binary }), binary);
  const switcher = (name: string) => page.locator(`summary[aria-label="View: ${name}"]`);
  await expect(switcher('Engineering')).toBeVisible({ timeout: 30_000 });
  await switcher('Engineering').click();
  await page.getByRole('button', { name: 'Duplicate view' }).click();
  const editor = page.getByRole('dialog', { name: 'Duplicate view' });
  const field = editor.getByRole('textbox', { name: 'Name', exact: true });
  await editor.getByRole('button', { name: 'Customize with AI' }).click();
  await editor.getByRole('textbox', { name: 'What would you like to change?' }).fill('Rename this view to Focus desk.');
  await editor.getByRole('button', { name: 'Suggest changes' }).click();
  await expect(editor.getByRole('list', { name: 'Proposed changes' })).toContainText('Focus desk');
  await expect(field).toHaveValue('Engineering copy');
  await editor.getByRole('button', { name: 'Apply to editor' }).click();
  await expect(field).toHaveValue('Focus desk');
  await editor.getByRole('button', { name: 'Undo AI changes' }).click();
  await expect(field).toHaveValue('Engineering copy');
  await editor.getByRole('button', { name: 'Suggest changes' }).click();
  await editor.getByRole('button', { name: 'Apply to editor' }).click();
  await editor.getByRole('button', { name: 'Create view' }).click();
  await expect(switcher('Focus desk')).toBeVisible();
  await page.reload();
  await expect(switcher('Focus desk')).toBeVisible();
});
