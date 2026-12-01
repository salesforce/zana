import { test, expect } from './fixtures/app.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

test.use({ e2e: true, launchEnv: { ZCC_FAKE_PROVIDER: '1' } });

async function createThread(window: import('@playwright/test').Page, title: string, projectId?: string): Promise<string> {
  return window.evaluate(async ({ threadTitle, projectId }) => {
    const projects = await fetch('/api/v1/projects').then((response) => response.json()) as {
      projects: Array<{ id: string }>;
    };
    const response = await fetch('/api/v1/threads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: projectId ?? projects.projects[0]!.id,
        providerId: 'fake',
        title: threadTitle,
        input: 'delay:60000 parity probe'
      })
    });
    const body = await response.json() as { thread: { id: string } };
    if (!response.ok) throw new Error(JSON.stringify(body));
    return body.thread.id;
  }, { threadTitle: title, projectId });
}

test('Modern thread actions work from Kanban and list hosts', async ({ app }) => {
  const { window } = app;
  const originalTitle = 'Card action parity probe';
  const renamedTitle = 'Renamed parity probe';
  const threadId = await createThread(window, originalTitle);

  await window.locator('[data-testid="nav-agents"]').click();
  const card = window.locator('.agent-card.is-thread', { hasText: originalTitle });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.click({ button: 'right' });

  const menu = window.getByTestId('thread-context-menu');
  await expect(menu).toContainText('Pin');
  await expect(menu).toContainText('Mark read');
  await expect(menu).toContainText('Rename');
  await menu.getByRole('button', { name: 'Rename' }).click();
  const modal = window.locator('.prompt-modal');
  await expect(modal).toBeVisible();
  await modal.getByLabel('Title').fill(renamedTitle);
  await modal.getByRole('button', { name: 'Rename' }).click();

  await expect.poll(async () => window.evaluate(async (id) => {
    return (await (await fetch(`/api/v1/threads/${id}`)).json()).thread.title;
  }, threadId)).toBe(renamedTitle);
  await expect(window.locator('.agent-card.is-thread', { hasText: renamedTitle })).toBeVisible();

  await window.locator('.agent-card.is-thread', { hasText: renamedTitle }).click({ button: 'right' });
  await window.getByTestId('thread-context-menu').getByRole('button', { name: 'Pin' }).click();
  await expect.poll(async () => window.evaluate(async (id) => {
    return (await (await fetch(`/api/v1/threads/${id}`)).json()).thread.pinnedAt !== null;
  }, threadId)).toBe(true);

  await window.locator('.agent-card.is-thread', { hasText: renamedTitle }).click({ button: 'right' });
  await window.getByTestId('thread-context-menu').getByRole('button', { name: 'Mark read' }).click();
  await expect.poll(async () => window.evaluate(async (id) => {
    const thread = (await (await fetch(`/api/v1/threads/${id}`)).json()).thread;
    return thread.lastReadSeq === thread.maxSeq;
  }, threadId)).toBe(true);

  await window.locator('.agent-card.is-thread', { hasText: renamedTitle }).click({ button: 'right' });
  await window.getByTestId('thread-context-menu').getByRole('button', { name: 'Mark unread' }).click();
  await expect.poll(async () => window.evaluate(async (id) => {
    return (await (await fetch(`/api/v1/threads/${id}`)).json()).thread.lastReadSeq;
  }, threadId)).toBe(-1);
  await expect(window.locator('.agent-card.is-thread', { hasText: renamedTitle }).getByTestId('thread-unread-indicator')).toBeVisible();

  await window.locator('.agent-card.is-thread', { hasText: renamedTitle }).click({ button: 'right' });
  await window.getByTestId('thread-context-menu').getByRole('button', { name: 'Mark read' }).click();
  await expect.poll(async () => window.evaluate(async (id) => {
    const thread = (await (await fetch(`/api/v1/threads/${id}`)).json()).thread;
    return thread.lastReadSeq === thread.maxSeq;
  }, threadId)).toBe(true);

  await window.getByLabel('List view').click();
  const listRow = window.locator('.agent-monitor-row.is-thread', { hasText: renamedTitle });
  await expect(listRow).toBeVisible({ timeout: 15_000 });
  const pinnedGroup = window.locator('.agent-monitor-group', { hasText: /^Pinned/ });
  await expect(pinnedGroup).toContainText(renamedTitle);
  await listRow.click({ button: 'right' });
  const listMenu = window.getByTestId('thread-context-menu');
  await expect(listMenu).toContainText('Mark unread');
  await expect(listMenu).toContainText('Unpin');
  await listMenu.getByRole('button', { name: 'Mark unread' }).click();
  await expect(listRow.getByTestId('thread-unread-indicator')).toBeVisible();
  await listRow.click({ button: 'right' });
  await expect(window.getByTestId('thread-context-menu')).toContainText('Mark read');
});

