import { moreControls, openNotifications, selectTitlebarControl } from './fixtures/titlebar-controls.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures/app.js';
import { captureElectronScreenshot } from './fixtures/native-screenshot.js';
import { makeFakeAgentBinary } from './sdk/harness.js';

const exec = promisify(execFile);
const botChannelRoute = /\/plugins\/bots\/bots\/channel\/[^/?#]+/;
const harness = makeFakeAgentBinary({ profile: 'claude', sequence: 'work-then-idle' });
test.afterAll(() => harness.cleanup());
const initialConfig = { sponsorPromptDismissed: true, claudeBinary: harness.path, defaultHarness: 'claude', defaultThreadProviderId: 'fake' };
test.use({ initialConfig, launchEnv: { ZCC_FAKE_PROVIDER: '1', ZCC_E2E_PEER_BOOT_KEY_HEX: randomBytes(32).toString('hex') } });

async function route(page: Page, path: string) {
  await page.evaluate(path => {
    history.pushState({}, '', path);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

function advancedBots(page: Page) {
  return page.locator('.sidebar--global').getByRole('region', { name: 'Bots', exact: true });
}

function organizeBots(page: Page) {
  return page.getByRole('button', { name: 'Organize bots', exact: true });
}

async function openBotsPanel(page: Page) {
  await organizeBots(page).click();
  await page.getByRole('link', { name: 'Open Bots panel' }).click();
  return page.locator('.bt-root').filter({ has: page.getByRole('navigation', { name: 'Bots' }) });
}

test.beforeEach(async ({ app }) => {
  await expect(organizeBots(app.window)).toBeVisible({ timeout: 45_000 });
});

test('Bots is available on a fresh install and cannot be disabled or uninstalled', async ({ app }) => {
  const page = app.window;
  await route(page, '/settings/experimental');
  await expect(page.getByRole('heading', { name: 'Experimental features' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Bots', exact: true })).toHaveCount(0);

  await route(page, '/extensions/plugins');
  const row = page.getByTestId('plugin-row-bots');
  await expect(row).toBeVisible();
  await expect(row.getByRole('switch')).toHaveCount(0);
  await row.getByRole('button', { name: 'Bots plugin details' }).click();
  const details = page.getByRole('region', { name: 'Installed plugin' });
  await expect(details).toBeVisible();
  await expect(details.getByRole('switch', { name: 'Disable Bots' })).toHaveCount(0);
  await expect(details.getByRole('button', { name: 'More plugin actions' })).toHaveCount(0);
  await details.getByRole('tab', { name: 'Installation' }).click();
  await expect(details.getByRole('button', { name: /^(Disable|Uninstall)$/ })).toHaveCount(0);

  const disabled = await page.evaluate(() => window.cc.pluginApps.setEnabled('bots', false));
  expect(disabled).toMatchObject({ ok: false, message: expect.stringMatching(/bots.*always on/i) });
  const removed = await page.evaluate(() => window.cc.pluginApps.remove('bots'));
  expect(removed).toMatchObject({ ok: false, message: expect.stringMatching(/bots.*always on/i) });
  await route(page, '/');
  const panel = await openBotsPanel(page);
  await expect(panel.getByRole('heading', { name: 'Zana Helper', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: /New bot/ })).toBeVisible();
});

test('Advanced sidebar displays and filters bots like Projects', async ({ app }) => {
  const page = app.window;
  const section = advancedBots(page);
  const create = (name: string) => page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
    data: { method: 'create', args: { name, personality: 'A local preview bot.' } }
  });
  for (let index = 1; index <= 12; index++) expect((await create(`Sidebar Bot ${index}`)).ok()).toBe(true);
  const rows = section.locator('.project-item');
  const names = rows.locator('.project-name');
  const filter = section.getByRole('textbox', { name: 'Filter bots' });
  const machines = page.getByTestId('sidebar-projects-heading');
  await expect(machines).toBeVisible();
  await expect(rows).toHaveCount(13);
  const avatar = rows.first().locator('.bt-av svg');
  await expect(avatar).toBeVisible();
  await expect(avatar).toHaveCSS('width', '20px');
  await expect(avatar).toHaveCSS('height', '20px');
  const botsHeading = section.getByRole('button', { name: 'Bots', exact: true });
  const project = page.locator('.sidebar--global .sidebar-projects .project-item')
    .filter({ has: page.getByRole('button', { name: 'Open Default Project', exact: true }) });
  await expect(project).toBeVisible();
  const [botRow, projectRow, botTitle, projectTitle] = await Promise.all([
    rows.first().boundingBox(),
    project.boundingBox(),
    names.first().boundingBox(),
    project.locator('.project-name').boundingBox()
  ]);
  expect(botRow!.height).toBeCloseTo(projectRow!.height, 0);
  expect(botRow!.x).toBeCloseTo(projectRow!.x, 0);
  expect(botTitle!.x).toBeCloseTo(projectTitle!.x, 0);
  expect(botTitle!.y - botRow!.y).toBeCloseTo(projectTitle!.y - projectRow!.y, 0);
  await expect(section.locator('.project-terminal-detail')).toHaveCount(0);
  const chevron = botsHeading.locator('.sidebar-projects-chevron');
  const projectsChevron = machines.locator('.sidebar-projects-chevron');
  await expect(chevron).toHaveAttribute('width', '14');
  const renderedWidth = (node: Element) => Number.parseFloat(getComputedStyle(node).width);
  expect(await chevron.evaluate(renderedWidth)).toBeCloseTo(await projectsChevron.evaluate(renderedWidth), 1);
  await expect(chevron).toHaveCSS('transform', await projectsChevron.evaluate(node => getComputedStyle(node).transform));

  const botsActions = section.locator('header .list-header-actions');
  const projectsHeader = machines.locator('xpath=..');
  const machineActions = projectsHeader.locator('.list-header-actions');
  const away = page.getByRole('link', { name: 'New Chat', exact: true });
  await away.focus();
  await away.hover();
  await expect(botsActions).toHaveCSS('opacity', '0');
  await expect(machineActions).toHaveCSS('opacity', '0');
  await botsHeading.hover();
  await expect(botsActions).toHaveCSS('opacity', '1');
  await machines.hover();
  await expect(machineActions).toHaveCSS('opacity', '1');
  await expect(botsActions).toHaveCSS('opacity', '0');
  await away.hover();
  await botsHeading.focus();
  await page.keyboard.press('Tab');
  await expect(organizeBots(page)).toBeFocused();
  await expect(botsActions).toHaveCSS('opacity', '1');
  await machines.focus();
  await page.keyboard.press('Tab');
  const machineMenu = projectsHeader.getByRole('button', { name: /^Machine actions for / });
  if (await machineMenu.isVisible()) {
    await expect(machineMenu).toBeFocused();
    await page.keyboard.press('Tab');
  }
  const organizeProjects = projectsHeader.getByRole('button', { name: 'Organize projects', exact: true });
  await expect(organizeProjects).toBeFocused();
  await expect(machineActions).toHaveCSS('opacity', '1');
  await organizeProjects.click();
  await away.hover();
  await expect(machineActions).toHaveCSS('opacity', '1');
  await organizeProjects.click();
  await away.focus();
  await away.hover();
  await expect(machineActions).toHaveCSS('opacity', '0');
  await filter.fill('sidebar bot 12');
  await expect(names).toHaveText(['Sidebar Bot 12']);
  await filter.press('Escape');
  await expect(names).toHaveCount(13);
  await filter.fill('sidebar bot 1');
  await expect(names).toHaveCount(4);
  await section.getByRole('button', { name: 'Clear filter' }).click();
  await expect(names).toHaveCount(13);
  await botsHeading.click();
  await expect(rows.first()).toBeHidden();
  await expect(filter).toBeHidden();
  await expect(machines).toBeVisible();
  await botsHeading.click();
  const firstBot = rows.first().locator('.project-select');
  await firstBot.click();
  await expect(page).toHaveURL(botChannelRoute);
  await expect(firstBot).toHaveAttribute('aria-current', 'true');

  const menu = page.getByRole('dialog', { name: 'Organize bots' });
  await organizeBots(page).click();
  await menu.getByRole('button', { name: 'Pinned only' }).click();
  await expect(section.getByText('No pinned bots.')).toBeVisible();
  await organizeBots(page).click();
  await menu.getByRole('button', { name: 'All bots' }).click();
  await organizeBots(page).click();
  await menu.getByRole('button', { name: 'Alphabetical' }).click();
  await expect(names.nth(1)).toHaveText('Sidebar Bot 10');
  await section.getByRole('button', { name: 'Pin Sidebar Bot 9', exact: true }).click();
  await expect(names.first()).toHaveText('Sidebar Bot 9');
  const updated = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
    data: { method: 'update', args: { bot: 'Sidebar Bot 1', patch: { personality: 'A recently updated bot.' } } }
  });
  expect(updated.ok()).toBe(true);
  await organizeBots(page).click();
  await menu.getByRole('button', { name: 'Recently updated' }).click();
  await expect(names.first()).toHaveText('Sidebar Bot 9');
  await expect(names.nth(1)).toHaveText('Sidebar Bot 1');
  await page.reload();
  await expect(names.first()).toHaveText('Sidebar Bot 9');
  await expect(section.getByRole('button', { name: 'Unpin Sidebar Bot 9', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const refresh = section.getByRole('button', { name: 'Reload bot list' });
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(rows).toHaveCount(13);
  await section.getByRole('button', { name: 'New bot' }).click();
  const createDialog = page.getByRole('dialog', { name: 'New bot' });
  await createDialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Fresh bot');
  await createDialog.getByRole('button', { name: 'Create bot', exact: true }).click();
  await expect(createDialog).toBeHidden();
  await expect(section.getByRole('button', { name: 'Open Fresh bot', exact: true })).toBeVisible();
  await openBotsPanel(page);
  await expect(page.locator('.bt-root')).toBeVisible();
});

test('bot tabs share a centered content column at wide and narrow pane sizes', async ({ app, home }, testInfo) => {
  const page = app.window;
  const path = join(home, 'bot-layout');
  mkdirSync(path);
  const project = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(project.ok()).toBe(true);
  const rpc = new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href;
  const bot = 'GUS Pulse';
  const created = await page.request.post(rpc, { data: { method: 'create', args: {
    name: bot, color: '#f97316', personality: 'Summarize changes to work items and flag blockers before the daily review.',
    projectId: (await project.json()).project.id, providerId: 'fake'
  } } });
  expect(created.ok()).toBe(true);
  expect((await page.request.post(rpc, { data: { method: 'openThread', args: { bot } } })).ok()).toBe(true);
  const routine = await page.request.post(rpc, { data: { method: 'addRoutine', args: {
    bot, routine: { kind: 'agent', name: 'GUS work watch', cron: '0 9 * * 1-5', prompt: 'Summarize work item changes.', enabled: false }
  } } });
  expect(routine.ok()).toBe(true);
  await page.evaluate(() => window.cc.config.set({ theme: 'light' }));
  const nativeWindow = await app.electron.browserWindow(page);
  await nativeWindow.evaluate(win => {
    win.webContents.setZoomFactor(1);
    win.setContentSize(1800, 800);
  });
  await nativeWindow.dispose();
  await openBotsPanel(page);
  const panel = page.locator('.bt-root');
  await panel.getByRole('button', { name: /^GUS Pulse/ }).click();
  const pane = panel.locator('.bt-main');
  const tabs = panel.getByRole('tablist');
  await expect(panel.locator('.bt-meta')).toContainText('bot-layout');
  await expect(tabs).toBeVisible();
  for (const size of ['wide', 'narrow']) {
    if (size === 'narrow') await panel.evaluate(el => { el.style.maxWidth = '360px'; });
    const paneBox = (await pane.boundingBox())!;
    const column = (await tabs.boundingBox())!;
    if (size === 'wide') {
      expect(paneBox.width).toBeGreaterThan(1000);
      expect(column.width).toBeCloseTo(880, 0);
    } else {
      expect(paneBox.width).toBeCloseTo(360, 0);
      expect(column.width).toBeGreaterThan(280);
    }
    expect(column.x + column.width / 2).toBeCloseTo(paneBox.x + paneBox.width / 2, 0);
    let routineField: { x: number; width: number; height: number } | undefined;
    for (const name of ['Overview', 'Library', 'Vault', 'Settings']) {
      await panel.getByRole('tab', { name }).click();
      const section = panel.getByRole('tabpanel', { name }).locator('section').first();
      const card = section.locator('.bt-card');
      await expect(card).toBeVisible();
      for (const element of [panel.locator('.bt-topline'), panel.locator('.bt-hero'), tabs, section, card]) {
        const box = (await element.boundingBox())!;
        expect(box.x).toBeCloseTo(column.x, 0);
        expect(box.width).toBeCloseTo(column.width, 0);
      }
      const sectionBox = (await section.boundingBox())!;
      const tabBox = (await tabs.boundingBox())!;
      expect(sectionBox.y - (tabBox.y + tabBox.height)).toBeCloseTo(20, 0);
      expect((await card.boundingBox())!.y - sectionBox.y).toBeCloseTo(36, 0);
      if (name === 'Settings') {
        await expect(section.getByRole('textbox', { name: 'Personality and role' })).toBeVisible();
      } else {
        const empty = panel.getByRole('tabpanel', { name }).locator('.bt-empty-line').first();
        await expect(empty).toBeVisible();
        await expect(empty).toHaveCSS('padding-inline-start', '16px');
        await expect(empty).toHaveCSS('font-size', '12px');
      }
      expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const editorSection = name === 'Overview' ? panel.getByRole('region', { name: 'Routines', exact: true }) : section;
      if (name === 'Overview' && size === 'narrow') {
        const run = (await editorSection.getByRole('button', { name: 'Run now' }).boundingBox())!;
        const toggle = (await editorSection.getByRole('switch').boundingBox())!;
        expect(toggle.y + toggle.height / 2).toBeCloseTo(run.y + run.height / 2, 0);
        expect(toggle.x).toBeGreaterThan(run.x + run.width);
      }
      await captureElectronScreenshot(app.electron, page, testInfo.outputPath(name.toLowerCase() + '-' + size + '.png'), pane);
      if (name === 'Overview' || name === 'Vault') {
        const add = editorSection.getByRole('button', { name: name === 'Vault' ? 'New item' : 'Add routine', exact: true });
        expect((await add.boundingBox())!.height).toBeCloseTo(28, 0);
        await add.click();
        if (name === 'Vault') await section.getByRole('button', { name: 'Login', exact: true }).click();
      }
      if (name !== 'Library') {
        const field = editorSection.getByRole('textbox', { name: name === 'Vault' ? 'Websites' : 'Name', exact: true });
        const box = (await field.boundingBox())!;
        const innerLeft = column.x + 17;
        if (size === 'narrow') expect(box.x).toBeCloseTo(innerLeft, 0);
        else expect(box.x).toBeGreaterThan(innerLeft + 200);
        if (name === 'Overview') routineField = box;
        else {
          expect(box.x).toBeCloseTo(routineField!.x, 0);
          expect(box.width).toBeCloseTo(routineField!.width, 0);
          expect(box.height).toBeCloseTo(routineField!.height, 0);
        }
        if (name !== 'Settings') await editorSection.getByRole('button', { name: 'Cancel', exact: true }).click();
      }
    }
  }
});

test('Advanced bot row actions appear on hover and keyboard focus', async ({ app }) => {
  const page = app.window;
  const rpc = new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href;
  for (const name of ['First Bot', 'Menu Bot']) {
    const response = await page.request.post(rpc, { data: { method: 'create', args: { name } } });
    expect(response.ok()).toBe(true);
  }
  const section = advancedBots(page);
  const row = section.getByRole('button', { name: 'Open Menu Bot', exact: true });
  const pin = section.getByRole('button', { name: 'Pin Menu Bot', exact: true });
  const actions = section.getByRole('button', { name: 'Actions for Menu Bot' });
  const away = page.getByRole('link', { name: 'New Chat', exact: true });
  await away.hover();
  await expect(actions).toHaveCSS('opacity', '0');
  await row.hover();
  await expect(actions).toHaveCSS('opacity', '1');
  await away.hover();
  await row.focus();
  await page.keyboard.press('Tab');
  await expect(pin).toBeFocused();
  await expect(pin).toHaveCSS('opacity', '1');
  await pin.press('Enter');
  const unpin = section.getByRole('button', { name: 'Unpin Menu Bot', exact: true });
  await expect(unpin).toHaveAttribute('aria-pressed', 'true');
  await expect(section.locator('.project-name').first()).toHaveText('Menu Bot');
  await page.keyboard.press('Tab');
  await expect(actions).toBeFocused();
  await expect(actions).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  const menu = section.getByRole('dialog', { name: 'Actions for Menu Bot' });
  await expect(menu.getByRole('button', { name: 'Open channel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(actions).toBeFocused();
  await row.click({ button: 'right' });
  await expect(menu.getByRole('button', { name: 'Unpin bot' })).toBeVisible();
  await menu.getByRole('button', { name: 'Open bot profile' }).click();
  await expect(page.locator('.bt-root').getByRole('heading', { name: 'Menu Bot' })).toBeVisible();
});

test('Bots shows routines, tagged memory, and host settings controls in the installed panel', async ({ app, home }, testInfo) => {
  test.setTimeout(180_000);
  const cli = resolve(process.env.ZCC_E2E_APP_ROOT ?? '.', 'packages/cli/dist/bin/zcc');
  const run = (args: string[]) => exec(process.execPath, [cli, ...args], {
    cwd: home, timeout: 60_000, env: { ...process.env, HOME: home, ZCC_DATA_DIR: join(home, '.zcc'),
      ZCC_SERVER_URL: new URL(app.window.url()).origin, ZCC_SESSION_ID: undefined, ZCC_SESSION_TOKEN: undefined,
      ZCC_THREAD_ID: undefined, BB_THREAD_ID: undefined, ZCC_PROJECT_ID: undefined, BB_PROJECT_ID: undefined,
      ZCC_SKIP_PLUGIN_NPM: '1' }
  });
  const projectPath = join(home, 'bot-project');
  mkdirSync(projectPath);
  const projectId = await app.window.evaluate(async path => {
    const response = await fetch('/api/v1/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({path}) });
    return (await response.json()).project.id as string;
  }, projectPath);
  await run(['bots','create','Release Scout','--color','#f97316','--personality','Watch release branches and flag risky merges.','--project',projectId]);
  await run(['bots','routine','add','release-scout','--name','Digest','--cron','0 9 * * 1-5','--prompt','Report changes']);
  // Bundled plugins finish starting independently during a cold launch.
  await expect.poll(async () => {
    const response = await app.window.request.get(new URL('/api/v1/plugins', app.window.url()).href);
    const { plugins } = await response.json();
    return plugins.find((plugin: { id: string }) => plugin.id === 'memory')?.status;
  }, { timeout: 30_000 }).toBe('running');
  await run(['memory','add','--scope','global','--name','release-digest','--summary','Release digest preferences','--details','Include branch names.','--tag','bot:release-scout','--reason','Remember the release format']);
  await openBotsPanel(app.window);
  const panel = app.window.locator('.bt-root');
  await panel.getByRole('button', { name: /^Release Scout/ }).click();
  await expect(panel.getByRole('tab', {name:'Overview'})).toBeVisible();
  await expect(panel.getByText('Next run')).toBeVisible();
  await panel.getByRole('tab', { name: 'Vault' }).click();
  const vault = panel.getByRole('region', { name: 'Vault' });
  await expect(vault.getByLabel(/passphrase/i)).toHaveCount(0);
  await expect(vault.getByRole('button', { name: 'New item' })).toBeVisible();
  await expect(vault.getByRole('region', { name: 'Connections' })).toHaveCount(0);
  await vault.getByRole('button', { name: 'New item' }).click();
  await vault.getByRole('button', { name: 'Login', exact: true }).click();
  await vault.getByLabel('Websites').fill('https://accounts.example.test');
  await vault.getByLabel('Username').fill('release-test');
  await vault.getByLabel('Password', { exact: true }).fill('test-only-password');
  await expect(vault.getByLabel('Release Scout', { exact: true })).toBeChecked();
  await vault.getByRole('button', { name: 'Save item' }).click();
  await expect(vault.getByRole('button', { name: /accounts.example.test/ })).toBeVisible();
  await vault.getByRole('button', { name: /accounts.example.test/ }).click();
  await expect(vault.getByRole('button', { name: 'Replace Password' })).toBeVisible();
  await expect(vault.locator('input[type=password]')).toHaveCount(0);
  await vault.getByRole('button', {name:'Replace Password'}).click();
  const replacement = vault.getByLabel('Password', {exact:true});
  await expect(replacement).toHaveAttribute('type','password');
  await expect(replacement).toHaveValue('');
  await replacement.fill('replacement-test-password');
  await vault.getByRole('button', {name:'Save item'}).click();
  await vault.getByRole('button', {name:/accounts.example.test/}).click();
  await expect(vault.getByRole('button', {name:'Replace Password'})).toBeVisible();
  await vault.getByRole('button', { name: 'Cancel' }).click();
  await expect(vault.getByRole('button', { name: /accounts.example.test/ })).toBeVisible();
  await captureElectronScreenshot(app.electron, app.window, testInfo.outputPath('vault.png'));
  await panel.getByRole('tab', { name: 'Overview' }).click();
  await expect(panel.locator('.bt-item[aria-current="true"] .bt-av')).toHaveClass(/is-live/);
  await captureElectronScreenshot(app.electron, app.window, testInfo.outputPath('overview.png'));
  await panel.getByRole('button', {name:'Open library →'}).click();
  await panel.getByText('release-digest', {exact:true}).click();
  await expect(panel.getByText('Include branch names.')).toBeVisible();
  await panel.getByRole('tab', {name:'Settings'}).click();
  const select = panel.getByLabel('Provider', {exact:true});
  for (const label of ['Provider', 'Model']) {
    await panel.getByRole('button', {name: label, exact: true}).click();
    const field = app.window.getByRole('textbox', {name: 'Search ' + label.toLowerCase() + 's'});
    await expect(field).toBeFocused();
    await field.press('Escape');
  }
  const role = panel.getByRole('textbox', { name: 'Personality and role' });
  const saveRole = panel.getByRole('button', { name: 'Save', exact: true });
  await expect(role).toContainText('Watch release branches');
  await expect(saveRole).toHaveCount(0);
  await role.fill('Triage releases');
  await role.press('ControlOrMeta+a');
  await panel.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(role.locator('strong')).toHaveText('Triage releases');
  await saveRole.click();
  const readPersonality = async () => {
    const response = await app.window.request.post(new URL('/api/v1/plugin-apps/bots/rpc', app.window.url()).href, {
      data: { method: 'get', args: { bot: 'release-scout' } }
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).value.bot.personality;
  };
  await expect.poll(readPersonality).toBe('**Triage releases**');
  await panel.getByRole('tab', { name: 'Overview' }).click();
  await panel.getByRole('tab', { name: 'Settings' }).click();
  await expect(role.locator('strong')).toHaveText('Triage releases');
  await role.fill('Unsaved role');
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(role.locator('strong')).toHaveText('Triage releases');
  await expect(saveRole).toHaveCount(0);
  const picker = panel.getByRole('button', {name: 'Project', exact: true});
  await picker.click();
  const search = app.window.getByRole('textbox', {name: 'Search projects'});
  const pane = panel.locator('.bt-main');
  await pane.evaluate(el => { el.scrollTop = Math.max(0, el.scrollTop - 45); });
  await expect.poll(async () => {
    const menu = await app.window.getByRole('listbox', {name:'Project'}).boundingBox();
    const field = await picker.boundingBox();
    if (!menu || !field) return false;
    const gap = Math.max(menu.y - field.y - field.height, field.y - menu.y - menu.height);
    return Math.abs(gap - 4) < 2 && Math.abs(menu.x - field.x) < 2;
  }).toBe(true);
  await search.fill('no-such-bot-project');
  await expect(app.window.getByText('No matching projects')).toBeVisible();
  await search.fill('bot-project');
  const options = app.window.getByRole('listbox', {name: 'Project'});
  await expect(options.getByRole('option', {name: 'bot-project', exact: true})).toBeVisible();
  await search.press('Enter');
  await expect(options).toBeHidden();
  await expect(picker).toContainText('bot-project');
  await captureElectronScreenshot(app.electron, app.window, testInfo.outputPath('settings.png'));
  // Constrain only this isolated plugin pane, just as a narrow side panel does.
  await panel.evaluate(el => { el.style.width = '360px'; });
  await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await select.scrollIntoViewIfNeeded();
  await expect(select).toBeInViewport();
  await panel.getByLabel('Name', {exact:true}).fill('Scout II');
  await panel.getByRole('button', {name:'Save',exact:true}).click();
  await expect(panel.getByRole('heading',{name:'Scout II'})).toBeVisible();

  await route(app.window, '/');
  await app.window.reload();
  await openBotsPanel(app.window);
  await panel.getByRole('button', { name: /^Scout II/ }).click();
  await expect(panel.getByRole('heading', { name: 'Scout II' })).toBeVisible();
  await expect.poll(readPersonality).toBe('**Triage releases**');
  await expect(panel.getByText('Digest', { exact: true }).first()).toBeVisible();

  await route(app.window, '/settings/plugins/bots');
  const settingsVault = app.window.getByRole('region', { name: 'Vault' });
  await expect(settingsVault.getByRole('button', { name: /accounts.example.test/ })).toBeVisible();
  await expect(settingsVault.getByRole('region', { name: 'Connections' })).toHaveCount(0);
});

test('Basic sidebar opens bot channels and earlier conversations keep their native controls', async ({ app, home }) => {
  const page = app.window;
  const path = join(home, 'sidebar-bot-project');
  mkdirSync(path);
  const project = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(project.ok()).toBe(true);
  const projectId = (await project.json()).project.id;
  const create = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
    data: { method: 'create', args: { name: 'Demo Coach', color: '#9675d1', projectId, providerId: 'fake' } }
  });
  expect(create.ok()).toBe(true);
  await expect(organizeBots(page)).toBeVisible();
  const advancedRow = advancedBots(page).getByRole('button', { name: 'Open Demo Coach', exact: true }).locator('xpath=../..');
  await expect(advancedRow).toBeVisible();
  const advancedHeight = (await advancedRow.boundingBox())!.height;
  const nameWeight = await advancedRow.locator('.project-name').evaluate(node => getComputedStyle(node).fontWeight);
  await selectTitlebarControl(page, page.getByRole('button', { name: 'Basic view', exact: true }));
  const sidebar = page.getByTestId('basic-ui-sidebar');
  const row = sidebar.getByRole('button', { name: 'Demo Coach', exact: true });
  const avatar = row.locator('.bt-av svg');
  await expect(avatar).toBeVisible();
  expect((await row.locator('xpath=../..').boundingBox())!.height).toBeCloseTo(advancedHeight, 0);
  await expect(avatar).toHaveCSS('width', '20px');
  const shape = await row.locator('.bt-av').getAttribute('data-shape');
  const avatarColor = (body: Element) => getComputedStyle(body).fill;
  const color = await row.locator('.bt-body > g').first().evaluate(avatarColor);
  await expect(row).toHaveAccessibleDescription('Not started');
  const botsToggle = sidebar.getByRole('button', { name: 'Bots', exact: true });
  await botsToggle.click();
  await expect(row).toBeHidden();
  await expect(sidebar.getByRole('searchbox')).toHaveCount(1);
  await expect(sidebar.getByRole('textbox', { name: 'Filter bots', exact: true })).toHaveCount(0);
  const search = sidebar.getByRole('searchbox', { name: 'Search chats and bots', exact: true });
  await search.fill('coach');
  await expect(row).toBeVisible();
  await search.press('Escape');
  await expect(row).toBeHidden();
  await botsToggle.click();
  await expect(row).toBeVisible();
  await expect(page.locator('.home-panel > .aurora-grid')).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: 'Show more', exact: true })).toHaveCount(0);
  for (const name of ['Scout', 'Guide', 'Editor', 'Planner']) {
    const created = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
      data: { method: 'create', args: { name, projectId, providerId: 'fake' } }
    });
    expect(created.ok()).toBe(true);
  }
  const add = sidebar.getByRole('button', { name: /New bot/ });
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'New bot' });
  const nameInput = dialog.getByRole('textbox', { name: 'Name' });
  await expect(nameInput).toBeFocused();
  const templates = dialog.getByRole('button', { name: 'Start from template' });
  await templates.click();
  const searchTemplates = dialog.getByRole('textbox', { name: 'Search templates' });
  await expect(searchTemplates).toBeFocused();
  await searchTemplates.fill('case triage');
  await searchTemplates.press('Enter');
  await expect(nameInput).toHaveValue('Case Triage');
  await expect(templates).toBeFocused();
  await templates.press('ArrowDown');
  await searchTemplates.press('Escape');
  await expect(templates).toBeFocused();
  await templates.press('ArrowDown');
  await searchTemplates.press('Tab');
  await expect(nameInput).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  await add.click();
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Reviewer');
  await dialog.getByRole('button', { name: 'Create bot' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: 'Reviewer', exact: true })).toHaveAttribute('aria-current', 'page');
  await sidebar.getByRole('button', { name: 'Show less', exact: true }).click();
  const more = sidebar.getByRole('button', { name: 'Show more', exact: true });
  await expect(more).toBeVisible();
  await expect(sidebar.locator('.bt-basic-row')).toHaveCount(5);
  const bots = sidebar.getByRole('region', { name: 'Bots', exact: true });
  const [botsBox, headingBox] = await Promise.all([
    bots.boundingBox(),
    sidebar.getByRole('heading', { name: 'Conversations' }).boundingBox()
  ]);
  expect(headingBox!.y - botsBox!.y).toBeLessThan(250);
  await more.click();
  const overflow = sidebar.getByRole('button', { name: 'Reviewer', exact: true });
  const actions = sidebar.getByRole('button', { name: 'Actions for Reviewer', exact: true });
  const botMenu = sidebar.getByRole('dialog', { name: 'Actions for Reviewer', exact: true });
  await search.hover();
  await expect(actions).toHaveCSS('opacity', '0');
  await overflow.hover();
  await expect(actions).toHaveCSS('opacity', '1');
  await actions.click();
  await expect(botMenu.getByRole('button', { name: 'Open channel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(botMenu).toHaveCount(0);
  await expect(actions).toBeFocused();
  await page.keyboard.press('Enter');
  await botMenu.getByRole('button', { name: 'Pin bot', exact: true }).click();
  await expect(sidebar.locator('.bt-basic-row').first()).toHaveText(/Reviewer/);
  await page.reload();
  await expect(more).toBeVisible();
  await expect(sidebar.locator('.bt-basic-row').first()).toHaveText(/Reviewer/);
  await expect(bots.getByRole('button', { name: 'Unpin Reviewer' })).toHaveAttribute('aria-pressed', 'true');
  await overflow.click({ button: 'right' });
  await botMenu.getByRole('button', { name: 'Unpin bot', exact: true }).click();
  await expect(overflow).toHaveCount(0);
  await search.fill('reviewer');
  await expect(overflow).toBeVisible();
  await search.fill('missing');
  await expect(row).toHaveCount(0);
  await search.fill('coach');
  await row.click();
  await expect(page).toHaveURL(botChannelRoute);
  await expect(page.getByLabel('Demo Coach channel', { exact: true })).toBeVisible();
  await expect(row).toHaveAttribute('aria-current', 'page');
  await expect(row.locator('.project-name')).toHaveCSS('font-weight', nameWeight);
  await search.hover();
  const selectedRow = row.locator('xpath=../..');
  await expect(selectedRow).toHaveCSS('box-shadow', 'none');
  await expect(selectedRow).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const legacy = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
    data: { method: 'openThread', args: { bot: 'Demo Coach' } }
  });
  expect(legacy.ok()).toBe(true);
  const { value: { threadId: legacyId } } = await legacy.json();
  const legacyPath = '/threads/' + legacyId;
  await route(page, legacyPath);
  await expect(page).toHaveURL(new RegExp(legacyPath + '$'));
  await expect(page.locator('.thread-detail-main > .aurora-grid')).toHaveCount(0);
  const chat = page.url();
  const api = new URL('/api/v1' + new URL(chat).pathname, chat).href;
  const readThread = async () => (await (await page.request.get(api)).json()).thread;
  expect(await readThread()).toMatchObject({ title: 'Demo Coach', status: 'idle', providerThreadId: null, permissionMode: 'full' });
  const welcome = page.getByRole('heading', { name: 'What shall we work on today?', level: 2 });
  await expect(welcome).toBeInViewport();
  const welcomeAvatar = page.locator('.conversation-welcome-icon .bt-av svg');
  await expect(welcomeAvatar).toBeInViewport();
  await expect(welcomeAvatar).toHaveAttribute('width', '112');
  expect(await welcomeAvatar.locator('.bt-body > g').first().evaluate(avatarColor)).toBe(color);
  const composer = page.getByTestId('thread-command-input');
  await expect(composer).toBeInViewport();
  const placeholder = () => composer.locator('p.is-editor-empty').evaluate((p) => getComputedStyle(p, '::before').content);
  await expect.poll(placeholder).toContain('Send your first message');
  await expect(composer).toHaveText('');
  await expect(sidebar.getByLabel('Message Demo Coach')).toHaveCount(0);
  await composer.fill('Hello from the thread composer.');
  await expect(welcome).toBeVisible();
  await page.getByTestId('thread-command-send').click();
  await expect(welcome).toHaveCount(0);
  await expect(page.getByTestId('thread-timeline')).toContainText('Hello from the thread composer.');
  await expect.poll(async () => (await readThread()).providerThreadId).toBeTruthy();
  await expect.poll(async () => (await readThread()).status).toBe('idle');
  await expect.poll(placeholder).toContain('Ask for a follow-up');
  const { events } = await (await page.request.get(api + '/events')).json();
  expect(events.filter((event: { type: string }) => event.type === 'client/turn/requested')).toHaveLength(1);
  await search.fill('');
  await expect(sidebar.locator('.basic-ui-chat-row')).toHaveCount(0);
  await sidebar.getByRole('link', { name: 'New chat' }).click();
  // Hold both reads so the short-lived opening frame can be asserted reliably.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const threadRead = (url: URL) => url.href === api || url.href.split('?')[0] === api + '/timeline';
  await page.route(threadRead, async route => { await gate; await route.continue(); });
  try {
    await route(page, legacyPath);
    const detail = page.getByTestId('thread-detail');
    await expect(detail.getByRole('status').filter({ hasText: 'Loading conversation' })).toBeVisible();
    await expect(detail.locator('h1')).toHaveText('');
    await expect(detail.getByTestId('thread-detail-status')).toHaveCount(0);
    await expect(detail.getByTestId('thread-loading')).toHaveCount(0);
    await expect(welcome).toHaveCount(0);
    await expect(composer).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page).toHaveURL(chat);
  const transcript = page.getByTestId('thread-timeline');
  await expect(transcript).toContainText('Hello from the thread composer.');
  const message = transcript.locator('.thread-timeline-row.is-user').first();
  const scrollGap = () => message.evaluate(el => {
    const pane = el.closest('.thread-detail-timeline')!;
    return pane.getBoundingClientRect().right - el.getBoundingClientRect().right;
  });
  await expect.poll(scrollGap).toBeGreaterThanOrEqual(10);
  const botTitle = page.getByRole('heading', { level: 1 }).getByRole('button', { name: 'Open Demo Coach profile' });
  const headerLeft = await page.locator('.thread-detail-heading').evaluate(el => el.getBoundingClientRect().left);
  for (const item of [botTitle, page.locator('.basic-thread-project')]) {
    await expect(item).toBeVisible();
    await expect.poll(() => item.evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(headerLeft, 0);
  }
  await page.unroute(threadRead);
  await composer.fill('My draft');
  await botTitle.click();
  const profile = page.locator('.bt-profile');
  await expect(profile.getByRole('heading', { name: 'Demo Coach' })).toBeVisible();
  await expect(profile.getByRole('button', { name: /Add routine/ })).toBeVisible();
  await profile.getByRole('tab', { name: 'Settings' }).click();
  const name = profile.getByRole('textbox', { name: 'Name', exact: true });
  const save = profile.getByRole('button', { name: 'Save', exact: true });
  const cancel = profile.getByRole('button', { name: 'Cancel', exact: true });
  await expect(save).toHaveCount(0);
  await expect(cancel).toHaveCount(0);
  await name.fill('Draft name');
  await expect(save).toBeInViewport({ ratio: 1 });
  await profile.getByRole('button', { name: 'Delete bot…' }).scrollIntoViewIfNeeded();
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await cancel.click();
  await expect(name).toHaveValue('Demo Coach');
  await expect(save).toHaveCount(0);
  await name.fill('Interview Coach');
  await save.click();
  await expect(cancel).toHaveCount(0);
  const renamed = page.getByRole('button', { name: 'Open Interview Coach profile' });
  await expect(renamed).toBeVisible();
  await page.getByTestId('thread-secondary-hide').click();
  await expect(composer).toHaveText('My draft');
  await expect(page).toHaveURL(chat);
  await selectTitlebarControl(page, page.getByRole('button', { name: 'Advanced view', exact: true }));
  await expect(page.locator('.bt-basic')).toHaveCount(0);
  const rail = page.locator('.sidebar--global');
  const activeThread = rail.locator('[data-testid="project-thread-row"][aria-current="true"]');
  const threadAvatar = activeThread.locator('.bt-av');
  await expect(threadAvatar).toHaveAttribute('data-shape', shape!);
  expect(await activeThread.locator('.bt-body > g').first().evaluate(avatarColor)).toBe(color);
  const collectionAvatar = advancedBots(page).getByRole('button', { name: 'Open Interview Coach', exact: true }).locator('.bt-av');
  await expect(collectionAvatar).toBeVisible();
  expect(await collectionAvatar.evaluate(node => node.outerHTML)).toBe(await threadAvatar.evaluate(node => node.outerHTML));
  const regular = await page.request.post(new URL('/api/v1/threads', chat).href, {
    data: { projectId, providerId: 'fake', title: 'Ordinary conversation', input: 'Hello' }
  });
  expect(regular.ok()).toBe(true);
  const ordinaryIcon = rail.getByRole('button', { name: 'Ordinary conversation', exact: true }).locator('.tab-profile-icon');
  await expect(ordinaryIcon.locator('svg')).toBeVisible();
  await expect(ordinaryIcon.locator('.bt-av')).toHaveCount(0);
  await renamed.click();
  await expect(profile.getByRole('heading', { name: 'Interview Coach' })).toBeVisible();
  await expect(page).toHaveURL(chat);
  await expect(organizeBots(page)).toBeVisible();

  await page.getByTestId('nav-agents').click();
  const cards = page.locator('.agent-card.is-thread');
  const botCard = cards.filter({ hasText: (await readThread()).title });
  // Bot threads stay off the Agents board until the Bots toggle shows them.
  await expect(botCard).toHaveCount(0);
  const showBots = page.getByTestId('agents-board-thread-toggle-bots-threads');
  await expect(showBots).toHaveAttribute('aria-pressed', 'false');
  await showBots.click();
  await expect(showBots).toHaveAttribute('aria-pressed', 'true');
  await expect(botCard.locator('.agent-card-icon .bt-av')).toHaveAttribute('data-shape', shape!);
  expect(await botCard.locator('.bt-body > g').first().evaluate(avatarColor)).toBe(color);
  const regularCard = cards.filter({ hasText: 'Ordinary conversation' });
  await expect(regularCard.locator('.agent-card-icon svg')).toBeVisible();
  await expect(regularCard.locator('.bt-av')).toHaveCount(0);
});

test('a bot creates a local topic from its profile, reopens it and delivers a reminder there', async ({ app, home }) => {
  const page = app.window;
  const endpoint = (path: string) => new URL(path, page.url()).href;
  const rpc = async (method: string, args: Record<string, unknown>) => {
    const response = await page.request.post(endpoint('/api/v1/plugin-apps/bots/rpc'), { data: { method, args } });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).value;
  };
  const path = join(home, 'topic-project');
  mkdirSync(path);
  const registered = await page.request.post(endpoint('/api/v1/projects'), { data: { path } });
  const projectId = (await registered.json()).project.id;
  const bot = 'Meeting assistant';
  await rpc('create', { name: bot, projectId, providerId: 'fake' });
  await openBotsPanel(page);
  await page.getByRole('navigation', { name: 'Bots' }).getByRole('button', { name: /^Meeting assistant/ }).click();
  const section = page.getByRole('region', { name: 'Conversations', exact: true });
  await section.getByRole('button', { name: 'New chat' }).click();
  await section.getByLabel('Conversation title').fill('December meetings');
  await section.getByRole('button', { name: 'Create chat' }).click();
  await expect.poll(async () => (await rpc('topics', { bot })).length).toBe(1);
  const [{ threadId }] = await rpc('topics', { bot });
  const main = await rpc('openThread', { bot });
  expect(threadId).not.toBe(main.threadId);
  await rpc('addRoutine', { bot, topicThreadId: threadId, routine: {
    name: 'Check notes', runAt: new Date(Date.now() + 86400000).toISOString(), kind: 'reminder', prompt: 'Bring the December notes.'
  } });
  expect(await rpc('runRoutine', { bot, routineId: 'check-notes' })).toMatchObject({ threadId });
  await route(page, '/threads/' + threadId);
  await expect(page.getByTestId('thread-timeline').getByText('Bring the December notes.', { exact: true })).toBeVisible();
  await page.reload();
  expect((await rpc('openTopic', { bot, threadId })).threadId).toBe(threadId);
  await expect(page.getByTestId('thread-timeline').getByText('Bring the December notes.', { exact: true })).toHaveCount(1);
});

test('Library saves a reviewed reply and opens a file from the selected bot conversation', async ({ app, home }) => {
  const page = app.window;
  const endpoint = (path: string) => new URL('/api/v1/' + path, page.url()).href;
  const rpc = async (method: string, args: Record<string, unknown>) => {
    const response = await page.request.post(endpoint('plugin-apps/bots/rpc'), { data: { method, args } });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).value;
  };
  const path = join(home, 'library-project');
  mkdirSync(path);
  const registration = await page.request.post(endpoint('projects'), { data: { path } });
  const projectId = (await registration.json()).project.id;
  const bot = 'Library Bot';
  await rpc('create', { name: bot, projectId, providerId: 'fake' });
  await rpc('openThread', { bot });
  const { threadId } = await rpc('createTopic', { bot, title: 'Briefing', requestId: randomUUID() });
  const sent = await page.request.post(endpoint('threads/' + threadId + '/send'), { data: { input: 'Remember my meeting preference' } });
  expect(sent.ok(), await sent.text()).toBe(true);
  const thread = endpoint('threads/' + threadId);
  await expect.poll(async () => (await (await page.request.get(thread)).json()).thread.providerThreadId).toBeTruthy();
  await expect.poll(async () => (await (await page.request.get(thread)).json()).thread.status).toBe('idle');
  const output = join(home, '.zcc', 'thread-storage', threadId, 'reports');
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'briefing.md'), '# Meeting briefing\n\nPrepared by the bot for this conversation.');

  await openBotsPanel(page);
  await page.getByRole('navigation', { name: 'Bots' }).getByRole('button', { name: /^Library Bot/ }).click();
  await page.getByRole('tab', { name: 'Library' }).click();
  const library = page.getByRole('tabpanel', { name: 'Library' });
  await library.getByRole('button', { name: 'Source conversation', exact: true }).click();
  await page.getByRole('option', { name: 'Briefing', exact: true }).click();
  await library.getByRole('button', { name: 'Remember last reply' }).click();
  await expect(library.getByLabel('Details')).toHaveValue(/Remember my meeting preference/);
  await library.getByLabel('Memory name').fill('meeting-preference');
  await library.getByLabel('Summary').fill('Meeting preference');
  await library.getByRole('button', { name: 'Save memory' }).click();
  const note = library.locator('details').filter({ hasText: 'meeting-preference' });
  await note.locator('summary').click();
  await expect(note).toContainText('From Briefing');
  await note.getByRole('button', { name: 'Correct' }).click();
  await library.getByLabel('Summary').fill('My updated preference');
  await library.getByRole('button', { name: 'Save memory' }).click();
  await expect(note).toContainText('My updated preference');
  if (!(await note.getByRole('button', { name: 'Forget', exact: true }).isVisible())) await note.locator('summary').click();
  await note.getByRole('button', { name: 'Forget', exact: true }).click();
  await note.getByRole('button', { name: 'Confirm forget' }).click();
  await expect(note).toHaveCount(0);

  await library.getByRole('button', { name: 'Files from', exact: true }).click();
  await page.getByRole('option', { name: 'Briefing', exact: true }).click();
  await library.getByRole('button', { name: 'reports/briefing.md' }).click();
  await expect(page).toHaveURL(new RegExp('/threads/' + threadId + '$'));
  await expect(page.getByTestId('thread-file-preview')).toContainText('Prepared by the bot for this conversation.');
});

