import { installExampleWorker } from "./sdk/task-worker.js";
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { TaskDraft, TaskDraftList } from '../plugins/tasks/drafts/contract.js';
import { expect, test } from './fixtures/app.js';

test.use({
  initialConfig: { sponsorPromptDismissed: true, tmuxScope: 'off', pluginFolderInstallEnabled: true },
  launchEnv: { ZCC_FAKE_PROVIDER: '1' }
});

function tasksRpc<T>(page: Page, method: string, args: object): Promise<T> {
  return page.evaluate(({ method, args }) => window.cc.pluginApps.callRpc('tasks', method, args), { method, args }) as Promise<T>;
}

async function openThread(page: Page, threadId: string) {
  await page.evaluate(id => {
    history.pushState({}, '', `/threads/${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, threadId);
}

for (const run of [false, true]) {
test(run ? 'create and run a draft once with an approved worker' : 'a conversation draft becomes one task only after desktop review', async ({ app, home }) => {
  test.setTimeout(120_000);
  const page = app.window;
  expect(await page.evaluate(() => window.cc.extensions.install({ kind: 'bundled', id: 'tasks' }))).toMatchObject({ ok: true });
  await expect.poll(() => page.evaluate(async () =>
    (await window.cc.pluginApps.list()).find(plugin => plugin.id === 'tasks')?.status
  ), { timeout: 30_000 }).toBe('running');

  if (run) await installExampleWorker(app, home);
  const projectPath = join(home, 'release-audit');
  mkdirSync(projectPath);
  const projectId = await page.evaluate(async path => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
    return result.value.id;
  }, projectPath);
  const { project: destination } = await tasksRpc<{ project: { id: string } }>(page, 'createProject', {
    name: 'Release work', prefix: 'REL', color: '#7769cc', linkedBbProjectId: projectId
  });
  const title = run ? 'Check duration rounding' : 'Audit release checklist';
  const description = run ? 'Check 0, 29 and 30 seconds.' : 'Confirm each release check has an owner and evidence.';
  const proposal = { title, description, priority: 'high', taskProjectId: destination.id };
  const encodedProposal = Buffer.from(JSON.stringify(proposal)).toString('base64url');
  const threadResponse = await page.request.post(new URL('/api/v1/threads', page.url()).href, {
    data: { projectId, providerId: 'fake', title: 'Release coordinator', input: `report_tool_result call_tool:tasks_propose tool_args:${encodedProposal}` }
  });
  expect(threadResponse.ok(), await threadResponse.text()).toBe(true);
  const { thread: { id: threadId } } = await threadResponse.json() as { thread: { id: string } };
  const threadUrl = new URL(`/api/v1/threads/${threadId}`, page.url()).href;
  const scope = { projectId, threadId };
  const drafts = () => tasksRpc<TaskDraftList>(page, 'desktop.taskDrafts.list', scope);
  const tasks = () => tasksRpc<{ tasks: Array<{ id: string }> }>(page, 'listTasks', {});
  const threads = async () => {
    const url = new URL('/api/v1/threads', page.url());
    url.searchParams.set('projectId', projectId);
    const response = await page.request.get(url.href);
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json() as { threads: Array<{ id: string }> }).threads.map(thread => thread.id);
  };
  const waitForIdle = () => expect.poll(async () => {
    const response = await page.request.get(threadUrl);
    return (await response.json() as { thread: { status: string } }).thread.status;
  }, { timeout: 30_000 }).toBe('idle');

  await openThread(page, threadId);
  await waitForIdle();
  const pending = await drafts();
  expect(pending.drafts).toEqual([expect.objectContaining({ ...proposal, state: 'pending', task: null })]);
  expect(pending.destinations).toEqual([{ id: destination.id, name: 'Release work' }]);
  const [draft] = pending.drafts;
  const reply = page.getByTestId('thread-assistant-text').filter({ hasText: 'Tool called: tasks_propose' });
  await expect(reply).toContainText('::task-draft');
  await expect(reply).toContainText(draft.id);
  expect((await tasks()).tasks).toEqual([]);
  expect(await threads()).toEqual([threadId]);

  const unsignedAccept = await page.request.post(new URL('/api/v1/plugin-apps/tasks/rpc', page.url()).href, {
    data: {
      method: 'desktop.taskDrafts.decide',
      args: { ...scope, draftId: draft.id, decision: 'create' }
    }
  });
  expect(unsignedAccept.status()).toBe(403);
  expect(await unsignedAccept.json()).toMatchObject({ error: expect.stringContaining('desktop app') });
  expect((await drafts()).drafts[0]?.state).toBe('pending');
  expect((await tasks()).tasks).toEqual([]);

  // The fake provider serializes tool results as JSON. Echo the same directive
  // on a standalone assistant line to exercise the real timeline card.
  const echo = await page.request.post(`${threadUrl}/send`, {
    data: { input: `Draft available for review.\n\n::task-draft{id="${draft.id}"}` }
  });
  expect(echo.ok(), await echo.text()).toBe(true);
  const review = page.getByRole('button', { name: 'Review task draft', exact: true });
  await expect(review).toBeVisible({ timeout: 30_000 });
  await waitForIdle();

  await page.reload();
  await expect(review).toBeVisible({ timeout: 30_000 });
  await review.click();
  await expect(page.getByRole('heading', { name: 'Task drafts', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect(page.getByText(description, { exact: true })).toBeVisible();
  expect((await tasks()).tasks).toEqual([]);

  if (run) {
    await page.getByRole('button', { name: 'Choose a worker' }).click();
    await page.getByLabel('Task worker', { exact: true }).click();
    await page.getByRole('option', { name: 'Example worker' }).click();
    await expect(page.getByText('Result only · No GitHub writes')).toBeVisible();
    await page.getByRole('button', { name: 'Create & run', exact: true }).click();
    await expect(page.getByText(/Worker request sent/)).toBeVisible();
    await expect.poll(async () => (await drafts()).drafts[0]?.task?.status, { timeout: 20_000 }).toBe('in_review');
  } else {
    await page.getByRole('button', { name: 'Create task', exact: true }).click();
  }
  const status = run ? 'in_review' : 'backlog';
  await expect(page.getByText('Created', { exact: true })).toBeVisible();
  const openTask = page.getByRole('button', { name: 'Open task', exact: true });
  await expect(openTask).toBeVisible();
  await expect.poll(async () => (await drafts()).drafts[0]?.state).toBe('created');
  const [accepted] = (await drafts()).drafts;
  expect(accepted).toMatchObject({ id: draft.id, task: { title, status } });
  const taskId = accepted.task!.id;
  // A retry of the same decision resolves to the same durable task.
  const retry = await tasksRpc<TaskDraft>(page, 'desktop.taskDrafts.decide', { ...scope, draftId: draft.id, decision: 'create' });
  expect(retry.task?.id).toBe(taskId);
  expect((await tasks()).tasks.map(task => task.id)).toEqual([taskId]);
  expect(await tasksRpc(page, 'getTask', { taskId })).toMatchObject({
    task: { id: taskId, title, description, priority: 'high', projectId: destination.id, status, sourceThreadId: threadId }
  });
  expect(await tasksRpc(page, 'listTaskThreads', { taskId })).toEqual({ taskThreads: [] });
  expect(await threads()).toEqual([threadId]);

  await openTask.click();
  if (run) await expect(page.getByText('Checked rounding boundaries', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Source thread', exact: true }).click();
  await expect(review).toBeVisible();
});
}
