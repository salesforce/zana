import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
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

const options = {
  initialConfig: { customViewsEnabled: true, theme: 'light', sponsorPromptDismissed: true },
  env: {
    ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off',
    ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off', ZCC_SKIP_PLUGIN_NPM: '1',
  }
};

test('Custom views is opt-in and restores a saved view after disabling it and reloading', async ({ home }) => {
  test.setTimeout(100_000);
  const app = await launchApp(home, { ...options, initialConfig: { sponsorPromptDismissed: true } });
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    const route = (path: string) => page.evaluate(target => {
      history.pushState({}, '', target);
      dispatchEvent(new PopStateEvent('popstate'));
    }, path);
    const switcher = page.locator('.work-mode-switch > summary');
    const toggle = page.getByRole('switch', { name: 'Custom views', exact: true });
    await route('/settings/experimental');
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await expect(switcher).toHaveCount(0);
    await toggle.click();
    await expect(switcher).toHaveAccessibleName('View: Engineering');
    await switcher.click();
    await page.getByRole('button', { name: 'Duplicate view' }).click();
    const editor = page.getByRole('region', { name: 'Duplicate view', exact: true });
    const editorFooter = editor.locator('.profile-editor-footer');
    await expect(editorFooter.getByRole('checkbox', { name: 'Default for new windows' })).toBeInViewport();
    await expect(editorFooter.getByRole('button', { name: 'Create view' })).toBeInViewport();
    const homePicker = editor.getByRole('button', { name: 'Home', exact: true });
    await homePicker.press('ArrowDown');
    const homeOptions = page.getByRole('listbox', { name: 'Home', exact: true });
    await expect(homeOptions.getByRole('option', { name: 'Agents', selected: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(homeOptions).toHaveCount(0);
    await expect(homePicker).toBeFocused();
    const panel = page.getByTestId('view-editor-panel-layout').getByTestId('thread-secondary-panel');
    await editor.getByRole('button', { name: 'Customize with AI', exact: true }).click();
    const request = panel.getByTestId('thread-command-input');
    await expect(request).toBeEditable();
    const advanced = editor.getByRole('group', { name: 'Advanced sidebar', exact: true });
    const basic = editor.getByRole('group', { name: 'Available in Basic', exact: true });
    const layoutBounds = () => Promise.all([
      advanced.locator('legend').boundingBox(),
      basic.locator('legend').boundingBox(),
      advanced.locator('.profile-composer-panes').boundingBox(),
      basic.locator('.profile-basic-choices').boundingBox(),
    ]);
    const [advancedTitle, basicTitle, advancedCards, basicCard] = await layoutBounds();
    expect(basicTitle!.y).toBeCloseTo(advancedTitle!.y, 0);
    expect(basicCard!.y).toBeCloseTo(advancedCards!.y, 0);
    expect(basicCard!.x).toBeGreaterThan(advancedCards!.x + advancedCards!.width);

    await page.setViewportSize({ width: 900, height: 850 });
    const [narrowAdvancedTitle, narrowBasicTitle, narrowAdvancedCards, narrowBasicCard] = await layoutBounds();
    expect(narrowBasicTitle!.y).toBeGreaterThan(narrowAdvancedCards!.y + narrowAdvancedCards!.height);
    expect(narrowBasicTitle!.x).toBeCloseTo(narrowAdvancedTitle!.x, 0);
    expect(narrowBasicCard!.x).toBeCloseTo(narrowAdvancedCards!.x, 0);
    expect(narrowBasicCard!.width).toBeCloseTo(narrowAdvancedCards!.width, 0);

    await page.setViewportSize({ width: 1440, height: 850 });
    await panel.getByTestId('thread-secondary-hide').click();
    const advancedInbox = advanced.getByRole('checkbox', { name: 'Show Inbox in sidebar', exact: true });
    const basicInbox = basic.getByRole('checkbox', { name: 'Show Inbox in Basic', exact: true });
    await advancedInbox.uncheck();
    await basicInbox.check();
    await expect(advancedInbox).not.toBeChecked();
    await basic.getByRole('button', { name: 'Basic home', exact: true }).click();
    await page.getByRole('listbox', { name: 'Basic home', exact: true })
      .getByRole('option', { name: 'Inbox', exact: true }).click();
    const advancedScheduler = advanced.getByRole('checkbox', { name: 'Show Scheduler in sidebar', exact: true });
    await advancedScheduler.uncheck();
    await advancedScheduler.check();
    await expect(basic.getByRole('checkbox', { name: 'Show Scheduler in Basic', exact: true })).not.toBeChecked();
    await editor.getByLabel('Name', { exact: true }).fill('My desk');
    await editor.getByRole('button', { name: 'Create view' }).click();
    await expect(switcher).toHaveAccessibleName('View: My desk');
    await expect.poll(() => page.evaluate(async () =>
      Object.values((await window.cc.config.get()).viewProfilePreferences?.entries ?? {}).find(view => view?.name === 'My desk')
    )).toMatchObject({
      basicHome: 'app:inbox',
      destinations: expect.arrayContaining([
        expect.objectContaining({ id: 'app:inbox', visible: false, basic: true }),
        expect.objectContaining({ id: 'app:scheduler', visible: true }),
      ]),
    });
    await route('/settings/experimental');
    await expect(switcher).toHaveAccessibleName('View: My desk');
    await toggle.click();
    await expect(switcher).toHaveCount(0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await expect(switcher).toHaveCount(0);
    await route('/extensions/plugins/browse?collection=views');
    await expect(page.getByRole('heading', { name: 'Views', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Views', exact: true })).toHaveCount(0);
    await route('/settings/experimental');
    await toggle.click();
    await expect(switcher).toHaveAccessibleName('View: My desk');
    await route('/agents');
    const advancedNav = page.getByRole('navigation', { name: 'My desk navigation', exact: true });
    await expect(advancedNav).toBeVisible();
    await expect(page.getByTestId('nav-inbox')).toHaveCount(0);
    await page.getByTestId('nav-scheduler').click();
    await expect(page).toHaveURL(/\/scheduler(?:[?#]|$)/);
    await route('/');
    await expect(page).toHaveURL(/\/$/);
    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    const basicNav = page.getByTestId('basic-ui-sidebar').getByRole('navigation', { name: 'My desk navigation', exact: true });
    await expect(page).toHaveURL(/\/inbox(?:[?#]|$)/);
    await expect(basicNav.getByRole('link', { name: /^Inbox\b/ })).toBeVisible();
    await expect(basicNav.getByRole('link', { name: /^Scheduler\b/ })).toHaveCount(0);
  } finally { await closeApp(app.electron); }
});

test('switches the native sidebar and returns to the previous record', async ({ home }) => {
  test.setTimeout(100_000);
  seedMode(home);
  let app = await launchApp(home, options);
  const page = app.window;
  try {
    await page.setViewportSize({ width: 1440, height: 850 });
    // The standalone desktop bridge also reads this endpoint for its first app snapshot.
    const apps = await page.evaluate(async () => (await (await fetch('/api/v1/plugin-apps')).json()).apps);
    expect(apps).toContainEqual(expect.objectContaining({ id: 'work-mode-fixture', status: 'running', appUrl: expect.any(String) }));
    const selector = (name: string) => page.locator(`summary[aria-label="View: ${name}"]`);
    await expect(selector('Engineering')).toBeVisible({ timeout: 40_000 });
    const projectsSection = page.getByRole('button', { name: /^(Expand|Collapse) (Projects|Machines) section$/ });
    await expect(projectsSection).toBeVisible();
    const engineeringUrl = page.url();
    await selector('Engineering').click();
    await expect(page.getByRole('button', { name: 'Sales', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Support', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Set up Support' })).toBeVisible();
    const setup = page.locator('.profile-setup');
    const shell = page.locator('.app-shell');
    const titlebar = shell.locator(':scope > .titlebar');
    const expandedSetup = (await setup.boundingBox())!;
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
    await expect(shell).toHaveClass(/sidebar-is-collapsed/);
    const [collapsedSetup, collapsedTitlebar, appFrame] = await Promise.all([
      setup.boundingBox(), titlebar.boundingBox(), shell.boundingBox()
    ]);
    expect(collapsedSetup!.x).toBeLessThan(expandedSetup.x);
    expect(collapsedSetup!.y).toBeGreaterThanOrEqual(collapsedTitlebar!.y + collapsedTitlebar!.height - 1);
    expect(collapsedTitlebar!.width).toBeCloseTo(appFrame!.width, 0);
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Support navigation' })).toBeVisible();
    await selector('Support').click();
    await page.getByRole('button', { name: 'Engineering', exact: true }).click();
    await selector('Engineering').click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record home' })).toBeVisible();
    await expect(projectsSection).toHaveCount(0);
    const rail = page.getByRole('navigation', { name: 'Records navigation' });
    await expect(rail.getByRole('button', { name: 'Fixture prep', exact: true })).toBeVisible();
    await rail.getByRole('region', { name: 'Pinned bots' }).hover();
    await expect(rail.getByRole('button', { name: /^Reorder / })).toHaveCount(0);
    await rail.getByRole('textbox', { name: 'Fixture search' }).fill('find me');
    await rail.getByRole('button', { name: 'Fixture record' }).click();
    await expect(page.getByRole('heading', { name: 'Record detail' })).toBeVisible();
    await expect(rail.getByRole('textbox', { name: 'Fixture search' })).toHaveValue('find me');
    await expect(page.locator('.titlebar-bell')).toBeVisible();
    await selector('Records').click();
    await page.getByRole('button', { name: 'Engineering', exact: true }).click();
    await expect(page).toHaveURL(engineeringUrl);
    await expect(rail).toHaveCount(0);
    await selector('Engineering').click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record detail' })).toBeVisible();
    await openNotifications(page);
    const review = page.getByRole('button', { name: /Engineering review ready/ });
    await expect(review).toContainText('Engineering');
    await review.click();
    await expect(selector('Engineering')).toBeVisible();
    await expect(page).toHaveURL(/\/inbox(?:[?#]|$)/);
    await selector('Engineering').click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record detail' })).toBeVisible();
    await selector('Records').click();
    await page.getByRole('button', { name: 'Duplicate view' }).click();
    const editor = page.getByRole('region', { name: 'Duplicate view', exact: true });
    await editor.getByLabel('Name', { exact: true }).fill('Review desk');
    await editor.getByLabel('Show Machines and Projects in sidebar').check();
    await editor.getByRole('button', { name: 'Pin Fixture triage' }).click();
    const pinnedBots = editor.getByRole('group', { name: 'Pinned bots', exact: true });
    const reset = pinnedBots.getByRole('button', { name: 'Reset to suggested pins', exact: true });
    const [pinsHeading, resetButton] = await Promise.all([
      pinnedBots.getByText('Pinned bots', { exact: true }).boundingBox(), reset.boundingBox(),
    ]);
    expect(resetButton!.x).toBeGreaterThan(pinsHeading!.x + pinsHeading!.width);
    expect(resetButton!.y + resetButton!.height / 2).toBeCloseTo(pinsHeading!.y + pinsHeading!.height / 2, 0);
    await reset.click();
    await expect(pinnedBots.getByRole('button', { name: 'Unpin Fixture triage' })).toHaveCount(0);
    await expect(pinnedBots.getByRole('button', { name: 'Unpin Fixture prep' })).toBeVisible();
    await editor.getByRole('button', { name: 'Pin Fixture triage' }).click();
    await editor.getByRole('button', { name: 'Unpin Fixture prep' }).click();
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
    await expect(app.window.getByRole('button', { name: 'Fixture triage', exact: true })).toBeVisible();
    await expect(app.window.getByRole('button', { name: 'Fixture prep', exact: true })).toHaveCount(0);
    expect(new URL(app.window.url()).origin).not.toBe(origin);
    await expect(app.window).toHaveURL(/\/inbox(?:[?#]|$)/);
  } finally {
    await closeApp(app.electron);
  }
});

test('Basic opts into shared views, opens records, edits a layout and returns to its conversation sidebar', async ({ home }) => {
  test.setTimeout(100_000);
  seedMode(home);
  const app = await launchApp(home, { ...options, initialConfig: { sponsorPromptDismissed: true } });
  try {
    const page = app.window;
    await page.setViewportSize({ width: 1440, height: 850 });
    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    const sidebar = page.getByTestId('basic-ui-sidebar');
    const picker = sidebar.locator('.work-mode-switch > summary');
    const openExperimentalInBasic = async () => {
      await sidebar.getByRole('link', { name: 'Settings', exact: true }).click();
      await page.getByTestId('settings-nav-experimental').click();
      await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    };
    const toggle = page.getByRole('switch', { name: 'Custom views', exact: true });
    await expect(picker).toHaveCount(0);
    await openExperimentalInBasic();
    await toggle.click();
    await expect(picker).toHaveAccessibleName('View: Engineering');
    await picker.click();
    await page.getByRole('button', { name: 'Records', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(sidebar.getByText('View shortcuts')).toHaveCount(0);
    await picker.click();
    await page.getByRole('button', { name: 'Customize view', exact: true }).click();
    const customize = page.getByRole('region', { name: 'Customize view', exact: true });
    await customize.getByRole('checkbox', { name: 'Show Records in Basic', exact: true }).check();
    await customize.getByRole('button', { name: 'Save view' }).click();
    const nav = sidebar.getByRole('navigation', { name: 'Records navigation' });
    const shortcuts = sidebar.locator('.basic-view-group > summary');
    const conversations = sidebar.getByRole('button', { name: 'Conversations', exact: true });
    const shortcutChevron = shortcuts.locator('svg.lucide-chevron-right');
    const conversationChevron = conversations.locator('svg.lucide-chevron-right');
    const expandedChevron = 'matrix(0, 1, -1, 0, 0, 0)';
    await expect(shortcutChevron).toHaveCSS('transform', expandedChevron);
    await expect(conversationChevron).toHaveCSS('transform', expandedChevron);
    const [shortcutIcon, conversationIcon] = await Promise.all([shortcutChevron.boundingBox(), conversationChevron.boundingBox()]);
    expect(shortcutIcon!.x).toBeCloseTo(conversationIcon!.x, 0);
    expect(shortcutIcon!.width).toBeCloseTo(conversationIcon!.width, 0);
    await shortcuts.press('Enter');
    await conversations.click();
    await expect(nav).toHaveCount(0);
    await expect(conversations).toHaveAttribute('aria-expanded', 'false');
    await expect(shortcutChevron).toHaveCSS('transform', 'none');
    await expect(conversationChevron).toHaveCSS('transform', 'none');
    await conversations.click();
    await shortcuts.press('Enter');
    await expect(nav).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Fixture prep' })).toHaveCount(0);
    await nav.getByRole('link', { name: 'Records', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record home' })).toBeVisible();
    const search = sidebar.getByRole('searchbox', { name: 'Search chats' });
    await search.fill('meeting');
    await expect(nav).toBeHidden();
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
    const editor = page.getByRole('region', { name: 'Duplicate view', exact: true });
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
    await openExperimentalInBasic();
    await toggle.click();
    await expect(picker).toHaveCount(0);
    await page.reload();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(picker).toHaveAccessibleName('View: Customer desk');
    await sidebar.getByRole('link', { name: 'New chat', exact: true }).click();
    await expect(page.getByTestId('basic-ui-unsupported')).toHaveCount(0);
    await expect(page.locator('.app-shell')).toHaveAttribute('data-ui-mode', 'basic');
  } finally { await closeApp(app.electron); }
});

test('adds a borrowed record sidebar to Engineering in the paired phone drawer', async ({ home }) => {
  test.setTimeout(100_000);
  seedMode(home);
  const app = await launchApp(home, options);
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
        const pairing = await context.request.post(publicUrl + '/_mobile/pair', { data: { code: gateway.pair().code, label: 'View layouts' } });
        const { credential } = await pairing.json();
        expect((await context.request.post(publicUrl + '/_mobile/session', { headers: { authorization: 'Bearer ' + credential } })).ok()).toBe(true);
        const phone = await context.newPage();
        await phone.goto(publicUrl);
        await expect(phone).toHaveURL(/\/agents$/);
        const drawer = phone.getByRole('dialog', { name: 'Navigation', exact: true });
        const expand = phone.getByRole('button', { name: 'Expand sidebar', exact: true });
        await expand.click();
        await expect(drawer.getByRole('link', { name: 'New agent', exact: true })).toBeVisible();
        const picker = drawer.locator('summary[aria-label="View: Engineering"]');
        await picker.click();
        await expect(drawer.getByRole('button', { name: 'Records', exact: true })).toBeVisible();
        await drawer.getByRole('button', { name: 'Customize view', exact: true }).click();
        const editor = phone.getByRole('region', { name: 'Customize view', exact: true });
        await expect(drawer).toBeHidden();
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
        await expect(drawer.getByRole('navigation', { name: 'Recent conversations' })).toBeVisible();
        await picker.click();
        await drawer.getByRole('button', { name: 'Records', exact: true }).click();
        await expect(drawer).toBeHidden();
        await phone.getByRole('button', { name: 'Open conversations', exact: true }).click();
        await drawer.locator('summary[aria-label="View: Records"]').click();
        await drawer.getByRole('button', { name: 'Customize view', exact: true }).click();
        await expect(editor).toBeVisible();
        await expect(drawer).toBeHidden();
        await editor.getByRole('checkbox', { name: 'Show Records in Basic', exact: true }).check();
        await editor.getByRole('button', { name: 'Save view', exact: true }).click();
        await phone.getByRole('button', { name: 'Open conversations', exact: true }).click();
        await drawer.getByRole('link', { name: 'Records', exact: true }).click();
        await expect(drawer).toBeHidden();
        await expect(phone.getByRole('heading', { name: 'Record home' })).toBeVisible();
      } finally { await browser.close(); }
    } finally { await gateway.close(); }
  } finally { await closeApp(app.electron); }
});
