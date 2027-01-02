import { moreControls, openNotifications, selectTitlebarControl } from './fixtures/titlebar-controls.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import { closeApp, expect, launchApp, test } from './fixtures/app.js';
import { captureElectronScreenshot } from './fixtures/native-screenshot.js';
import { makeFakeAgentBinary } from './sdk/harness.js';

const exec = promisify(execFile);
const harness = makeFakeAgentBinary({ profile: 'claude', sequence: 'work-then-idle' });
test.afterAll(() => harness.cleanup());
const initialConfig = { sponsorPromptDismissed: true, claudeBinary: harness.path, defaultHarness: 'claude', defaultThreadProviderId: 'fake' };
const botHomeRoute = /\/threads\/[^/?#]+$/;
test.use({ initialConfig, launchEnv: { ZCC_FAKE_PROVIDER: '1', ZCC_E2E_PEER_BOOT_KEY_HEX: randomBytes(32).toString('hex') } });

async function route(page: Page, path: string) {
  await page.evaluate(path => {
    history.pushState({}, '', path);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

function botRail(page: Page) {
  return page.locator('.sidebar--global').getByRole('region', { name: 'Bots', exact: true });
}

function organizeBots(page: Page) {
  return page.getByRole('button', { name: 'Organize bots', exact: true });
}

async function showPinnedBots(page: Page) {
  await organizeBots(page).click();
  await page.getByRole('dialog', { name: 'Organize bots' }).getByRole('button', { name: 'Pinned only', exact: true }).click();
}

async function seedInlineHistory(page: Page, message: string) {
  const home = new URL(page.url());
  const response = await page.request.post(new URL('/api/v1' + home.pathname + '/send', home).href, { data: { input: message } });
  expect(response.ok(), await response.text()).toBe(true);
}

async function openBotsPanel(page: Page) {
  await organizeBots(page).click();
  await page.getByRole('dialog', { name: 'Organize bots' }).getByRole('link', { name: 'All bots', exact: true }).click();
  return page.locator('.bt-root').filter({ has: page.getByRole('navigation', { name: 'Bots' }) });
}

test.beforeEach(async ({ app }) => {
  await expect(organizeBots(app.window)).toBeVisible({ timeout: 45_000 });
});

test.describe('inbound bot topics', () => {
  test.use({ initialConfig: { ...initialConfig, pluginFolderInstallEnabled: true },
    launchEnv: { ZCC_FAKE_PROVIDER: '1', ZCC_FAKE_PERMISSION_MODES: 'all' } });

  test('inbound requests continue only in their own permission mode without prompting Home', async ({ app, home }) => {
    test.setTimeout(120_000);
    const folder = join(home, 'inbound-probe');
    mkdirSync(folder);
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'zcc-plugin-inbound-probe', version: '0.1.0',
      type: 'module', engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' }, zcc: { name: 'Inbound probe', description: 'Test bot topics', branding: { icon: 'Bot' }, server: './server.ts' } }));
    writeFileSync(join(folder, 'server.ts'), `export default function plugin(api) {
      const bots = api.services.use('bots');
      let offline=false, observed=false;
      const binding={action:'inbound.followup',target:'remote',targetLabel:'Test host',subject:'Continue privately',revision:'c'.repeat(64)};
      let writes=0;
      api.rpc.method('writes',()=>writes);
      api.services.provide({inboundFollowup:async(dest,input)=>{
        if(input.op==='observe')return {key:'link',approval:{binding,title:'View remote activity?',summary:'View Test host',confirmLabel:'View activity'}};
        if(input.op==='confirm'&&input.key==='link'&&await api.ui.consumeApproval({binding,token:input.token})){
          observed=true;return {observing:true}
        }
        if(input.op==='prepare')return {key:'step',approval:{binding,title:'Send a private follow-up?',summary:'Continue on Test host',confirmLabel:'Send privately'}};
        if(input.op!=='send'||input.key!=='step'||!await api.ui.consumeApproval({binding,token:input.token}))throw Error();
        writes++;
        return {accepted:true};
      },inboundActivity:async(dest,cached)=>!observed?{mode:'offer',machine:'',syncedAt:0,rows:[],offers:[{id:'host',name:'Test host'}]}:({
        eligible:['a'],origin:'first',mode:offline||cached?'saved':'live',machine:'Test host',syncedAt:Date.now(),rows:[
        {id:'a',conversation:'one',origin:'first',source:'Test host',question:'Check the build',answer:'Three suites passed',state:'replied',at:Date.now()},
        {id:'b',conversation:'two',origin:'prior',source:'Old host',question:'Earlier test',answer:'Earlier answer',state:'answered',at:Date.now()-100000}
        ]})});
      api.rpc.method('offline',()=>{offline=true;return true});
      api.rpc.method('setup', async () => {
        const project = (await api.sdk.projects.list()).find(row => row.local);
        const dest=await bots.createInboundBot({ name: 'Inbound Scout', projectId: project.id, personality: 'Help.' });
        await bots.registerInboundActivity(api.pluginId,dest);
        return dest;
      });
      api.rpc.method('probe', async () => {
        const target = await bots.inboundDestination('Inbound Scout');
        const request = { ...target, conversationKey: 'a'.repeat(64), prompt: 'First request' };
        const initial = await bots.deliverInboundTopic(request);
        const next = await bots.deliverInboundTopic({ ...request, prompt: 'Follow up' });
        const full = await bots.deliverFullAccessInboundTopic({ ...request, prompt: 'Full request' });
        const continued = await bots.deliverFullAccessInboundTopic({ ...request, prompt: 'Continue full' });
        return [initial.threadId, next.threadId, full.threadId, continued.threadId];
      });
    }`);
    const cli = resolve(process.env.ZCC_E2E_APP_ROOT ?? '.', 'packages/cli/dist/bin/zcc');
    await exec(process.execPath, [cli, 'plugin', 'install', '.'], { cwd: folder, timeout: 60_000,
      env: { ...process.env, HOME: home, ZCC_DATA_DIR: join(home, '.zcc'), ZCC_SERVER_URL: new URL(app.window.url()).origin,
        ZCC_SESSION_ID: undefined, ZCC_SESSION_TOKEN: undefined, ZCC_THREAD_ID: undefined, ZCC_PROJECT_ID: undefined, ZCC_SKIP_PLUGIN_NPM: '1' } });
    await app.window.evaluate(() => window.cc.pluginApps.callRpc('inbound-probe', 'setup', {}));
    await botsRpc(app.window, 'update', { bot: 'inbound-scout', patch: { providerId: 'fake' } });
    const [first, second, full, continued] = await app.window.evaluate(() => window.cc.pluginApps.callRpc('inbound-probe', 'probe', {}) as Promise<string[]>);
    const timeline=app.window.getByRole('region',{name:'Remote bot activity'});
    await botRail(app.window).getByText('Inbound Scout',{exact:true}).first().click();
    await app.window.getByRole('button',{name:'View activity on Test host'}).click();
    await expect.poll(()=>app.electron.windows().some(w=>w.url().startsWith('data:text/html'))).toBe(true);
    await app.electron.windows().find(w=>w.url().startsWith('data:text/html'))!.getByRole('button',{name:'View activity',exact:true}).click();
    await expect(timeline).toContainText('Running on Test host');
    await expect(timeline).toContainText('Three suites passed');
    await expect(app.window.locator('.thread-detail-column .conversation-welcome')).toHaveCount(0);
    const sheet=()=>app.electron.windows().find(w=>w!==app.window&&w.url().startsWith('data:text/html'));
    const writes=()=>app.window.evaluate(()=>window.cc.pluginApps.callRpc('inbound-probe','writes',{}));
    await timeline.getByLabel('Private follow-up').fill('Check the last run');
    const confirm=async(label:string)=>{
      await timeline.getByText('Review private message').click();
      await expect.poll(()=>!!sheet()).toBe(true);
      await sheet()!.getByRole('button',{name:label,exact:true}).click();
    };
    await confirm('Cancel');
    await expect(timeline).toContainText('Cancelled');
    expect(await writes()).toBe(0);
    await confirm('Send privately');
    await expect.poll(writes).toBe(1);
    await expect(timeline).toContainText('Running on Test host');
    await timeline.getByRole('button',{name:/Earlier test/}).click();
    await expect(timeline.getByLabel('Private follow-up')).toHaveCount(0);
    await expect(timeline).toContainText('Earlier answer');
    await app.window.evaluate(()=>window.cc.pluginApps.callRpc('inbound-probe','offline',{}));
    await timeline.getByRole('button',{name:'Refresh remote activity'}).click();
    await expect(timeline).toContainText('Connection unconfirmed');
    await expect(timeline).toContainText('Earlier answer');
    await captureElectronScreenshot(app.electron, app.window, test.info().outputPath('saved-activity.png'), timeline);
    expect(second).toBe(first);
    expect(full).not.toBe(first);
    expect(continued).toBe(full);
    const feed = await app.window.evaluate(() => window.cc.pluginApps.callRpc('bots', 'conversationFeed', { bot: 'inbound-scout' }));
    expect(feed).toMatchObject({ posts: expect.arrayContaining([
      expect.objectContaining({ text: 'First request', threadId: first }), expect.objectContaining({ text: 'Full request', threadId: full })
    ]) });
  });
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

test('Advanced sidebar scrolls the entire bot roster alongside Machines', async ({ app }) => {
  const page = app.window;
  const nativeWindow = await app.electron.browserWindow(page);
  await nativeWindow.evaluate(window => {
    window.webContents.setZoomFactor(1);
    window.setContentSize(1200, 800);
  });
  await nativeWindow.dispose();
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(800);
  const sidebar = page.locator('.sidebar--global');
  const section = botRail(page);
  const create = (name: string) => page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
    data: { method: 'create', args: { name, personality: 'A local preview bot.' } }
  });
  const fixtureBotCount = 12;
  for (let index = 1; index <= fixtureBotCount; index++) expect((await create(`Sidebar Bot ${index}`)).ok()).toBe(true);
  const bots = await botsRpc(page, 'list') as Array<{ name: string }>;
  expect(bots.map(bot => bot.name)).toEqual(expect.arrayContaining(['Zana', 'Zana Helper']));
  const botCount = fixtureBotCount + 2;
  expect(bots).toHaveLength(botCount);
  await expect(section).toHaveCount(1);
  await expect(page.locator('.sidebar--global').getByRole('region', { name: 'Pinned bots', exact: true })).toHaveCount(0);
  const rows = section.locator('.project-terminal-row');
  const machines = page.getByTestId('sidebar-projects-heading');
  await expect(machines).toBeVisible();
  const avatar = rows.first().locator('.bt-av');
  await expect(avatar).toBeVisible();
  expect(Math.round((await avatar.boundingBox())!.width)).toBe(24);
  expect(Math.round((await avatar.locator('svg').boundingBox())!.width)).toBe(24);
  const botsHeading = section.getByRole('button', { name: 'Bots', exact: true });
  const botsActions = section.locator('header .list-header-actions');
  const projectsHeader = machines.locator('xpath=..');
  const machineActions = projectsHeader.locator('.list-header-actions');
  const paging = section.getByRole('button', { name: /^Show (more|less|fewer|all)/i });
  const divider = sidebar.getByRole('separator', { name: /^Resize Bots and (Machines|Projects)$/ });
  const botBody = section.locator('[data-sidebar-collection-body]');
  const projectsBody = sidebar.locator('.sidebar-projects-body');
  const away = page.getByRole('link', { name: 'New Chat', exact: true });
  const gripOpacity = () => divider.evaluate(handle =>
    ['::before', '::after'].map(pseudo => getComputedStyle(handle, pseudo).opacity)
  );
  await expect(divider).toBeVisible();
  await divider.press('Home');
  await expect(rows).toHaveCount(botCount);
  await expect(paging).toHaveCount(0);
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  await expect(rows.last()).not.toBeInViewport();
  await expect(sidebar.getByTestId('sidebar-navigation')).toHaveCSS('scrollbar-width', 'none');
  await expect(botBody).toHaveCSS('scrollbar-width', 'none');
  await expect(botBody.locator('[data-sidebar-collection-content]')).toHaveCSS('scrollbar-width', 'none');
  await expect(projectsBody).toHaveCSS('scrollbar-width', 'none');
  const [bodyBox, headerBox, navigationBox] = await Promise.all([
    botBody.boundingBox(), projectsHeader.boundingBox(), sidebar.getByTestId('sidebar-navigation').boundingBox()
  ]);
  expect(bodyBox!.y - (await section.boundingBox())!.y).toBeLessThanOrEqual(24);
  expect(headerBox!.y - (bodyBox!.y + bodyBox!.height)).toBeLessThanOrEqual(6);
  expect((await divider.boundingBox())!.height).toBeGreaterThanOrEqual(8);
  const treeContentBottom = await projectsBody.evaluate(tree =>
    tree.getBoundingClientRect().bottom - parseFloat(getComputedStyle(tree).paddingBottom)
  );
  const bottomGap = navigationBox!.y + navigationBox!.height - treeContentBottom;
  expect(bottomGap).toBeGreaterThanOrEqual(0);
  expect(bottomGap).toBeLessThanOrEqual(8);
  await away.focus();
  await away.hover();
  await expect.poll(gripOpacity).toEqual(['0', '0']);
  await divider.hover();
  await expect.poll(gripOpacity).toEqual(['1', '1']);
  const [botBox, projectBox, dividerBox] = await Promise.all([
    botBody.boundingBox(), projectsBody.boundingBox(), divider.boundingBox()
  ]);
  const x = dividerBox!.x + dividerBox!.width / 2;
  const y = dividerBox!.y + dividerBox!.height / 2;
  await page.mouse.down();
  await expect(divider).toHaveAttribute('data-dragging', '');
  await page.mouse.move(x, y + 80, { steps: 8 });
  await expect.poll(gripOpacity).toEqual(['1', '1']);
  await expect.poll(async () => (await botBody.boundingBox())!.height).toBeGreaterThan(botBox!.height + 24);
  await expect.poll(async () => (await projectsBody.boundingBox())!.height).toBeLessThan(projectBox!.height - 24);
  await page.mouse.up();
  await expect(rows).toHaveCount(botCount);
  await divider.press('Home');
  const headingTop = (await botsHeading.boundingBox())!.y;
  const projectsTop = (await projectsBody.boundingBox())!.y;
  await botBody.hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => botBody.evaluate(list => list.scrollHeight - list.clientHeight - list.scrollTop)).toBeLessThan(1);
  await expect(rows.last()).toBeInViewport({ ratio: 0.99 });
  await expect(rows.first()).not.toBeInViewport();
  expect((await botsHeading.boundingBox())!.y).toBeCloseTo(headingTop, 0);
  expect((await projectsBody.boundingBox())!.y).toBeCloseTo(projectsTop, 0);
  await rows.first().focus();
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  await divider.press('End');
  await expect.poll(async () => (await botBody.boundingBox())!.height).toBeGreaterThan(botBox!.height);
  await divider.press('Home');
  await expect(rows).toHaveCount(botCount);
  const minimum = (await divider.getAttribute('aria-valuemin'))!;
  await expect(divider).toHaveAttribute('aria-valuenow', minimum);
  await divider.press('ArrowDown');
  await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBeGreaterThan(Number(minimum));
  const resized = await divider.getAttribute('aria-valuenow');
  await page.reload();
  await expect(divider).toHaveAttribute('aria-valuenow', resized!);
  await expect(rows).toHaveCount(botCount);
  await expect(paging).toHaveCount(0);
  await divider.press('ArrowUp');
  await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBeLessThan(Number(resized));
  await divider.dblclick();
  await expect.poll(() => divider.evaluate(handle => {
    const min = Number(handle.getAttribute('aria-valuemin'));
    const max = Number(handle.getAttribute('aria-valuemax'));
    const now = Number(handle.getAttribute('aria-valuenow'));
    return now === Math.min(max, Math.max(min, 33));
  })).toBe(true);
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
  await section.getByRole('button', { name: 'Bots', exact: true }).click();
  await expect(rows.first()).toBeHidden();
  await expect(machines).toBeVisible();
  await expect(divider).toBeHidden();
  await section.getByRole('button', { name: 'Bots', exact: true }).click();
  await expect(divider).toBeVisible();
  await rows.first().click();
  await expect(page).toHaveURL(botHomeRoute);
  await expect(rows.first()).toHaveAttribute('aria-current', 'true');

  const menu = page.getByRole('dialog', { name: 'Organize bots' });
  await organizeBots(page).press('Enter');
  await menu.getByRole('button', { name: 'Pinned only', exact: true }).press('Enter');
  await expect(section.getByText('No pinned bots.')).toBeVisible();
  await expect.poll(async () => (await botBody.boundingBox())!.height).toBeLessThan(48);
  await organizeBots(page).press('Enter');
  await menu.getByRole('button', { name: 'All bots', exact: true }).press('Enter');
  await expect(section.getByText('No pinned bots.')).toBeHidden();
  await organizeBots(page).press('Enter');
  await menu.getByRole('button', { name: 'Alphabetical', exact: true }).press('Enter');
  await expect(rows.first().getByText('Sidebar Bot 1', { exact: true })).toBeVisible();
  await expect(rows.nth(1)).toContainText('Sidebar Bot 10');
  const rowsBeforeReload = await rows.count();
  const refresh = section.getByRole('button', { name: 'Reload bot list' });
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(rows).toHaveCount(rowsBeforeReload);
  await section.getByRole('button', { name: 'New bot' }).click();
  const createDialog = page.getByRole('dialog', { name: 'New bot' });
  await createDialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Fresh bot');
  await createDialog.getByRole('button', { name: 'Create bot', exact: true }).click();
  await expect(createDialog).toBeHidden();
  await expect(rows.first()).toContainText('Fresh bot');
  await expect(rows.first()).toContainText('Not started');
  await openBotsPanel(page);
  await expect(page.locator('.bt-root')).toBeVisible();
});

test('Advanced sidebar keeps the Bots filter and collapsed state after opening a project and after a restart', async ({ app, home }) => {
  test.setTimeout(150_000);
  const page = app.window;
  const projectPath = join(home, 'Sidebar state project');
  mkdirSync(projectPath);
  await page.evaluate(async path => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
  }, projectPath);
  const bots = botRail(page);
  const heading = bots.getByRole('button', { name: 'Bots', exact: true });
  const helper = bots.getByRole('button', { name: /^Zana Helper/ });
  await expect(helper).toBeVisible();
  await showPinnedBots(page);
  await expect(helper).toHaveCount(0);
  await heading.click();
  await expect(heading).toHaveAttribute('aria-expanded', 'false');

  const projects = page.getByTestId('sidebar-projects-heading');
  if (await projects.getAttribute('aria-expanded') === 'false') await projects.click();
  await page.getByRole('button', { name: 'Open Sidebar state project', exact: true }).click();
  // The section must really unmount, or this would pass without saved state.
  await expect(bots).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to all projects', exact: true }).click();
  await expect(heading).toHaveAttribute('aria-expanded', 'false');
  await heading.click();
  await expect(bots.getByText('No pinned bots.')).toBeVisible();
  await expect(helper).toHaveCount(0);
  await heading.click();

  await expect.poll(() => page.evaluate(async () => {
    const config = await window.cc.config.get();
    return [config.collapsedSections, config.pinnedOnlySections].map(map => Object.values(map ?? {}).includes(true));
  })).toEqual([true, true]);
  await closeApp(app.electron);
  const restarted = await launchApp(home, { env: { ZCC_FAKE_PROVIDER: '1' } });
  try {
    const section = botRail(restarted.window);
    const restartedHeading = section.getByRole('button', { name: 'Bots', exact: true });
    await expect(restartedHeading).toHaveAttribute('aria-expanded', 'false', { timeout: 45_000 });
    await restartedHeading.click();
    await expect(section.getByText('No pinned bots.')).toBeVisible();
  } finally {
    await closeApp(restarted.electron);
  }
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
        const tabPanel = panel.getByRole('tabpanel', { name });
        // The Library's Files section loads on demand inside a disclosure.
        // Exercise its real trigger before checking the empty-state layout.
        if (name === 'Library') {
          const files = tabPanel.locator('details.bt-library-disclosure').filter({ hasText: 'Files' }).first();
          if (await files.getAttribute('open') === null) await files.locator('summary').click();
        }
        const empty = tabPanel.locator('.bt-empty-line').first();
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

test('Salesforce record checkboxes align, wrap, and retain the selected records', async ({ app }) => {
  const page = app.window;
  await botsRpc(page, 'create', { templateKey: 'meeting-prep', providerId: 'fake' });
  await openBotsPanel(page);
  const panel = page.locator('.bt-root').filter({ has: page.getByRole('navigation', { name: 'Bots' }) });
  const settings = panel.getByRole('tabpanel', { name: 'Settings' });
  const records = settings.getByRole('region', { name: 'Show this bot on Salesforce records' });
  const openSettings = async () => {
    await panel.getByRole('navigation', { name: 'Bots' }).getByRole('button', { name: /^Meeting Prep/ }).click();
    await panel.getByRole('tab', { name: 'Settings' }).click();
  };
  await openSettings();
  const labels = ['Account', 'Opportunity', 'Case'];
  const checkbox = (name: string) => records.getByRole('checkbox', { name, exact: true });
  await expect(records.getByRole('checkbox')).toHaveCount(labels.length);
  await expect(checkbox('Account')).toBeChecked();
  await expect(checkbox('Opportunity')).toBeChecked();
  await expect(checkbox('Case')).not.toBeChecked();

  const measureOptions = async () => {
    const { card, options } = await records.locator('.bt-card').evaluate(element => {
      const bounds = (node: Element) => node.getBoundingClientRect().toJSON();
      return {
        card: bounds(element),
        options: Array.from(element.querySelectorAll('.bt-record-option'), option => ({
          input: bounds(option.querySelector('input')!),
          label: bounds(option.querySelector('span')!),
        })),
      };
    });
    expect(options).toHaveLength(labels.length);
    const boxes = [];
    for (const { input, label } of options) {
      expect(label.x).toBeGreaterThan(input.x + input.width);
      expect(Math.abs(label.y + label.height / 2 - input.y - input.height / 2)).toBeLessThan(2);
      expect(label.x + label.width).toBeLessThan(card.x + card.width);
      boxes.push(input);
    }
    const rowStarts = boxes.filter((box, index) => index === 0 || box.y > boxes[index - 1]!.y + 1);
    for (const box of rowStarts) expect(box.x - card.x).toBeCloseTo(17, 0);
    return rowStarts.length;
  };
  expect(await measureOptions()).toBe(1);
  await panel.evaluate(element => { element.style.maxWidth = '250px'; });
  expect(await measureOptions()).toBeGreaterThan(1);

  await checkbox('Account').uncheck();
  await records.getByText('Case', { exact: true }).click();
  await expect(checkbox('Case')).toBeChecked();
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await page.reload();
  await openSettings();
  await expect(checkbox('Account')).not.toBeChecked();
  await expect(checkbox('Opportunity')).toBeChecked();
  await expect(checkbox('Case')).toBeChecked();
});

test('Advanced bot row actions appear on hover and keyboard focus', async ({ app }) => {
  const page = app.window;
  await page.setViewportSize({ width: 1100, height: 650 });
  const rpc = new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href;
  for (const name of ['First Bot', 'Menu Bot']) {
    const response = await page.request.post(rpc, { data: { method: 'create', args: { name } } });
    expect(response.ok()).toBe(true);
  }
  await page.reload();
  const section = page.locator('.sidebar--global').getByRole('region', { name: 'Bots', exact: true });
  const row = section.locator('.project-terminal-row').filter({ hasText: 'Menu Bot' });
  const actions = section.getByRole('button', { name: 'Actions for Menu Bot' });
  await expect(row).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  const away = page.getByRole('link', { name: 'New Chat', exact: true });
  await away.focus();
  await away.hover();
  await expect(actions).toHaveCSS('opacity', '0');
  await row.hover();
  await expect(actions).toHaveCSS('opacity', '1');
  await away.hover();
  await row.focus();
  await page.keyboard.press('Tab');
  await expect(actions).toBeFocused();
  await expect(actions).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  const menu = section.getByRole('dialog', { name: 'Actions for Menu Bot' });
  await expect(menu.getByRole('button', { name: 'Open chat', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(actions).toBeFocused();
  await row.click({ button: 'right' });
  await menu.getByRole('button', { name: 'Pin bot' }).click();
  await expect(section.locator('.project-terminal-row').first()).toContainText('Menu Bot');
  await actions.click();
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
  const hostPicker = panel.getByRole('button', { name: 'Bot host', exact: true });
  await hostPicker.click();
  const hostSearch = app.window.getByRole('textbox', { name: 'Search hosts or projects' });
  await hostSearch.fill('bot-project');
  await expect(app.window.getByRole('listbox', { name: 'Bot host' }).getByRole('option').filter({hasText:'bot-project'})).toBeVisible();
  await hostSearch.press('Escape');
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
  const settingsPanel = app.window.locator('.ext-plugin-settings-panel').filter({ has: settingsVault });
  await expect(settingsPanel.getByRole('heading', { name: 'Vault', exact: true })).toHaveCount(1);
  for (const width of [340, 780]) {
    await settingsPanel.evaluate((node, size) => { node.style.width = size + 'px'; }, width);
    const expectedWidth = await settingsPanel.evaluate(node => {
      const style = getComputedStyle(node);
      const contentWidth = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return Math.min(contentWidth, 44 * parseFloat(getComputedStyle(document.documentElement).fontSize));
    });
    expect((await settingsVault.boundingBox())!.width).toBeCloseTo(expectedWidth, 0);
    expect(await settingsVault.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
  await expect(settingsVault.getByRole('region', { name: 'Connections' })).toHaveCount(0);
});

test('Basic shares the resize grip between Bots and Conversations', async ({ app }) => {
  const page = app.window;
  for (let index = 1; index <= 16; index++) {
    const response = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
      data: { method: 'create', args: { name: `Resize Bot ${index}` } }
    });
    expect(response.ok()).toBe(true);
  }
  await selectTitlebarControl(page, page.getByRole('button', { name: 'Basic view', exact: true }));
  const sidebar = page.getByTestId('basic-ui-sidebar');
  const divider = sidebar.getByRole('separator', { name: 'Resize Bots and Conversations' });
  const botBody = sidebar.getByRole('region', { name: 'Bots', exact: true }).locator('[data-sidebar-collection-body]');
  const conversations = sidebar.getByRole('navigation', { name: 'Recent conversations' });
  const chatBody = conversations.locator('[data-sidebar-collection-body]');
  const rows = botBody.locator('.bt-basic-item');
  await expect(divider).toBeVisible();
  await expect(botBody).toHaveCSS('overflow-y', 'auto');
  await expect(chatBody).toHaveCSS('overflow-y', 'auto');
  await expect(rows).toHaveCount(17);
  await expect(sidebar.getByRole('region', { name: 'Bots', exact: true }).getByRole('button', { name: /^Show (more|less|fewer|all)/i })).toHaveCount(0);
  const initial = await divider.getAttribute('aria-valuenow');
  const botsBefore = (await botBody.boundingBox())!.height;
  const chatsBefore = (await chatBody.boundingBox())!.height;
  const grip = (await divider.boundingBox())!;
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 54, { steps: 12 });
  await expect.poll(async () => (await botBody.boundingBox())!.height).toBeLessThan(botsBefore);
  await expect.poll(async () => (await chatBody.boundingBox())!.height).toBeGreaterThan(chatsBefore);
  await page.mouse.up();
  await expect(rows).toHaveCount(17);
  await botBody.hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => botBody.evaluate(list => list.scrollHeight - list.clientHeight - list.scrollTop)).toBeLessThan(1);
  await expect(rows.last()).toBeInViewport({ ratio: 0.99 });
  await expect(rows.first()).not.toBeInViewport();
  await expect(conversations.getByRole('button', { name: 'Conversations', exact: true })).toBeInViewport();
  const resized = await divider.getAttribute('aria-valuenow');
  await page.reload();
  await expect(divider).toHaveAttribute('aria-valuenow', resized!);
  await divider.dblclick();
  await expect(divider).toHaveAttribute('aria-valuenow', initial!);
  await divider.press('ArrowUp');
  await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBeLessThan(Number(initial));
  await conversations.getByRole('button', { name: 'Conversations', exact: true }).click();
  await expect(divider).toBeHidden();
  await conversations.getByRole('button', { name: 'Conversations', exact: true }).click();
  await expect(divider).toBeVisible();
});

test('keeps the grid in an empty bot conversation until the first message', async ({ app, home }) => {
  const page = app.window;
  const path = join(home, 'background-bot-project');
  mkdirSync(path);
  const project = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(project.ok()).toBe(true);
  const projectId = (await project.json()).project.id;
  const create = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, {
    data: { method: 'create', args: { name: 'Background Coach', projectId, providerId: 'fake' } }
  });
  expect(create.ok()).toBe(true);
  await selectTitlebarControl(page, page.getByRole('button', { name: 'Basic view', exact: true }));
  await page.getByTestId('basic-ui-sidebar').getByRole('button', { name: 'Background Coach', exact: true }).click();

  const background = page.locator('.thread-detail-main > .aurora-grid');
  await expect(page.getByRole('heading', { name: 'What shall we work on today?', level: 2 })).toBeVisible();
  await expect(background).toBeVisible();
  await expect(background).toHaveCSS('background-image', /linear-gradient/);
  const composer = page.getByTestId('thread-command-input');
  await composer.fill('My first message.');
  await expect(background).toBeVisible();
  await page.getByTestId('thread-command-send').click();
  await expect(page.getByRole('region', { name: 'Bot conversation' })
    .getByText('My first message.', { exact: true })).toBeVisible();
  await expect(background).toHaveCount(0);
});

test('Basic sidebar opens bot conversations and leaves Advanced navigation intact', async ({ app, home }) => {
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
  await selectTitlebarControl(page, page.getByRole('button', { name: 'Basic view', exact: true }));
  const sidebar = page.getByTestId('basic-ui-sidebar');
  const row = sidebar.getByRole('button', { name: 'Demo Coach', exact: true });
  const avatar = row.locator('.bt-av svg');
  await expect(avatar).toBeVisible();
  await expect(row).toHaveCSS('min-height', '48px');
  expect(Math.round((await row.boundingBox())!.height)).toBeLessThanOrEqual(51);
  expect(Math.round((await avatar.boundingBox())!.width)).toBe(30);
  const shape = await row.locator('.bt-av').getAttribute('data-shape');
  const avatarColor = (body: Element) => getComputedStyle(body).fill;
  const color = await row.locator('.bt-body > g').first().evaluate(avatarColor);
  await expect(row).toHaveAccessibleDescription('Not started');
  const botsToggle = sidebar.getByRole('button', { name: 'Bots', exact: true });
  await botsToggle.click();
  await expect(row).toBeHidden();
  const searchTrigger = sidebar.getByRole('button', { name: 'Search chats', exact: true });
  await searchTrigger.click();
  const search = sidebar.getByRole('searchbox', { name: 'Search chats' });
  await search.fill('coach');
  await expect(row).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(row).toBeHidden();
  await botsToggle.click();
  await expect(row).toBeVisible();
  await expect(page.locator('.home-panel > .aurora-grid')).toBeVisible();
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
  const botRows = sidebar.locator('.bt-basic-row');
  const allBotCount = await botRows.count();
  expect(allBotCount).toBeGreaterThan(5);
  await expect(sidebar.getByRole('heading', { name: 'Conversations' })).toBeInViewport({ ratio: 1 });
  const overflow = sidebar.getByRole('button', { name: 'Reviewer', exact: true });
  const actions = sidebar.getByRole('button', { name: 'Actions for Reviewer', exact: true });
  const botMenu = sidebar.getByRole('dialog', { name: 'Actions for Reviewer', exact: true });
  await botsToggle.hover();
  await expect(actions).toHaveCSS('opacity', '0');
  await overflow.hover();
  await expect(actions).toHaveCSS('opacity', '1');
  await actions.click();
  await expect(botMenu.getByRole('button', { name: 'Open chat', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(botMenu).toHaveCount(0);
  await expect(actions).toBeFocused();
  await page.keyboard.press('Enter');
  await botMenu.getByRole('button', { name: 'Pin bot', exact: true }).click();
  await expect(sidebar.locator('.bt-basic-row').first()).toHaveText(/Reviewer/);
  await page.reload();
  await expect(botRows).toHaveCount(allBotCount);
  await expect(sidebar.locator('.bt-basic-row').first()).toHaveText(/Reviewer/);
  await expect(overflow.locator('.bt-basic-pinned')).toBeVisible();
  await overflow.click({ button: 'right' });
  await botMenu.getByRole('button', { name: 'Unpin bot', exact: true }).click();
  await expect(overflow).toBeVisible();
  await expect(overflow.locator('.bt-basic-pinned')).toHaveCount(0);
  await searchTrigger.click();
  await search.fill('reviewer');
  await expect(overflow).toBeVisible();
  await search.fill('missing');
  await expect(row).toHaveCount(0);
  await search.fill('coach');
  await row.click();
  await expect(page).toHaveURL(/\/threads\/[^/?#]+/);
  await expect(row).toHaveAttribute('aria-current', 'page');
  await expect(row.locator('.bt-name')).toHaveCSS('font-weight', '650');
  await botsToggle.hover();
  const selectedRow = row.locator('xpath=..');
  await expect(selectedRow).toHaveCSS('box-shadow', 'none');
  await expect(selectedRow).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const chat = page.url();
  const api = new URL('/api/v1' + new URL(chat).pathname, chat).href;
  const readThread = async () => (await (await page.request.get(api)).json()).thread;
  expect(await readThread()).toMatchObject({ title: 'Demo Coach', status: 'idle', providerThreadId: null, permissionMode: 'full' });
  const feed = page.getByRole('region', { name: 'Bot conversation', exact: true });
  const welcome = page.getByRole('heading', { name: 'What shall we work on today?', level: 2 });
  await expect(welcome).toBeInViewport();
  const composer = page.getByTestId('thread-command-input');
  await expect(composer).toBeInViewport();
  const placeholder = () => composer.locator('p.is-editor-empty').evaluate((p) => getComputedStyle(p, '::before').content);
  await expect.poll(placeholder).toContain('Start a new thread');
  await expect(composer).toHaveText('');
  await expect(sidebar.getByLabel('Message Demo Coach')).toHaveCount(0);
  await composer.fill('Hello from the thread composer.');
  await expect(welcome).toBeVisible();
  await page.getByTestId('thread-command-send').click();
  await expect(welcome).toHaveCount(0);
  await expect(feed.getByRole('article').getByText('Hello from the thread composer.', { exact: true })).toHaveCount(1);
  const replyPanel = page.getByTestId('panel-agent-tab-chat').filter({ visible: true });
  await expect(replyPanel.getByText('Response to: Hello from the thread composer.', { exact: true })).toBeVisible();
  await page.getByTestId('thread-secondary-hide').click();
  await expect(composer).toHaveText('');
  await expect(replyPanel).toHaveCount(0);
  await search.fill('');
  await expect(sidebar.getByRole('navigation', { name: 'Recent conversations' }).getByText('Demo Coach', { exact: true })).toHaveCount(0);
  await sidebar.getByRole('link', { name: 'New chat' }).click();
  // Hold both reads so the short-lived opening frame can be asserted reliably.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const threadRead = (url: URL) => url.href === api || url.href.split('?')[0] === api + '/timeline';
  await page.route(threadRead, async route => { await gate; await route.continue(); });
  try {
    await row.click();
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
  const message = feed.getByTestId('thread-user-text').filter({
    has: page.getByText('Hello from the thread composer.', { exact: true })
  });
  await expect(message).toBeVisible();
  await expect(message.getByRole('button', { name: '1 reply', exact: true })).toBeVisible();
  await expect(feed.getByText('Response to: Hello from the thread composer.', { exact: true })).toHaveCount(0);
  const scrollGap = () => message.evaluate(el => {
    const pane = el.closest('.thread-detail-timeline')!;
    return pane.getBoundingClientRect().right - el.getBoundingClientRect().right;
  });
  await expect.poll(scrollGap).toBeGreaterThanOrEqual(10);
  const botTitle = page.getByRole('heading', { level: 1 }).getByRole('button', { name: 'Open Demo Coach profile' });
  const headerLeft = await page.locator('.thread-detail-heading').evaluate(el => el.getBoundingClientRect().left);
  const projectLabel = page.locator('.basic-thread-project');
  await expect(botTitle).toBeVisible();
  await expect(projectLabel).toBeVisible();
  await expect.poll(() => botTitle.evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(headerLeft, 0);
  await expect.poll(async () => {
    const title = await botTitle.boundingBox();
    const label = await projectLabel.boundingBox();
    return Boolean(title && label && label.x >= title.x + title.width
      && Math.abs(label.y + label.height / 2 - title.y - title.height / 2) < 2);
  }).toBe(true);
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
  const advancedBots = botRail(page);
  const activeBot = advancedBots.locator('.project-terminal-row[aria-current="true"]').filter({ hasText: 'Interview Coach' });
  await activeBot.scrollIntoViewIfNeeded();
  await expect(activeBot.locator('.bt-av')).toHaveAttribute('data-shape', shape!);
  expect(await activeBot.locator('.bt-body > g').first().evaluate(avatarColor)).toBe(color);
  const regular = await page.request.post(new URL('/api/v1/threads', chat).href, {
    data: { projectId, providerId: 'fake', title: 'Ordinary conversation', input: 'Hello' }
  });
  expect(regular.ok()).toBe(true);
  const ordinaryIcon = rail.getByRole('button', { name: 'Ordinary conversation', exact: true }).locator('.tab-profile-icon');
  await expect(ordinaryIcon.locator('svg')).toBeVisible();
  await expect(ordinaryIcon.locator('.bt-av')).toHaveCount(0);
  await expect(rail.getByTestId('project-thread-row').filter({ hasText: 'Interview Coach' })).toHaveCount(0);
  await expect(rail.getByTestId('project-thread-row').filter({ hasText: 'Hello from the thread composer.' })).toHaveCount(0);
  await renamed.click();
  await expect(profile.getByRole('heading', { name: 'Interview Coach' })).toBeVisible();
  await expect(page).toHaveURL(chat);
  await expect(organizeBots(page)).toBeVisible();

  await page.getByTestId('nav-agents').click();
  const cards = page.locator('.agent-card.is-thread');
  const botCard = cards.filter({ hasText: (await readThread()).title });
  // Idle bot threads stay off the Agents board until the Bots toggle shows them.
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

test('Bot Home opens a topic with its reminder while the profile leaves chat creation to Home', async ({ app, home }) => {
  const page = app.window;
  const path = join(home, 'topic-project');
  mkdirSync(path);
  const registered = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(registered.ok()).toBe(true);
  const projectId = (await registered.json()).project.id;
  const bot = 'Meeting assistant';
  await botsRpc(page, 'create', { name: bot, projectId, providerId: 'fake' });
  const panel = await openBotsPanel(page);
  await panel.getByRole('navigation', { name: 'Bots' }).getByRole('button', { name: /^Meeting assistant/ }).click();
  const overview = panel.getByRole('tabpanel', { name: 'Overview' });
  await expect(overview.getByRole('region', { name: 'Routines', exact: true })).toBeVisible();
  await expect(overview.getByRole('region', { name: 'Conversations', exact: true })).toHaveCount(0);
  await expect(overview.getByRole('button', { name: 'New chat', exact: true })).toHaveCount(0);

  const sidebar = page.locator('.sidebar--global').getByRole('region', { name: 'Bots', exact: true });
  await sidebar.getByRole('button', { name: /^Meeting assistant/ }).click();
  await expect(page).toHaveURL(botHomeRoute);
  const homeUrl = page.url();
  await seedInlineHistory(page, 'December meetings');
  const feed = page.getByRole('region', { name: 'Bot conversation', exact: true });
  const post = feed.getByTestId('thread-assistant-text').filter({
    has: page.getByText('Response to: December meetings', { exact: true })
  });
  await post.hover();
  await post.getByRole('button', { name: 'Reply in thread', exact: true }).click();
  const draft = page.getByRole('region', { name: 'Thread draft' });
  await draft.getByTestId('thread-command-input').fill('Summarize the decisions.');
  await draft.getByRole('button', { name: 'Send to thread', exact: true }).click();
  const nativeChat = page.getByTestId('panel-agent-tab-chat').filter({ visible: true });
  await expect(nativeChat.getByText('Response to: Summarize the decisions.', { exact: true })).toBeVisible();
  const [{ threadId }] = await botsRpc(page, 'topics', { bot });
  expect(threadId).toBeTruthy();
  expect(homeUrl).not.toContain(threadId);

  await page.getByTestId('thread-secondary-hide').click();
  await expect(nativeChat).toHaveCount(0);
  await botsRpc(page, 'addRoutine', { bot, topicThreadId: threadId, routine: {
    name: 'Check notes', runAt: new Date(Date.now() + 86400000).toISOString(), kind: 'reminder', prompt: 'Bring the December notes.'
  } });
  expect(await botsRpc(page, 'runRoutine', { bot, routineId: 'check-notes' })).toMatchObject({ threadId });
  await expect(feed.getByText('Bring the December notes.', { exact: true })).toHaveCount(0);
  const replies = post.getByRole('button', { name: '3 replies', exact: true });
  await expect(replies).toBeVisible();
  const unread = post.getByRole('button', { name: 'Open unread replies' });
  await expect(unread).toBeVisible();
  await expect(nativeChat).toHaveCount(0);
  await unread.click();
  const reminder = nativeChat.getByText('Bring the December notes.', { exact: true });
  await expect(reminder).toBeVisible();
  await expect(unread).toHaveCount(0);
  await page.reload();
  await replies.click();
  await expect(page).toHaveURL(homeUrl);
  expect((await botsRpc(page, 'openTopic', { bot, threadId })).threadId).toBe(threadId);
  await expect(reminder).toHaveCount(1);
});

test('a bot reply opens an editable memory and the Library opens files on demand', async ({ app, home }) => {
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
  const { threadId: homeThreadId } = await rpc('openThread', { bot });
  const homePrompt = 'Keep these notes from the design review';
  const homeSend = await page.request.post(endpoint('threads/' + homeThreadId + '/send'), { data: { input: homePrompt } });
  expect(homeSend.ok(), await homeSend.text()).toBe(true);
  await expect.poll(async () => (await (await page.request.get(endpoint('threads/' + homeThreadId))).json()).thread.status).toBe('idle');
  await route(page, '/threads/' + homeThreadId);
  const homeReply = page.getByRole('article').filter({ has: page.getByText('Response to: ' + homePrompt, { exact: true }) });
  await homeReply.hover();
  await homeReply.getByRole('button', { name: 'More message actions' }).click();
  await page.getByRole('menuitem', { name: 'Save to memory' }).click();
  const homeLibrary = page.getByRole('tabpanel', { name: 'Library' });
  await expect(homeLibrary.getByLabel('Details')).toHaveValue('Response to: ' + homePrompt);
  await homeLibrary.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(homeLibrary.getByLabel('Details')).toHaveCount(0);
  await homeReply.hover();
  await homeReply.getByRole('button', { name: 'More message actions' }).click();
  await page.getByRole('menuitem', { name: 'Save to memory' }).click();
  await expect(homeLibrary.getByLabel('Details')).toHaveValue('Response to: ' + homePrompt);
  await homeLibrary.getByRole('button', { name: 'Cancel', exact: true }).click();

  const { threadId } = await rpc('createTopic', { bot, title: 'Briefing', requestId: randomUUID() });
  const sent = await page.request.post(endpoint('threads/' + threadId + '/send'), { data: { input: 'Remember my meeting preference' } });
  expect(sent.ok(), await sent.text()).toBe(true);
  const thread = endpoint('threads/' + threadId);
  await expect.poll(async () => (await (await page.request.get(thread)).json()).thread.providerThreadId).toBeTruthy();
  await expect.poll(async () => (await (await page.request.get(thread)).json()).thread.status).toBe('idle');
  const output = join(home, '.zcc', 'thread-storage', threadId, 'reports');
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'briefing.md'), '# Meeting briefing\n\nPrepared by the bot for this conversation.');

  await route(page, '/threads/' + threadId);
  const reply = page.getByRole('article').filter({ has: page.getByText('Response to: Remember my meeting preference', { exact: true }) });
  const prompt = page.getByRole('article').filter({ has: page.getByText('Remember my meeting preference', { exact: true }) });
  await expect(prompt.getByRole('button', { name: 'Save to memory' })).toHaveCount(0);
  await reply.hover();
  await reply.getByRole('button', { name: 'Save to memory' }).click();
  const library = page.getByRole('tabpanel', { name: 'Library' });
  await expect(library.getByRole('searchbox', { name: 'Search memories' })).toHaveCount(0);
  await expect(library.getByLabel('Details')).toHaveValue(/Remember my meeting preference/);
  await library.getByLabel('Memory name').fill('meeting-preference');
  await library.getByLabel('Summary').fill('Meeting preference');
  await library.getByRole('button', { name: 'Save memory' }).click();
  await expect(library.getByRole('searchbox', { name: 'Search memories' })).toBeVisible();
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  await page.getByRole('tab', { name: 'Library', exact: true }).click();
  await expect(library.getByLabel('Memory name')).toHaveCount(0);
  await expect(library.getByRole('region', { name: 'Memory', exact: true })).toHaveCount(1);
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

  await library.getByRole('button', { name: 'Add memory' }).click();
  await expect(library.getByLabel('Details')).toHaveValue('');
  await library.getByLabel('Memory name').fill('manual-preference');
  await library.getByLabel('Summary').fill('Weekdays');
  await library.getByLabel('Details').fill('Schedule meetings on weekdays.');
  await library.getByRole('button', { name: 'Save memory' }).click();
  await expect(library.getByText('manual-preference', { exact: true })).toBeVisible();

  await expect(library.getByRole('button', { name: 'Files from', exact: true })).toBeHidden();
  await library.getByText('Files', { exact: true }).click();
  await library.getByRole('button', { name: 'Files from', exact: true }).click();
  await page.getByRole('option', { name: 'Briefing', exact: true }).click();
  await library.getByRole('button', { name: 'reports/briefing.md' }).click();
  await expect(page).toHaveURL(new RegExp('/threads/' + threadId + '$'));
  await expect(page.getByTestId('thread-file-preview')).toContainText('Prepared by the bot for this conversation.');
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
  const transcript = page.getByRole('region', { name: 'Bot conversation', exact: true });
  await expect(transcript.getByText('Take a stretch break.', { exact: true })).toHaveCount(1);
  await rpc('runRoutine', { bot, routineId: 'stretch' });
  await expect(transcript.getByText('Take a stretch break.', { exact: true })).toHaveCount(2);
  await expect(page.getByTestId('panel-agent-tab-chat')).toHaveCount(0);
  await expect(rpc('topics', { bot })).resolves.toHaveLength(0);
  await page.reload();
  await expect(transcript.getByText('Take a stretch break.', { exact: true })).toHaveCount(2);
  const api = new URL('/api/v1/threads/' + threadId, page.url()).href;
  const { thread } = await (await page.request.get(api)).json();
  expect(thread).toMatchObject({ status: 'idle', providerThreadId: null });
  const { events } = await (await page.request.get(api + '/events')).json();
  expect(events.filter((event: { type: string }) => event.type === 'client/turn/requested')).toHaveLength(0);
  const receipts = events.filter((event: { type: string }) => event.type === 'system/plugin/message')
    .map((event: { payload: { deliveryHash: string } }) => event.payload.deliveryHash);
  expect(new Set(receipts).size).toBe(2);
  const { posts } = await rpc('conversationFeed', { bot });
  const topic = await rpc('replySource', { bot, threadId, sourceSeq: posts[0].noticeSeq, prepare: true });
  expect(await rpc('conversationReply', { threadId: topic.threadId })).toMatchObject({ lastAnswerSeq: 0 });
  await rpc('addRoutine', { bot, topicThreadId: topic.threadId, routine: {
    name: 'Follow up', kind: 'reminder', cron: '*/10 * * * *', prompt: 'Your break ends in one minute.', enabled: false
  } });
  await rpc('runRoutine', { bot, routineId: 'follow-up' });
  const unread = transcript.getByRole('button', { name: 'Open unread replies' });
  await expect(unread).toHaveCount(1);
  await expect(page.getByTestId('panel-agent-tab-chat')).toHaveCount(0);
  await unread.click();
  await expect(page.getByTestId('panel-agent-tab-chat').getByText('Your break ends in one minute.', { exact: true })).toBeVisible();
  await expect(unread).toHaveCount(0);
});

async function botsRpc(page: Page, method: string, args?: Record<string, unknown>) {
  const url = new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href;
  const response = await page.request.post(url, { data: { method, args } });
  expect(response.ok()).toBe(true);
  return (await response.json()).value;
}

test('Agents counts working bot conversations while hidden and shown', async ({ app }) => {
  const page = app.window;
  const bot = 'Status assistant';
  await botsRpc(page, 'create', { name: bot, providerId: 'fake' });
  await page.getByTestId('nav-agents').click();
  await botsRpc(page, 'send', { bot, message: 'delay:6000 Draft a status update.' });
  const toggle = page.getByTestId('agents-board-thread-toggle-bots-threads');
  const badge = toggle.locator('.nav-badge--running');
  await expect(toggle).toHaveAccessibleName('1 running · Show Bots');
  await expect(badge).toHaveText('1');
  await toggle.click();
  await expect(toggle).toHaveAccessibleName('1 running · Hide Bots');
  await expect(badge).toBeVisible();
  await expect(toggle).toHaveAccessibleName('Hide Bots', { timeout: 12_000 });
  await expect(badge).toHaveCount(0);
});

test('Agents shows a bot waiting for an answer with the Bots toggle off', async ({ app, home }) => {
  const page = app.window;
  const path = join(home, 'bot-attention-project');
  mkdirSync(path);
  const project = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(project.ok()).toBe(true);
  const projectId = (await project.json()).project.id;
  const bot = 'Review assistant';
  await botsRpc(page, 'create', { name: bot, projectId, providerId: 'fake' });

  const question = 'Which option should I use?';
  const args = Buffer.from(JSON.stringify({ questions: [{ question, options: ['Continue', 'Review'] }] })).toString('base64url');
  await botsRpc(page, 'send', { bot, message: `call_tool:ask_user_question tool_args:${args}` });

  const agents = page.getByTestId('nav-agents');
  const badge = agents.locator('.nav-badge--blocked');
  await expect(badge).toHaveAttribute('aria-label', '1 active · 1 need you');
  await agents.click();
  await page.getByRole('button', { name: 'Board view', exact: true }).click();
  await expect(page.getByTestId('agents-board-thread-toggle-bots-threads')).toHaveAttribute('aria-pressed', 'false');
  const card = page.locator('.agent-card.is-thread').filter({ hasText: bot });
  await expect(page.locator('[data-board-column="blocked"]').locator(card)).toBeVisible();
  await card.click();

  const banner = page.getByTestId('thread-pending-banner');
  await expect(banner).toContainText(question);
  await banner.getByText('Continue', { exact: true }).click();
  await banner.getByTestId('thread-pending-question-submit').click();
  await expect(banner).toHaveCount(0);
  await expect(badge).toHaveCount(0);
  await agents.click();
  await expect(card).toHaveCount(0);
});

test('Bot Home keeps older inline answers and scheduled updates available for threaded replies', async ({ app, home }, testInfo) => {
  const page = app.window;
  const path = join(home, 'conversation-feed');
  mkdirSync(path);
  const registration = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(registration.ok()).toBe(true);
  const projectId = (await registration.json()).project.id;
  const bot = 'Feed assistant';
  await botsRpc(page, 'create', { name: bot, projectId, providerId: 'fake' });
  const { threadId: homeThreadId } = await botsRpc(page, 'openThread', { bot });
  const sidebar = page.locator('.sidebar--global').getByRole('region', { name: 'Bots', exact: true });
  await sidebar.getByRole('button', { name: /^Feed assistant/ }).click();
  await expect(page).toHaveURL(new RegExp('/threads/' + homeThreadId + '$'));
  const homeUrl = page.url();
  const feed = page.getByRole('region', { name: 'Bot conversation', exact: true });
  const rootMessage = 'Prepare a briefing for the design review.';
  const focusedFollowUp = 'Include the decisions from last week.';
  const update = 'New agenda published for the review.';

  await seedInlineHistory(page, rootMessage);
  const article = (text: string) => feed.getByRole('article').filter({ has: page.getByText(text, { exact: true }) });
  const question = article(rootMessage);
  await expect(question.locator('.bot-post-byline').getByText('You', { exact: true })).toBeVisible();
  const copy = question.getByRole('button', { name: 'Copy message', exact: true });
  await question.hover();
  await copy.hover();
  await expect.poll(() => copy.evaluate(button => getComputedStyle(button, '::after').content)).toBe('"Copy message"');
  await expect(question.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  await expect(feed.locator('.bot-post-day').first()).toBeVisible();
  const firstAnswer = 'Response to: ' + rootMessage;
  await expect(article(firstAnswer).getByText(bot, { exact: true })).toBeVisible();
  const questionActions = question.getByRole('group', { name: 'Message actions' });
  await question.hover();
  await expect(questionActions.getByRole('button', { name: 'Reply in thread' })).toHaveCount(0);
  await questionActions.getByRole('button', { name: 'More message actions' }).click();
  const questionMenu = page.getByRole('menu', { name: 'More message actions' });
  await expect(questionMenu.getByRole('menuitem', { name: 'Copy message link' })).toBeVisible();
  await questionMenu.getByRole('menuitem', { name: 'Edit message' }).click();
  await expect(question.getByRole('textbox', { name: 'Edit message' })).toHaveValue(rootMessage);
  await question.getByRole('button', { name: 'Cancel' }).click();
  expect(await botsRpc(page, 'topics', { bot })).toHaveLength(0);
  const nativeChat = page.getByTestId('panel-agent-tab-chat').filter({ visible: true });
  const draft = page.getByRole('region', { name: 'Thread draft' });
  await expect(nativeChat).toHaveCount(0);

  const answer = article(firstAnswer);
  const shortcut = answer.getByRole('button', { name: 'Reply in thread' });
  await page.locator('.thread-detail-heading').hover();
  const toolbar = answer.getByRole('group', { name: 'Message actions' });
  await expect(toolbar).toHaveCSS('opacity', '0');
  await answer.hover();
  await expect(toolbar).toHaveCSS('opacity', '1');
  await expect(toolbar.getByRole('button', { name: 'Copy message', exact: true })).toBeVisible();
  const more = toolbar.getByRole('button', { name: 'More message actions' });
  await more.focus();
  await more.press('ArrowDown');
  const menu = page.getByRole('menu', { name: 'More message actions' });
  const link = menu.getByRole('menuitem', { name: 'Copy message link' });
  const fork = menu.getByRole('menuitem', { name: 'Fork from this message' });
  await expect(link).toBeFocused();
  await link.press('ArrowDown');
  await expect(fork).toBeFocused();
  await fork.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(toolbar.getByRole('button', { name: 'Reply in thread', exact: true })).toHaveCount(1);
  await shortcut.click();
  const draftInput = draft.getByTestId('thread-command-input');
  await expect(draftInput).toBeFocused();
  await expect(draft.getByText(firstAnswer, { exact: true })).toBeVisible();
  expect(await botsRpc(page, 'topics', { bot })).toHaveLength(0);

  await draftInput.fill(focusedFollowUp);
  await pasteScreenshot(draftInput);
  await page.getByTestId('thread-secondary-hide').click();
  await expect(shortcut).toBeFocused();
  await shortcut.press('Enter');
  await expect(draftInput).toHaveText(focusedFollowUp);
  await expect(draft.getByRole('button', { name: 'Remove pasted.png' })).toBeVisible();
  await draft.getByRole('button', { name: 'Send to thread', exact: true }).click();
  await expect(nativeChat.getByText(focusedFollowUp, { exact: true })).toBeVisible();
  await expect(nativeChat.getByText('Response to: ' + focusedFollowUp, { exact: true })).toBeVisible();
  await expect(nativeChat.getByTestId('thread-env-label')).toHaveCount(0);
  await expect(feed.getByText(focusedFollowUp, { exact: true })).toHaveCount(0);
  const firstReplies = answer.getByRole('button', { name: '2 replies', exact: true });
  await expect(firstReplies).toBeVisible();
  await expect(firstReplies.locator('.bot-reply-participants [title]')).toHaveCount(2);
  const secondReply = 'Confirm the attendees.';
  await nativeChat.getByTestId('thread-command-input').fill(secondReply);
  await nativeChat.getByTestId('thread-command-send').click();
  await expect(nativeChat.getByText('Response to: ' + secondReply, { exact: true })).toBeVisible();
  const viewThread = answer.getByRole('button', { name: '4 replies', exact: true });
  await expect(viewThread).toBeVisible();
  expect(await botsRpc(page, 'topics', { bot })).toHaveLength(1);
  await page.getByTestId('thread-secondary-hide').click();
  await expect(viewThread).toBeFocused();
  await viewThread.click();
  await expect(nativeChat.getByText(focusedFollowUp, { exact: true })).toBeVisible();
  await nativeChat.getByRole('button', { name: 'Jump to source message' }).click();
  await expect(viewThread).toBeFocused();

  await botsRpc(page, 'addRoutine', { bot, routine: {
    name: 'Review agenda', kind: 'reminder', cron: '0 9 * * 1-5', prompt: '**Agenda**\n\n' + update, enabled: false
  } });
  expect(await botsRpc(page, 'runRoutine', { bot, routineId: 'review-agenda' })).toMatchObject({ threadId: homeThreadId });
  const notice = article(update);
  await expect(notice.getByText(bot, { exact: true })).toBeVisible();
  await notice.hover();
  await notice.getByRole('button', { name: 'Reply in thread' }).click();
  await expect(draft.locator('blockquote')).toHaveText(`Agenda ${update}`);
  await expect(page.getByRole('button', { name: `Agenda ${update}`, exact: true })).toHaveAttribute('title', `${bot} · Agenda ${update}`);
  await expect(draft.getByText(focusedFollowUp, { exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(homeUrl);
  await page.screenshot({ path: testInfo.outputPath('bot-conversation-and-replies.png') });
});

test('Bot Home offers inline choices and routes each response to its source thread', async ({ app, home }, testInfo) => {
  const page = app.window;
  const path = join(home, 'reply-options');
  mkdirSync(path);
  const registration = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(registration.ok()).toBe(true);
  const projectId = (await registration.json()).project.id;
  const bot = 'Agenda assistant';
  await botsRpc(page, 'create', { name: bot, projectId, providerId: 'fake' });
  const { threadId } = await botsRpc(page, 'openThread', { bot });
  await botRail(page).getByRole('button', { name: /^Agenda assistant/ }).click();
  await expect(page).toHaveURL(new RegExp('/threads/' + threadId + '$'));
  const feed = page.getByRole('region', { name: 'Bot conversation', exact: true });
  const chat = page.getByTestId('panel-agent-tab-chat').filter({ visible: true });
  for (const [index, request] of ['Draft a polite decline', 'Offer two times on Friday'].entries()) {
    const prompt = index === 0
      ? 'A student asked about an internship.\nReply options: Draft a polite decline | Draft application guidance'
      : 'A teammate wants to meet.\nReply options: Suggest meeting times | Draft a reply';
    await botsRpc(page, 'addRoutine', { bot, routine: {
      name: 'Request ' + index, kind: 'reminder', cron: '0 9 * * 1-5', prompt, enabled: false
    } });
    await botsRpc(page, 'runRoutine', { bot, routineId: 'request-' + index });
    const options = feed.getByRole('group', { name: 'Reply options' });
    await expect(options).toHaveCount(1);
    await expect(feed.getByText(/Reply options:/)).toHaveCount(0);
    if (index === 0) {
      await options.getByRole('button', { name: 'Dismiss' }).click();
      expect(await botsRpc(page, 'topics', { bot })).toHaveLength(0);
      await feed.getByRole('button', { name: 'Undo' }).click();
      await page.screenshot({ path: testInfo.outputPath('bot-inline-choices.png') });
      await options.getByRole('button', { name: request }).click();
    } else {
      await expect(options.getByRole('textbox')).toHaveCount(0);
      const composer = page.locator('.thread-command-composer').filter({ visible: true });
      const input = composer.getByTestId('thread-command-input');
      await input.fill('Unrelated Home draft');
      const other = options.getByRole('button', { name: 'Other…' });
      await other.click();
      await expect(composer).toHaveCount(1);
      await expect(input).toBeFocused();
      await expect(input).toHaveText('');
      await expect(composer.getByText('Replying to A teammate wants to meet.')).toBeVisible();
      await input.fill(request);
      await pasteScreenshot(input);
      const attachment = composer.getByRole('button', { name: 'Remove pasted.png' });
      await expect(attachment).toBeVisible();
      await composer.getByRole('button', { name: 'Cancel reply' }).click();
      await expect(input).toHaveText('Unrelated Home draft');
      await expect(attachment).toHaveCount(0);
      expect(await botsRpc(page, 'topics', { bot })).toHaveLength(1);
      await other.click();
      await expect(input).toBeFocused();
      await expect(input).toHaveText(request);
      await expect(attachment).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('bot-shared-composer.png') });
      await input.press('Enter');
    }
    await expect(chat.getByTestId('thread-assistant-text').filter({ hasText: 'Response to: ' + request })).toBeVisible();
    await expect(chat.getByText(prompt.split('\n')[0]!, { exact: true })).toBeVisible();
    await expect(options).toHaveCount(0);
    await expect(feed.getByRole('button', { name: '2 replies' })).toHaveCount(index + 1);
    await page.getByTestId('thread-secondary-hide').click();
    if (index === 1) {
      await expect(page.getByRole('button', { name: 'Cancel reply' })).toHaveCount(0);
      await expect(page.getByTestId('thread-command-input').filter({ visible: true })).toHaveText('Unrelated Home draft');
    }
  }
  expect(await botsRpc(page, 'topics', { bot })).toHaveLength(2);
});

test('Bot Home keeps preview tabs inside the requesting reply', async ({ app, home }, testInfo) => {
  const page = app.window;
  const path = join(home, 'checkout');
  mkdirSync(path);
  writeFileSync(join(path, 'rollout.ts'), 'export const service = "checkout";\nexport const trafficPercent = 25;');
  const registration = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(registration.ok()).toBe(true);
  const projectId = (await registration.json()).project.id;
  const bot = 'Atlas';
  await botsRpc(page, 'create', { name: bot, projectId, providerId: 'fake' });
  const { threadId: homeId } = await botsRpc(page, 'openThread', { bot });
  await botRail(page).getByRole('button', { name: /^Atlas/ }).click();
  await expect(page).toHaveURL(new RegExp('/threads/' + homeId + '$'));
  const homeUrl = page.url();
  const composer = page.locator('.thread-command-composer').first();
  await composer.getByTestId('thread-command-input').fill('Checkout rollout');
  await composer.getByRole('button', { name: 'Send to thread' }).click();
  const reply = page.getByTestId('panel-agent-tab-chat');
  await expect(reply.getByText('Response to: Checkout rollout', { exact: true })).toBeVisible();
  const [{ threadId }] = await botsRpc(page, 'topics', { bot });
  await expect(reply.getByTestId('thread-env-label')).toHaveCount(0);
  const tabs = reply.getByRole('toolbar', { name: 'Reply files' });
  await expect(tabs).toHaveCount(0);
  await expect(page.getByTestId('thread-info-pin')).toHaveCount(0);
  await expect(page.getByTestId('thread-diff-pin')).toHaveCount(0);
  const input = reply.getByTestId('thread-command-input');
  await input.fill('Show [traffic limit](rollout.ts#L2)');
  await reply.getByTestId('thread-command-send').click();
  const link = reply.getByTestId('thread-assistant-text').getByText('traffic limit', { exact: true });
  await expect(link).toBeVisible();
  await input.fill('What would trigger a rollback?');
  await link.click();
  await expect(reply.locator('[data-preview-line="2"].is-highlighted')).toContainText('trafficPercent = 25');
  await tabs.getByRole('button', { name: 'Chat' }).click();
  await expect(input).toHaveText('What would trigger a rollback?');
  const storage = join(home, '.zcc', 'thread-storage', threadId);
  mkdirSync(storage, { recursive: true });
  writeFileSync(join(storage, 'report.html'), `<style>body{font:15px system-ui;color:#163653;background:white;padding:24px}small{color:#13745f}strong{font-size:24px}p{line-height:1.7}</style>
    <small>CHECKOUT · HEALTHY</small><h1>Rollout report</h1><p>Traffic <strong>25%</strong> · Success rate <strong>99.98%</strong></p>
    <h3>p95 latency · 182 ms</h3><svg viewBox="0 0 420 140"><path d="M0 18 40 27 75 22 110 51 140 45 180 66 215 63 240 78 270 68 320 95 360 93 400 117 420 112" stroke="#2172dc" stroke-width="3" fill="none"/></svg><p>All three checks passed. Next stage: 50% traffic.</p>`);
  await page.evaluate(async id => {
    const response = await fetch(`/api/v1/threads/${id}/open`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: { source: 'thread-storage', path: 'report.html' } }) });
    if (!response.ok) throw Error(await response.text());
  }, threadId);
  const report = reply.frameLocator('iframe').getByRole('heading', { name: 'Rollout report' });
  await expect(report).toBeVisible();
  await expect(page.getByTestId('thread-secondary-panel')).toHaveCount(1);
  await expect(page.getByTitle('2 open files')).toBeVisible();
  await composer.getByTestId('thread-command-input').fill('Search rollout');
  await composer.getByRole('button', { name: 'Send to thread' }).click();
  await expect(reply.getByText('Response to: Search rollout', { exact: true })).toBeVisible();
  await expect(tabs).toHaveCount(0);
  await input.fill('Wait for the cache to warm up.');
  const panelTabs = page.getByTestId('thread-secondary-chrome');
  await panelTabs.getByRole('button', { name: 'Checkout rollout', exact: true }).click();
  await expect(report).toBeVisible();
  await report.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.screenshot({ path: testInfo.outputPath('reply-report.png') });
  await tabs.getByRole('button', { name: 'report.html', exact: true }).press('Escape');
  await expect(input).toHaveText('What would trigger a rollback?');
  await page.screenshot({ path: testInfo.outputPath('reply-chat.png') });
  await page.getByTestId('thread-secondary-maximize').click();
  await expect(input).toBeVisible();
  await page.getByTestId('thread-secondary-maximize').click();
  await tabs.getByRole('button', { name: 'Close rollout.ts' }).click();
  await expect(tabs).toHaveCount(0);
  await expect(input).toBeVisible();
  await panelTabs.getByRole('button', { name: 'Search rollout', exact: true }).click();
  await expect(input).toHaveText('Wait for the cache to warm up.');
  await expect(page).toHaveURL(homeUrl);
});

for (const mode of ['Basic', 'Advanced']) test(`Bot Home composer opens a new thread for messages and images and reveals its memory editor in ${mode}`, async ({ app, home }) => {
  const page = app.window;
  const path = join(home, 'composer-topic');
  mkdirSync(path);
  const registration = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(registration.ok()).toBe(true);
  const projectId = (await registration.json()).project.id;
  const bot = 'Composer bot';
  await botsRpc(page, 'create', { name: bot, projectId, providerId: 'fake' });
  const { threadId } = await botsRpc(page, 'openThread', { bot });
  if (mode === 'Basic') {
    await selectTitlebarControl(page, page.getByRole('button', { name: 'Basic view', exact: true }));
    await page.getByTestId('basic-ui-sidebar').getByRole('button', { name: bot, exact: true }).click();
  } else {
    await botRail(page).getByRole('button', { name: /^Composer bot/ }).click();
  }
  await expect(page).toHaveURL(new RegExp('/threads/' + threadId + '$'));
  const homeComposer = page.getByTestId('thread-detail').locator('.thread-command-composer').first();
  const checkbox = homeComposer.getByRole('checkbox', { name: 'Reply in thread' });
  const message = 'Track the Windows build';
  const input = homeComposer.getByTestId('thread-command-input');
  await expect(input).toHaveAttribute('aria-label', 'Start a new thread');
  await input.fill(message);
  await expect(checkbox).toHaveCount(0);
  await pasteScreenshot(input);
  await expect(homeComposer.getByRole('button', { name: 'Remove pasted.png' })).toBeVisible();
  await homeComposer.getByRole('button', { name: 'Send to thread' }).click();
  const reply = page.getByTestId('panel-agent-tab-chat').filter({ visible: true });
  await expect(reply.getByText('Response to: ' + message, { exact: true })).toBeVisible();
  await expect(reply.getByRole('checkbox', { name: 'Reply in thread' })).toHaveCount(0);
  const feed = page.getByRole('region', { name: 'Bot conversation', exact: true });
  const post = feed.getByRole('article').filter({ hasText: message });
  await expect(post.getByRole('img', { name: /^pasted-.*\.png$/ })).toBeVisible();
  await expect(feed.getByText('Response to: ' + message, { exact: true })).toHaveCount(0);
  await page.getByTestId('thread-secondary-hide').click();
  if (mode === 'Advanced') {
    const viewport = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page.setViewportSize({ width: 390, height: 812 });
    await post.getByRole('button', { name: '1 reply' }).click();
    await expect(reply.getByText('Response to: ' + message, { exact: true })).toBeVisible();
    await expect(reply.getByTestId('thread-command-input')).toBeVisible();
    await page.getByTestId('thread-secondary-hide').click();
    await expect(post).toBeVisible();
    await page.setViewportSize(viewport);
  }
  await post.getByRole('button', { name: '1 reply' }).click();
  await expect(reply.getByText('Response to: ' + message, { exact: true })).toBeVisible();
  expect(await botsRpc(page, 'topics', { bot })).toHaveLength(1);
  // Keep the topic embedded until the action itself reveals the editor.
  const answer = reply.getByText('Response to: ' + message, { exact: true });
  await answer.hover();
  await reply.getByRole('button', { name: 'Save to memory', exact: true }).click();
  const draft = page.getByRole('tabpanel', { name: mode === 'Basic' ? 'Memory' : 'Library' }).getByLabel('Details');
  await expect(draft).toBeVisible();
  await expect(draft).toHaveValue('Response to: ' + message);
  await expect(page.getByRole('button', { name: 'Close Save to memory' })).toHaveCount(1);
});

test('Bot Home tracks unread replies and opens the exact topic from Notifications', async ({ app, home }) => {
  const page = app.window;
  const path = join(home, 'bot-reply-notifications');
  mkdirSync(path);
  const registration = await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } });
  expect(registration.ok()).toBe(true);
  const projectId = (await registration.json()).project.id;
  const bot = 'Briefing assistant';
  await botsRpc(page, 'create', { name: bot, projectId, providerId: 'fake' });
  const sidebar = page.locator('.sidebar--global').getByRole('region', { name: 'Bots', exact: true });
  await sidebar.getByRole('button', { name: /^Briefing assistant/ }).click();
  await expect(page).toHaveURL(botHomeRoute);
  const homeUrl = page.url();
  const feed = page.getByRole('region', { name: 'Bot conversation', exact: true });
  const nativeChat = page.getByTestId('panel-agent-tab-chat').filter({ visible: true });
  const follow = async (source: string, message: string) => {
    await seedInlineHistory(page, source);
    const post = feed.getByRole('article').filter({ has: page.getByText('Response to: ' + source, { exact: true }) });
    await expect(post).toBeVisible();
    await post.hover();
    await post.getByRole('button', { name: 'Reply in thread', exact: true }).click();
    const draft = page.getByRole('region', { name: 'Thread draft' });
    await draft.getByTestId('thread-command-input').fill(message);
    await draft.getByRole('button', { name: 'Send to thread' }).click();
    await expect(nativeChat.getByText(message, { exact: true })).toBeVisible();
    await page.getByTestId('thread-secondary-hide').click();
    await expect(nativeChat).toHaveCount(0);
    return post;
  };
  const unread = (post: Locator) => post.getByRole('button', { name: 'Open unread replies' });

  const firstMessage = 'delay:9000 Prepare the research briefing.';
  const first = await follow('Prepare the research briefing.', firstMessage);
  await expect(first.getByText(/is replying/i)).toBeVisible();
  await expect(unread(first)).toHaveCount(0);
  await expect(unread(first)).toBeVisible({ timeout: 20_000 });
  await expect(first.getByText(/is replying/i)).toHaveCount(0);
  await unread(first).click();
  await expect(nativeChat.getByText('Response to: ' + firstMessage, { exact: true })).toBeVisible();
  await expect(unread(first)).toHaveCount(0);
  await page.getByTestId('thread-secondary-hide').click();

  const secondMessage = 'delay:9000 Check the May itinerary.';
  const second = await follow('Check the May itinerary.', secondMessage);
  await expect(second.getByText(/is replying/i)).toBeVisible();
  await expect(unread(second)).toBeVisible({ timeout: 20_000 });
  await expect(nativeChat).toHaveCount(0);
  await page.getByTestId('nav-agents').click();
  await expect(page).toHaveURL(/\/agents$/);
  await openNotifications(page);
  const notifications = page.locator('.quick-access-panel').getByRole('tabpanel');
  await notifications.getByRole('button', { name: /Check the May itinerary/i }).click();
  await expect(page).toHaveURL(homeUrl);
  await expect(nativeChat.getByText('Response to: ' + secondMessage, { exact: true })).toBeVisible();
  await expect(nativeChat.getByText('Response to: ' + firstMessage, { exact: true })).toHaveCount(0);
  await expect(unread(second)).toHaveCount(0);
  await expect(nativeChat.getByRole('button', { name: 'Jump to source message' })).toBeVisible();
});

async function verifyPastedScreenshot(nativeChat: Locator): Promise<void> {
  await pasteScreenshot(nativeChat.getByTestId('thread-command-input'));
  const remove = nativeChat.getByRole('button', { name: 'Remove pasted.png' });
  await expect(remove).toBeVisible();
  await remove.click();
}

async function pasteScreenshot(input: Locator): Promise<void> {
  const screenshot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB7sAAAAASUVORK5CYII=';
  await input.evaluate((field, data) => {
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    field.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  }, screenshot);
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
    await expect(panel.getByRole('tablist', { name: name + ' sections' }).getByRole('tab')).toHaveText(['Overview', 'Monitor', 'Library', 'Vault', 'Settings']);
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

test('Gmail setup stays in Routines when the connector is unavailable', async ({ app }) => {
  const page = app.window;
  await botsRpc(page, 'update', { bot: 'Zana', patch: { providerId: 'fake' } });
  await botsRpc(page, 'addRoutine', { bot: 'Zana', routine: {
    name: 'Gmail requests and follow-ups', cron: '*/15 * * * *', prompt: 'Check Gmail'
  } });
  await page.locator('.sidebar--global > :first-child').click();
  const profile = page.getByRole('button', { name: 'Open Zana profile' });
  await profile.click();
  const toggle = page.getByRole('switch', { name: 'Enable Gmail requests and follow-ups' });
  await expect(toggle).toBeChecked();
  const setup = page.getByText(/Gmail checks need a compatible Google Workspace connector/);
  await expect(setup).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reconnect Gmail' })).toHaveCount(0);
  await expect(page.getByText(/Salesforce Internal Connectors/)).toHaveCount(0);
  await toggle.click();
  await expect(setup).toHaveCount(0);
  await expect.poll(async () => (await botsRpc(page, 'get', { bot: 'Zana' })).bot.routines[0].enabled).toBe(false);
  await page.getByTestId('thread-secondary-hide').click();
  await profile.click();
  await expect(toggle).not.toBeChecked();
});

test('Advanced puts Zana first and opens the same conversation as Basic', async ({ app }) => {
  const page = app.window;
  await botsRpc(page, 'update', { bot: 'Zana', patch: { providerId: 'fake' } });
  const sidebar = page.locator('.sidebar--global');
  const shortcut = sidebar.locator(':scope > :first-child');
  await expect(shortcut).toHaveAccessibleName('Zana');
  await expect(shortcut).toHaveAccessibleDescription('Your super agent');
  await expect(sidebar.getByTestId('nav-home')).toBeVisible();
  await shortcut.click();
  await expect(page).toHaveURL(botHomeRoute);
  await expect(shortcut).toHaveAttribute('aria-current', 'page');
  const composer = page.getByTestId('thread-detail').locator('.thread-command-composer').first();
  await expect(composer.getByTestId('thread-command-input')).toBeVisible();
  await expect(composer.getByTestId('thread-env-label')).toHaveCount(0);
  const conversationUrl = page.url();

  await sidebar.getByTestId('nav-home').click();
  await expect(shortcut).not.toHaveAttribute('aria-current', 'page');
  await botsRpc(page, 'send', { bot: 'Zana', message: 'delay:6000 Draft a status update.' });
  await expect(shortcut).toHaveAccessibleDescription('Working');
  await expect(shortcut).toHaveAccessibleDescription('Unread', { timeout: 20_000 });

  await selectTitlebarControl(page, page.getByRole('button', { name: 'Basic view', exact: true }));
  const basicShortcut = page.getByTestId('basic-ui-sidebar').getByRole('button', { name: 'Zana', exact: true });
  await expect(basicShortcut).toHaveAccessibleDescription('Unread');
  await basicShortcut.click();
  await expect(page).toHaveURL(conversationUrl);
  await expect(basicShortcut).toHaveAttribute('aria-current', 'page');
  await expect(basicShortcut).toHaveAccessibleDescription('Your super agent');
});

test('Basic keeps Team chat actions above Zana and conversation history', async ({ app }) => {
  const page = app.window;
  await botsRpc(page, 'update', { bot: 'Zana', patch: { providerId: 'fake' } });
  await selectTitlebarControl(page, page.getByRole('button', { name: 'Basic view', exact: true }));

  const sidebar = page.getByTestId('basic-ui-sidebar');
  const shortcut = sidebar.getByRole('button', { name: 'Zana', exact: true });
  const recent = sidebar.getByRole('navigation', { name: 'Recent conversations' });
  const newChat = sidebar.getByRole('navigation', { name: 'Team chat' }).getByRole('link', { name: 'New chat', exact: true });
  await expect(shortcut).toBeVisible();
  await expect(sidebar.locator(':scope > :first-child')).toHaveAccessibleName('Team chat');
  await expect(shortcut).toHaveAccessibleDescription('Your super agent');
  await expect(sidebar.getByRole('region', { name: 'Bots' }).getByText('Help using the app')).toBeVisible();
  const top = (await newChat.boundingBox())!.y;
  await shortcut.click();
  await expect(shortcut).toHaveAttribute('aria-current', 'page');
  expect((await newChat.boundingBox())!.y).toBe(top);
  await page.getByTestId('thread-secondary-show').click();
  const tabs = page.getByRole('tablist', { name: 'Zana sections' });
  await expect(tabs.getByRole('tab', {name: 'Activity'})).toHaveAttribute('aria-selected', 'true');
  await tabs.getByRole('tab', {name: 'Files'}).click();
  await expect(page.getByRole('tabpanel', {name: 'Files'})).toBeVisible();
  await tabs.getByRole('tab', {name: 'Memory'}).click();
  await expect(page.getByRole('tabpanel', {name: 'Memory'})).toBeVisible();
  await page.getByTestId('thread-secondary-hide').click();

  const conversation = page.getByRole('region', { name: 'Bot conversation' });
  await expect(conversation).toBeVisible();
  const detail = page.getByTestId('thread-detail');
  await expect(detail.getByRole('button', { name: 'Open Zana profile' }).locator('.zcc-product-avatar')).toBeVisible();
  await expect(detail.locator('.thread-detail-header').getByText('Default Project', { exact: true })).toHaveCount(0);
  const composer = detail.getByTestId('thread-command-input');
  await expect(composer).toBeVisible();
  await expect(detail.getByRole('checkbox', { name: 'Reply in thread' })).toHaveCount(0);
  const threadUrl = page.url();

  await detail.getByRole('button', { name: 'Ask a teammate' }).click();
  const choices = detail.getByRole('group', { name: 'Ask a teammate' });
  await expect(choices).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(composer).toBeEditable();
  await page.keyboard.press('Escape');
  await expect(choices).toBeHidden();
  await expect(detail.getByRole('button', { name: 'Ask a teammate' })).toBeFocused();

  const prompt = 'Draft a status update.';
  const reply = 'Make it shorter.';
  await composer.fill(prompt);
  await detail.getByTestId('thread-command-send').click();
  const question = conversation.getByRole('article').filter({ hasText: prompt }).first();
  await expect(question.locator('.bot-post-byline').getByText('You', { exact: true })).toBeVisible();
  const replyChat = page.getByTestId('panel-agent-tab-chat').filter({ visible: true });
  await expect(replyChat.getByText('Response to: ' + prompt, { exact: true })).toBeVisible();
  await expect(conversation.getByText('Response to: ' + prompt, { exact: true })).toHaveCount(0);
  await question.hover();
  const copyIcon = question.getByRole('button', { name: 'Copy message', exact: true }).locator('svg');
  await expect.poll(() => copyIcon.evaluate(icon => Number.parseFloat(getComputedStyle(icon).width))).toBeCloseTo(13, 1);
  await replyChat.getByTestId('thread-command-input').fill(reply);
  await replyChat.getByTestId('thread-command-send').click();
  await expect(replyChat.getByText('Response to: ' + reply, { exact: true })).toBeVisible();
  await expect(replyChat.locator('.thread-detail-header').getByText('Default Project', { exact: true })).toHaveCount(0);
  await page.getByTestId('thread-secondary-hide').click();
  await question.getByRole('button', { name: '3 replies', exact: true }).click();
  await expect(replyChat.getByText(reply, { exact: true })).toBeVisible();
  await page.getByTestId('thread-secondary-hide').click();

  const discussion = 'Start a separate discussion for the launch.';
  await composer.fill(discussion);
  await detail.getByRole('button', { name: 'Send to thread' }).click();
  await expect(replyChat.getByText('Response to: ' + discussion, { exact: true })).toBeVisible();
  await expect(replyChat.getByText(reply, { exact: true })).toHaveCount(0);
  await page.getByTestId('thread-secondary-hide').click();
  const discussionPost = conversation.getByRole('article').filter({ hasText: discussion });
  await discussionPost.getByRole('button', { name: '1 reply', exact: true }).click();
  await expect(replyChat.getByText('Response to: ' + discussion, { exact: true })).toBeVisible();
  await page.getByTestId('thread-secondary-hide').click();

  const toggle = recent.getByRole('button', { name: 'Conversations', exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await newChat.click();
  await expect(shortcut).not.toHaveAttribute('aria-current', 'page');
  await shortcut.click();
  await expect(page).toHaveURL(threadUrl);
  await expect(shortcut).toHaveAttribute('aria-current', 'page');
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
  await panel.getByText('Browse Zana guides', { exact: true }).click();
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
  await expect(page.getByRole('region', { name: 'Bot conversation', exact: true }).getByText('Review the supply list.', { exact: true })).toBeVisible();
});

test.describe('Custom views', () => {
  test('Default uses one Bots group for suggested pins, native chat and the bot directory', async ({ app }, testInfo) => {
    const page = app.window;
    const section = botRail(page);
    await expect(section).toHaveCount(1);
    await expect(page.locator('.sidebar--global').getByRole('region', { name: 'Pinned bots', exact: true })).toHaveCount(0);
    await botsRpc(page, 'create', { name: 'Release Scout impostor' });
    await botsRpc(page, 'create', { templateKey: 'release-scout', providerId: 'fake' });
    await expect(section.getByRole('button', { name: /^Release Scout impostor/ })).toBeVisible();
    await showPinnedBots(page);
    const scout = section.getByRole('button', { name: /^Release Scout (?!impostor)/ });
    await expect(scout).toBeVisible();
    await expect(section.getByText('Release Scout impostor', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('sidebar-projects-heading')).toBeVisible();
    await scout.click();
    await expect(page).toHaveURL(botHomeRoute);
    await expect(page.getByTestId('thread-command-input')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('pinned-bot-conversation.png') });
    const panel = await openBotsPanel(page);
    await panel.getByRole('button', { name: /New bot/i }).click();
    await panel.getByRole('button', { name: 'Start from template' }).click();
    await page.getByRole('option', { name: 'Case Triage' }).click();
    await expect(panel.getByRole('textbox',{name:'Name',exact:true})).toHaveValue('Case Triage');
    await panel.getByRole('button',{name:'Create bot',exact:true}).click();
    await expect(panel.getByRole('heading', { name: 'Case Triage' })).toBeVisible();
    await showPinnedBots(page);
    await expect(section.getByText('Case Triage', { exact: true })).toHaveCount(0);
  });

  test('ordered pins stay separate across views and the editor remains keyboard accessible', async ({ app }) => {
    const page = app.window;
    for (const name of ['First Bot', 'Second Bot']) await botsRpc(page, 'create', { name });
    const rail = botRail(page);
    const names = rail.locator('.project-terminal-name');
    const edit = page.getByRole('dialog', { name: 'Organize bots' }).getByRole('button', { name: 'Edit pinned bots' });
    const view = (name: string) => page.locator(`summary[aria-label="View: ${name}"]`);
    await organizeBots(page).focus();
    await page.keyboard.press('Enter');
    await edit.focus();
    await page.keyboard.press('Enter');
    const editor = page.getByRole('region', { name: 'Customize view' });
    await expect(editor.getByRole('searchbox', { name: 'Find bots to pin' })).toBeFocused();
    await expect(editor.getByRole('button', { name: 'Bots 0 pinned', expanded: true })).toBeVisible();
    await editor.getByRole('button', { name: 'Pin First Bot', exact: true }).click();
    await editor.getByRole('button', { name: 'Pin Second Bot', exact: true }).click();
    await expect(editor.getByRole('button', { name: 'Bots 2 pinned', expanded: true })).toBeVisible();
    await editor.getByRole('button', { name: 'Reorder Second Bot' }).dragTo(
      editor.getByRole('button', { name: 'Reorder First Bot' }), { steps: 12 });
    await expect(editor.getByRole('button', { name: 'Move Second Bot up' })).toBeDisabled();
    // dnd-kit briefly suppresses the click generated by a pointer drop.
    const save = editor.getByRole('button', { name: 'Save view' });
    await expect(async () => {
      if (await save.isVisible()) await save.click();
      await expect(editor).toBeHidden({ timeout: 1_000 });
    }).toPass({ timeout: 5_000 });
    await showPinnedBots(page);
    await expect(names).toHaveText(['Second Bot', 'First Bot']);
    await organizeBots(page).click();
    await edit.click();
    await editor.getByRole('button', { name: 'Unpin Second Bot' }).click();
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(names).toHaveText(['Second Bot', 'First Bot']);

    await view('Default').click();
    await page.getByRole('button', { name: 'Duplicate view', exact: true }).click();
    const duplicate = page.getByRole('region', { name: 'Duplicate view' });
    await expect(duplicate.getByRole('button', { name: 'Bots 2 pinned', expanded: false })).toBeVisible();
    await expect(duplicate.getByRole('region', { name: 'Pinned bots' })).toBeHidden();
    await duplicate.getByLabel('Name', { exact: true }).fill('Bot review desk');
    await duplicate.getByRole('button', { name: 'Create view', exact: true }).click();
    await expect(view('Bot review desk')).toBeVisible();
    await showPinnedBots(page);
    await expect(names).toHaveText(['Second Bot', 'First Bot']);
    await rail.getByRole('button', { name: 'Actions for Second Bot', exact: true }).click();
    await rail.getByRole('dialog', { name: 'Actions for Second Bot' }).getByRole('button', { name: 'Unpin bot', exact: true }).click();
    await expect(names).toHaveText(['First Bot']);

    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    const basicBots = page.getByTestId('basic-ui-sidebar').getByRole('region', { name: 'Bots', exact: true });
    const first = basicBots.getByRole('button', { name: 'First Bot', exact: true });
    const second = basicBots.getByRole('button', { name: 'Second Bot', exact: true });
    await expect(first.locator('.bt-basic-pinned')).toBeVisible();
    await expect(second.locator('.bt-basic-pinned')).toHaveCount(0);
    await second.click({ button: 'right' });
    await basicBots.getByRole('dialog', { name: 'Actions for Second Bot' }).getByRole('button', { name: 'Pin bot', exact: true }).click();
    await expect(second.locator('.bt-basic-pinned')).toBeVisible();
    await first.click({ button: 'right' });
    await basicBots.getByRole('dialog', { name: 'Actions for First Bot' }).getByRole('button', { name: 'Unpin bot', exact: true }).click();
    await expect(first.locator('.bt-basic-pinned')).toHaveCount(0);
    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-advanced'));
    await showPinnedBots(page);
    await expect(names).toHaveText(['Second Bot']);

    await view('Bot review desk').click();
    await page.getByRole('button', { name: 'Default', exact: true }).click();
    await expect(view('Default')).toBeVisible();
    await showPinnedBots(page);
    await expect(names).toHaveText(['Second Bot', 'First Bot']);
  });
});
