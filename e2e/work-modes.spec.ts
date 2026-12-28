import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Locator } from '@playwright/test';
import { startMobileGateway } from '../apps/server/src/mobile/gateway.js';
import { freePort } from './fixtures/sshd.js';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';
import { openNotifications, selectTitlebarControl } from './fixtures/titlebar-controls.js';

function seedMode(home: string) {
  const rootDir = join(home, 'work-mode-fixture');
  const directory = join(home, '.zcc', 'plugins');
  mkdirSync(rootDir, { recursive: true });
  mkdirSync(directory, { recursive: true });
  const inbox = join(home, '.zcc', 'inbox');
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, 'entries.jsonl'), JSON.stringify({
    id: 'profile-check-in', projectId: 'default', ts: Date.now(), subject: 'Engineering review ready', comments: 'Review the run.', docs: [], report: true,
  }) + '\n');
  writeFileSync(join(rootDir, 'package.json'), JSON.stringify({
    name: 'zcc-plugin-work-mode-fixture', version: '1.0.0', type: 'module',
    engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: 'Work mode fixture', description: 'Test another native work mode', branding: { icon: 'BriefcaseBusiness' }, server: './server.mjs', app: './app.js' }
  }));
  writeFileSync(join(rootDir, 'server.mjs'), 'export default function plugin() {}');
  writeFileSync(join(rootDir, 'app.js'), `
    const { createElement: h, useState } = globalThis.__ZCC_HOST_REACT__;
    const Sidebar = ({ openPage }) => {
      const [search, setSearch] = useState('');
      return h('div', {}, h('input', { 'aria-label': 'Fixture search', value: search, onChange: e => setSearch(e.target.value) }),
        h('button', { onClick: () => openPage('record-1') }, 'Fixture record'));
    };
    export default { __zccPluginApp: true, setup(app) {
      app.slots.navPanel({
        id: 'records', title: 'Records', icon: 'BriefcaseBusiness', placement: 'unlisted',
        component: ({ subPath }) => h('h1', {}, subPath ? 'Record detail' : 'Record home'),
        experimental_workMode: { sidebar: Sidebar },
        experimental_profileBots: {
          list: async () => [
            { id: 'prep', name: 'Fixture prep', projectId: 'default', suggestedProfiles: ['work-mode-fixture/records'] },
            { id: 'triage', name: 'Fixture triage', projectId: 'default' }
          ],
          open: async () => 'fixture-thread'
        }
      });
    }};
  `);
  writeFileSync(join(directory, 'installed.json'), JSON.stringify({ version: 1, plugins: [{
    id: 'work-mode-fixture', name: 'Work mode fixture', version: '1.0.0', description: 'Test another native work mode',
    icon: 'BriefcaseBusiness', enabled: true, status: 'running', statusDetail: null,
    provenance: 'direct', sourceKind: 'path', source: `path:${rootDir}`, rootDir,
    serverEntry: './server.mjs', appEntry: './app.js', npmResolvedVersion: null, npmIntegrity: null,
    gitResolvedCommit: null, catalogMarketplace: null, catalogEntryId: null, installedAt: Date.now(), updatedAt: Date.now()
  }] }));
}

test('opens a plugin link in its own desktop browser panel', async ({ home }) => {
  const fixture = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<title>Plugin browser fixture</title>');
  });
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
  try {
    const address = fixture.address();
    if (!address || typeof address === 'string') throw Error('Missing browser fixture port');
    const url = `http://127.0.0.1:${address.port}/docs`;
    seedMode(home);
    const appPath = join(home, 'work-mode-fixture', 'app.js');
    const source = readFileSync(appPath, 'utf8');
    writeFileSync(appPath, source.replace("component: ({ subPath }) => h('h1', {}, subPath ? 'Record detail' : 'Record home'),", `
      component: () => {
        const navigate = globalThis.__ZCC_PLUGIN_RUNTIME__.useZccNavigate();
        return h('a', { href: ${JSON.stringify(url)}, onClick: event => {
          if (navigate.openPanelBrowser?.(event.currentTarget.href)) event.preventDefault();
        } }, 'Open fixture docs');
      },
    `));
    const app = await launchApp(home, recordsOptions);
    try {
      const page = app.window;
      await page.setViewportSize({ width: 1440, height: 850 });
      await page.getByLabel('View: Default').click();
      await page.getByRole('button', { name: 'Records', exact: true }).click();
      await page.getByRole('link', { name: 'Open fixture docs' }).click();
      await expect(page.getByTestId('thread-browser-address')).toHaveValue(url);
      await expect(page).toHaveURL(/\/plugins\/work-mode-fixture\/records(?:\/overview)?$/);
      await expect(page.getByRole('link', { name: 'Open fixture docs' })).toBeVisible();
    } finally {
      await closeApp(app.electron);
    }
  } finally {
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});