test('a bot channel posts and resumes independent native reply threads', async ({ app, home }) => {
  test.setTimeout(120_000);
  const page = app.window;
  const rpc = async (method: string, args: Record<string, unknown>) => {
    const response = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
      data: { method, args }
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).value;
  };
  const path = join(home, 'channel-project');
  mkdirSync(path);
  const project = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(project.ok()).toBe(true);
  const { project: { id: projectId } } = await project.json();
  const bot = 'Channel Scout';
  await rpc('create', { name: bot, projectId, providerId: 'fake' });
  await rpc('addRoutine', { bot, routine: {
    name: 'Rollout reminder', kind: 'reminder', cron: '*/10 * * * *', enabled: false,
    prompt: 'Review the rollout checklist.'
  } });

  await advancedBots(page).getByRole('button', { name: 'Open Channel Scout', exact: true }).click();
  await expect(page).toHaveURL(botChannelRoute);
  const channel = page.getByLabel('Channel Scout channel', { exact: true });
  const composer = channel.getByTestId('thread-command-input');
  await expect(composer).toHaveAttribute('aria-label', 'Message');
  await expect(composer).toHaveAttribute('contenteditable', 'true');
  await expect(channel.getByRole('button', { name: 'Attach files', exact: true })).toBeVisible();
  const panel = page.getByTestId('panel-agent-tab-chat');
  const transcript = panel.getByTestId('thread-timeline');
  const first = 'Check the Windows rollout.';
  const second = 'Check the macOS rollout.';
  const followUp = 'Which runner will retry it?';
  const post = (text: string) => channel.getByRole('article').filter({ hasText: text });
  const submitPost = async (text: string) => {
    await composer.fill(text);
    await channel.getByTestId('thread-command-send').click();
    await expect(post(text)).toBeVisible();
    const response = transcript.locator('.thread-timeline-row.is-assistant').filter({ hasText: 'Response to:' }).filter({ hasText: text });
    await expect(response).toBeVisible({ timeout: 30_000 });
    await expect(channel).not.toContainText('Response to:');
  };

  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO3+JmQAAAAASUVORK5CYII=', 'base64');
  await channel.getByLabel('Attach images', { exact: true }).setInputFiles({ name: 'checks.png', mimeType: 'image/png', buffer: image });
  await submitPost(first);
  await expect(transcript.locator('img[src*="/attachments/content"]')).toBeVisible();
  await panel.getByTestId('thread-command-input').fill(followUp);
  await panel.getByTestId('thread-command-send').click();
  await expect(transcript).toContainText(`Response to: ${followUp}`);
  await expect(channel).not.toContainText(followUp);
  await submitPost(second);
  await expect(transcript).not.toContainText(first);

  await page.reload();
  await expect(channel.getByRole('article')).toHaveCount(2);
  await post(first).getByRole('button', { name: /reply|replies|Open thread/ }).click();
  await expect(transcript).toContainText(`Response to: ${followUp}`);
  await expect(transcript).not.toContainText(second);

  await rpc('runRoutine', { bot, routineId: 'rollout-reminder' });
  const reminder = post('Review the rollout checklist.');
  await expect(reminder).toBeVisible();
  await reminder.getByRole('button', { name: 'Reply in thread' }).click();
  await expect(transcript).toContainText('Review the rollout checklist.');
  await expect(panel.getByTestId('thread-command-input')).toBeVisible();
  await panel.getByTestId('thread-command-input').fill('What should I review first?');
  await panel.getByTestId('thread-command-send').click();
  await expect(transcript).toContainText('Response to: What should I review first?');
  await expect(transcript).not.toContainText(followUp);
  await expect(page).toHaveURL(botChannelRoute);

  await panel.getByRole('button', { name: 'Open as thread', exact: true }).click();
  await expect(page).toHaveURL(/\/threads\/[^/?#]+/);
  const mainTranscript = page.getByRole('main').getByTestId('thread-timeline');
  await expect(mainTranscript).toContainText('Review the rollout checklist.');
  await expect(mainTranscript).toContainText('Response to: What should I review first?');
});

test('a ten-minute direct routine posts in the main chat without starting a provider turn', async ({ app, home }) => {
  const page = app.window;
  const rpc = async (method: string, args: Record<string, unknown>) => {
    const res = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, { data: { method, args } });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json()).value;
  };
  const path = join(home, 'routine-project');
  mkdirSync(path);
  const res = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  const projectId = (await res.json()).project.id;
  const bot = 'Desk clock';
  await rpc('create', { name: bot, projectId, providerId: 'fake' });
  await rpc('addRoutine', { bot, routine: { name: 'Stretch', kind: 'reminder', cron: '*/10 * * * *', prompt: 'Take a stretch break.', enabled: false } });
  const { threadId } = await rpc('runRoutine', { bot, routineId: 'stretch' });
  await route(page, '/threads/' + threadId);
  const transcript = page.getByTestId('thread-timeline');
  await expect(transcript.getByText('Take a stretch break.', { exact: true })).toHaveCount(1);
  await rpc('runRoutine', { bot, routineId: 'stretch' });
  await expect(transcript.getByText('Take a stretch break.', { exact: true })).toHaveCount(2);
  await page.reload();
  await expect(transcript.getByText('Take a stretch break.', { exact: true })).toHaveCount(2);
  const api = new URL('/api/v1/threads/' + threadId, page.url()).href;
  const { thread } = await (await page.request.get(api)).json();
  expect(thread).toMatchObject({ status: 'idle', providerThreadId: null });
  const { events } = await (await page.request.get(api + '/events')).json();
  expect(events.filter((event: { type: string }) => event.type === 'client/turn/requested')).toHaveLength(0);
});

