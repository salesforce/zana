import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixtures/app.js';

// Sends nothing to Codex: without a login the host refuses before any request, and the later
// login is only used to check that Codex becomes selectable.
test('Codex runs background prompts only with a Codex login', async ({ app, home }) => {
  const { window } = app;
  const codexStatus = () => window.evaluate(async () =>
    (await window.cc.llmPrompts.providers()).find((provider) => provider.id === 'codex'));

  await expect.poll(codexStatus, { timeout: 30_000 }).toEqual({ id: 'codex', available: false, reason: 'no-login' });
  const result = await window.evaluate(async () => {
    const entry = (await window.cc.llmPrompts.list()).find((prompt) => prompt.id === 'builtin:tab-namer')!;
    await window.cc.llmPrompts.save({ ...entry, provider: 'codex' });
    const run = await window.cc.llmPrompts.test(entry.id, { prompt: 'Fix the login redirect' });
    await window.cc.llmPrompts.delete(entry.id);
    return run;
  });
  expect(result).toMatchObject({ ok: false, provider: 'codex', model: 'gpt-5.4-mini' });
  expect(result.error).toContain('No Codex login found');

  await window.getByRole('link', { name: 'Settings' }).click();
  await window.locator('.settings-section-item').filter({ hasText: 'Prompts' }).click();
  const picker = window.getByRole('button', { name: 'Provider', exact: true });
  await picker.click();
  const options = window.getByRole('listbox', { name: 'Provider' });
  await expect(options.getByRole('option', { name: /^Codex login — no Codex login found/ })).toBeDisabled();
  await expect(options.getByRole('option', { name: /^OpenCode — not available/ })).toBeDisabled();
  await expect(options.getByRole('option', { name: /^Antigravity — not available/ })).toBeDisabled();
  await window.keyboard.press('Escape');

  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(join(home, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'fixture' }));
  await expect.poll(codexStatus).toEqual({ id: 'codex', available: true });
  // Settings stayed open: reopening the picker is enough to notice the login.
  await picker.click();
  await options.getByRole('option', { name: 'Codex login', exact: true }).click();
  await window.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => window.evaluate(async () =>
    (await window.cc.llmPrompts.list()).some((prompt) => prompt.source === 'user' && prompt.provider === 'codex'))).toBe(true);
});
