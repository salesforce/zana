import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures/app.js';
import { createDemoVideo, parseRecordSize } from './sdk/demo-video.js';
import { createJobTeamContext, launchJobTeamCliOwner, readCoordinatorLog, teardownJobTeam } from './sdk/job-team-scenario.js';

const recording = Boolean(process.env.ZCC_E2E_RECORD_VIDEO);
// Keep local walkthrough images. CI already captures failures, and each
// extra full-window capture takes several seconds on its virtual display.
const captureScreenshots = !recording && !process.env.CI;
const runTitle = 'Atlas website navigation';
const question = 'Which label should result.txt use?';

test.use({
  e2e: true,
  initialConfig: { theme: 'light', sponsorPromptDismissed: true, teamJobLaunchEnabled: true, autoRenameTabs: false },
  launchEnv: { ZCC_FAKE_PROVIDER: '1', ...(recording && process.platform === 'linux' ? { ZCC_E2E_VISIBLE: '1' } : {}) }
});

test.setTimeout(210_000);

async function createSolo(page: Page, projectId: string, title: string) {
  const id = await page.evaluate(async ({ projectId, title }) => {
    const response = await fetch('/api/v1/threads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, title, providerId: 'fake', input: 'Draft a short project note.' })
    });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).value.id as string;
  }, { projectId, title });
  await expect.poll(() => page.evaluate(async (threadId) => {
    const response = await fetch(`/api/v1/threads/${threadId}`);
    return (await response.json()).thread?.status;
  }, id), { timeout: 15_000 }).toBe('idle');
}

async function click(page: Page, target: Locator) {
  if (recording) {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
    await page.waitForTimeout(200);
  }
  await target.click();
}

