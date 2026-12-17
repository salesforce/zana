/**
 * #1180 through the built app: a Stop whose worker session close can never be verified answers
 * CANCEL_INCOMPLETE and leaves the run unstopped; the operator-forced Stop (API and the "Force stop"
 * button) abandons the unverifiable session, lands the run STOPPED and keeps the worker session and
 * the Squad worktree.
 *
 * Needs the build-gated fault `ZCC_TEST_FAULT=team-close-unverifiable` (apps/desktop/src/test-faults.ts),
 * which exists only in builds made by `pnpm test:e2e` (ZCC_E2E_BUILD=1). Run it with
 * `pnpm test:e2e -- e2e/job-team-force-stop.spec.ts`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/app.js';
import {
  createJobTeamContext, findJobExecutionId, jobTeamFailure, launchSquadFixture, teardownJobTeam, type JobTeamContext
} from './sdk/job-team-scenario.js';

test.use({
  e2e: true,
  initialConfig: { teamJobLaunchEnabled: true, sponsorPromptDismissed: true, tmuxScope: 'off' },
  launchEnv: {
    ZCC_TEST_FAULT: 'team-close-unverifiable',
    ZCC_WORK_CLAIM_LEASE_MS: '60000', ZCC_EXECUTION_RECONCILE_INTERVAL_MS: '60000'
  }
});
test.setTimeout(180_000);
// CI's affected-boundary shards reuse a production artifact; the dedicated test-fault job covers this spec.
test.skip(process.env.ZCC_E2E_BUILD !== '1', 'needs a `pnpm test:e2e` build with test faults compiled in');

const runState = (window: Page, projectId: string, executionId: string) =>
  window.evaluate(async ({ projectId, executionId }) => {
    const snap = await window.cc.executionBoard.snapshot(projectId, executionId, 0);
    return { state: snap?.execution.state ?? 'missing', version: snap?.execution.stateVersion ?? 0, worktree: snap?.execution.retainedWorktree?.path ?? '' };
  }, { projectId, executionId });

const workerSessionIds = (window: Page, projectId: string, executionId: string) =>
  window.evaluate(async ({ projectId, executionId }) =>
    (await window.cc.terminals.list(projectId))
      .filter((s) => s.cohort?.executionId === executionId && s.cohort.role === 'worker').map((s) => s.id),
  { projectId, executionId });

async function startRun(ctx: JobTeamContext, title: string, opts: { idleDeadlineMs?: number } = {}) {
  // Squad worktree isolation needs a real repository with a commit.
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ctx.projectDir });
  writeFileSync(join(ctx.projectDir, 'README.md'), 'Force stop fixture\n');
  git('init', '-b', 'main');
  git('add', 'README.md');
  git('-c', 'user.name=Force Stop E2E', '-c', 'user.email=force-stop@example.test', 'commit', '-m', 'Fixture setup');
  // Squad launches take their idle deadline from this setting (floor 60s); set before launch so the policy carries it.
  if (opts.idleDeadlineMs) await ctx.window.evaluate((ms) => window.cc.config.set({ autonomousTimeoutMs: ms }), opts.idleDeadlineMs);
  const projectId = await launchSquadFixture(ctx, [{ label: 'force', input: { mode: 'now', title } }], { teamExtra: { worktreeIsolation: true } });
  const executionId = await findJobExecutionId(ctx.window, projectId, title);
  await expect.poll(async () => (await workerSessionIds(ctx.window, projectId, executionId)).length, { timeout: 60_000, intervals: [250] }).toBeGreaterThan(0);
  // Reconcile and worker progress still advance stateVersion while the run settles (STARTING -> RUNNING, first
  // checkpoint writes), so a version read before that races the Stop. Wait until the version holds still.
  let last = { state: '', version: -1 };
  let stableSince = Date.now();
  await expect.poll(async () => {
    const now = await runState(ctx.window, projectId, executionId);
    if (now.state !== last.state || now.version !== last.version) { last = { state: now.state, version: now.version }; stableSince = Date.now(); }
    return now.state !== 'STARTING' && Date.now() - stableSince >= 1500;
  }, { timeout: 60_000, intervals: [250] }).toBe(true);
  return { projectId, executionId };
}

const stop = (window: Page, a: { projectId: string; executionId: string; version: number; force?: boolean }) =>
  window.evaluate(({ projectId, executionId, version, force }) =>
    force === undefined ? window.cc.executionBoard.stop(projectId, executionId, version) : window.cc.executionBoard.stop(projectId, executionId, version, force), a);

/**
 * Stop as an operator does: the version comes from the latest snapshot, and a stale-version CONFLICT (the run
 * advanced between the read and the click) is answered by re-reading and stopping again, as the UI's re-click does.
 * Any other outcome, including CANCEL_INCOMPLETE, is returned untouched.
 */
async function stopFresh(window: Page, projectId: string, executionId: string, force?: boolean) {
  let result = await stop(window, { projectId, executionId, version: (await runState(window, projectId, executionId)).version, force });
  for (let attempt = 0; attempt < 5 && !result.ok && (result as { code?: string }).code === 'CONFLICT'; attempt += 1) {
    result = await stop(window, { projectId, executionId, version: (await runState(window, projectId, executionId)).version, force });
  }
  return result;
}