test('Basic opens the cockpit as home and saves an independent sidebar order', async ({ home }) => {
  test.setTimeout(100_000);
  seedMode(home);
  const appPath = join(home, 'work-mode-fixture', 'app.js');
  const source = readFileSync(appPath, 'utf8');
  writeFileSync(appPath, source.replace('app.slots.navPanel({', `
    app.slots.navPanel({
      id: 'cockpit', title: 'Sprint cockpit', icon: 'LayoutDashboard',
      placement: 'unlisted', experimental_basicHomeFor: 'default',
      component: () => h('h1', {}, 'My sprint work')
    });
    app.slots.navPanel({
  `));
  const app = await launchApp(home, options);
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    await expect(page).toHaveURL(/\/$/);
    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    await expect(page.getByRole('heading', { name: 'My sprint work' })).toBeVisible();
    const sidebar = page.getByTestId('basic-ui-sidebar');
    const items = sidebar.locator('[data-basic-sidebar-item], [data-sortable-sidebar-section-id]');
    const searchEverything = sidebar.getByRole('button', { name: /Search everything/ });
    await expect(searchEverything).not.toHaveAttribute('aria-roledescription', 'sortable');
    const actions = [/New chat/, /Needs you/, /Files/, /Zana/];
    const cockpit = sidebar.getByRole('link', { name: 'Sprint cockpit', exact: true });
    await expect(cockpit).toHaveCSS('min-height', '26px');
    await expect(cockpit).toHaveCSS('padding-block-start', '3px');
    expect((await cockpit.boundingBox())!.height).toBeLessThan(28);
    await expect(sidebar.getByText('View shortcuts', { exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: /^Reorder / })).toHaveCount(0);
    await expect(items).toHaveText([...actions, /Sprint cockpit/, /Bots/, /Conversations/]);
    const advancedOrder = await page.evaluate(() => window.localStorage.getItem('zcc.sidebarNavOrder'));
    await page.locator('.titlebar').getByLabel('View: Default').click();
    await page.getByRole('button', { name: 'Customize view' }).click();
    const basicTab = page.getByRole('tabpanel', { name: 'Basic' });
    await basicTab.getByRole('button', { name: 'Move Conversations up' }).click();
    await basicTab.getByRole('button', { name: 'Move Conversations up' }).click();
    await page.getByRole('button', { name: 'Save view' }).click();
    await expect(items).toHaveText([...actions, /Conversations/, /Sprint cockpit/, /Bots/]);
    const recent = sidebar.getByRole('navigation', { name: 'Recent conversations' });
    const search = recent.getByRole('searchbox', { name: 'Search chats' });
    await expect(search).toHaveCount(0);
    await recent.getByRole('button', { name: 'Search chats', exact: true }).click();
    await expect(recent.locator('.basic-ui-chat-search + .basic-ui-conversations-heading')).toHaveText(/Conversations/);
    await search.fill('meeting');
    await expect(search).toBeFocused();
    await expect(sidebar.getByRole('link', { name: 'Sprint cockpit' })).toHaveCount(0);
    await expect(recent).toBeVisible();
    await search.clear();
    await sidebar.getByRole('link', { name: 'New chat', exact: true }).click();
    const chatUrl = page.url();
    const cockpitBox = (await cockpit.boundingBox())!;
    const botsBox = (await sidebar.getByRole('region', { name: 'Bots', exact: true }).boundingBox())!;
    const x = cockpitBox.x + cockpitBox.width / 2;
    await page.mouse.move(x, cockpitBox.y + cockpitBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, botsBox.y + botsBox.height * .75, { steps: 15 });
    await page.mouse.up();
    await expect(items).toHaveText([...actions, /Conversations/, /Bots/, /Sprint cockpit/]);
    await expect(page).toHaveURL(chatUrl);
    const botsHeading = sidebar.getByRole('button', { name: 'Bots', exact: true });
    await botsHeading.press('Space');
    const dragStatus = sidebar.locator('[role="status"][aria-live="assertive"]');
    await expect(dragStatus).toContainText('was moved over droppable area basic-section:bots/bots');
    // dnd-kit installs the keyboard listener on the next task after pickup.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    await page.keyboard.press('ArrowUp');
    await expect(dragStatus).toContainText('was moved over droppable area basic-section:conversations');
    await page.keyboard.press('Space');
    await expect(items).toHaveText([...actions, /Bots/, /Conversations/, /Sprint cockpit/]);
    const conversationsHeading = sidebar.getByRole('button', { name: 'Conversations', exact: true });
    const from = (await conversationsHeading.boundingBox())!;
    const to = (await botsHeading.boundingBox())!;
    await page.mouse.move(from.x + 12, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 12, to.y + to.height / 2, { steps: 15 });
    await page.mouse.up();
    await expect(items).toHaveText([...actions, /Conversations/, /Bots/, /Sprint cockpit/]);
    await expect(conversationsHeading).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => page.evaluate(async () =>
      (await window.cc.config.get()).viewProfilePreferences?.entries.default?.basicSidebarOrder
    )).toEqual(['basic-action:new-chat', 'basic-action:needs-you', 'basic-action:files', 'basic-action:assistant',
      'basic-section:conversations', 'basic-section:bots/bots', 'panel:work-mode-fixture/cockpit']);
    await page.reload();
    await expect(items).toHaveText([...actions, /Conversations/, /Bots/, /Sprint cockpit/]);
    const files = sidebar.getByRole('button', { name: 'Files', exact: true });
    const assistant = sidebar.getByRole('button', { name: 'Zana', exact: true });
    await expect(assistant).toHaveAttribute('aria-roledescription', 'sortable');
    await files.dragTo(assistant, { steps: 15 });
    const moved = [/New chat/, /Needs you/, /Zana/, /Files/, /Conversations/, /Bots/, /Sprint cockpit/];
    await expect(items).toHaveText(moved);
    await expect(searchEverything).toBeVisible();
    await page.reload();
    await expect(items).toHaveText(moved);
    await files.click();
    await expect(sidebar.getByRole('region', { name: 'Files' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(files).toBeFocused();
    expect(await page.evaluate(() => window.localStorage.getItem('zcc.sidebarNavOrder'))).toBe(advancedOrder);
    await sidebar.getByRole('link', { name: 'New chat', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'My sprint work' })).toBeHidden();
    await sidebar.getByRole('link', { name: 'Sprint cockpit', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'My sprint work' })).toBeVisible();
  } finally {
    await closeApp(app.electron);
  }
});

const options = {
  initialConfig: { theme: 'light', sponsorPromptDismissed: true },
  env: {
    ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off',
    ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off', ZCC_SKIP_PLUGIN_NPM: '1',
  }
};

const recordsView = {
  name: 'Records', provider: 'work-mode-fixture/records', home: 'overview', showContext: true,
  destinations: [{ id: 'overview', visible: true }, { id: 'app:inbox', visible: true }]
};
const recordsOptions = {
  ...options,
  initialConfig: {
    ...options.initialConfig,
    viewProfilePreferences: { entries: { 'local-records': recordsView } }
  }
};

for (const legacyDisabled of [false, true]) {
  test(`starter views are always available ${legacyDisabled ? 'with a legacy disabled setting' : 'on a fresh install'}`, async ({ home }) => {
    test.setTimeout(100_000);
    const app = await launchApp(home, { ...options, initialConfig: {
      ...options.initialConfig,
      ...(legacyDisabled ? { customViewsEnabled: false } : {})
    } });
    try {
      const page = app.window;
      await page.setViewportSize({ width: 1440, height: 850 });
      const switcher = page.locator('.work-mode-switch > summary');
      await expect(switcher).toHaveAccessibleName('View: Default');
      await page.goto(new URL('/settings/experimental', page.url()).href);
      await expect(page.getByRole('heading', { name: 'Experimental features' })).toBeVisible();
      await expect(page.getByRole('switch', { name: 'Custom views', exact: true })).toHaveCount(0);
      const choices = page.locator('.work-mode-options');
      await switcher.click();
      await expect.poll(() => choices.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))))
        .toEqual(['Default']);

      await page.getByRole('button', { name: 'Duplicate view' }).click();
      const editor = page.getByRole('region', { name: 'Duplicate view' });
      await editor.getByLabel('Name', { exact: true }).fill('My desk');
      await editor.getByRole('button', { name: 'Create view' }).click();
      await expect(switcher).toHaveAccessibleName('View: My desk');
      await expect.poll(() => page.evaluate(async () =>
        Object.values((await window.cc.config.get()).viewProfilePreferences?.entries ?? {}).some(view => view?.name === 'My desk')
      )).toBe(true);
      await page.reload();
      await expect(switcher).toHaveAccessibleName('View: My desk');
      await switcher.click();
      await page.getByRole('button', { name: 'Browse views', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Views', exact: true })).toBeVisible();
    } finally { await closeApp(app.electron); }
  });
}

