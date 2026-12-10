import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Locator } from '@playwright/test';
import { closeApp, expect, launchApp, test } from '../fixtures/app.js';
import { installFixture, screenshot, startFixture, terminalRowTextBounds, typeCommand, type App } from './herdr-fixture.js';
import { paintedContrast } from './painted-contrast.js';

test.skip(!process.env.HERDR_E2E_BIN || !process.env.HERDR_E2E_PI_BIN, 'Run node e2e/herdr/run.mjs with a local Herdr and Pi installation.');

async function readNativeRail(rows: Locator) {
  return rows.locator(':scope > div').evaluateAll(elements => {
    const text = elements.map(row => (row.textContent ?? '').replaceAll('\u00a0', ' '));
    const heading = text.findIndex(line => /^\s*agents\s+/.test(line));
    const footer = text.find(line => /^\s*new\s+menu\b/.test(line));
    const right = footer ? footer.indexOf('menu') + 'menu'.length
      : heading >= 0 && text[heading].includes('grouped') ? text[heading].indexOf('grouped') + 'grouped'.length : 0;
    const left = text.map(line => line.slice(0, right).trim());
    return { left, heading, spaces: left.slice(1, Math.max(1, heading)), agents: left.slice(heading + 1) };
  });
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

test('One native Herdr hierarchy joins original Zana and Herdr CLI agents in project spaces', async ({ home }, info) => {
  test.setTimeout(270_000);
  const review = { id: randomUUID(), name: 'Storefront', path: join(home, 'storefront') };
  const studio = { id: randomUUID(), name: 'Design Studio', path: join(home, 'studio') };
  const archive = { id: randomUUID(), name: 'Archive', path: join(home, 'archive') };
  const catalog = join(home, 'empty-catalog');
  for (const dir of [review.path, studio.path, archive.path, catalog]) mkdirSync(dir);
  // Pi is the real installed executable. This private configuration makes its UI available
  // immediately and keeps every draft local to a test process.
  for (const dir of [join(home, '.pi', 'agent'), join(home, '.pi-native', 'agent')]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { local: {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'local', models: [{ id: 'local-preview' }],
    } } }));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ defaultProvider: 'local', defaultModel: 'local-preview' }));
  }
  const herdr = await startFixture(home, review.path);
  const nativeTitle = 'Tax check';
  const reviewTitle = 'Stock sync';
  const studioTitle = 'Cart review';
  const threadTitle = 'Plan checkout';
  const shellTitle = 'Build shell';
  let app: App | undefined;
  try {
    const snapshot = async () => JSON.parse((await herdr.run('api', 'snapshot')).stdout).result.snapshot as {
      focused_pane_id: string;
      agents: { agent: string; pane_id: string; terminal_id: string }[];
      panes: { pane_id: string; terminal_id: string }[];
    };
    // Run a real Pi in a pre-existing native pane, independently of Zana's two CLI launches.
    const piBinary = process.env.HERDR_E2E_PI_BIN!;
    const path = [dirname(process.execPath), dirname(piBinary), process.env.PATH || '/usr/bin:/bin'].join(':');
    const piLauncher = join(home, 'start-private-pi.sh');
    writeFileSync(piLauncher, 'exec /usr/bin/env PI_OFFLINE=1 ' + quote('PATH=' + path) + ' '
      + quote('PI_CODING_AGENT_DIR=' + join(home, '.pi-native', 'agent')) + ' ' + quote(piBinary) + '\n', { mode: 0o600 });
    await herdr.run('pane', 'run', herdr.paneId, 'exec /bin/sh ' + quote(piLauncher));
    await herdr.run('pane', 'rename', herdr.paneId, nativeTitle);
    await expect.poll(async () => (await snapshot()).agents.find(agent => agent.pane_id === herdr.paneId)?.agent, { timeout: 20_000 }).toBe('pi');
    await expect.poll(async () => (await herdr.run('pane', 'read', herdr.paneId)).stdout, { timeout: 20_000 }).toContain('0.0%');
    await herdr.run('pane', 'send-text', herdr.paneId, 'Checkout draft');
    await expect.poll(async () => (await herdr.run('pane', 'read', herdr.paneId)).stdout).toContain('Checkout draft');
    const nativeId = (await snapshot()).agents.find(agent => agent.pane_id === herdr.paneId)!.terminal_id;
    await herdr.run('pane', 'split', herdr.paneId, '--direction', 'right', '--focus');
    await expect.poll(async () => (await snapshot()).focused_pane_id).not.toBe(herdr.paneId);
    const sourceFocus = (await snapshot()).focused_pane_id;
    const nativePanes = async () => (await snapshot()).panes.map(pane => pane.terminal_id).sort();
    const initialPanes = await nativePanes();
    expect(initialPanes).toHaveLength(2);

    await installFixture(home, review.id, herdr);
    writeFileSync(join(home, '.zcc', 'projects.json'), JSON.stringify({
      version: 1, projects: [review, studio, archive].map(project => ({ ...project, createdAt: Date.now() })),
    }));
    app = await launchApp(home, {
      initialConfig: { theme: 'light', terminalTheme: 'auto', fontSize: 14, tmuxScope: 'off', sponsorPromptDismissed: true,
        classicSessionViewEnabled: true, piBinary },
      env: {
        ...herdr.xdg, HERDR_CONFIG_PATH: join(herdr.xdg.XDG_CONFIG_HOME, 'herdr', 'config.toml'),
        PI_CODING_AGENT_DIR: join(home, '.pi', 'agent'), PI_OFFLINE: '1',
        ZCC_BUNDLED_PLUGINS_DIR: catalog, ZCC_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD: '0', ZCC_SKIP_PLUGIN_NPM: '1',
        ZCC_FAKE_PROVIDER: '1', ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off',
        ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off', ZCC_E2E_DEEP_LINK_SCHEME: 'zana-e2e',
      },
    });
    const win = app.window;
    await win.setViewportSize({ width: 1400, height: 860 });
    await win.addLocatorHandler(win.getByRole('button', { name: 'Dismiss tutorial hint', exact: true }), hint => hint.click());
    const navigate = (path: string) => win.evaluate(route => {
      history.pushState({}, '', route);
      dispatchEvent(new PopStateEvent('popstate'));
    }, path);
    const launch = (projectId: string, profile: 'pi' | 'shell', title: string) => win.evaluate(async params => {
      const opened = await window.cc.terminals.create({ ...params, cols: 96, rows: 28 });
      if (!opened.ok) throw Error(opened.message);
      if (!opened.value.pid) throw Error('Fixture process has no PID');
      return { id: opened.value.id, pid: opened.value.pid };
    }, { projectId, profile, title });
    const studioCli = await launch(studio.id, 'pi', studioTitle);
    const reviewCli = await launch(review.id, 'pi', reviewTitle);
    await launch(archive.id, 'shell', shellTitle);
    await win.evaluate(async ({ projectId, title }) => {
      const thread = await fetch('/api/v1/threads', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, providerId: 'fake', title, input: 'Review the storefront plan' }),
      });
      if (!thread.ok) throw Error(await thread.text());
    }, { projectId: archive.id, title: threadTitle });

    await navigate('/agents');
    const views = win.getByRole('group', { name: 'Agents view', exact: true }).filter({ visible: true });
    await views.getByRole('button', { name: 'List view', exact: true }).click();
    await expect(win.locator('.agent-monitor-row.is-thread').filter({ hasText: threadTitle })).toBeVisible();
    const herdrView = views.getByRole('button', { name: 'Herdr view', exact: true });
    const projectShellIds = () => win.evaluate(async projectIds => {
      const response = await fetch('/api/v1/terminals');
      if (!response.ok) throw Error('Could not inspect project shells');
      const { sessions } = await response.json();
      return sessions
        .filter((session: { profile: string; projectId: string }) => session.profile === 'shell' && projectIds.includes(session.projectId))
        .map((session: { id: string }) => session.id).sort();
    }, [review.id, studio.id, archive.id]);
    const originalProjectShells = await projectShellIds();
    await herdrView.click();
    await expect(herdrView).toHaveAttribute('aria-pressed', 'true');
    const panel = win.getByRole('region', { name: 'Herdr project spaces', exact: true }).filter({ visible: true });
    const board = win.locator('.agents-board-content').filter({ has: panel }).filter({ visible: true });
    const cells = panel.locator('.xterm-rows');
    const lines = cells.locator(':scope > div');
    const input = panel.getByRole('textbox', { name: 'Terminal input', exact: true });
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    const filter = win.getByRole('textbox', { name: 'Filter agents', exact: true }).filter({ visible: true });

    // Native Herdr abbreviates long workspace and tab labels in its narrow sidebar;
    // the identifying first word survives, and the active tab paints its full title.
    const railTitle = (title: string) => title.split(' ')[0];
    const railEntries = async (part: 'spaces' | 'agents') => (await readNativeRail(cells))[part].join('\n');
    async function pickNative(part: 'spaces' | 'agents', label: string) {
      const marker = part === 'agents' ? railTitle(label) : label;
      // An agent title can be present in a tab, pane title, and the left navigation at once.
      // Click the real terminal cell inside the requested sidebar section.
      await expect.poll(() => railEntries(part), { timeout: 15_000 }).toContain(marker);
      const rail = await readNativeRail(cells);
      const line = rail.left.findIndex((value, index) => (part === 'spaces' ? index < rail.heading : index > rail.heading)
        && value.includes(marker));
      if (line < 0) throw new Error('Missing native ' + part + ' row for ' + marker);
      const box = await terminalRowTextBounds(lines.nth(line), marker);
      await win.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }
    async function onlyOneHierarchy() {
      await expect(board.locator('.xterm-rows').filter({ visible: true })).toHaveCount(1, { timeout: 18_000 });
      await expect(board.getByRole('navigation', { name: 'Project spaces', exact: true })).toHaveCount(0);
      await expect.poll(async () => (await readNativeRail(cells)).left.filter(label => /^spaces$/.test(label)), { timeout: 15_000 }).toHaveLength(1);
      await expect.poll(async () => (await readNativeRail(cells)).left.filter(label => /^agents\s+grouped$/.test(label))).toHaveLength(1);
      // Measure the glyph against the whole Agents work area. A second HTML tree, like
      // the one in the reported screenshot, pushes the native header ~230 px to the right.
      const [heading, region] = await Promise.all([terminalRowTextBounds(lines.first(), 'spaces'), board.boundingBox()]);
      expect(region).not.toBeNull();
      const inset = heading.x - region!.x;
      expect(inset).toBeGreaterThanOrEqual(-1);
      expect(inset).toBeLessThan(32);
    }
    const checkDesktop = async (label: string, id: string, cli: { id: string; pid: number }, marker: string) => {
      await pickNative('agents', label);
      await expect(lines.first()).toContainText(label);
      await expect(cells).toContainText('0.0%', { timeout: 20_000 });
      // A stale initial grid once rendered just the first and last letters of the model.
      // The complete footer must paint on first selection, without resizing the window.
      await expect(cells).toContainText('local-preview');
      await input.focus();
      await win.keyboard.type(marker);
      // Inspect the original desktop terminal by its original ID. UI echo alone could
      // be a new process, an ordinary shell, or the wrong peer agent.
      await expect.poll(() => win.evaluate(id => window.cc.terminals.backlog(id), cli.id), { timeout: 15_000 }).toContain(marker);
      const sessions = await win.evaluate(async projectId => (await window.cc.terminals.list(projectId))
        .filter(row => row.profile === 'pi' && row.status === 'running')
        .map(row => ({ id: row.id, pid: row.pid })), id);
      expect(sessions).toEqual([cli]);
      await expect(cells).toContainText(marker);
      await onlyOneHierarchy();
    };

    await onlyOneHierarchy();
    for (const name of [studio.name, review.name]) await expect.poll(() => railEntries('spaces')).toContain(name);
    expect(await railEntries('spaces')).not.toContain(archive.name);
    for (const title of [studioTitle, reviewTitle, nativeTitle]) await expect.poll(() => railEntries('agents')).toContain(railTitle(title));
    expect((await readNativeRail(cells)).agents.filter(line => /\bpi$/.test(line))).toHaveLength(3);
    expect(await paintedContrast(app, panel, studio.name)).toBeGreaterThanOrEqual(3);
    expect(await railEntries('agents')).not.toContain(railTitle(shellTitle));
    expect(await railEntries('agents')).not.toContain(railTitle(threadTitle));
    expect(await projectShellIds()).toEqual(originalProjectShells);
    for (const name of ['Pane browser', 'New terminal', 'Choose terminal', 'Use in chat', 'Follow pane']) {
      await expect(button(name)).toHaveCount(0);
    }
    // Archive already has a shell and a conversation. Its first CLI agent adds
    // the space, and closing that agent removes it while the shell is still open.
    const archiveCli = await launch(archive.id, 'pi', 'Archive check');
    await expect.poll(() => railEntries('spaces'), { timeout: 20_000 }).toContain(archive.name);
    await win.evaluate(id => window.cc.terminals.close(id), archiveCli.id);
    await expect.poll(() => railEntries('spaces'), { timeout: 20_000 }).not.toContain(archive.name);
    expect(await railEntries('spaces')).toContain(studio.name);
    expect(await railEntries('spaces')).toContain(review.name);
    expect(await projectShellIds()).toEqual(originalProjectShells);
    await pickNative('spaces', studio.name);
    await checkDesktop(studioTitle, studio.id, studioCli, 'Review the cart');
    await checkDesktop(reviewTitle, review.id, reviewCli, 'Trace the stock update');
    await expect(win).toHaveURL(/\/agents$/);

    // Tabs in the Storefront space include a Zana CLI and an already running native Herdr Pi.
    // Native tab clicks must work as well as sidebar clicks.
    await expect(lines.first()).toContainText(nativeTitle);
    const tab = await terminalRowTextBounds(lines.first(), nativeTitle);
    await win.mouse.click(tab.x + tab.width / 2, tab.y + tab.height / 2);
    // The previous tab also runs Pi. Its status bar can briefly remain visible while
    // the original native pane is being attached and cannot prove input readiness.
    await expect(cells).toContainText('Checkout draft', { timeout: 20_000 });
    await expect(cells).toContainText('local-preview');
    await input.focus();
    await win.keyboard.type(' - verify tax');
    await expect(cells).toContainText('Checkout draft - verify tax');
    await expect.poll(async () => (await herdr.run('pane', 'read', herdr.paneId)).stdout, { timeout: 15_000 }).toContain('Checkout draft - verify tax');
    expect((await snapshot()).agents.find(agent => agent.terminal_id === nativeId)?.pane_id).toBe(herdr.paneId);
    expect((await snapshot()).focused_pane_id).toBe(sourceFocus);
    expect(await nativePanes()).toEqual(initialPanes);
    await onlyOneHierarchy();
    await screenshot(app, info, 'global-cli-agents');

    // This shell is created by an explicit split on the aggregate workbench. The original
    // external server retains the exact same pane set and focused pane.
    await button('Split below').click();
    await typeCommand(win, input, "printf 'Stock%s\\n' OK");
    await expect(cells).toContainText('StockOK');
    await expect(cells).toContainText('Checkout draft - verify tax');
    expect(await nativePanes()).toEqual(initialPanes);
    const zoom = panel.getByRole('button', { name: /zoom|restore panes/i });
    await zoom.click();
    await expect(cells).not.toContainText('Checkout draft - verify tax');
    await zoom.click();
    await expect(cells).toContainText('Checkout draft - verify tax');

    await pickNative('agents', studioTitle);
    await expect(cells).toContainText('Review the cart');
    await pickNative('agents', nativeTitle);
    await expect(cells).toContainText('StockOK');
    await expect(cells).toContainText('Checkout draft - verify tax');
    await views.getByRole('button', { name: 'Board view', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await herdrView.click();
    await pickNative('agents', nativeTitle);
    await expect(cells).toContainText('StockOK', { timeout: 15_000 });
    await expect(cells).toContainText('Checkout draft - verify tax');
    await win.setViewportSize({ width: 1200, height: 760 });
    await win.setViewportSize({ width: 1400, height: 860 });
    await onlyOneHierarchy();

    await filter.fill('Stock');
    await expect.poll(() => railEntries('agents')).toContain(railTitle(reviewTitle));
    await expect.poll(() => railEntries('agents')).not.toContain(railTitle(studioTitle));
    await expect.poll(() => railEntries('agents')).not.toContain(railTitle(nativeTitle));
    await filter.fill('');
    await expect.poll(() => railEntries('agents')).toContain(railTitle(studioTitle));

    const surface = panel.locator('.live-xterm');
    const viewport = panel.locator('.xterm-viewport');
    await expect(surface).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await button('Terminal theme').click();
    await win.getByRole('listbox', { name: 'Terminal theme' }).getByRole('option', { name: 'GitHub Dark', exact: true }).click();
    await expect(viewport).toHaveCSS('background-color', 'rgb(30, 30, 30)');
    await expect(surface).toHaveCSS('background-color', 'rgb(30, 30, 30)');
    await onlyOneHierarchy();

    await navigate('/projects/' + studio.id);
    await expect.poll(() => railEntries('spaces')).toContain(studio.name);
    await expect.poll(() => railEntries('spaces')).not.toContain(review.name);
    await expect.poll(() => railEntries('agents')).toContain(railTitle(studioTitle));
    await expect.poll(() => railEntries('agents')).not.toContain(railTitle(reviewTitle));
    await expect.poll(() => railEntries('agents')).not.toContain(railTitle(nativeTitle));
    await pickNative('agents', studioTitle);
    await expect(cells).toContainText('Review the cart');
    await onlyOneHierarchy();

    await navigate('/projects/' + studio.id + '/herdr-preview');
    const full = win.getByRole('region', { name: 'Herdr', exact: true });
    await full.getByRole('button', { name: 'Shell only', exact: true }).click();
    await expect(full.getByRole('button', { name: 'Split right', exact: true })).toBeVisible();
    await expect(full.getByRole('button', { name: 'Follow pane', exact: true })).toBeVisible();
    for (const name of ['Pane browser', 'Choose terminal', 'New terminal']) {
      await expect(full.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
  } finally {
    try { if (app) await closeApp(app.electron); }
    finally {
      await herdr.named(studio.id, studio.path, 'server', 'stop').catch(() => {});
      await herdr.stop();
    }
  }
});
