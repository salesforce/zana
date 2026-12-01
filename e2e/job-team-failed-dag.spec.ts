import { test, expect } from './fixtures/app.js';
import { makeJobTeamCoordinatorBinary } from './sdk/harness.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';

test.use({ e2e: true, initialConfig: { teamJobLaunchEnabled: true, autoRenameTabs: false } });
test.setTimeout(120_000);

async function configureFailedDagTeam(window: Page, binary: string, projectDir: string): Promise<string> {
  await window.evaluate((bin) => window.cc.config.set({
    squadDefaultTransport: 'CLI', teamJobLaunchEnabled: true, sponsorPromptDismissed: true, claudeBinary: bin, defaultHarness: 'claude'
  }), binary);
  await window.evaluate(() => window.cc.personas.save({
    id: 'e2e-failure-orchestrator', name: 'E2E Failure Orchestrator', description: 'Failed DAG coordinator',
    baseProfile: 'claude', permissionMode: 'default', systemPrompt: ''
  }));
  await window.evaluate(() => window.cc.personas.save({
    id: 'e2e-failure-worker', name: 'E2E Failure Worker', description: 'Failed DAG worker',
    baseProfile: 'claude', permissionMode: 'default', systemPrompt: ''
  }));
  await window.evaluate(() => window.cc.teams.save({
    id: 'e2e-failure-team', name: 'E2E Failure Team', description: 'Failed DAG team',
    slots: [{ personaId: 'e2e-failure-worker', quantity: 2 }], orchestratorPersonaId: 'e2e-failure-orchestrator'
  }));
  return window.evaluate(async (path) => {
    const result = await window.cc.projects.add(path);
    return (result && 'ok' in result ? result.value : result).id;
  }, projectDir);
}

async function launchFailedDag(window: Page, projectName: string): Promise<void> {
  await window.getByTestId('nav-agents').click();
  await window.getByTestId('agents-board-new-thread').first().click();
  const modal = window.getByTestId('launch-modal');
  await modal.locator('.launch-segmented').getByRole('button', { name: 'Squad', exact: true }).click();
  await modal.getByTestId('team-command-input').fill('verify deterministic failed DAG settlement');
  await modal.getByLabel('Squad', { exact: true }).click();
  await window.getByRole('listbox', { name: 'Squad' }).getByRole('option', { name: 'E2E Failure Team' }).click();
  await modal.getByRole('button', { name: 'Machine and project', exact: true }).click();
  await window.getByRole('listbox', { name: 'Machine and project' }).getByRole('option', { name: projectName, exact: false }).click();
  // The goal carries no portable plan: the fake coordinator registers the failed
  // DAG itself, so this is the infer (freeform) mode. "Plan provided in goal" with
  // no parseable plan now parks the run for operator plan correction instead.
  await modal.getByLabel('Squad planning').click();
  await window.getByRole('option', { name: 'Infer plan from goal', exact: true }).click();
  await modal.getByTestId('team-command-send').click();
  await expect(modal).toBeHidden({ timeout: 35_000 });
}

async function findExecutionId(window: Page, projectId: string): Promise<string> {
  await expect.poll(async () => window.evaluate(async (id) => {
    const page = await window.cc.executionBoard.listProject(id);
    return page.executions.find((execution) => execution.teamId === 'e2e-failure-team')?.executionId ?? '';
  }, projectId), { timeout: 15_000, intervals: [500] }).not.toBe('');
  return window.evaluate(async (id) => {
    const page = await window.cc.executionBoard.listProject(id);
    return page.executions.find((execution) => execution.teamId === 'e2e-failure-team')!.executionId;
  }, projectId);
}

async function expectFailedDagSettlement(window: Page, projectId: string, executionId: string): Promise<void> {
  await expect.poll(async () => window.evaluate(async (input) => {
    const snapshot = await window.cc.executionBoard.snapshot(input.projectId, input.executionId, 0);
    return snapshot && {
      state: snapshot.execution.state,
      counts: snapshot.execution.work?.counts,
      assignments: snapshot.execution.work?.assignments.map(({ workUnitId, state, failureCode }) => ({ workUnitId, state, failureCode }))
    };
  }, { projectId, executionId }), { timeout: 60_000, intervals: [500] }).toEqual({
    state: 'FAILED',
    counts: { PENDING: 0, READY: 0, CLAIMED: 0, BLOCKED: 0, COMPLETED: 1, FAILED: 1, SKIPPED: 1 },
    assignments: [
      { workUnitId: 'fail-root', state: 'FAILED', failureCode: 'VALIDATION_FAILED' },
      { workUnitId: 'dependent', state: 'SKIPPED', failureCode: undefined },
      { workUnitId: 'independent', state: 'COMPLETED', failureCode: undefined }
    ]
  });
}

async function expectFailedDagDetails(window: Page): Promise<void> {
  const card = window.locator('.agent-card').filter({ hasText: 'E2E Failure Team' }).first();
  await expect(card).toBeVisible();
  await card.click();
  const details = window.getByLabel('Squad details');
  await expect(details.locator('header').getByText('Failed', { exact: true })).toBeVisible();
  const steps = details.getByRole('region', { name: 'Work steps' });
  for (const [title, state] of [['Fail Root', 'Failed'], ['Dependent', 'Skipped'], ['Independent', 'Complete']]) {
    const step = steps.getByRole('listitem').filter({ has: steps.page().getByText(title, { exact: true }) });
    await expect(step.getByText(state, { exact: true })).toBeVisible();
  }
  await expect(details.getByRole('button', { name: 'Retry work' })).toHaveCount(0);
}

test('failed DAG continues independent work, skips descendants, and settles in Job Details', async ({ app }) => {
  const { window } = app;
  const agent = makeJobTeamCoordinatorBinary({ scenario: 'failed-dag' });
  const projectDir = mkdtempSync(join(tmpdir(), 'zcc-job-team-failed-dag-'));
  const projectName = basename(projectDir);
  let projectId: string | null = null;

  try {
    projectId = await configureFailedDagTeam(window, agent.path, projectDir);
    await launchFailedDag(window, projectName);
    const executionId = await findExecutionId(window, projectId);
    await expectFailedDagSettlement(window, projectId, executionId);
    await expectFailedDagDetails(window);
  } finally {
    if (projectId) {
      await window.evaluate(async (id) => {
        for (const session of await window.cc.terminals.list(id)) {
          try { await window.cc.terminals.close(session.id); } catch { /* best-effort */ }
        }
        try { await window.cc.projects.remove(id); } catch { /* best-effort */ }
      }, projectId);
    }
    rmSync(projectDir, { recursive: true, force: true });
    agent.cleanup();
  }
});
