import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeApp, expect, launchApp, test } from '../fixtures/app.js';
import { installFixture, screenshot, startFixture, typeCommand, type App } from './herdr-fixture.js';

test.skip(!process.env.HERDR_E2E_BIN || !process.env.HERDR_E2E_PI_BIN || !process.env.HERDR_E2E_CODEX_BIN, 'Run node e2e/herdr/run.mjs with local Herdr, Pi, and Codex installations.');

test('two native harnesses run inside their CLI Agent views and keep their own processes and panes', async ({ home }, info) => {
  test.setTimeout(120_000);
  const project = { id: randomUUID(), name: 'Terminal integration', path: join(home, 'terminal-integration') };
  const codexHome = join(home, '.codex');
  const catalog = join(home, 'empty-catalog');
  for (const dir of [project.path, codexHome, catalog]) mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(codexHome, 'config.toml'), 'cli_auth_credentials_store = "file"\ncheck_for_update_on_startup = false\n', { mode: 0o600 });
  const herdr = await startFixture(home, project.path);
  let app: App | undefined;
  try {
    await installFixture(home, project.id, herdr);
    writeFileSync(join(home, '.zcc', 'projects.json'), JSON.stringify({ version: 1, projects: [{ ...project, createdAt: Date.now() }] }));
    app = await launchApp(home, {
      initialConfig: { theme: 'dark', terminalTheme: 'auto', tmuxScope: 'off', fontSize: 14, sponsorPromptDismissed: true,
        codexBinary: process.env.HERDR_E2E_CODEX_BIN, piBinary: process.env.HERDR_E2E_PI_BIN },
      env: { ...herdr.xdg, CODEX_HOME: codexHome, PI_CODING_AGENT_DIR: join(home, '.pi', 'agent'),
        ZCC_BUNDLED_PLUGINS_DIR: catalog, ZCC_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD: '0', ZCC_SKIP_PLUGIN_NPM: '1',
        ZCC_FAKE_PROVIDER: '1', ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_E2E_DEEP_LINK_SCHEME: 'zana-e2e' },
    });
    const win = app.window;
    win.on('console', message => {
      if (message.text().startsWith('[Herdr] Restoring')) console.warn(message.text());
    });
    await win.setViewportSize({ width: 1380, height: 820 });
    await win.addLocatorHandler(win.getByRole('button', { name: 'Dismiss tutorial hint', exact: true }), hint => hint.click());
    await expect.poll(() => win.evaluate(async () => {
      const plugin = (await window.cc.pluginApps.list()).find(p => p.id === 'herdr-preview');
      return plugin?.status === 'running' ? 'running' : plugin?.statusDetail ?? plugin?.status;
    })).toBe('running');
    const launch = (profile: 'codex' | 'pi', title: string) => win.evaluate(async ({ projectId, profile, title }) => {
      const result = await window.cc.terminals.create({ projectId, profile, title, cols: 96, rows: 28 });
      if (!result.ok) throw Error(result.message);
      return result.value;
    }, { projectId: project.id, profile, title });
    const show = (sessionId: string) => expect(async () => {
      await win.evaluate(({ projectId, sessionId }) => {
        history.pushState({}, '', '/projects/' + projectId + '/sessions/' + sessionId);
        dispatchEvent(new PopStateEvent('popstate'));
      }, { projectId: project.id, sessionId });
      await expect(win.getByTestId('agent-session-view')).toBeVisible({ timeout: 2500 });
    }).toPass({ timeout: 25_000 });
    const panel = win.getByRole('region', { name: 'Herdr agent terminal' });
    const cells = panel.locator('.xterm-rows');
    const input = panel.locator('.xterm-helper-textarea');
    const codex = await launch('codex', 'Codex');
    await show(codex.id);
    await expect(win.getByTestId('agent-session-view')).toBeVisible();
    await expect(cells).toContainText(/Welcome to Codex|Sign in with ChatGPT|enter to continue/i, { timeout: 30_000 });
    await screenshot(app, info, 'codex-agent-terminal');

    const pi = await launch('pi', 'Pi');
    await show(pi.id);
    await expect(cells).toContainText(/ctrl\+|v\d+\.\d+\.\d+/i, { timeout: 30_000 });
    await input.focus();
    await win.keyboard.type('Check the current branch');
    await expect(cells).toContainText('Check the current branch');
    await screenshot(app, info, 'pi-agent-terminal');
    await panel.getByRole('button', { name: 'Split right', exact: true }).click();
    // The output marker is absent from the command. An echo or a command split
    // between the old and new panes must never satisfy this assertion.
    await typeCommand(win, input, "printf 'Shell %s\\n' ready");
    await expect(cells).toContainText('Shell ready');
    await expect(cells).not.toContainText('branchprintf');
    await screenshot(app, info, 'pi-agent-split');
    await show(codex.id);
    await expect(cells).toContainText(/Welcome to Codex|Sign in with ChatGPT|enter to continue/i);
    await show(pi.id);
    await expect(cells).toContainText('Check the current branch');
    await expect(cells).toContainText('Shell ready');
    const live = await win.evaluate(projectId => window.cc.terminals.list(projectId), project.id);
    expect(live.filter(row => row.status === 'running').map(({ id, profile, pid }) => ({ id, profile, pid })))
      .toEqual(expect.arrayContaining([pi, codex].map(({ id, profile, pid }) => ({ id, profile, pid }))));
    expect(live.filter(row => row.status === 'running')).toHaveLength(2);
    await win.evaluate(id => window.cc.terminals.close(id), pi.id);
    await show(codex.id);
    await expect(cells).toContainText(/Welcome to Codex|Sign in with ChatGPT|enter to continue/i);
    await win.evaluate(id => window.cc.terminals.close(id), codex.id);
  } finally {
    if (app) await closeApp(app.electron);
    await herdr.stop();
  }
});