test('keeps New chat reachable across Views and omits the Projects shortcut in Basic', async ({ home }) => {
  test.setTimeout(100_000);
  seedMode(home);
  const projectPath = join(home, 'Sidebar project');
  mkdirSync(projectPath);
  const app = await launchApp(home, recordsOptions);
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.evaluate(async path => {
      const result = await window.cc.projects.add(path);
      if (!result.ok) throw new Error(result.message);
    }, projectPath);
    await page.reload();
    const advanced = page.locator('.sidebar--global');
    const newChat = advanced.getByRole('link', { name: /^New chat$/i });
    const dragNewChatTo = async (targetId: string) => {
      const target = advanced.locator(`[data-sidebar-nav-id="${targetId}"]`);
      const [from, to] = await Promise.all([newChat.boundingBox(), target.boundingBox()]);
      await page.mouse.move(from!.x + 12, from!.y + from!.height / 2);
      await page.mouse.down();
      await page.mouse.move(to!.x + 12, to!.y + to!.height / 2, { steps: 12 });
      await page.mouse.up();
    };
    await expect(advanced.getByRole('link').first()).toHaveAccessibleName(/^New chat$/i);
    await dragNewChatTo('inbox');
    await expect.poll(() => page.evaluate(async () => (await window.cc.config.get()).sidebarNavOrder?.slice(0, 2))).toEqual(['inbox', 'home']);
    await dragNewChatTo('inbox');
    await expect.poll(() => page.evaluate(async () => (await window.cc.config.get()).sidebarNavOrder?.slice(0, 2))).toEqual(['home', 'inbox']);
    await expect(advanced.getByTestId('sidebar-projects-heading')).toHaveText(/^(Machines|Projects)$/);
    await expect(advanced.getByRole('button', { name: 'Projects', exact: true })).toHaveCount(0);
    await page.getByLabel('View: Default').click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    const rail = page.getByRole('navigation', { name: 'Records navigation' });
    await expect(rail).toBeVisible();
    await expect(advanced.getByRole('link').first()).toHaveAccessibleName(/^New chat$/i);
    const shortcuts = rail.locator('[data-sortable-nav-id]');
    await expect(shortcuts.first()).toHaveAttribute('data-sortable-nav-id', 'app:new');
    await dragNewChatTo('overview');
    await expect(shortcuts.first()).toHaveAttribute('data-sortable-nav-id', 'overview');
    await expect(shortcuts.nth(1)).toHaveAttribute('data-sortable-nav-id', 'app:new');
    await expect.poll(() => page.evaluate(async () => (await window.cc.config.get()).viewProfilePreferences
      ?.entries['local-records']?.destinations.filter(row => row.visible).map(row => row.id).slice(0, 2))).toEqual(['overview', 'app:new']);
    await page.reload();
    await expect(shortcuts.nth(1)).toHaveAttribute('data-sortable-nav-id', 'app:new');
    await newChat.click();
    await expect(page).toHaveURL(/\/threads\/new$/);
    await expect(page.getByLabel('View: Records')).toBeVisible();
    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    const basic = page.getByTestId('basic-ui-sidebar');
    await expect(basic.getByRole('link', { name: 'New chat', exact: true })).toBeVisible();
    await expect(basic.getByRole('button', { name: 'Projects', exact: true })).toHaveCount(0);
    await expect(page.locator('.app-shell')).toHaveAttribute('data-ui-mode', 'basic');
  } finally {
    await closeApp(app.electron);
  }
});

