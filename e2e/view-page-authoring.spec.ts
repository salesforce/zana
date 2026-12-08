import { realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/app.js';
import { selectTitlebarControl } from './fixtures/titlebar-controls.js';

const title = 'Renewal Desk';
const build = 'Build me a Renewal Desk showing renewals due this month.';
const edit = 'Add an account owner column to it.';
test.use({
  initialConfig: { sponsorPromptDismissed: true, theme: 'light', pluginFolderInstallEnabled: true },
  launchEnv: { ZCC_FAKE_PROVIDER: '1', ZCC_SKIP_PLUGIN_NPM: '1', ZCC_OFFICIAL_MARKETPLACE_URL: 'off',
    ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off', ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off' },
});

type AuthoredPage = { pluginId: string; projectId: string; name: string };

async function expectBuilderReceived(page: Page, projectId: string, request: string) {
  await expect.poll(async () => page.evaluate(async ({projectId, request}) => {
    const { threads } = await (await fetch('/api/v1/threads?projectId=' + encodeURIComponent(projectId))).json();
    for (const thread of threads) {
      const events = await (await fetch('/api/v1/threads/' + thread.id + '/events')).json();
      if (JSON.stringify(events).includes(request)) return true;
    }
    return false;
  }, {projectId, request}), {timeout:45_000}).toBe(true);
}

async function listPages(page: Page): Promise<AuthoredPage[]> {
  return page.evaluate(async () => {
    const response = await fetch('/api/v1/view-pages');
    if (!response.ok) throw Error('Could not list authored pages: ' + response.status);
    return (await response.json()).pages;
  });
}

async function publishExample(page: Page, home: string, authored: AuthoredPage, showOwner: boolean) {
  const project = await page.evaluate(async id => (await window.cc.projects.list()).find(p => p.id === id), authored.projectId);
  expect(project).toBeDefined();
  const source = realpathSync(project!.path);
  const withinHome = relative(realpathSync(home), source);
  expect(withinHome).not.toBe('');
  expect(isAbsolute(withinHome)).toBe(false);
  expect(withinHome.split(sep)[0]).not.toBe('..');
  writeFileSync(join(source, 'app.tsx'), `import { createElement as h } from 'react';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';
function Desk() {
  return h('section', {}, h('h2', {}, 'Renewals due this month'),
    h('p', {}, 'Example renewal · December 10')${showOwner ? ", h('p', {}, 'Account owner · Avery')" : ''});
}
export default definePluginApp(app => app.slots.navPanel({
  id: 'main', title: ${JSON.stringify(title)}, placement: 'unlisted', icon: 'Calendar', component: Desk
}));
`);
  const response = await page.request.post(new URL('/api/v1/plugin-apps/' + authored.pluginId + '/reload', page.url()).href, { data: {} });
  expect(response.ok(), await response.text()).toBe(true);
}

test('builds, previews, adds and updates the same authored page from the view editor', async ({ app, home }) => {
  test.setTimeout(150_000);
  const page = app.window;
  await page.setViewportSize({width: 1440, height: 950});
  const editor = page.getByRole('region', {name: 'Customize view', exact:true});
  const switcher = page.locator('.work-mode-switch > summary:visible').first();
  async function propose(instruction: string, action: string) {
    await switcher.click();
    await page.getByRole('button', {name:'Customize view', exact:true}).click();
    const panel = editor.getByTestId('thread-secondary-panel');
    const toggle = editor.getByRole('button', { name: 'Customize with AI', exact: true });
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    if (instruction === edit) await expect(panel.getByRole('region', { name: title + ' preview' })).toBeVisible();
    const suggestions = panel.getByRole('article').filter({ hasText: 'Here is the update I suggest.' });
    const previous = await suggestions.count();
    await panel.getByTestId('thread-command-input').fill(instruction);
    await panel.getByTestId('thread-command-send').click();
    await expect(suggestions).toHaveCount(previous + 1);
    const suggestion = suggestions.last();
    await expect(suggestion).toBeVisible();
    await suggestion.hover();
    await suggestion.getByTestId('thread-chat-message-action-review-view-changes').click();
    await expect(editor.getByRole('button', {name:action, exact:true})).toBeVisible();
  }

  await propose(build, 'Build page');
  expect(await listPages(page)).toEqual([]);
  await editor.getByRole('button', {name:'Build page', exact:true}).click();
  await expect.poll(async () => (await listPages(page)).map(item => item.name), {timeout:45_000}).toEqual([title]);
  const [authored] = await listPages(page);
  await expectBuilderReceived(page, authored!.projectId, build);
  const makeHome = editor.getByRole('button', {name:'Make Basic home', exact:true});
  await publishExample(page, home, authored!, false);
  await expect(editor.getByRole('heading', {name:'Renewals due this month'})).toBeVisible({timeout:45_000});
  await makeHome.click();
  await editor.getByRole('button', {name:'Save view', exact:true}).click();
  const destination = 'panel:' + authored!.pluginId + '/main';
  await expect.poll(() => page.evaluate(async () => {
    const config = await window.cc.config.get();
    return Object.values(config.viewProfilePreferences?.entries ?? {}).map(view => view?.basicHome);
  })).toContain(destination);
  await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
  const shortcut = page.getByTestId('basic-ui-sidebar').getByRole('link', {name:title, exact:true});
  await shortcut.click();
  await expect(page.getByRole('heading', {name:'Renewals due this month'})).toBeVisible();
  const pageUrl = page.url();
  expect(new URL(pageUrl).pathname).toBe('/plugins/' + authored!.pluginId + '/main');
  await page.reload();
  await expect(shortcut).toBeVisible();

  await propose(edit, 'Update page');
  await editor.getByRole('button', {name:'Update page', exact:true}).click();
  await expectBuilderReceived(page, authored!.projectId, edit);
  await publishExample(page, home, authored!, true);
  await expect(editor.getByText('Account owner · Avery', {exact:true})).toBeVisible({timeout:45_000});
  await editor.getByRole('button', {name:'Save view', exact:true}).click();
  await shortcut.click();
  await expect(page).toHaveURL(pageUrl);
  await expect(page.getByText('Account owner · Avery', {exact:true})).toBeVisible();
  expect((await listPages(page)).map(({pluginId,projectId}) => ({pluginId,projectId})))
    .toEqual([{pluginId:authored!.pluginId, projectId:authored!.projectId}]);
});
