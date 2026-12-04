import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeApp, expect, launchApp, test } from '../fixtures/app.js';
import { type App, dragPointer, installFixture, screenshot, startFixture, terminalTextBounds, typeCommand } from './herdr-fixture.js';
import { paintedContrast } from './painted-contrast.js';

test.skip(!process.env.HERDR_E2E_BIN || !process.env.HERDR_E2E_PI_BIN, 'Run node e2e/herdr/run.mjs with a local Herdr and Pi installation.');

test('reorder and resize real Herdr shells, follow output, draft a selection, open a blocked pane and launch SF Pi', async ({ home }, info) => {
  test.setTimeout(140_000);
  const review = { id: randomUUID(), name: 'Review project', path: join(home, 'review') };
  const starter = { id: randomUUID(), name: 'Starter project', path: join(home, 'starter') };
  const catalog = join(home, 'empty-catalog');
  for (const path of [review.path, starter.path, catalog]) mkdirSync(path);
  const herdr = await startFixture(home, review.path);
  let app: App | undefined;
  try {
    await installFixture(home, review.id, herdr);
    writeFileSync(join(home, '.zcc', 'projects.json'), JSON.stringify({
      version: 1, projects: [review, starter].map(project => ({ ...project, createdAt: Date.now() })),
    }));
    app = await launchApp(home, {
      initialConfig: { theme: 'light', terminalTheme: 'auto', fontSize: 14, tmuxScope: 'off', sponsorPromptDismissed: true },
      env: {
        ...herdr.xdg, HERDR_CONFIG_PATH: join(herdr.xdg.XDG_CONFIG_HOME, 'herdr', 'config.toml'),
        ZCC_BUNDLED_PLUGINS_DIR: catalog, ZCC_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD: '0', ZCC_SKIP_PLUGIN_NPM: '1',
        ZCC_FAKE_PROVIDER: '1', ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off',
        ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off', ZCC_E2E_DEEP_LINK_SCHEME: 'zana-e2e',
      },
    });
    const win = app.window;
    await win.setViewportSize({ width: 1340, height: 800 });
    await win.addLocatorHandler(win.getByRole('button', { name: 'Dismiss tutorial hint', exact: true }), hint => hint.click());
    await expect.poll(() => win.evaluate(async () =>
      (await window.cc.pluginApps.list()).find(plugin => plugin.id === 'herdr-preview')?.status
    )).toBe('running');
    const openHerdr = () => win.locator('.nav-item').filter({ hasText: /^Herdr$/ }).click();
    await openHerdr();
    const panel = win.getByRole('region', { name: 'Herdr', exact: true });
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    const cells = panel.locator('.xterm-rows');
    const input = panel.locator('.xterm-helper-textarea');
    const themes = win.getByRole('listbox', { name: 'Terminal theme', exact: true });
    const savedTheme = () => win.evaluate(async () => (await window.cc.config.get()).terminalTheme ?? 'auto');
    const layout = async () => JSON.parse((await herdr.run('pane', 'layout', '--pane', herdr.paneId)).stdout).result.layout;
    let bottom: string;

    await test.step('change the theme before starting a terminal', async () => {
      await button('Terminal theme').click();
      await themes.getByRole('option', { name: 'Dracula', exact: true }).click();
      await expect.poll(savedTheme).toBe('dracula');
      await expect(button('Shell only')).toBeVisible();
      await expect(cells).toHaveCount(0);
      await button('Terminal theme').click();
      await themes.getByRole('option', { name: 'Auto (match app theme)', exact: true }).click();
      await expect.poll(savedTheme).toBe('auto');
    });

    await test.step('split, type, zoom and restore three independently rendered shells', async () => {
      await button('Shell only').click();
      await expect(cells).toContainText('Review project', { timeout: 17_000 });
      for (const name of ['Pane browser', 'Choose terminal', 'New terminal']) {
        await expect(button(name)).toHaveCount(0);
      }
      await typeCommand(win, input, "printf 'workbench %s\\n' ready");
      await expect(cells).toContainText('workbench ready');
      await button('Split right').click();
      await expect.poll(async () => (await layout()).panes.length).toBe(2);
      await button('Split below').click();
      await expect.poll(async () => (await layout()).panes.length).toBe(3);
      bottom = (await layout()).focused_pane_id;
      await typeCommand(win, input, "printf 'release %s\\n' complete");
      await expect(cells).toContainText('release complete');
      await button('Zoom pane').click();
      await expect.poll(async () => (await layout()).zoomed).toBe(true);
      await button('Restore panes').click();
      await expect.poll(async () => (await layout()).zoomed).toBe(false);
      expect(await paintedContrast(app!, panel, 'release complete')).toBeGreaterThanOrEqual(4.5);
      await screenshot(app!, info, 'split-controls');
    });

    await test.step('drag tab labels, a split divider and workspace rows in the live terminal', async () => {
      type Tab = { tab_id: string; focused: boolean; label: string };
      type Space = { workspace_id: string; label: string };
      const tabs = async (): Promise<Tab[]> => JSON.parse((await herdr.run('tab', 'list')).stdout).result.tabs;
      const spaces = async (): Promise<Space[]> => JSON.parse((await herdr.run('workspace', 'list')).stdout).result.workspaces;
      const original = (await tabs()).find(tab => tab.focused)!;
      const workspace = (await layout()).workspace_id;
      const shellIds = async () => {
        const { panes } = JSON.parse((await herdr.run('api', 'snapshot')).stdout).result.snapshot;
        return panes.filter((pane: {tab_id: string}) => pane.tab_id === original.tab_id)
          .map((pane: {terminal_id: string}) => pane.terminal_id).sort();
      };
      const originalShells = await shellIds();
      expect(new Set(originalShells).size).toBe(3);
      await typeCommand(win, input, 'HERDR_DRAG_PROOF=retained');
      // Give the native drag targets legible labels and keep the original shell active.
      await herdr.run('tab', 'rename', original.tab_id, 'Shell jobs');
      await herdr.run('tab', 'create', '--workspace', workspace, '--cwd', review.path, '--label', 'Build logs', '--no-focus');
      const build = (await tabs()).find(tab => tab.label === 'Build logs')!;
      const order = async () => (await tabs()).filter(tab => [original.tab_id, build.tab_id].includes(tab.tab_id)).map(tab => tab.tab_id);
      const center = (bounds: {x: number; y: number; width: number; height: number}) =>
        ({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
      const tabDrag = async (source: string, target: string, afterPress?: () => Promise<void>) => {
        const from = await terminalTextBounds(cells, source);
        const to = await terminalTextBounds(cells, target);
        await dragPointer(win, center(from), { x: to.x + to.width * 0.95, y: center(to).y }, { afterPress });
      };
      await expect.poll(order).toEqual([original.tab_id, build.tab_id]);
      await expect(cells).toContainText('Build logs');
      await screenshot(app!, info, 'herdr-tabs-before-drag');
      await button('Terminal theme').focus();
      await expect(button('Terminal theme')).toBeFocused();
      const snapshot = await win.evaluate(async projectId => {
        const { sessions } = await (await fetch('/api/v1/terminals')).json();
        const shell = sessions.find((s: { projectId: string; profile: string }) => s.projectId === projectId && s.profile === 'shell');
        const path = '/api/v1/terminals/' + encodeURIComponent(shell.id) + '/output';
        const { endOffset } = await (await fetch(path + '?tailBytes=1')).json();
        return { path, endOffset };
      }, review.id);
      await tabDrag('Shell jobs', 'Build logs', async () => {
        // When a press focuses xterm, Herdr reasserts its existing mouse modes.
        // Keep the button held until the real plugin receives that response.
        await win.waitForResponse(async response => {
          const url = new URL(response.url());
          if (url.pathname !== snapshot.path || url.searchParams.get('tailBytes') !== '8192') return false;
          const batch = await response.json();
          const fresh = batch.text.slice(Math.max(0, snapshot.endOffset - batch.startOffset));
          return fresh.includes('\x1b[?1003h');
        });
        await win.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      });
      await expect.poll(order).toEqual([build.tab_id, original.tab_id]);
      await expect(cells.locator(':scope > div').first()).toContainText(/Build logs.*Shell jobs/);
      await screenshot(app!, info, 'herdr-tabs-after-drag');
      await expect.poll(async () => (await tabs()).find(tab => tab.focused)?.tab_id).toBe(original.tab_id);
      await expect(cells).toContainText('release complete');

      const rightSplit = async () => (await layout()).splits.find((s: {direction: string}) => s.direction === 'right');
      const initialRatio = (await rightSplit()).ratio;
      const border = await terminalTextBounds(cells, '┌', 'Herdr shell', true);
      const handle = { x: border.x + border.width / 2, y: border.y + 3.5 * border.height };
      await dragPointer(win, handle, { x: handle.x + 6 * border.width, y: handle.y }, { beforeRelease: async () => {
        await expect.poll(async () => (await rightSplit()).ratio).toBeGreaterThan(initialRatio);
        await expect.poll(async () => (await terminalTextBounds(cells, '┌', 'Herdr shell', true)).x)
          .toBeGreaterThan(border.x + border.width);
      } });

      await herdr.run('workspace', 'create', '--cwd', review.path, '--label', 'Auxiliary', '--no-focus');
      const extra = (await spaces()).find(space => space.label === 'Auxiliary')!;
      const spaceOrder = async () => (await spaces()).filter(space => [workspace, extra.workspace_id].includes(space.workspace_id)).map(space => space.workspace_id);
      const from = await terminalTextBounds(cells, 'Review project');
      const to = await terminalTextBounds(cells, 'Auxiliary');
      await dragPointer(win, center(from), { x: center(to).x, y: to.y + to.height * 1.5 });
      await expect.poll(spaceOrder).toEqual([extra.workspace_id, workspace]);
      await expect(cells).toContainText('release complete');

      // Keep a fixed floor for retained history, including a second initial
      // read if the desktop remounts the panel. All newly emitted bytes survive.
      await win.getByTestId('nav-inbox').click();
      await expect(panel).toHaveCount(0);
      const historyRoute = /\/api\/v1\/terminals\/[^/]+\/output\?tailBytes=262144$/;
      let retainedStart: number | undefined;
      await win.route(historyRoute, async route => {
        const response = await route.fetch();
        const history = await response.json();
        if (retainedStart === undefined) {
          if (history.text.length < 2) throw new Error('Expected retained interactive terminal output');
          retainedStart = history.endOffset - 1;
        }
        const startOffset = Math.max(retainedStart, history.startOffset);
        const text = history.text.slice(startOffset - history.startOffset);
        await route.fulfill({ response, json: { ...history, text, startOffset, truncated: true } });
      });
      await openHerdr();
      await expect.poll(() => retainedStart).toBeGreaterThan(0);
      await expect(cells).toContainText('release complete');
      const trackingAtRepaint = await panel.locator('.xterm').evaluate(el => el.classList.contains('enable-mouse-events'));
      const buttons: string[] = [];
      const watchPointer = (request: import('@playwright/test').Request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/input')) {
          const report = /\x1b\[<(\d+);\d+;\d+([Mm])/.exec(request.postDataJSON()?.data ?? '');
          if (report) buttons.push(report[1] + report[2]);
        }
      };
      win.on('request', watchPointer);
      await tabDrag('Build logs', 'Shell jobs');
      try {
        await expect.poll(order).toEqual([original.tab_id, build.tab_id]);
      } catch (error) {
        await info.attach('reopened-drag-input', { body: JSON.stringify({ trackingAtRepaint, buttons }), contentType: 'application/json' });
        throw error;
      } finally { win.off('request', watchPointer); }
      await win.unroute(historyRoute);
      await expect.poll(async () => (await layout()).panes.map((pane: {pane_id: string}) => pane.pane_id)).toContain(bottom);
      expect(await shellIds()).toEqual(originalShells);
      await typeCommand(win, input, `printf 'drag %s\\n' "$HERDR_DRAG_PROOF"`);
      await expect(cells).toContainText('drag retained');
      await screenshot(app!, info, 'dragged-terminal-layout');
    });

    await test.step('focus the chosen pane, follow live output and make an unsent selection draft', async () => {
      await herdr.run('pane', 'send-text', herdr.paneId, "printf 'select %s\\n' original");
      await herdr.run('pane', 'send-keys', herdr.paneId, 'Enter');
      const originalPane = await terminalTextBounds(cells, 'select original');
      await win.mouse.click(originalPane.x + originalPane.width / 2, originalPane.y + originalPane.height / 2);
      await expect.poll(async () => (await layout()).focused_pane_id).toBe(herdr.paneId);
      await typeCommand(win, input, "printf 'deploy %s\\n' reviewed");
      await expect(cells).toContainText('deploy reviewed');
      await button('Follow pane').click();
      const follow = win.getByRole('region', { name: 'Follow pane', exact: true });
      await expect(follow.locator('pre')).toContainText('deploy reviewed', { timeout: 7000 });
      await herdr.run('pane', 'send-text', herdr.paneId, "printf 'follow %s\\n' sync");
      await herdr.run('pane', 'send-keys', herdr.paneId, 'Enter');
      const proofLine = follow.locator('pre').getByText('follow sync', { exact: true });
      await expect(proofLine).toBeVisible({ timeout: 7000 });
      await expect(follow.locator('textarea, input:not([role="combobox"])')).toHaveCount(0);
      const word = await proofLine.evaluate(el => {
        const node = el.firstChild!;
        const index = node.textContent!.indexOf('sync');
        const range = new Range();
        range.setStart(node, index);
        range.setEnd(node, index + 4);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      await win.mouse.dblclick(word.x, word.y);
      await expect.poll(() => win.evaluate(() => getSelection()?.toString().trim())).toBe('sync');
      await follow.getByRole('button', { name: 'Use in chat' }).click();
      const draft = win.locator('[contenteditable="true"]').filter({ visible: true }).first();
      await expect(draft).toContainText('Help me with this terminal output.');
      await expect(draft.locator('.editor-selection-chip')).toContainText('Herdr shell · Selection');
      await expect(draft).not.toContainText('zana-e2e://');
      await screenshot(app!, info, 'chat-draft');
    });

    await test.step('a short-lived blocked transition produces one notice for the exact pane', async () => {
      const report = (state: string, sequence: string) => herdr.run(
        'pane', 'report-agent', bottom, '--source', 'workbench-test', '--agent', 'SF Pi', '--state', state, '--seq', sequence
      );
      await report('blocked', '1');
      await report('working', '2');
      const notices = () => win.evaluate(async projectId => {
        const result = await window.cc.inbox.history({ projectId, limit: 50 });
        return result.entries.filter(entry => entry.comments?.includes('is waiting for input'));
      }, review.id);
      await expect.poll(notices, { timeout: 22_000, intervals: [300, 700, 1000] }).toHaveLength(1);
      expect((await notices())[0].comments).toContain('[Open pane](');
      if (process.env.HERDR_E2E_LEGACY_HOST === '1') return;
      async function openNotice() {
        await win.getByTestId('nav-inbox').click();
        const link = win.getByRole('link', { name: 'Open pane', exact: true });
        if (!await link.isVisible()) await win.getByRole('button', { name: /is waiting for input/ }).click();
        await link.click();
      }
      await openNotice();
      await expect.poll(async () => (await layout()).focused_pane_id).toBe(bottom);
      await typeCommand(win, input, "printf 'LINK%s\\n' OK");
      await expect(cells).toContainText('LINKOK');
      expect((await herdr.run('pane', 'read', bottom)).stdout).toContain('LINKOK');
      await herdr.run('pane', 'close', bottom);
      const survivor = (await layout()).focused_pane_id;
      await openNotice();
      await expect(panel.getByText(/pane.*(?:no longer|unavailable|not available|closed)|no longer.*pane/i)).toBeVisible();
      expect((await layout()).focused_pane_id).toBe(survivor);
    });

    await test.step('start SF Pi beside a shell in a separate registered project', async () => {
      await win.evaluate(id => {
        history.pushState({}, '', '/projects/' + id + '/herdr-preview');
        dispatchEvent(new PopStateEvent('popstate'));
      }, starter.id);
      await button('SF Pi + shell').click({ timeout: 9000 });
      await expect(cells).toContainText(/SF Pi/i, { timeout: 20_000 });
      await expect(cells).toContainText(/shell/i);
      await expect(cells).toContainText(/v[0-9]+\.[0-9]+\.[0-9]+|ctrl\+o/i, { timeout: 15_000 });
      await expect.poll(async () => {
        const { stdout } = await herdr.named(starter.id, starter.path, 'api', 'snapshot');
        const state = JSON.parse(stdout).result.snapshot;
        const pi = state.panes.find((pane: { label?: string }) => pane.label === 'SF Pi');
        const shell = state.panes.find((pane: { label?: string }) => pane.label === 'Shell');
        return Boolean(pi && shell && pi.tab_id === shell.tab_id && pi.agent === 'pi');
      }, { timeout: 15_000 }).toBe(true);
      await screenshot(app!, info, 'sf-pi-starter');
    });

    await test.step('repaint the running workbench and follower when terminal settings change', async () => {
      // The outer terminal, native pane chrome and read-only output have separate renderers.
      const command = (...args: string[]) => herdr.named(starter.id, starter.path, ...args);
      const state = JSON.parse((await command('api', 'snapshot')).stdout).result.snapshot;
      const shell = state.panes.find((pane: { label?: string }) => pane.label === 'Shell');
      const pi = state.panes.find((pane: { label?: string }) => pane.label === 'SF Pi');
      await command('pane', 'focus', '--direction', 'right', '--pane', pi.pane_id);
      await command('pane', 'send-text', shell.pane_id, "printf '\\033[34m%s %s\\033[0m\\n' checks passed");
      await command('pane', 'send-keys', shell.pane_id, 'Enter');
      const ink = (text: string) => cells.evaluate((rows, text) => {
        const label = Array.from(rows.querySelectorAll('span')).find(span => span.childElementCount === 0 && span.textContent?.trim() === text);
        return label ? getComputedStyle(label).color : '';
      }, text);
      const expectInkToChange = (text: string, previous: string) => expect.poll(async () => {
        const color = await ink(text);
        return color !== '' && color !== previous;
      }, { message: 'Expected a new visible color for ' + text }).toBe(true);
      const surface = panel.locator('.live-xterm');
      const mounted = await surface.elementHandle();
      await expect.poll(() => ink('spaces')).not.toBe('');
      await expect.poll(() => ink('checks passed')).not.toBe('');
      const lightInk = await ink('spaces');
      const lightShellInk = await ink('checks passed');

      // Check an existing grid and font. A resize would conceal palette update bugs.
      await button('Terminal theme').click();
      await expect(themes.getByRole('option')).toHaveCount(11);
      await expect(themes.getByRole('option', { name: 'Auto (match app theme)', exact: true })).toHaveAttribute('aria-selected', 'true');
      await screenshot(app!, info, 'theme-picker-in-herdr');
      await themes.getByRole('option', { name: 'Nord', exact: true }).click();
      await expect.poll(savedTheme).toBe('nord');
      await expect(surface).toHaveCSS('--terminal-background', '#2e3440');
      await expectInkToChange('spaces', lightInk);
      await expectInkToChange('checks passed', lightShellInk);
      const nordShellInk = await ink('checks passed');
      await button('Zoom pane').click();
      await expect(button('Restore panes')).toBeVisible();
      await button('Follow pane').click();
      const follower = win.getByRole('region', { name: 'Follow pane', exact: true });
      const output = follower.locator('pre');
      await expect(output).toHaveCSS('background-color', 'rgb(46, 52, 64)');
      await expect(output).toHaveCSS('color', 'rgb(216, 222, 233)');
      await expect(output).toHaveCSS('font-size', '14px');
      await expect(output).toContainText('checks passed');
      await expect(cells).toContainText('checks passed');
      await screenshot(app!, info, 'nord-follower');

      await follower.getByRole('button', { name: 'Terminal theme', exact: true }).click();
      await expect(themes.getByRole('option', { name: 'Nord', exact: true })).toHaveAttribute('aria-selected', 'true');
      const search = themes.getByRole('textbox');
      await search.fill('Solarized Light');
      await expect(themes.getByRole('option')).toHaveCount(1);
      await search.press('Enter');
      await expect.poll(savedTheme).toBe('solarized-light');
      await expect(output).toHaveCSS('background-color', 'rgb(253, 246, 227)');
      await expect(output).toHaveCSS('color', 'rgb(88, 110, 117)');
      const selection = await output.evaluate(el => {
        const style = getComputedStyle(el, '::selection');
        return [style.color, style.backgroundColor];
      });
      expect(selection).toEqual(['rgb(7, 54, 66)', 'rgb(238, 232, 213)']);

      await win.evaluate(() => window.cc.config.set({ theme: 'dark', terminalTheme: 'auto', fontSize: 16 }));
      await expect(panel.locator('.live-xterm')).toHaveCSS('--terminal-background', '#1e1e1e');
      await expect(output).toHaveCSS('background-color', 'rgb(30, 30, 30)');
      await expect(output).toHaveCSS('font-size', '16px');
      // Increasing the font with the follower open can switch Herdr to its compact
      // layout, hiding the spaces rail. The same colored shell output stays visible.
      await expectInkToChange('checks passed', nordShellInk);
      await win.evaluate(() => window.cc.config.set({ theme: 'light' }));
      await expect(panel.locator('.live-xterm')).toHaveCSS('--terminal-background', '#ffffff');
      await expect(output).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await expect.poll(() => ink('checks passed')).toBe(lightShellInk);
      await expect(cells).toContainText('checks passed');
      expect(await mounted!.evaluate(el => el.isConnected)).toBe(true);
      await mounted!.dispose();
      await screenshot(app!, info, 'light-workbench-and-follower');
      await button('Terminal theme').click();
      await expect(themes.getByRole('option', { name: 'Auto (match app theme)', exact: true })).toHaveAttribute('aria-selected', 'true');
      await themes.getByRole('option', { name: 'GitHub Light', exact: true }).click();
      await expect.poll(savedTheme).toBe('github-light');
      await follower.getByRole('button', { name: 'Terminal theme', exact: true }).click();
      await expect(themes.getByRole('option', { name: 'GitHub Light', exact: true })).toHaveAttribute('aria-selected', 'true');
      await themes.getByRole('option', { name: 'Auto (match app theme)', exact: true }).click();
      await expect.poll(savedTheme).toBe('auto');
    });
  } finally {
    try {
      if (app) {
        await app.window.evaluate(async projectIds => {
          const { sessions } = await (await fetch('/api/v1/terminals')).json();
          for (const session of sessions) {
            if (session.status === 'running' && projectIds.includes(session.projectId)) {
              await fetch('/api/v1/terminals/' + encodeURIComponent(session.id) + '/close', { method: 'POST' });
            }
          }
        }, [review.id, starter.id]).catch(() => {});
        await closeApp(app.electron);
      }
    } finally {
      await herdr.named(starter.id, starter.path, 'server', 'stop').catch(() => {});
      await herdr.stop();
    }
  }
});