async function botsRpc(page: Page, method: string, args?: Record<string, unknown>) {
  const url = new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href;
  const response = await page.request.post(url, { data: { method, args } });
  expect(response.ok()).toBe(true);
  return (await response.json()).value;
}

async function verifyPastedScreenshot(nativeChat: Locator): Promise<void> {
  const screenshot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB7sAAAAASUVORK5CYII=';
  await nativeChat.getByTestId('thread-command-input').evaluate((field, data) => {
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    field.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  }, screenshot);
  const remove = nativeChat.getByRole('button', { name: 'Remove pasted.png' });
  await expect(remove).toBeVisible();
  await remove.click();
}

test('Zana Helper and a custom bot open the same native chat and reuse their main threads', async ({ app }) => {
  const page = app.window;
  const bots = await botsRpc(page, 'list');
  const helper = bots.find((bot: { name: string }) => bot.name === 'Zana Helper');
  expect(helper).toBeDefined();
  expect(helper.mainThreadId).toBeUndefined();
  await botsRpc(page, 'update', { bot: helper.id, patch: { providerId: 'fake' } });
  await botsRpc(page, 'create', { name: 'Custom bot', projectId: helper.projectId, providerId: 'fake' });

  const panel = await openBotsPanel(page);
  for (const name of ['Zana Helper', 'Custom bot']) {
    await panel.getByRole('navigation', { name: 'Bots' }).getByRole('button', { name: new RegExp('^' + name) }).click();
    await expect(panel.getByRole('tablist', { name: name + ' sections' }).getByRole('tab')).toHaveText(['Overview', 'Library', 'Vault', 'Settings']);
    const chat = panel.getByRole('button', { name: 'Chat', exact: true });
    await chat.click();
    const sidePanel = page.getByTestId('thread-secondary-panel');
    const conversationTab = sidePanel.getByRole('button', { name, exact: true });
    await expect(conversationTab).toHaveAttribute('aria-pressed', 'true');
    const nativeChat = page.getByTestId('panel-agent-tab-chat').filter({ visible: true });
    const composer = nativeChat.getByTestId('thread-command-input');
    await expect(composer).toBeVisible();
    await expect(nativeChat.getByRole('button', { name: 'Attach files' })).toBeVisible();

    const { bot } = await botsRpc(page, 'get', { bot: name });
    expect(bot.mainThreadId).toBeTruthy();
    const threadApi = new URL('/api/v1/threads/' + bot.mainThreadId, page.url()).href;
    const { thread } = await (await page.request.get(threadApi)).json();
    expect(thread).toMatchObject({ title: name, status: 'idle', providerThreadId: null, permissionMode: 'full' });

    if (name === 'Zana Helper') await verifyPastedScreenshot(nativeChat);

    await sidePanel.getByTestId('thread-secondary-hide').click();
    await chat.click();
    await expect(conversationTab).toHaveAttribute('aria-pressed', 'true');
    expect((await botsRpc(page, 'get', { bot: name })).bot.mainThreadId).toBe(bot.mainThreadId);
  }
});

