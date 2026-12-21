import { test, expect } from './fixtures/app.js';

test('Squad retention round-trips through the built Electron Team editor', async ({ app }) => {
  const window = app.window;
  await window.evaluate(async () => {
    const result = await window.cc.teams.save({
      id: 'e2e-retention-squad', name: 'E2E Retention Squad',
      orchestratorPersonaId: 'builtin:orchestrator',
      slots: [{ personaId: 'builtin:orchestrator' }]
    });
    if (!result.ok) throw new Error(result.message);
  });
  await window.getByRole('link', { name: 'Settings', exact: true }).click();
  await window.getByTestId('settings-nav-squads').click();
  await window.getByRole('button', { name: 'Open E2E Retention Squad' }).click();
  const advanced = window.getByRole('dialog', { name: 'E2E Retention Squad' }).getByTestId('team-advanced-summary');
  await advanced.click();
  const autonomy = window.getByRole('button', { name: 'Squad autonomy', exact: true });
  await autonomy.click();
  await window.getByRole('option', { name: 'Supervised', exact: true }).click();
  const checkbox = window.getByRole('checkbox', { name: 'Keep orchestrator running after completion' });
  await expect(checkbox).not.toBeChecked();

  for (const retain of [true, false]) {
    await checkbox.setChecked(retain);
    await window.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(window.getByRole('dialog', { name: 'E2E Retention Squad' })).toBeHidden();
    await expect.poll(() => window.evaluate(async () => {
      const teams = await window.cc.teams.list();
      return teams.find((team) => team.id === 'e2e-retention-squad')?.retainOrchestrator;
    })).toBe(retain);
    await window.getByRole('button', { name: 'Open E2E Retention Squad' }).click();
    await advanced.click();
    await expect(autonomy).toContainText('Supervised');
    await expect(checkbox).toBeChecked({ checked: retain });
  }
});

test('Squad map edits the same roster and persists worker options', async ({ app }) => {
  const window = app.window;
  await window.evaluate(async () => {
    const result = await window.cc.teams.save({
      id: 'e2e-map-squad', name: 'E2E Map Squad', transport: 'CLI',
      orchestratorPersonaId: 'builtin:orchestrator',
      slots: [
        { personaId: 'builtin:orchestrator' },
        { personaId: 'builtin:software-engineer', label: 'Engineer' },
        { personaId: 'builtin:reviewer', label: 'Reviewer' }
      ]
    });
    if (!result.ok) throw new Error(result.message);
  });
  await window.getByRole('link', { name: 'Settings', exact: true }).click();
  await window.getByTestId('settings-nav-squads').click();
  const open = window.getByRole('button', { name: 'Open E2E Map Squad' });
  const editor = window.getByRole('dialog', { name: 'E2E Map Squad' });
  const showMap = editor.getByRole('button', { name: 'Map', exact: true });
  const reviewer = editor.getByRole('button', { name: /^Reviewer/i });
  await open.click();
  await showMap.click();
  await reviewer.click();
  await editor.getByRole('button', { name: 'Add one worker' }).click();
  await editor.getByLabel('Start when needed').check();
  await editor.getByLabel('Fresh session per unit').check();
  await expect(editor.getByText('2 at launch · 2 on demand')).toBeVisible();
  await editor.getByRole('button', { name: 'Roster', exact: true }).click();
  await expect(editor.getByLabel('Tab count').last()).toHaveValue('2');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  await open.click();
  await showMap.click();
  await reviewer.click();
  await expect(editor.getByLabel('Start when needed')).toBeChecked();
  await expect(editor.getByLabel('Fresh session per unit')).toBeChecked();
  await expect(reviewer).toContainText('× 2');
});
