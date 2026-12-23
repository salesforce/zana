import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures/app.js';

test.use({ e2e: true, initialConfig: { sponsorPromptDismissed: true }, launchEnv: { ZCC_FAKE_PROVIDER: '1' } });

test('Quick Open and @ share a live search worker and open the latest large-project result', async ({ app, home }) => {
  const { window } = app;
  const root = join(home, 'quick-open-index');
  const source = join(root, 'src');
  mkdirSync(source, { recursive: true });
  for (let i = 0; i < 550; i++) {
    writeFileSync(join(source, `module-${i}.ts`), 'export {};\n');
  }
  writeFileSync(join(source, 'needle.ts'), 'export const indexedNeedle = true;\n');
  writeFileSync(join(source, 'final.ts'), 'export const latestSelection = true;\n');
  await window.evaluate(async path => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
  }, root);

  const heading = window.getByTestId('sidebar-projects-heading');
  if (await heading.getAttribute('aria-expanded') === 'false') await heading.click();
  await window.getByRole('button', { name: 'Open quick-open-index', exact: true }).click();
  await window.getByTestId('project-nav-explorer').focus();
  await window.keyboard.press('ControlOrMeta+e');
  const quick = window.getByRole('textbox', { name: 'Find file in quick-open-index' });
  await expect(quick).toBeFocused();
  await quick.fill('s/needle');
  await expect(window.locator('.palette-item .palette-label')).toHaveText(['src/needle.ts']);
  // Catch a broken worker bundle even when the synchronous fallback succeeds.
  const workers = () => window.workers().filter(worker => worker.url().includes('file-search'));
  await expect.poll(() => workers().length).toBe(1);
  const original = workers()[0];
  await quick.press('Escape');
  await quick.press('Escape');
  await expect(quick).toHaveCount(0);

  await window.keyboard.press('ControlOrMeta+p');
  const palette = window.getByRole('combobox', { name: 'Search commands and destinations' });
  await palette.fill('@src/needle');
  await expect(window.getByRole('option', { name: 'src/needle.ts' })).toBeVisible();
  expect(workers()[0]).toBe(original);
  await palette.fill('@src/module');
  await palette.fill('@src/final');
  await palette.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect(window.locator('.explorer-viewer-monaco .monaco-editor')).toContainText('latestSelection');
});