test('a Stop that cannot verify the worker close is CANCEL_INCOMPLETE; a forced Stop lands STOPPED and keeps the worker and worktree', async ({ app }) => {
  const ctx = createJobTeamContext(app, { tmpPrefix: 'force-stop-api-', scenario: 'stalled-worker' });
  const { window } = ctx;
  try {
    const { projectId, executionId } = await startRun(ctx, 'Force stop API run');
    const workersBefore = await workerSessionIds(window, projectId, executionId);

    const plain = await stopFresh(window, projectId, executionId);
    expect(plain.ok, JSON.stringify(plain)).toBe(false);
    expect((plain as { code?: string }).code).toBe('CANCEL_INCOMPLETE');
    expect((await runState(window, projectId, executionId)).state).not.toBe('STOPPED');

    const forced = await stopFresh(window, projectId, executionId, true);
    expect(forced.ok, JSON.stringify(forced)).toBe(true);
    await expect.poll(async () => (await runState(window, projectId, executionId)).state, { timeout: 30_000 }).toBe('STOPPED');

    // Nothing is deleted: the abandoned worker session and the Squad worktree remain.
    expect(await workerSessionIds(window, projectId, executionId)).toEqual(expect.arrayContaining(workersBefore));
    const after = await runState(window, projectId, executionId);
    expect(after.worktree, 'the stopped run retains its Squad worktree').not.toBe('');
    expect(existsSync(after.worktree), 'the Squad worktree is kept').toBe(true);
  } catch (error) { throw jobTeamFailure(ctx, error); }
  finally { await teardownJobTeam(ctx); }
});

test('the Force stop button appears after CANCEL_INCOMPLETE and, once confirmed, lands the run STOPPED', async ({ app }) => {
  const ctx = createJobTeamContext(app, { tmpPrefix: 'force-stop-ui-', scenario: 'stalled-worker' });
  const { window } = ctx;
  try {
    const { projectId, executionId } = await startRun(ctx, 'Force stop UI run');
    await window.getByTestId('nav-agents').or(window.getByTestId('project-nav-agents')).click();
    await window.locator('.agent-card').filter({ hasText: 'Force stop UI run' }).first().click();
    const details = window.getByLabel('Squad details');
    await expect(details.getByTestId('execution-run-state')).toBeVisible({ timeout: 15_000 });
    await expect(details.getByTestId('execution-stop-incomplete')).toHaveCount(0);

    await expect(details.getByText('Write output').first()).toBeVisible({ timeout: 15_000 });
    const alert = details.getByTestId('execution-stop-incomplete');
    // The panel can remount while its first snapshot loads and drop a click's result, so repeat the Stop until the alert shows.
    await expect(async () => {
      const stopButton = details.getByRole('button', { name: 'Stop run…', exact: true });
      await expect(stopButton).toBeEnabled();
      if (!(await alert.count())) {
        await stopButton.click();
        await window.getByRole('dialog', { name: 'Stop this Squad run?' }).getByRole('button', { name: 'Stop run', exact: true }).click();
      }
      await expect(alert).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 45_000 });
    expect((await runState(window, projectId, executionId)).state).not.toBe('STOPPED');

    window.once('dialog', (dialog) => void dialog.accept());
    await alert.getByRole('button', { name: 'Force stop', exact: true }).click();
    await expect.poll(async () => (await runState(window, projectId, executionId)).state, { timeout: 30_000 }).toBe('STOPPED');
    await expect(details.getByTestId('execution-run-state')).toHaveText(/Stopped/i, { timeout: 15_000 });
    await expect(details.getByTestId('execution-stop-incomplete')).toHaveCount(0);
  } catch (error) { throw jobTeamFailure(ctx, error); }
  finally { await teardownJobTeam(ctx); }
});

test('a run the idle deadline already STOPPED still answers CANCEL_INCOMPLETE to Stop; a forced Stop finishes the teardown and keeps the worker and worktree', async ({ app }) => {
  test.setTimeout(300_000);
  const ctx = createJobTeamContext(app, { tmpPrefix: 'force-stop-deadline-', scenario: 'stalled-worker' });
  const { window } = ctx;
  try {
    // 60s is the smallest idle deadline the setting accepts; the stalled worker makes no progress, so the run times out.
    const { projectId, executionId } = await startRun(ctx, 'Force stop deadline run', { idleDeadlineMs: 60_000 });
    const workersBefore = await workerSessionIds(window, projectId, executionId);
    expect(workersBefore.length).toBeGreaterThan(0);

    // The deadline path writes STOPPED first, then its non-forced teardown gives up on the unverifiable session.
    await expect.poll(async () => (await runState(window, projectId, executionId)).state, { timeout: 150_000, intervals: [1_000] }).toBe('STOPPED');
    expect(await workerSessionIds(window, projectId, executionId)).toEqual(expect.arrayContaining(workersBefore));

    const plain = await stopFresh(window, projectId, executionId);
    expect(plain.ok, JSON.stringify(plain)).toBe(false);
    expect((plain as { code?: string }).code).toBe('CANCEL_INCOMPLETE');
    expect((plain as { code?: string }).code).not.toBe('TERMINAL');

    const forced = await stopFresh(window, projectId, executionId, true);
    expect(forced.ok, JSON.stringify(forced)).toBe(true);
    expect((await runState(window, projectId, executionId)).state).toBe('STOPPED');

    // Nothing is deleted: the abandoned worker session and the Squad worktree remain.
    expect(await workerSessionIds(window, projectId, executionId)).toEqual(expect.arrayContaining(workersBefore));
    const after = await runState(window, projectId, executionId);
    expect(after.worktree, 'the stopped run retains its Squad worktree').not.toBe('');
    expect(existsSync(after.worktree), 'the Squad worktree is kept').toBe(true);
  } catch (error) { throw jobTeamFailure(ctx, error); }
  finally { await teardownJobTeam(ctx); }
});