test('The shared Agents filter follows view changes and Squads opens the real blocker', async ({ app }, testInfo) => {
  const page = app.window;
  const ctx = createJobTeamContext(app, { tmpPrefix: 'atlas-website-' });
  try {
    if (recording) {
      await app.electron.evaluate(({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
      }, parseRecordSize(process.env.ZCC_E2E_RECORD_SIZE));
    }
    const projectId = await launchJobTeamCliOwner(ctx, {
      workerQuantity: 2,
      prompt: 'E2E start Job Team for Squad overview',
      orchestratorExtra: { name: 'Atlas Coordinator' },
      workerExtra: { name: 'Atlas Researcher' },
      teamExtra: { name: 'Atlas Research', retainOrchestrator: true }
    });
    const dialog = page.getByRole('dialog', { name: /E2E start Job Team/ });
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    const secondProjectName = 'release-templates';
    const secondDir = join(app.home, secondProjectName);
    mkdirSync(secondDir);
    const second = await page.evaluate((path) => window.cc.projects.add(path), secondDir);
    if (!second.ok) throw new Error(second.message);
    await createSolo(page, projectId, 'Draft release checklist');
    await createSolo(page, second.value.id, 'Review announcement template');

    await page.getByTestId('nav-agents').click();
    const boardView = page.getByRole('button', { name: 'Board view', exact: true });
    const listView = page.getByRole('button', { name: 'List view', exact: true });
    const squadsView = page.getByRole('button', { name: 'Squads view', exact: true });
    const search = page.getByLabel('Filter agents', { exact: true });
    const clearSearch = page.getByRole('button', { name: 'Clear filter', exact: true });
    await expect(squadsView).toHaveText('');
    await expect(squadsView.locator('svg')).toBeVisible();
    await expect(search).toBeVisible();
    await squadsView.click();
    const squads = page.getByRole('region', { name: 'Squads', exact: true });
    const overviewView = squads.getByRole('button', { name: 'Overview', exact: true });
    const mapView = squads.getByRole('button', { name: 'Map', exact: true });
    const map = squads.getByRole('region', { name: 'Squad map' });
    await expect(overviewView).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.agents-board-toolbar').getByLabel('Filter agents', { exact: true })).toBeVisible();
    await expect(squads.getByRole('searchbox')).toHaveCount(0);
    await expect(squads.getByRole('button', { name: 'Project', exact: true })).toHaveCount(0);
    const attention = squads.getByRole('button', { name: /Needs you Which label/ });
    const runCard = squads.getByRole('region', { name: runTitle, exact: true });
    const release = squads.getByRole('region', { name: 'Review release notes', exact: true });
    await expect(runCard.getByRole('button', { name: /Needs you Which label/ })).toBeVisible({ timeout: 45_000 });
    await expect(release.getByRole('button', { name: /Needs you Which heading/ })).toBeVisible({ timeout: 45_000 });
    await expect(squads.getByRole('heading', { name: runTitle })).toBeVisible();
    await expect(squads.getByRole('button', { name: '2 All', exact: true })).toBeVisible();
    await expect(squads.getByText('Draft release checklist', { exact: true })).toBeHidden();
    const workers = runCard.getByRole('list', { name: 'Workers', exact: true });
    await expect(runCard.locator('.squad-roster-row[data-role="coordinator"]')).toBeVisible();
    await expect(workers).toHaveAttribute('data-connected', 'true');
    await expect(workers.getByRole('button', { name: /Atlas Researcher Worker 1/ })).toBeVisible();
    await expect(workers.getByRole('button', { name: /Atlas Researcher Worker 2/ })).toBeVisible();
    if (captureScreenshots) await page.screenshot({ path: testInfo.outputPath('squad-overview.png') });

    const demo = recording ? await createDemoVideo(page, []) : undefined;
    if (demo) {
      await page.evaluate(() => {
        const dot = document.createElement('div');
        dot.style.cssText = 'position:fixed;left:-30px;top:-30px;width:19px;height:19px;border:2px solid #1569ba;background:#84bdf27a;border-radius:50%;z-index:2147483647;pointer-events:none;transform:translate(-50%,-50%)';
        document.body.appendChild(dot);
        document.addEventListener('mousemove', (event) => {
          dot.style.left = `${event.clientX}px`;
          dot.style.top = `${event.clientY}px`;
        }, true);
      });
      await demo.flash();
    }
    const caption = async (text: string, ms = 3400) => {
      if (!demo) return;
      await demo.caption(text);
      await page.waitForTimeout(ms);
    };
    await caption('Two Squad runs need input. Each question appears inside the run it belongs to.');

    await click(page, squads.getByRole('button', { name: '2 Needs you', exact: true }));
    await expect(attention).toBeVisible();
    await expect(release.getByRole('button', { name: /Needs you Which heading/ })).toBeVisible();
    await caption('Needs you counts the two runs. Each question opens its own reply form.');
    await click(page, squads.getByRole('button', { name: '2 All', exact: true }));

    await click(page, boardView);
    await search.fill('release checklist');
    await expect(page.locator('.agent-card.is-thread', { hasText: 'Draft release checklist' })).toBeVisible();
    await expect(page.locator('.agent-card.is-thread', { hasText: 'Review announcement template' })).toBeHidden();
    await click(page, listView);
    await expect(search).toHaveValue('release checklist');
    await expect(page.locator('.agent-monitor-row.is-thread', { hasText: 'Draft release checklist' })).toBeVisible();
    await expect(page.locator('.agent-monitor-row.is-thread', { hasText: 'Review announcement template' })).toBeHidden();
    await click(page, squadsView);
    await expect(search).toHaveValue('release checklist');
    await expect(squads.getByText('No matching Squad runs', { exact: true })).toBeVisible();
    await click(page, clearSearch);
    await expect(search).toHaveValue('');
    await expect(release).toBeVisible();

    await search.fill('Atlas Researcher');
    const researcher = runCard.getByRole('button', { name: /Atlas Researcher/ }).first();
    await expect(researcher).toBeVisible();
    await expect(runCard.locator('.squad-roster-row[data-role="coordinator"]')).toHaveCount(0);
    await caption('The toolbar filter stays in place when you switch views. In Squads, it finds runs and their members.');
    await click(page, researcher);
    const details = squads.getByRole('complementary', { name: 'Agent details' });
    await expect(details.getByRole('heading', { name: 'Atlas Researcher' })).toBeFocused();
    await caption('Select a Squad member to see their status and open their thread or terminal.');
    await click(page, details.getByRole('button', { name: 'Close agent details' }));
    await expect(researcher).toBeFocused();

    await click(page, mapView);
    await expect(search).toHaveValue('Atlas Researcher');
    await expect(map.locator('.squad-flow-node-label', { hasText: 'Atlas Researcher' }).first()).toBeVisible();
    await expect(map.locator('.squad-flow-node--orch')).toHaveCount(0);
    await click(page, overviewView);
    await expect(search).toHaveValue('Atlas Researcher');

    await search.fill(secondProjectName);
    await expect(squads.getByText('No matching Squad runs', { exact: true })).toBeVisible();
    await expect(squads.getByText('Review announcement template', { exact: true })).toBeHidden();
    await expect(attention).toBeHidden();
    await search.fill(ctx.projectName);
    await expect(attention).toBeVisible();
    await caption('Type a project name to find its Squad runs.', 2700);
    await click(page, clearSearch);
    await expect(search).toHaveValue('');

    await click(page, mapView);
    await expect(map.locator('path.squad-flow-edge').first()).toBeVisible({ timeout: 15_000 });
    await expect(map.getByText('Work dependency', { exact: true })).toBeVisible();
    await expect(map.locator('.squad-flow-node-blocker')).toHaveCount(0);
    await expect(map.getByText('Draft release checklist', { exact: true })).toBeHidden();
    if (captureScreenshots) await page.screenshot({ path: testInfo.outputPath('squad-map.png') });
    await caption('Map shows who is connected. Dashed lines show work dependencies.');

    if (!recording) {
      await app.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(940, 640));
      await click(page, attention);
      await expect(page.locator('.agents-board-content[data-execution-open]')).toBeFocused();
      const detailLayout = page.locator('.execution-run-layout');
      await expect.poll(() => detailLayout.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
      await expect(page.locator('.execution-run-header').getByRole('button', { name: 'Close details', exact: true })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('button', { name: 'Answer', exact: true })).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(attention).toBeFocused();
      await app.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    }
    await click(page, attention);
    const job = page.getByLabel('Squad details', { exact: true });
    const closeDetails = job.getByRole('button', { name: 'Close details', exact: true });
    await expect(job.locator('.execution-run-header').getByRole('button', { name: /Stop run/ })).toHaveCount(0);
    await expect(squads).toBeHidden();
    const blocker = job.getByRole('region', { name: question, exact: true });
    const work = job.getByRole('region', { name: 'Work steps', exact: true });
    const rail = job.getByRole('complementary', { name: 'Run activity and diagnostics' });
    await expect(job.getByRole('progressbar')).toHaveAttribute('value', '2');
    await expect(rail.getByRole('heading', { name: 'Run details' })).toBeVisible();
    await expect(work).toBeHidden();
    const stepsToggle = rail.locator('summary').filter({ hasText: /^Work steps/ });
    await click(page, stepsToggle);
    await expect(work).toBeVisible();
    await click(page, stepsToggle);
    await click(page, rail.getByRole('button', { name: 'Stop run…' }));
    const stopDialog = page.getByRole('dialog', { name: 'Stop this Squad run?' });
    await expect(stopDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(stopDialog).toBeHidden();
    await expect.poll(() => job.locator('.execution-run-layout').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2);
    await expect(blocker.getByRole('heading', { name: question })).toBeVisible();
    const response = blocker.getByRole('textbox', { name: 'Your answer' });
    await expect(response).toHaveCount(0);
    await click(page, blocker.getByRole('button', { name: 'Answer', exact: true }));
    await expect(response).toBeFocused();
    if (!recording) {
      await response.fill('Draft reply');
      await response.press('Escape');
      await click(page, blocker.getByRole('button', { name: 'Resume answer' }));
      await expect(response).toHaveValue('Draft reply');
      await response.fill('');
    }
    await expect(blocker.getByText('About · About Atlas', { exact: true })).toBeVisible();
    await expect(blocker.getByRole('radio')).toHaveCount(0);
    await response.scrollIntoViewIfNeeded();
    if (captureScreenshots) await page.screenshot({ path: testInfo.outputPath('blocker-open.png') });
    await caption('Squad details keeps the question and work steps together, with activity beside them.');
    const diagnostics = rail.getByText('Delivery details', { exact: true });
    const formTop = (await response.boundingBox())!.y;
    await click(page, diagnostics);
    await expect(rail.getByText('Inbox item', { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(closeDetails).toBeInViewport({ ratio: 1 });
    expect((await response.boundingBox())!.y).toBeCloseTo(formTop, 0);
    if (captureScreenshots) await page.screenshot({ path: testInfo.outputPath('blocker-diagnostics.png') });
    await caption('Delivery details opens in the side column while the reply stays in place.');
    await click(page, diagnostics);
    const activityToggle = rail.locator('summary').filter({ hasText: /^Activity/ });
    await click(page, activityToggle);
    const allEvents = rail.getByText(/^(All|Recent) events \(\d+\)$/);
    await click(page, allEvents);
    const eventLog = rail.getByRole('list', { name: 'Event log' });
    await expect(eventLog.getByText('Execution reserved', { exact: false })).toBeVisible();
    const warnings = rail.getByRole('checkbox', { name: 'Warnings only' });
    await click(page, warnings);
    await expect(eventLog.getByText('Execution reserved', { exact: false })).toHaveCount(0);
    await caption('Recent activity shows milestones. All events keeps the full log, with a warnings filter.');
    await click(page, allEvents);
    await click(page, activityToggle);
    const runDiagnostics = rail.getByText('Diagnostics', { exact: true });
    await expect(rail.getByRole('button', { name: 'Copy diagnostics' })).toBeHidden();
    await click(page, runDiagnostics);
    await expect(rail.getByText('Run ID', { exact: true })).toBeVisible();
    await expect(rail.getByRole('button', { name: 'Copy diagnostics', exact: true })).toBeVisible();
    await caption('Diagnostics keeps execution IDs, usage, routing, and the copy action together.', 2800);
    await click(page, runDiagnostics);
    if (recording) {
      await response.pressSequentially('About Atlas', { delay: 80 });
      await page.waitForTimeout(500);
    } else {
      await response.fill('About Atlas');
    }
    await click(page, blocker.getByRole('button', { name: 'Send answer', exact: true }));
    await expect(blocker.getByText('Answer queued', { exact: true })).toBeVisible();
    await expect(blocker.locator('.execution-blocker-receipt')).toContainText('About Atlas');
    await expect(response).toHaveCount(0);
    if (captureScreenshots) await page.screenshot({ path: testInfo.outputPath('blocker-queued.png') });
    await caption('The card shows your answer while it waits for the worker to acknowledge it.', 1600);
    await expect.poll(() => readCoordinatorLog(ctx), { timeout: 30_000 }).toContain('answer About Atlas');
    await expect(blocker.getByText('Answer delivered', { exact: true })).toBeVisible();
    await expect(blocker.locator('.execution-blocker-receipt')).toContainText('About Atlas');
    await caption('Answer delivered confirms the worker received it.', 2800);
    await click(page, closeDetails);
    await expect(squads.getByRole('button', { name: 'Map', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await click(page, squads.getByRole('button', { name: 'Overview', exact: true }));
    await expect(attention).toBeHidden({ timeout: 20_000 });
    await expect(squads.getByRole('button', { name: '1 Needs you', exact: true })).toBeVisible();
    await caption('Overview clears the answered question. The release notes run still needs a reply.', 3700);
    await expect(squads.getByRole('button', { name: '1 Completed', exact: true })).toBeVisible({ timeout: 20_000 });
    await click(page, squads.getByRole('button', { name: '1 Completed', exact: true }));
    await expect(runCard.getByText('Completed', { exact: true })).toBeVisible();
    const completedRun = await page.evaluate(async ({ projectId, runTitle }) => {
      const { executions } = await window.cc.executionBoard.listProject(projectId);
      return executions.find((run) => run.jobTitle === runTitle);
    }, { projectId, runTitle });
    expect(completedRun?.state).toBe('COMPLETED');
    const coordinatorId = completedRun?.orchestratorSessionId;
    expect(coordinatorId).toBeTruthy();
    const coordinatorIsLive = () => page.evaluate(async ({ projectId, coordinatorId }) => (
      (await window.cc.terminals.list(projectId)).some((session) => session.id === coordinatorId && session.status !== 'exited')
    ), { projectId, coordinatorId });
    await expect.poll(coordinatorIsLive).toBe(true);
    const closeRun = runCard.getByRole('button', { name: `Close run and agents for ${runTitle}`, exact: true });
    await caption('The finished run is still available, along with its retained orchestrator.');
    if (captureScreenshots) await page.screenshot({ path: testInfo.outputPath('squad-completed-run.png') });
    await click(page, squads.getByRole('button', { name: 'Map', exact: true }));
    const runPicker = map.getByRole('button', { name: 'Run', exact: true });
    await click(page, runPicker);
    await click(page, page.getByRole('listbox', { name: 'Run', exact: true }).getByRole('option', { name: new RegExp(runTitle) }));
    await expect(map.getByRole('button', { name: `Close run and agents for ${runTitle}`, exact: true })).toBeVisible();
    if (captureScreenshots) await page.screenshot({ path: testInfo.outputPath('squad-map-close-run.png') });
    await caption('Map offers the same close action for the selected finished run.', 3400);
    await click(page, squads.getByRole('button', { name: 'Overview', exact: true }));
    await click(page, closeRun);
    const confirm = page.getByRole('dialog', { name: 'Close run and agents?', exact: true });
    const cancel = confirm.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeFocused();
    await expect(confirm).toContainText('removes the run from Agents and Squads');
    if (captureScreenshots) await page.screenshot({ path: testInfo.outputPath('squad-close-run.png') });
    await caption('Close run and agents is available directly in Squads. Cancel keeps the run and its agent sessions.');
    await click(page, cancel);
    await expect(closeRun).toBeFocused();
    await expect.poll(coordinatorIsLive).toBe(true);

    const runActions = page.getByRole('button', { name: `Run actions for ${runTitle}`, exact: true });
    await click(page, boardView);
    await click(page, runActions);
    await expect(page.getByRole('button', { name: 'Close run and agents…', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await click(page, squadsView);
    await click(page, closeRun);
    await click(page, confirm.getByRole('button', { name: 'Close run and agents', exact: true }));
    await expect(confirm).toBeHidden({ timeout: 20_000 });
    await expect(runCard).toBeHidden();
    await expect.poll(coordinatorIsLive).toBe(false);
    await expect(release).toBeVisible();
    await caption('The run and its retained orchestrator are closed from Squads. The other run remains available.');
    await click(page, boardView);
    await expect(runActions).toBeHidden();
    await caption('Kanban now shows the same run state.', 2800);
    await demo?.finish();
    if (demo) await demo.flash();
    if (!recording) {
      await page.locator('.sidebar-projects').getByRole('button', { name: `Open ${secondProjectName}`, exact: true }).click();
      await page.getByTestId('project-nav-agents').click();
      await expect(page.locator('.agent-card.is-thread', { hasText: 'Review announcement template' })).toBeVisible();
      await expect(page.locator('.agent-card.is-thread', { hasText: 'Draft release checklist' })).toBeHidden();
      await search.fill(ctx.projectName);
      await click(page, squadsView);
      await expect(search).toHaveValue(ctx.projectName);
      await click(page, clearSearch);
      await expect(squads.getByText('No Squad runs in this project', { exact: true })).toBeVisible();
      await expect(release).toBeHidden();
    }
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${readCoordinatorLog(ctx).slice(-10_000)}`, { cause: error });
  } finally {
    await teardownJobTeam(ctx);
  }
});