test('View More contains actions and removed pages return to Customize view', async ({ home }) => {
  seedMode(home);
  const app = await launchApp(home, recordsOptions);
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.getByLabel('View: Default').click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    const rail = page.getByRole('navigation', { name: 'Records navigation' });
    const more = page.getByRole('button', { name: 'More', exact: true });
    const menu = page.getByRole('menu', { name: 'Sidebar navigation options' });
    const inbox = rail.getByRole('button', { name: /^Inbox/ });
    await more.click();
    await expect(menu.getByRole('menuitem')).toHaveText(['Open plugin', 'Customize view', 'Report a bug']);
    await more.click();

    await inbox.click();
    await expect(page).toHaveURL(/\/inbox(?:[?#]|$)/);
    await inbox.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Remove from View' }).click();
    await expect(inbox).toHaveCount(0);
    await expect(page).toHaveURL(/\/plugins\/work-mode-fixture\/records(?:\/overview)?$/);
    await expect.poll(() => page.evaluate(async () => (await window.cc.config.get()).viewProfilePreferences
      ?.entries['local-records']?.destinations.find(row => row.id === 'app:inbox')?.visible)).toBe(false);
    await page.reload();
    await expect(rail.getByRole('textbox', { name: 'Fixture search' })).toBeVisible();
    await more.click();
    await expect(menu.getByRole('menuitem')).toHaveText(['Open plugin', 'Customize view', 'Report a bug']);
    await menu.getByRole('menuitem', { name: 'Customize view' }).click();

    const editor = page.getByRole('region', { name: 'Customize view' });
    await expect(editor.getByRole('tab', { name: 'Advanced', selected: true })).toBeVisible();
    const inboxChoice = editor.getByRole('checkbox', { name: 'Show Inbox in sidebar' });
    const catalog = editor.getByRole('region', { name: 'Available to add' });
    await expect(catalog.getByRole('checkbox', { name: 'Show Inbox in sidebar' })).not.toBeChecked();
    const sidebar = editor.getByRole('table', { name: 'On sidebar' });
    const sidebarBounds = (await sidebar.boundingBox())!;
    const catalogBounds = (await catalog.boundingBox())!;
    expect(sidebarBounds.x + sidebarBounds.width).toBeLessThan(catalogBounds.x);
    await inboxChoice.check();
    await expect(inboxChoice).toBeFocused();
    await sidebar.getByRole('button', { name: 'Reorder Inbox', exact: true }).dragTo(
      catalog.getByRole('heading', { name: 'Available to add' }), { steps: 14 });
    await expect(catalog.getByRole('checkbox', { name: 'Show Inbox in sidebar' })).not.toBeChecked();
    const newChat = sidebar.getByRole('button', { name: 'Reorder New Chat', exact: true });
    await catalog.getByText('Inbox', { exact: true }).dragTo(newChat, { steps: 14, targetPosition: { x: 10, y: 4 } });
    await expect(sidebar.getByRole('checkbox').first()).toHaveValue('app:inbox');
    // dnd-kit briefly suppresses the click generated by a pointer drop.
    const save = editor.getByRole('button', { name: 'Save view', exact: true });
    await expect(async () => {
      if (await save.isVisible()) await save.click();
      await expect(editor).toBeHidden({ timeout: 1_000 });
    }).toPass({ timeout: 5_000 });
    await inbox.click();
    await expect(page).toHaveURL(/\/inbox(?:[?#]|$)/);
    await expect(page.getByLabel('View: Records')).toBeVisible();
  } finally {
    await closeApp(app.electron);
  }
});

test('drags Sidebar rows in Customize view and saves both interface orders', async ({ home }) => {
  test.setTimeout(120_000);
  const app = await launchApp(home, options);
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.getByLabel('View: Default').click();
    await page.getByRole('button', { name: 'Customize view', exact: true }).click();
    const editor = page.getByRole('region', { name: 'Customize view' });
    const advanced = editor.getByRole('tabpanel', { name: 'Advanced' }).getByRole('table', { name: 'On sidebar' });
    const scheduler = advanced.getByRole('button', { name: 'Reorder Scheduler', exact: true });
    const inbox = advanced.getByRole('button', { name: 'Reorder Inbox', exact: true });
    const advancedOrder = () => advanced.getByRole('checkbox').evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).value));
    const original = await advancedOrder();
    const originalRowsInCurrentOrder = async () => (await advancedOrder()).filter(id => original.includes(id));
    const savedOrder = original.filter(id => id !== 'app:scheduler');
    savedOrder.splice(savedOrder.indexOf('app:inbox'), 0, 'app:scheduler');

    await scheduler.scrollIntoViewIfNeeded();
    const [from, to] = await Promise.all([scheduler.boundingBox(), inbox.boundingBox()]);
    await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
    await page.mouse.down();
    await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect.poll(originalRowsInCurrentOrder).toEqual(savedOrder);

    const announcedPosition = (position: number) => editor.getByText(new RegExp('^Position ' + position + ' of [0-9]+\\.$'));
    async function pickUp(handle: Locator, id: string) {
      await handle.scrollIntoViewIfNeeded();
      const position = (await advancedOrder()).indexOf(id) + 1;
      await handle.press('Space');
      await expect(handle).toHaveAttribute('aria-pressed', 'true');
      await expect(announcedPosition(position)).toBeAttached();
      // dnd-kit installs the keyboard listener on the next task after pickup.
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
      return position;
    }
    const schedulerPosition = await pickUp(scheduler, 'app:scheduler');
    await page.keyboard.press('ArrowDown');
    await expect(announcedPosition(schedulerPosition + 1)).toBeAttached();
    await page.keyboard.press('Escape');
    await expect(scheduler).not.toHaveAttribute('aria-pressed', 'true');
    await expect(editor.getByText('Drag canceled. Sidebar unchanged.')).toBeAttached();
    await expect.poll(originalRowsInCurrentOrder).toEqual(savedOrder);

    // Keyboard pickup starts at the focused row, even after a pointer drag.
    const initialPosition = await pickUp(inbox, 'app:inbox');
    await page.keyboard.press('ArrowUp');
    await expect(announcedPosition(initialPosition - 1)).toBeAttached();
    await page.keyboard.press('Space');
    const swapped = [...savedOrder];
    swapped.splice(swapped.indexOf('app:scheduler'), 2, 'app:inbox', 'app:scheduler');
    await expect.poll(originalRowsInCurrentOrder).toEqual(swapped);
    await advanced.getByRole('button', { name: 'Move Inbox down', exact: true }).click();
    await expect.poll(originalRowsInCurrentOrder).toEqual(savedOrder);

    await editor.getByRole('tab', { name: 'Basic', exact: true }).click();
    const basic = editor.getByRole('tabpanel', { name: 'Basic' });
    const table = basic.getByRole('table', { name: 'On sidebar' });
    await basic.getByRole('region', { name: 'Available to add' }).getByText('Scheduler', { exact: true }).dragTo(
      table.getByRole('button', { name: 'Reorder Bots', exact: true }), { steps: 14, targetPosition: { x: 10, y: 4 } });
    const rows = table.getByRole('rowheader');
    await expect(rows).toHaveText(['New chat', 'Needs you', 'Files', 'Zana', 'Scheduler', 'Bots', 'Conversations']);
    const conversations = table.getByRole('button', { name: 'Reorder Conversations', exact: true });
    await conversations.scrollIntoViewIfNeeded();
    const [conversationGrip, schedulerGrip] = await Promise.all([
      conversations.boundingBox(),
      table.getByRole('button', { name: 'Reorder Scheduler', exact: true }).boundingBox(),
    ]);
    await page.mouse.move(conversationGrip!.x + conversationGrip!.width / 2, conversationGrip!.y + conversationGrip!.height / 2);
    await page.mouse.down();
    await page.mouse.move(schedulerGrip!.x + schedulerGrip!.width / 2, schedulerGrip!.y + schedulerGrip!.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect(rows).toHaveText(['New chat', 'Needs you', 'Files', 'Zana', 'Conversations', 'Scheduler', 'Bots']);

    const save = editor.getByRole('button', { name: 'Save view', exact: true });
    await expect(async () => {
      if (await save.isVisible()) await save.press('Enter');
      await expect(editor).toBeHidden({ timeout: 1_000 });
    }).toPass({ timeout: 5_000 });
    await expect.poll(() => page.evaluate(async knownIds => {
      const view = (await window.cc.config.get()).viewProfilePreferences?.entries.default;
      return {
        advanced: view?.destinations.filter(row => row.visible && knownIds.includes(row.id)).map(row => row.id),
        basic: view?.basicSidebarOrder?.slice(-3),
      };
    }, savedOrder)).toEqual({ advanced: savedOrder, basic: ['basic-section:conversations', 'app:scheduler', 'basic-section:bots/bots'] });
  } finally {
    await closeApp(app.electron);
  }
});

test('Open plugin lists pages outside the current View and launches them from Advanced and Basic', async ({ home }) => {
  seedMode(home);
  const app = await launchApp(home, options);
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    const more = page.getByRole('button', { name: 'More', exact: true });
    const launch = page.getByRole('dialog', { name: 'Open plugin' });
    const search = launch.getByRole('combobox');
    const recordsTab = page.getByRole('tab', { name: 'Records', exact: true });
    const recordsShortcut = page.locator('.sidebar--global [data-sidebar-nav-id="work-mode-fixture/records"]');
    await expect(recordsShortcut).toHaveCount(0);
    const openAdvanced = async () => {
      await more.click();
      await page.getByRole('menuitem', { name: 'Open plugin', exact: true }).click();
      await expect(search).toBeFocused();
    };

    await openAdvanced();
    await search.press('Escape');
    await expect(more).toBeFocused();
    await openAdvanced();
    await expect(page.getByTestId('nav-docs')).toBeVisible();
    await expect(launch.getByRole('option', { name: /^Records/ })).toBeVisible();
    await expect(launch.getByRole('option', { name: /^Library/ })).toHaveCount(0);
    await search.fill('Work mode fixture');
    await expect(launch.getByRole('option', { name: /^Records/ })).toBeVisible();
    await search.press('Enter');
    await expect(page.getByRole('heading', { name: 'Record home' })).toBeVisible();
    await expect(page.getByLabel('View: Default')).toBeVisible();
    await expect(recordsTab).toHaveAttribute('aria-selected', 'true');
    await expect(recordsShortcut).toHaveCount(0);

    await openAdvanced();
    await search.fill('Work mode fixture');
    await launch.getByRole('option', { name: /^Records/ }).click();
    await expect(recordsTab).toHaveCount(1);
    await page.getByRole('button', { name: 'Close tab: Records', exact: true }).click();
    await expect(recordsTab).toHaveCount(0);
    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    await page.getByRole('button', { name: 'Open plugin', exact: true }).click();
    await search.fill('Work mode fixture');
    await search.press('Enter');
    await expect(page.getByRole('heading', { name: 'Record home' })).toBeVisible();
    await expect(recordsTab).toBeVisible();
    await expect(page.locator('.app-shell')).toHaveAttribute('data-ui-mode', 'basic');
    const viewSwitcher = page.getByLabel('View: Default');
    const tabStrip = page.getByTestId('application-tabs');
    const controls = page.locator('.titlebar-controls');
    for (const width of [1440, 760]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(viewSwitcher).toBeVisible();
      const [viewBox, tabStripBox, controlsBox] = await Promise.all([
        viewSwitcher.boundingBox(), tabStrip.boundingBox(), controls.boundingBox(),
      ]);
      expect(viewBox!.x + viewBox!.width).toBeLessThan(tabStripBox!.x);
      expect(tabStripBox!.x + tabStripBox!.width).toBeLessThan(controlsBox!.x);
    }
    await viewSwitcher.click();
    await expect(page.getByRole('button', { name: 'Default', exact: true })).toBeVisible();
  } finally {
    await closeApp(app.electron);
  }
});

test('upgrades to Default with the existing sidebar and keeps saved Salesforce layouts', async ({ home }) => {
  test.setTimeout(100_000);
  const app = await launchApp(home, { ...options, initialConfig: {
    sponsorPromptDismissed: true,
    customViewsEnabled: false,
    sidebarNavHidden: ['scheduler'],
    viewProfilePreferences: { defaultId: 'engineering', entries: {
      engineering: { name: 'Engineering', provider: 'engineering', home: 'app:agents',
        destinations: [{ id: 'app:agents', visible: true }], showContext: true },
    } },
  } });
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    const switcher = page.locator('.work-mode-switch > summary');
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(switcher).toHaveAccessibleName('View: Default');
    await expect(navigation.getByTestId('nav-agents')).toBeVisible();
    await expect(navigation.getByTestId('nav-scheduler')).toHaveCount(0);
    await switcher.click();
    await expect(page.getByRole('button', { name: 'Sales', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Support', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Engineering', exact: true }).click();
    await expect(switcher).toHaveAccessibleName('View: Engineering');
    await switcher.click();
    await page.getByRole('button', { name: 'Default', exact: true }).click();
    await expect(switcher).toHaveAccessibleName('View: Default');
    await expect(navigation.getByTestId('nav-scheduler')).toHaveCount(0);
    await page.reload();
    await expect(switcher).toHaveAccessibleName('View: Default');
  } finally { await closeApp(app.electron); }
});

test('switches the native sidebar and returns to the previous record', async ({ home }) => {
  test.setTimeout(100_000);
  seedMode(home);
  let app = await launchApp(home, recordsOptions);
  const page = app.window;
  try {
    await page.setViewportSize({ width: 1440, height: 850 });
    // The standalone desktop bridge also reads this endpoint for its first app snapshot.
    const apps = await page.evaluate(async () => (await (await fetch('/api/v1/plugin-apps')).json()).apps);
    expect(apps).toContainEqual(expect.objectContaining({ id: 'work-mode-fixture', status: 'running', appUrl: expect.any(String) }));
    const selector = (name: string) => page.locator(`summary[aria-label="View: ${name}"]`);
    await expect(selector('Default')).toBeVisible({ timeout: 40_000 });
    const projectsSection = page.getByRole('button', { name: /^(Expand|Collapse) (Projects|Machines) section$/ });
    await expect(projectsSection).toBeVisible();
    const defaultUrl = page.url();
    await selector('Default').click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record home' })).toBeVisible();
    await expect(projectsSection).toHaveCount(0);
    const rail = page.getByRole('navigation', { name: 'Records navigation' });
    await expect(rail.getByRole('button', { name: 'Fixture prep', exact: true })).toBeVisible();
    await rail.getByRole('region', { name: 'Bots', exact: true }).hover();
    await expect(rail.getByRole('button', { name: /^Reorder / })).toHaveCount(0);
    await rail.getByRole('textbox', { name: 'Fixture search' }).fill('find me');
    await rail.getByRole('button', { name: 'Fixture record' }).click();
    await expect(page.getByRole('heading', { name: 'Record detail' })).toBeVisible();
    await expect(rail.getByRole('textbox', { name: 'Fixture search' })).toHaveValue('find me');
    await expect(page.locator('.titlebar-bell')).toBeVisible();
    await selector('Records').click();
    await page.getByRole('button', { name: 'Default', exact: true }).click();
    await expect(page).toHaveURL(defaultUrl);
    await expect(rail).toHaveCount(0);
    await selector('Default').click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record detail' })).toBeVisible();
    await openNotifications(page);
    const review = page.getByRole('button', { name: /Engineering review ready/ });
    await expect(review).toContainText('Default');
    await review.click();
    await expect(selector('Default')).toBeVisible();
    await expect(page).toHaveURL(/\/inbox(?:[?#]|$)/);
    await selector('Default').click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record detail' })).toBeVisible();
    await selector('Records').click();
    await page.getByRole('button', { name: 'Duplicate view' }).click();
    const editor = page.getByRole('region', { name: 'Duplicate view' });
    await editor.getByLabel('Name', { exact: true }).fill('Review desk');
    await editor.getByLabel('Show Machines and Projects in sidebar').check();
    await expect(editor.getByRole('searchbox', { name: 'Find bots to pin' })).toBeHidden();
    await editor.getByRole('button', { name: /^Bots \d+ pinned$/, expanded: false }).click();
    await editor.getByRole('button', { name: 'Pin Fixture triage' }).click();
    await editor.getByRole('button', { name: 'Unpin Fixture prep' }).click();
    await editor.getByRole('button', { name: /^Bots \d+ pinned$/, expanded: true }).click();
    await expect(editor.getByRole('region', { name: 'Pinned bots' })).toBeHidden();
    await editor.getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('option', { name: 'Inbox', exact: true }).click();
    await editor.getByLabel('Default for new windows').check();
    await editor.getByRole('button', { name: 'Create view' }).click();
    await expect(selector('Review desk')).toBeVisible();
    await expect(projectsSection).toBeVisible();
    await expect(page).toHaveURL(/\/inbox(?:[?#]|$)/);
    await expect.poll(() => page.evaluate(async () => Boolean((await window.cc.config.get()).viewProfilePreferences))).toBe(true);
    const origin = new URL(page.url()).origin;
    await closeApp(app.electron);
    app = await launchApp(home, { ...options, env: { ...options.env, ZCC_SERVER_PORT: String(await freePort()) } });
    await expect(app.window.locator('summary[aria-label="View: Review desk"]')).toBeVisible({ timeout: 30_000 });
    const bots = app.window.getByRole('region', { name: 'Bots', exact: true });
    await expect(bots.getByRole('button', { name: 'Fixture prep', exact: true })).toBeVisible();
    await bots.getByRole('button', { name: 'Pinned only', exact: true }).click();
    await expect(bots.getByRole('button', { name: 'Fixture triage', exact: true })).toBeVisible();
    await expect(bots.getByRole('button', { name: 'Fixture prep', exact: true })).toHaveCount(0);
    expect(new URL(app.window.url()).origin).not.toBe(origin);
    await expect(app.window).toHaveURL(/\/inbox(?:[?#]|$)/);
  } finally {
    await closeApp(app.electron);
  }
});

test('keeps the Bots filter and collapsed state after opening a project and after a restart', async ({ home }) => {
  test.setTimeout(150_000);
  seedMode(home);
  const projectPath = join(home, 'Collapse project');
  mkdirSync(projectPath);
  const deskView = {
    name: 'Desk', provider: 'engineering', home: 'app:inbox', showContext: true,
    pinnedBots: [{ contributorId: 'work-mode-fixture', botId: 'triage' }],
    destinations: ['app:inbox', 'collection:bots', 'collection:projects'].map(id => ({ id, visible: true }))
  };
  let app = await launchApp(home, { ...options, initialConfig: {
    ...options.initialConfig,
    viewProfilePreferences: { version: 2, entries: { 'local-desk': deskView }, defaultId: 'local-desk' }
  } });
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.evaluate(async path => {
      const result = await window.cc.projects.add(path);
      if (!result.ok) throw new Error(result.message);
    }, projectPath);
    await expect(page.locator('summary[aria-label="View: Desk"]')).toBeVisible({ timeout: 40_000 });
    const bots = page.getByRole('region', { name: 'Bots', exact: true });
    const heading = bots.getByRole('button', { name: 'Bots', exact: true });
    const filter = bots.getByRole('button', { name: 'Pinned only', exact: true });
    await expect(bots.getByRole('button', { name: 'Fixture prep', exact: true })).toBeVisible();
    await filter.click();
    await expect(filter).toHaveAttribute('aria-pressed', 'true');
    await heading.click();
    await expect(heading).toHaveAttribute('aria-expanded', 'false');

    const projects = page.getByTestId('sidebar-projects-heading');
    if (await projects.getAttribute('aria-expanded') === 'false') await projects.click();
    await page.getByRole('button', { name: 'Open Collapse project', exact: true }).click();
    // The section must really unmount, or this would pass without saved state.
    await expect(bots).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to all projects', exact: true }).click();
    await expect(heading).toHaveAttribute('aria-expanded', 'false');
    await expect(filter).toHaveAttribute('aria-pressed', 'true');

    await expect.poll(() => page.evaluate(async () => {
      const config = await window.cc.config.get();
      return [config.collapsedSections?.['profile-bots:local-desk'], config.pinnedOnlySections?.['profile-bots:local-desk']];
    })).toEqual([true, true]);
    await closeApp(app.electron);
    app = await launchApp(home, options);
    const restarted = app.window.getByRole('region', { name: 'Bots', exact: true });
    const restartedHeading = restarted.getByRole('button', { name: 'Bots', exact: true });
    await expect(restartedHeading).toHaveAttribute('aria-expanded', 'false', { timeout: 30_000 });
    await restartedHeading.click();
    await expect(restarted.getByRole('button', { name: 'Fixture triage', exact: true })).toBeVisible();
    await expect(restarted.getByRole('button', { name: 'Fixture prep', exact: true })).toHaveCount(0);
  } finally {
    await closeApp(app.electron);
  }
});

test('Basic uses shared views, opens records, edits a layout and returns to its conversation sidebar', async ({ home }) => {
  test.setTimeout(100_000);
  seedMode(home);
  const app = await launchApp(home, recordsOptions);
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    const sidebar = page.getByTestId('basic-ui-sidebar');
    const picker = page.locator('.titlebar .work-mode-switch > summary');
    await expect(picker).toHaveAccessibleName('View: Default');
    await expect(sidebar.locator('.work-mode-switch')).toHaveCount(0);
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
    await expect(sidebar).toBeHidden();
    await picker.click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await expect(sidebar).toBeVisible();
    await expect(sidebar.getByText('View shortcuts')).toHaveCount(0);
    await picker.click();
    await page.getByRole('button', { name: 'Customize view', exact: true }).click();
    const customize = page.getByRole('region', { name: 'Customize view' });
    await expect(customize.getByRole('tab', { name: 'Basic', selected: true })).toBeVisible();
    await customize.getByRole('checkbox', { name: 'Show Records in Basic', exact: true }).check();
    await customize.getByRole('button', { name: 'Save view' }).click();
    await expect(sidebar.getByRole('button', { name: 'Fixture prep' })).toHaveCount(0);
    const recordsLink = sidebar.getByRole('link', { name: 'Records', exact: true });
    await recordsLink.click();
    await expect(page.getByRole('heading', { name: 'Record home' })).toBeVisible();
    await sidebar.getByRole('button', { name: 'Search chats', exact: true }).click();
    const search = sidebar.getByRole('searchbox', { name: 'Search chats' });
    await search.fill('meeting');
    await expect(recordsLink).toHaveCount(0);
    await search.fill('');
    const record = page.url() + '/record-1';
    await page.goto(record);
    await expect(page.getByRole('heading', { name: 'Record detail' })).toBeVisible();
    await expect(sidebar.getByRole('navigation', { name: 'Recent conversations' })).toBeVisible();
    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-advanced'));
    await expect(page.locator('.titlebar summary[aria-label="View: Records"]')).toBeVisible();
    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    await expect(page).toHaveURL(record);
    await expect(picker).toHaveAccessibleName('View: Records');
    await picker.click();
    await page.getByRole('button', { name: 'Duplicate view' }).click();
    const editor = page.getByRole('region', { name: 'Duplicate view' });
    await editor.getByLabel('Name', { exact: true }).fill('Customer desk');
    await editor.getByRole('button', { name: 'Create view' }).click();
    await expect(picker).toHaveAccessibleName('View: Customer desk');
    await expect(sidebar.getByRole('link', { name: 'Records', exact: true })).toBeVisible();
    await picker.click();
    await page.getByRole('button', { name: 'Customize view', exact: true }).click();
    await customize.getByRole('checkbox', { name: 'Show Records in Basic', exact: true }).uncheck();
    await customize.getByRole('button', { name: 'Save view' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(sidebar.getByRole('link', { name: 'Records', exact: true })).toHaveCount(0);
    await picker.click();
    await page.getByRole('button', { name: 'Browse views' }).click();
    await expect(page.getByRole('heading', { name: 'Views', exact: true })).toBeVisible();
    await page.reload();
    await expect(picker).toHaveAccessibleName('View: Customer desk');
    await sidebar.getByRole('link', { name: 'New chat', exact: true }).click();
    await expect(page.getByTestId('basic-ui-unsupported')).toHaveCount(0);
    await expect(page.locator('.app-shell')).toHaveAttribute('data-ui-mode', 'basic');
  } finally { await closeApp(app.electron); }
});

test('adds a borrowed record sidebar to Default in the paired phone drawer', async ({ home }) => {
  test.setTimeout(100_000);
  seedMode(home);
  const app = await launchApp(home, recordsOptions);
  try {
    await expect.poll(() => app.window.evaluate(async () =>
      (await window.cc.pluginApps.list()).find(row => row.id === 'work-mode-fixture')?.status
    ), { timeout: 25_000 }).toBe('running');
    const port = await freePort();
    const publicUrl = `http://127.0.0.1:${port}`;
    const gateway = await startMobileGateway({ upstream: new URL(app.window.url()).origin, publicUrl, port });
    try {
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        // The paired browser stores personal views per origin, independently of desktop config.
        await context.addInitScript(({ origin, view }) => {
          if (location.origin !== origin) return;
          const key = 'zcc.view-profiles.v1/local-records';
          if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(view));
        }, { origin: publicUrl, view: recordsView });
        const pairing = await context.request.post(publicUrl + '/_mobile/pair', { data: { code: gateway.pair().code, label: 'View layouts' } });
        const { credential } = await pairing.json();
        expect((await context.request.post(publicUrl + '/_mobile/session', { headers: { authorization: 'Bearer ' + credential } })).ok()).toBe(true);
        const phone = await context.newPage();
        await phone.goto(publicUrl + '/agents');
        await expect(phone).toHaveURL(/\/agents$/);
        const drawer = phone.getByRole('dialog', { name: 'Navigation', exact: true });
        const expand = phone.getByRole('button', { name: 'Expand sidebar', exact: true });
        await expand.click();
        await expect(drawer.getByRole('link', { name: 'New Chat', exact: true })).toBeVisible();
        await drawer.getByRole('button', { name: 'Tools', exact: true }).click();
        await drawer.getByRole('button', { name: 'Projects', exact: true }).click();
        await expect(drawer.getByTestId('sidebar-projects-heading')).toContainText('Machines');
        await drawer.getByRole('button', { name: 'Plugins & tools' }).click();
        const picker = drawer.locator('summary[aria-label="View: Default"]');
        await picker.click();
        await expect(drawer.getByRole('button', { name: 'Records', exact: true })).toBeVisible();
        await drawer.getByRole('button', { name: 'Customize view', exact: true }).click();
        const editor = phone.getByRole('region', { name: 'Customize view', exact: true });
        await expect(drawer).toBeHidden();
        await editor.getByRole('button', { name: 'Customize with AI' }).click();
        const assistant = editor.getByTestId('thread-secondary-panel');
        const message = assistant.getByTestId('thread-command-input');
        await expect(message).toBeVisible();
        await message.fill('Keep this draft');
        await expect(editor.getByRole('textbox', { name: 'Name', exact: true })).toBeHidden();
        await assistant.getByTestId('thread-secondary-hide').click();
        await expect(editor.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible();
        await editor.getByRole('button', { name: 'Customize with AI' }).click();
        await expect(message).toHaveText('Keep this draft');
        await assistant.getByTestId('thread-secondary-hide').click();
        await editor.getByLabel('Show Records sidebar in sidebar', { exact: true }).check();
        await editor.getByRole('button', { name: 'Save view' }).click();
        await expand.click();
        await drawer.getByRole('button', { name: 'Records sidebar', exact: true }).click();
        await drawer.getByRole('button', { name: 'Fixture record', exact: true }).click();
        await expect(drawer).toBeHidden();
        await expect(phone.getByRole('heading', { name: 'Record detail' })).toBeVisible();
        await expand.click();
        await expect(picker).toBeVisible();
        // A borrowed Advanced section doesn't pull its page into Basic.
        await drawer.getByRole('button', { name: /Interface view/ }).click();
        await phone.getByRole('button', { name: 'Basic', exact: true }).click();
        await expect(phone.locator('.app-shell')).toHaveAttribute('data-ui-mode', 'basic');
        await expect(phone).toHaveURL(publicUrl + '/');
        await phone.getByRole('button', { name: 'Open conversations', exact: true }).click();
        await expect(picker).toBeVisible();
        const recent = drawer.getByRole('navigation', { name: 'Recent conversations' });
        await expect(recent.getByRole('searchbox', { name: 'Search chats' })).toHaveCount(0);
        await recent.getByRole('button', { name: 'Search chats', exact: true }).tap();
        await expect(recent.getByRole('searchbox', { name: 'Search chats' })).toBeVisible();
        await expect(recent.locator('.basic-ui-chat-search + .basic-ui-conversations-heading')).toHaveText(/Conversations/);
        await picker.click();
        await drawer.getByRole('button', { name: 'Records', exact: true }).click();
        await expect(drawer).toBeHidden();
        await phone.getByRole('button', { name: 'Open conversations', exact: true }).click();
        await drawer.locator('summary[aria-label="View: Records"]').click();
        await drawer.getByRole('button', { name: 'Customize view', exact: true }).click();
        await expect(editor).toBeVisible();
        await expect(drawer).toBeHidden();
        const basicTab = editor.getByRole('tab', { name: 'Basic', exact: true });
        await expect(basicTab).toHaveAttribute('aria-selected', 'true');
        const basicPanel = editor.getByRole('tabpanel', { name: 'Basic', exact: true });
        const basicShortcut = basicPanel.getByRole('checkbox', { name: 'Show Records in Basic', exact: true });
        await basicShortcut.check();
        await editor.getByRole('tab', { name: 'Advanced', exact: true }).click();
        await expect(basicPanel).toBeHidden();
        const advancedPanel = editor.getByRole('tabpanel', { name: 'Advanced', exact: true });
        await expect(advancedPanel.getByRole('checkbox', { name: 'Show Records in sidebar', exact: true })).toBeChecked();
        const sidebarBounds = (await advancedPanel.getByRole('table', { name: 'On sidebar' }).boundingBox())!;
        expect(sidebarBounds.width).toBeLessThan(390);
        const catalogBounds = (await advancedPanel.getByRole('region', { name: 'Available to add' }).boundingBox())!;
        expect(catalogBounds.y).toBeGreaterThan(sidebarBounds.y + sidebarBounds.height);
        await basicTab.click();
        await expect(basicShortcut).toBeChecked();
        await editor.getByRole('button', { name: 'Save view', exact: true }).click();
        await phone.getByRole('button', { name: 'Open conversations', exact: true }).click();
        await drawer.getByRole('link', { name: 'Records', exact: true }).click();
        await expect(drawer).toBeHidden();
        await expect(phone.getByRole('heading', { name: 'Record home' })).toBeVisible();
      } finally { await browser.close(); }
    } finally { await gateway.close(); }
  } finally { await closeApp(app.electron); }
});

test('Manage Views opens directly, edits an inactive View, and persists switcher visibility', async ({ home }) => {
  seedMode(home);
  const app = await launchApp(home, options);
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    const switcher = page.locator('.titlebar').getByLabel('View: Default');
    const openManager = async () => {
      await switcher.click();
      await page.getByRole('button', { name: /^Manage Views/ }).click();
      return page.getByRole('region', { name: 'Manage Views', exact: true });
    };
    const manager = await openManager();
    await manager.getByRole('button', { name: 'Customize Records (Plugin)', exact: true }).click();
    const editor = page.getByRole('region', { name: 'Customize view', exact: true });
    await expect(editor.getByRole('textbox', { name: 'Name' })).toHaveValue('Records');
    await expect(switcher).toBeVisible();
    await editor.getByRole('button', { name: 'Save view', exact: true }).click();
    await expect(manager).toBeVisible();
    await manager.getByRole('button', { name: 'Hide Records (Plugin)', exact: true }).click();
    const recordsRow = manager.getByRole('listitem').filter({ hasText: 'Records' });
    await expect(recordsRow.getByRole('status')).toHaveText('Hidden');
    await expect.poll(() => page.evaluate(async () =>
      (await window.cc.config.get()).viewProfilePreferences?.hidden?.['work-mode-fixture/records'])).toBe(true);

    await page.reload();
    await openManager();
    await manager.getByRole('button', { name: 'Show Records (Plugin)', exact: true }).click();
    await expect(recordsRow.getByRole('status')).toHaveText('Visible');
    await switcher.click();
    await expect(page.locator('.titlebar').getByRole('button', { name: 'Records', exact: true })).toBeVisible();
  } finally {
    await closeApp(app.electron);
  }
});

test('edits Views through the CLI and an ordinary thread and updates the open switcher', async ({ home }) => {
  seedMode(home);
  const app = await launchApp(home, { ...options, env: { ...options.env, ZCC_FAKE_PROVIDER: '1' } });
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    const root = process.env.ZCC_E2E_APP_ROOT ?? process.cwd();
    const cli = join(root, 'packages', 'cli', 'dist', 'bin', 'zcc.js');
    const endpoint = new URL('/api/v1/threads', page.url()).href;
    const run = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath, [cli, 'views', ...args, '--json'], {
      env: { ...process.env, ZCC_DATA_DIR: join(home, '.zcc'), ZCC_SERVER_URL: new URL(page.url()).origin },
    })).stdout);
    await expect.poll(async () => (await run('list')).views.map((view: { name: string }) => view.name)).toContain('Records');
    const { view: copy } = await run('duplicate', 'work-mode-fixture/records', 'Records from CLI');
    const { revision } = await run('get', copy.id);
    await run('update', copy.id, '{"name":"CLI desk"}', '--revision', revision);

    const switcher = page.locator('.titlebar').getByLabel('View: Default');
    await switcher.click();
    await expect(page.getByRole('button', { name: 'CLI desk', exact: true })).toBeVisible();
    await switcher.click();
    const projectPath = join(home, 'views-thread-project');
    mkdirSync(projectPath);
    const project = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path: projectPath } });
    expect(project.ok(), await project.text()).toBe(true);
    const projectId = (await project.json()).project.id;
    const args = Buffer.from(JSON.stringify({ action: 'hide', id: copy.id })).toString('base64url');
    const thread = await page.request.post(endpoint, { data: {
      projectId, providerId: 'fake', title: 'Hide View from an ordinary thread',
      input: `call_tool:views tool_args:${args} report_tool_result`,
    } });
    expect(thread.ok(), await thread.text()).toBe(true);
    await expect.poll(async () => (await run('get', copy.id)).view.hidden, { timeout: 30_000 }).toBe(true);
    await switcher.click();
    await expect(page.getByRole('button', { name: 'CLI desk', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Manage Views 1 hidden' })).toBeVisible();
  } finally {
    await closeApp(app.electron);
  }
});
