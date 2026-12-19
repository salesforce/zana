import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixtures/app.js';
import {
  createJobTeamContext, initSquadRepo, jobTeamFailure, launchSquadFixture,
  squadNowReceipt, squadTerminal, teardownJobTeam
} from './sdk/job-team-scenario.js';

test.use({
  e2e: true,
  initialConfig: { teamJobLaunchEnabled: true, sponsorPromptDismissed: true, tmuxScope: 'off', autoRenameTabs: false },
  launchEnv: { ZCC_EXECUTION_STORE: 'json' }
});

test('completed Squad offers follow-up on demand and protects unsaved work', async ({ app, home }) => {
  test.setTimeout(180_000);
  const ctx = createJobTeamContext(app, { tmpPrefix: 'squad-follow-up-', root: home, scenario: 'unattended' });
  const page = ctx.window;
  try {
    initSquadRepo(ctx);
    const title = 'Follow-up fixture';
    const projectId = await launchSquadFixture(ctx, [{ label: 'follow', input: {
      mode: 'now', title, launchOptions: { worktree: true, onComplete: 'leave' }
    } }]);
    const receipt = await squadNowReceipt(ctx, 'follow');
    expect((await squadTerminal(ctx, 'follow')).state).toBe('COMPLETED');
    const unsaved = join(receipt.path!, 'unsaved.txt');
    writeFileSync(unsaved, 'keep me');
    const owner = page.getByRole('dialog', { name: /^Agent / }).first();
    if (await owner.isVisible()) await owner.getByRole('button', { name: 'Close' }).click();
    await page.getByTestId('nav-agents').or(page.getByTestId('project-nav-agents')).click();
    await page.getByRole('button', { name: 'Squads view' }).click();
    await page.locator('.squad-filter-tile[data-status="done"]').click();
    await page.getByRole('button', { name: 'Open Squad details for ' + title }).click();
    const details = page.getByLabel('Squad details', { exact: true });
    await expect(details.getByLabel('Run outcome')).toBeVisible();
    const draft = details.getByLabel('Follow-up agent instruction');
    await expect(draft).toHaveCount(0);
    await details.getByRole('button', { name: 'Follow up' }).click();
    await expect(draft).toBeFocused();
    const notes = join(home, 'Review notes.md');
    writeFileSync(notes, 'Summarize the changes.');
    await draft.fill('Compare the changes with the review notes.');
    // Native disk-backed files exercise the Electron pathForFile bridge.
    await draft.scrollIntoViewIfNeeded();
    const box = (await draft.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    try {
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
        await cdp.send('Input.dispatchDragEvent', {
          type, x: box.x + box.width / 2, y: box.y + box.height / 2,
          data: { items: [], files: [notes, unsaved], dragOperationsMask: 1 }
        });
      }
    } finally {
      await cdp.detach();
    }
    const attachment = details.getByRole('button', { name: 'Remove Review notes.md' });
    await expect(attachment).toBeVisible();
    await details.getByRole('button', { name: 'Remove unsaved.txt' }).click();
    await draft.press('Escape');
    await details.getByRole('button', { name: 'Manage' }).click();
    await page.getByRole('button', { name: 'Delete worktree…' }).click();
    await page.getByRole('button', { name: 'Delete worktree', exact: true }).click();
    // Terminal teardown may advance the version after opening details. A stale
    // confirmation must require the operator to inspect and confirm again.
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('alert')).toBeVisible();
    if (/run changed|changed state/i.test(await dialog.getByRole('alert').innerText())) {
      await dialog.getByRole('button', { name: 'Delete worktree…' }).click();
      await dialog.getByRole('button', { name: 'Delete worktree', exact: true }).click();
    }
    await expect(dialog.getByRole('alert')).toContainText('uncommitted changes');
    await page.getByRole('button', { name: 'Force delete…' }).click();
    await expect(page.getByRole('button', { name: 'Force delete worktree' })).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(existsSync(unsaved)).toBe(true);
    await details.getByRole('button', { name: 'Resume draft' }).click();
    await expect(draft).toHaveValue('Compare the changes with the review notes.');
    await expect(attachment).toBeVisible();
    await expect(details.getByRole('button', { name: 'Remove unsaved.txt' })).toHaveCount(0);
    await details.getByRole('button', { name: 'Start agent' }).click();
    await expect.poll(() => page.evaluate(async ({ projectId, executionId }) =>
      (await window.cc.executionBoard.snapshot(projectId, executionId))?.execution.retainedWorktree?.followUpActive,
    { projectId, executionId: receipt.executionId }), { timeout: 20_000 }).toBe(true);
    await expect(details.getByText('Worktree in use')).toBeVisible();
    await expect(details.getByRole('button', { name: 'Manage' })).toHaveCount(0);
  } catch (error) { throw jobTeamFailure(ctx, error); }
  finally { await teardownJobTeam(ctx); }
});