test('disables guide updates from Bots plugin settings and opens offline guide links', async ({ app }) => {
  const page = app.window;
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByTestId('settings-plugin-bots').click();
  await page.getByRole('navigation', { name: 'Plugin settings areas' })
    .getByRole('button', { name: 'Configuration', exact: true }).click();
  const guideUpdates = page.getByRole('switch', { name: 'Download Zana guide updates' });
  await expect(guideUpdates).toHaveAttribute('aria-checked', 'true');
  await guideUpdates.click();
  await expect.poll(() => page.evaluate(async () =>
    (await window.cc.pluginApps.getSettings('bots')).values.downloadGuideUpdates
  )).toBe(false);
  await page.getByRole('link', { name: 'Back to app' }).click();

  const panel = await openBotsPanel(page);
  await panel.getByRole('navigation', { name: 'Bots' }).getByRole('button', { name: /^Zana Helper/ }).click();
  await panel.getByRole('tab', { name: 'Library' }).click();
  await expect(panel.getByText('Zana guides are available offline.')).toBeVisible();
  await panel.getByRole('searchbox', { name: 'Search guides' }).fill('choose a bot provider');
  await panel.getByText('Bots · Choose a bot provider', { exact: true }).click();
  await expect(panel.getByText(/Settings → Configuration → AI Harness → Defaults → Default for CLI agents/)).toBeVisible();

  await app.electron.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as typeof globalThis & { helperGuideLinks?: string[] }).helperGuideLinks = opened;
    shell.openExternal = async url => { opened.push(url); };
  });
  const guideLink = panel.getByRole('link', { name: 'Read Choose a bot provider', exact: true });
  const guideUrl = await guideLink.getAttribute('href');
  expect(guideUrl).toMatch(/^https:\/\/github\.com\/salesforce\/zana\/blob\//);
  await guideLink.click();
  const externallyOpened = () => app.electron.evaluate(() =>
    (globalThis as typeof globalThis & { helperGuideLinks?: string[] }).helperGuideLinks
  );
  await expect.poll(externallyOpened).toEqual([guideUrl]);

  await panel.getByRole('searchbox', { name: 'Search guides' }).fill('remote presentation support');
  await panel.getByText('Using Zana in Slack · 8. Understand answers, code, and access', { exact: true }).click();
  const sourceLink = panel.getByRole('link', { name: 'Read 8. Understand answers, code, and access', exact: true });
  const inlineLink = panel.getByRole('link', { name: 'remote presentation support', exact: true });
  const slackSource = await sourceLink.getAttribute('href');
  expect(slackSource).toMatch(/^https:\/\/github\.com\/salesforce\/zana\/blob\//);
  const inlineUrl = new URL('remote-conversation-presentation.md', slackSource!).href;
  await expect(inlineLink).toHaveAttribute('href', inlineUrl);
  await inlineLink.click();
  await expect.poll(externallyOpened).toEqual([guideUrl, inlineUrl]);
});