test('Thread menu changes the phone notification level and the server gates on it', async ({ app }) => {
  const { window } = app;
  const title = 'Notification level probe';
  const threadId = await createThread(window, title);

  const readLevel = (id: string) =>
    window.evaluate(async (threadId) => {
      const state = await (await fetch(`/api/v1/threads/${threadId}/notification-level`)).json();
      const verdict = await (
        await fetch(`/api/v1/threads/${threadId}/notification-verdict?kind=turn-finished`)
      ).json();
      return { own: state.own, effective: state.effective, send: verdict.send };
    }, id);

  await window.locator('[data-testid="nav-agents"]').click();
  const card = window.locator('.agent-card.is-thread', { hasText: title });
  await expect(card).toBeVisible({ timeout: 15_000 });
  expect(await readLevel(threadId)).toEqual({ own: 'inherit', effective: 'all', send: true });

  await card.click({ button: 'right' });
  const menu = window.getByTestId('thread-context-menu');
  const control = menu.getByTestId('thread-notification-level');
  await expect(control).toHaveAccessibleName('Notifications: All activity');
  await control.click();
  await menu.getByRole('menuitemradio', { name: 'Muted' }).click();

  await expect.poll(() => readLevel(threadId)).toEqual({ own: 'muted', effective: 'muted', send: false });
  await expect(control).toHaveAccessibleName('Notifications: Muted');
  await expect(menu.getByRole('menuitemradio', { name: 'Muted' })).toHaveAttribute('aria-checked', 'true');

  // The menu reopens on what the server holds, and "Default" clears the override.
  await window.keyboard.press('Escape');
  await card.click({ button: 'right' });
  await expect(window.getByTestId('thread-context-menu').getByTestId('thread-notification-level')).toHaveAccessibleName(
    'Notifications: Muted'
  );
  await window.getByTestId('thread-notification-level').click();
  await window.getByRole('menuitemradio', { name: 'Default' }).click();
  await expect.poll(() => readLevel(threadId)).toEqual({ own: 'inherit', effective: 'all', send: true });
});

test('thread placement targets a pane and Kanban preview preserves the board', async ({ app }) => {
  const { window, home } = app;
  const createDemoThread = async (title: string) => {
    const path = join(home, title);
    mkdirSync(path);
    const projectId = await window.evaluate(async (path) => {
      const result = await window.cc.projects.add(path);
      if (!result.ok) throw new Error(result.message);
      return result.value.id;
    }, path);
    return createThread(window, title, projectId);
  };
  const releaseId = await createDemoThread('Release Notes');
  const oauthId = await createDemoThread('OAuth Optimization');
  const profileId = await createDemoThread('Zana Profile Concept');
  const agents = window.getByTestId('nav-agents');
  const workspace = window.getByTestId('split-workspace');
  const panes = workspace.locator('.split-pane');
  const card = (title: string) => window.locator('.agent-card.is-thread', { hasText: title });
  const picker = window.getByRole('group', { name: 'Workspace layout' });
  const modal = window.getByTestId('thread-modal');

  const choosePlacement = async (title: string) => {
    await card(title).click({ button: 'right' });
    await window.getByTestId('thread-context-menu').getByRole('button', { name: 'Open in split…' }).click();
  };

  await agents.click();
  await expect(workspace).toHaveAttribute('data-split', 'false');
  await card('Zana Profile Concept').click();
  await expect(window).toHaveURL(new RegExp(`/threads/${profileId}`));
  await expect(modal).toHaveCount(0);

  await agents.click();
  await choosePlacement('Release Notes');
  const right = picker.getByRole('button', { name: 'Right of Agents' });
  await right.hover();
  await expect(window.locator('.split-placement-preview')).toContainText('Right of Agents');
  await right.click();
  await expect(window).toHaveURL(new RegExp(`/threads/${releaseId}`));
  await expect(panes).toHaveCount(2);

  const filter = window.getByRole('textbox', { name: 'Filter agents' });
  await filter.fill('OAuth');
  await card('OAuth Optimization').click();
  await expect(modal).toHaveAccessibleName('OAuth Optimization');
  const frame = await modal.evaluate((element) => {
    const dialog = element.getBoundingClientRect();
    const backdrop = element.parentElement!.getBoundingClientRect();
    return {
      centerX: dialog.x + dialog.width / 2 - (backdrop.x + backdrop.width / 2),
      centerY: dialog.y + dialog.height / 2 - (backdrop.y + backdrop.height / 2),
      width: dialog.width,
      standardWidth: Math.min(1080, backdrop.width * 0.94),
      heightFraction: dialog.height / backdrop.height
    };
  });
  expect(frame.centerX).toBeCloseTo(0, 0);
  expect(frame.centerY).toBeCloseTo(0, 0);
  expect(frame.width).toBeCloseTo(frame.standardWidth, 0);
  expect(frame.heightFraction).toBeCloseTo(0.94, 2);
  await expect(panes).toHaveCount(2);
  await window.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(filter).toHaveValue('OAuth');
  await expect(card('OAuth Optimization')).toBeFocused();

  await window.keyboard.press('Shift+F10');
  const contextMenu = window.getByTestId('thread-context-menu');
  await expect(contextMenu.getByRole('button', { name: 'Open', exact: true })).toBeFocused();
  await window.keyboard.press('Tab');
  await expect(contextMenu.getByRole('button', { name: 'Open in split…' })).toBeFocused();
  await window.keyboard.press('Enter');
  await expect(contextMenu.getByRole('button', { name: 'Close split picker' })).toBeFocused();
  const belowNotes = picker.getByRole('button', { name: 'Below Release Notes' });
  await belowNotes.focus();
  await expect(window.locator('.split-placement-preview')).toContainText('Below Release Notes');
  await window.keyboard.press('Enter');
  await expect(window).toHaveURL(new RegExp(`/threads/${oauthId}`));
  await expect(panes).toHaveCount(3);
  await expect(filter).toHaveValue('OAuth');
  await choosePlacement('OAuth Optimization');
  await expect(picker).toHaveCount(0);
  await expect(panes).toHaveCount(3);
  await expect(window).toHaveURL(new RegExp(`/threads/${oauthId}`));

  await filter.clear();
  await card('Zana Profile Concept').click();
  await modal.getByRole('button', { name: 'Open full view' }).click();
  await expect(window).toHaveURL(new RegExp(`/threads/${profileId}`));
  const expanded = workspace.locator('.split-pane[data-maximized="true"]');
  await expect(expanded).toBeVisible();
  await expanded.getByRole('button', { name: 'Restore pane' }).click();
  await expect(card('OAuth Optimization')).toBeVisible();
});
