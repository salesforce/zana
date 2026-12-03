import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeApp, expect, launchApp, test } from './fixtures/app.js';
import { makeFakeAgentBinary } from './sdk/harness.js';

test('CLI terminal provider takes over the agent view and yields the same live session back', async ({ home }) => {
  test.skip(process.platform === 'win32', 'The local attachment transport uses Unix sockets.');
  const id = 'terminal-view-probe';
  const plugin = join(home, id);
  const registry = join(home, '.zcc', 'plugins');
  const catalog = join(home, 'empty-catalog');
  const project = join(home, 'terminal-project');
  for (const dir of [registry, plugin, catalog, project]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({
    name: 'zcc-plugin-' + id, version: '1.0.0', type: 'module', engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: 'Terminal view probe', description: 'CLI Agent terminal integration fixture', branding: { icon: 'Terminal' }, server: './server.mjs', app: './app.js' }
  }));
  writeFileSync(join(plugin, 'server.mjs'), 'export default async () => {};');
  writeFileSync(join(plugin, 'app.js'), `
    function Terminal({ profile, title, attachmentId, onUnavailable }) {
      const h = globalThis.__ZCC_HOST_REACT__.createElement;
      return h('section', { 'aria-label': 'Contributed terminal', 'data-attachment': attachmentId },
        h('p', null, profile + ' / ' + title),
        h('button', { type: 'button', onClick: onUnavailable }, 'Release terminal'));
    }
    export default { __zccPluginApp: true, setup(app) {
      app.slots.experimental_cliAgentTerminal({ id: 'terminal', component: Terminal });
    } };
  `);
  writeFileSync(join(registry, 'installed.json'), JSON.stringify({ version: 1, plugins: [{
    id, rootDir: plugin, name: 'Terminal view probe', version: '1.0.0', description: 'CLI Agent terminal integration fixture',
    icon: 'Terminal', enabled: true, status: 'running', statusDetail: null, provenance: 'direct',
    sourceKind: 'path', source: 'path:' + plugin, serverEntry: './server.mjs', appEntry: './app.js',
    installedAt: Date.now(), updatedAt: Date.now()
  }] }));
  const binary = makeFakeAgentBinary({ script: `
if [ "$1" = "--version" ]; then echo '2.1.220'; exit 0; fi
echo 'Listening for input'
while IFS= read -r line; do printf 'Received [%s]\\n' "$line"; done
` });
  const app = await launchApp(home, {
    initialConfig: { tmuxScope: 'off', claudeBinary: binary.path, sponsorPromptDismissed: true },
    env: { ZCC_BUNDLED_PLUGINS_DIR: catalog, ZCC_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD: '0', ZCC_SKIP_PLUGIN_NPM: '1', ZCC_FAKE_PROVIDER: '1' },
  });
  try {
    const win = app.window;
    await expect.poll(() => win.evaluate(async () => {
      const plugin = (await window.cc.pluginApps.list()).find(p => p.id === 'terminal-view-probe');
      return plugin?.status === 'running' ? 'running' : plugin?.statusDetail ?? plugin?.status;
    })).toBe('running');
    const session = await win.evaluate(async path => {
      const project = await window.cc.projects.add(path);
      if (!project.ok) throw Error(project.message);
      const created = await window.cc.terminals.create({ projectId: project.value.id, profile: 'claude', title: 'Integration check', cols: 80, rows: 24 });
      if (!created.ok) throw Error(created.message);
      history.pushState({}, '', '/projects/' + project.value.id + '/sessions/' + created.value.id);
      dispatchEvent(new PopStateEvent('popstate'));
      return created.value;
    }, project);
    const view = win.getByRole('region', { name: 'Contributed terminal' });
    await expect(view).toContainText('claude / Integration check', { timeout: 12_000 }).catch(async error => {
      const details = await win.evaluate(async ({ id, projectId }) => {
        const record = (await window.cc.terminals.list(projectId)).find(s => s.id === id);
        const lease = await window.cc.terminals.openAttachment?.(projectId, id).then(async entry => {
          await window.cc.terminals.closeAttachment?.(entry.id);
          return 'available';
        }).catch((error: Error) => error.message);
        const plugin = (await window.cc.pluginApps.list()).find(p => p.id === 'terminal-view-probe');
        return { profile: record?.profile, pid: record?.pid, status: record?.status, environment: record?.environment, hostId: record?.hostId,
          lease: lease ?? 'missing API', pluginStatus: plugin?.status, surface: document.querySelector('[data-cli-terminal-provider]')?.className };
      }, session);
      throw new Error(JSON.stringify(details), { cause: error });
    });
    await expect(view).toHaveAttribute('data-attachment', /.+/);
    await view.getByRole('button', { name: 'Release terminal' }).click();
    await expect(view).toHaveCount(0);
    const input = win.locator('.xterm-helper-textarea:visible');
    await input.focus();
    await win.keyboard.type('same-process');
    await win.keyboard.press('Enter');
    await expect.poll(() => win.evaluate(id => window.cc.terminals.backlog(id), session.id)).toContain('Received [same-process]');
    const live = await win.evaluate(id => window.cc.terminals.list(id), session.projectId);
    expect(live.filter(s => s.profile === 'claude')).toMatchObject([{ id: session.id, pid: session.pid, status: 'running' }]);
    await win.evaluate(id => window.cc.terminals.close(id), session.id);
  } finally {
    await closeApp(app.electron);
    binary.cleanup();
  }
});