test('the Bot activity tab shows live work and opens the routine result', async ({ app, home }) => {
  const page = app.window;
  const rpc = async (method: string, args: Record<string, unknown>) => {
    const response = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, { data: { method, args } });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).value;
  };
  const path = join(home, 'bot-activity-project');
  mkdirSync(path);
  const response = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  const projectId = (await response.json()).project.id;
  const bot = 'Project Scout';
  await rpc('create', { name: bot, projectId, providerId: 'fake' });
  await rpc('addRoutine', { bot, routine: { name: 'Check supplies', kind: 'reminder', cron: '0 9 * * *', prompt: 'Review the supply list.', enabled: false } });

  await openNotifications(page);
  const panel = page.locator('.quick-access-panel');
  const tabs = panel.getByRole('tablist');
  const activityTab = tabs.getByRole('tab', { name: /^Bot activity/ });
  await expect(tabs.getByRole('tab')).toHaveCount(3);
  await expect(panel).toContainText('0 unread');
  await tabs.getByRole('tab', { name: 'Notifications' }).press('End');
  await expect(activityTab).toBeFocused();
  const activity = panel.getByRole('tabpanel');
  await expect(activity.getByText('No recent bot activity.')).toBeVisible();
  const { threadId } = await rpc('runRoutine', { bot, routineId: 'check-supplies' });
  const result = activity.getByRole('button', { name: /Check supplies.*Posted to chat/ });
  await expect(result).toBeVisible();

  await tabs.getByRole('tab', { name: 'Notifications' }).click();
  await expect(result).toBeHidden();
  await rpc('send', { bot, message: 'delay:6000 Check the project' });
  await expect(activityTab).toHaveAccessibleName('Bot activity, 1 working');
  await activityTab.click();
  await expect(activity.getByRole('button', { name: /Project Scout Chat Working/ })).toBeVisible();
  await expect(activityTab).toHaveAccessibleName('Bot activity', { timeout: 12_000 });
  await page.setViewportSize({ width: 360, height: 640 });
  await expect.poll(() => tabs.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  const returnTarget = await page.locator('.titlebar-bell').isVisible() ? page.locator('.titlebar-bell') : moreControls(page);
  await expect(returnTarget).toBeFocused();
  await openNotifications(page);
  await activityTab.click();
  await result.click();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp('/threads/' + threadId + '$'));
  await expect(page.getByTestId('thread-timeline').getByText('Review the supply list.', { exact: true })).toBeVisible();
});

test.describe('Custom views', () => {
  test.use({ initialConfig: { ...initialConfig, customViewsEnabled: true } });

  test('Engineering shows its bot collection and pins in Basic', async ({ app }) => {
    const page = app.window;
    const endpoint = new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href;
    for (const args of [{ name: 'Build Reviewer' }, { templateKey: 'release-scout', providerId: 'fake' }]) {
      const created = await page.request.post(endpoint, { data: { method: 'create', args } });
      expect(created.ok()).toBe(true);
    }
    const advanced = advancedBots(page);
    const advancedRow = advanced.getByRole('button', { name: 'Open Release Scout', exact: true });
    await expect(advanced.locator('.project-name')).toHaveText(['Release Scout', 'Build Reviewer']);
    await advancedRow.click();
    await expect(page).toHaveURL(botChannelRoute);
    const botChannel = page.url();
    const legacy = await page.request.post(endpoint, { data: { method: 'openThread', args: { bot: 'Release Scout' } } });
    expect(legacy.ok()).toBe(true);
    const { value: { threadId: botThreadId } } = await legacy.json();
    const avatar = advancedRow.locator('.bt-av svg');
    await expect(avatar).toHaveCSS('width', '20px');
    const advancedAvatar = await avatar.evaluate(node => node.outerHTML);
    const botThread = await page.request.get(new URL(`/api/v1/threads/${botThreadId}`, page.url()).href);
    expect(botThread.ok()).toBe(true);
    const { thread: { projectId } } = await botThread.json();
    for (const title of ['Release Handoff', 'Incident Log']) {
      const created = await page.request.post(new URL('/api/v1/threads', page.url()).href, {
        data: { projectId, providerId: 'fake', title, input: `Open ${title}.` }
      });
      expect(created.ok()).toBe(true);
    }

    await page.getByLabel('View: Engineering', { exact: true }).click();
    await page.getByRole('button', { name: 'Customize view', exact: true }).click();
    const editor = page.getByRole('region', { name: 'Customize view', exact: true });
    await editor.getByRole('checkbox', { name: 'Show Bots in Basic', exact: true }).check();
    await editor.getByRole('button', { name: 'Save view', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await selectTitlebarControl(page, page.getByRole('button', { name: 'Basic view', exact: true }));

    const sidebar = page.getByTestId('basic-ui-sidebar');
    const bots = sidebar.getByRole('region', { name: 'Bots', exact: true });
    const row = bots.getByRole('button', { name: 'Release Scout', exact: true });
    await expect(bots.locator('.project-item .project-name')).toHaveText(['Release Scout', 'Build Reviewer']);
    const basicAvatar = row.locator('.bt-av svg');
    await expect(basicAvatar).toHaveCSS('width', '20px');
    expect(await basicAvatar.evaluate(node => node.outerHTML)).toBe(advancedAvatar);
    await expect(bots.getByRole('button', { name: 'Unpin Release Scout', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(bots.getByRole('button', { name: 'Pin Build Reviewer', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(sidebar.getByRole('link', { name: 'Bots', exact: true })).toHaveCount(0);
    await expect(sidebar.getByTestId(`basic-chat-row-${botThreadId}`)).toHaveCount(0);

    const conversations = sidebar.getByRole('navigation', { name: 'Recent conversations' });
    const botsToggle = bots.getByRole('button', { name: 'Bots', exact: true });
    const conversationsToggle = conversations.getByRole('button', { name: 'Conversations', exact: true });
    const measureDisclosure = (button: HTMLElement) => {
      const bounds = button.getBoundingClientRect();
      const chevron = button.querySelector('svg')!.getBoundingClientRect();
      const title = document.createRange();
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      while (text && !text.textContent?.trim()) text = walker.nextNode();
      title.selectNodeContents(text!);
      const gap = title.getBoundingClientRect().left - chevron.right;
      return { height: bounds.height, chevronX: chevron.x, chevronY: chevron.y - bounds.y, chevronSize: chevron.width, gap };
    };
    const [botDisclosure, conversationDisclosure] = await Promise.all([
      botsToggle.evaluate(measureDisclosure), conversationsToggle.evaluate(measureDisclosure)
    ]);
    expect(botDisclosure.gap).toBeGreaterThan(0);
    expect(botDisclosure.height).toBeCloseTo(conversationDisclosure.height, 0);
    expect(botDisclosure.chevronX).toBeCloseTo(conversationDisclosure.chevronX, 0);
    expect(botDisclosure.chevronY).toBeCloseTo(conversationDisclosure.chevronY, 0);
    expect(botDisclosure.chevronSize).toBeCloseTo(conversationDisclosure.chevronSize, 0);
    expect(botDisclosure.gap).toBeCloseTo(conversationDisclosure.gap, 0);
    const [botOptions, conversationOptions] = await Promise.all([
      bots.getByRole('button', { name: 'Organize bots' }).boundingBox(),
      conversations.getByRole('button', { name: 'Conversation view options' }).boundingBox()
    ]);
    expect(botOptions!.x).toBeCloseTo(conversationOptions!.x, 0);
    expect(botOptions!.width).toBeCloseTo(conversationOptions!.width, 0);

    const search = sidebar.getByRole('searchbox', { name: 'Search chats and bots', exact: true });
    const matchingChat = conversations.getByRole('link', { name: /^Release Handoff(?:,|$)/ });
    const otherChat = conversations.getByRole('link', { name: /^Incident Log(?:,|$)/ });
    await expect(bots).toHaveCSS('max-height', 'none');
    await expect(sidebar.getByRole('searchbox')).toHaveCount(1);
    await expect(sidebar.getByRole('textbox', { name: 'Filter bots', exact: true })).toHaveCount(0);
    await expect(matchingChat).toBeVisible();
    await expect(otherChat).toBeVisible();
    await botsToggle.click();
    await conversationsToggle.click();
    await expect(row).toBeHidden();
    await expect(matchingChat).toBeHidden();
    await search.fill('release');
    await expect(botsToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(conversationsToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(row).toBeVisible();
    await expect(matchingChat).toBeVisible();
    await expect(otherChat).toHaveCount(0);
    await expect(bots.getByRole('button', { name: 'Build Reviewer', exact: true })).toHaveCount(0);
    await expect(sidebar.getByTestId(`basic-chat-row-${botThreadId}`)).toHaveCount(0);
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect(botsToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(conversationsToggle).toHaveAttribute('aria-expanded', 'false');
    await botsToggle.click();
    await conversationsToggle.click();
    await expect(otherChat).toBeVisible();

    await bots.getByRole('button', { name: 'Organize bots', exact: true }).click();
    await bots.getByRole('link', { name: 'Open Bots panel', exact: true }).click();
    await expect(page.locator('.bt-root')).toBeVisible();
    await row.click();
    await expect(page).toHaveURL(botChannel);
    await expect(row).toHaveAttribute('aria-current', 'page');
    await expect(sidebar.getByTestId(`basic-chat-row-${botThreadId}`)).toHaveCount(0);
  });

  test('Engineering pins bots inline without changing global pins', async ({ app }) => {
    const page = app.window;
    const bots = advancedBots(page);
    const names = bots.locator('.project-name');
    const botsHeading = bots.getByRole('button', { name: 'Bots', exact: true });
    const projectsHeading = page.getByTestId('sidebar-projects-heading');
    const starter = bots.getByRole('button', { name: 'Open Release Scout', exact: true });
    const starterStar = bots.getByRole('button', { name: 'Unpin Release Scout', exact: true });
    const regularBot = bots.getByRole('button', { name: 'Open Release Scout impostor', exact: true });
    const regularPin = bots.getByRole('button', { name: 'Pin Release Scout impostor', exact: true });
    const regularUnpin = bots.getByRole('button', { name: 'Unpin Release Scout impostor', exact: true });
    const rpc = async (method: string, args: unknown) => {
      const reply = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, { data: { method, args } });
      expect(reply.ok()).toBe(true);
      return (await reply.json()).value;
    };
    await rpc('create', { name: 'Release Scout impostor' });
    await rpc('create', { templateKey: 'release-scout', providerId: 'fake' });
    await expect(page.getByRole('region', { name: 'Pinned bots' })).toHaveCount(0);
    await expect(names).toHaveText(['Release Scout', 'Release Scout impostor']);
    await expect(starterStar).toHaveAttribute('aria-pressed', 'true');
    await expect(starterStar.locator('svg')).toHaveAttribute('fill', 'currentColor');
    await expect(regularPin).toHaveAttribute('aria-pressed', 'false');
    await expect(projectsHeading).toBeVisible();
    await botsHeading.click();
    await expect(botsHeading).toHaveAttribute('aria-expanded', 'false');
    await expect(regularBot).toBeHidden();
    await expect(projectsHeading).toBeVisible();
    await expect(starter).toBeHidden();
    await botsHeading.click();
    await expect(botsHeading).toHaveAttribute('aria-expanded', 'true');

    const filter = bots.getByRole('textbox', { name: 'Filter bots' });
    await filter.fill('impostor');
    await regularPin.press('Enter');
    await expect(regularUnpin).toHaveAttribute('aria-pressed', 'true');
    await expect(regularUnpin).toBeFocused();
    await expect(filter).toHaveValue('impostor');
    await filter.press('Escape');
    const { bot } = await rpc('get', { bot: 'Release Scout impostor' });
    expect(bot.pinnedAt).toBeUndefined();
    await page.reload();
    await expect(regularUnpin).toHaveAttribute('aria-pressed', 'true');
    await expect(starterStar).toHaveAttribute('aria-pressed', 'true');
    await expect(names).toHaveText(['Release Scout', 'Release Scout impostor']);

    await openBotsPanel(page);
    const panel = page.locator('.bt-root');
    await panel.getByRole('button', { name: /New bot/i }).click();
    await panel.getByRole('button', { name: 'Start from template' }).click();
    await page.getByRole('option', { name: 'Case Triage' }).click();
    await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Case Triage');
    await panel.getByRole('button', { name: 'Create bot', exact: true }).click();
    await expect(panel.getByRole('heading', { name: 'Case Triage' })).toBeVisible();
    await expect(bots.getByRole('button', { name: 'Open Case Triage', exact: true })).toBeVisible();
    await expect(bots.getByRole('button', { name: 'Pin Case Triage', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await regularBot.click();
    await expect(page).toHaveURL(/\/threads\//);
    await expect(regularBot).toHaveAttribute('aria-current', 'true');
    await expect(page.getByLabel('View: Engineering', { exact: true })).toBeVisible();
    await starter.click();
    await expect(starter).toHaveAttribute('aria-current', 'true');
  });

  test('the profile editor saves explicit ordered pins and maintains keyboard access', async ({ app }) => {
    const page = app.window;
    const endpoint = new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href;
    for (const name of ['First Bot', 'Second Bot', 'Other Bot']) {
      const res = await page.request.post(endpoint, { data: { method: 'create', args: { name } } });
      expect(res.ok()).toBe(true);
    }
    const rail = advancedBots(page);
    const names = rail.locator('.project-name');
    const menu = rail.getByRole('dialog', { name: 'Organize bots' });
    const edit = menu.getByRole('button', { name: 'Edit view pins' });
    await organizeBots(page).press('Enter');
    await edit.press('Enter');
    const editor = page.getByRole('region', { name: 'Customize view', exact: true });
    await expect(editor.getByRole('searchbox', { name: 'Find bots to pin' })).toBeFocused();
    await editor.getByRole('button', { name: 'Pin First Bot', exact: true }).click();
    await editor.getByRole('button', { name: 'Pin Second Bot', exact: true }).click();
    await editor.getByRole('button', { name: 'Move Second Bot up' }).click();
    await editor.getByRole('button', { name: 'Save view' }).click();
    await expect(names).toHaveText(['Second Bot', 'First Bot', 'Other Bot']);
    await organizeBots(page).click();
    await edit.click();
    await editor.getByRole('button', { name: 'Unpin Second Bot', exact: true }).click();
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(names).toHaveText(['Second Bot', 'First Bot', 'Other Bot']);
  });
});
