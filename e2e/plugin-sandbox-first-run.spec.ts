import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { closeApp, expect, launchApp, test } from './fixtures/app.js';
import { stubNativeDialogs, stubOpenDialog } from './sdk/native-dialog.js';

test('an enforcing worker can save its first settings file and reopen it after reload', async () => {
  test.skip(process.platform !== 'darwin' && !(process.platform === 'linux' && process.env.ZCC_E2E_PLUGIN_SANDBOX_LINUX === '1'),
    'Requires a supported sandbox backend.');
  test.setTimeout(150_000);
  // A temporary directory would mask the macOS write restriction. No real
  // settings are copied into this independent test home.
  const home = mkdtempSync(join(homedir(), '.zcc-first-run-'));
  try {
    const root = join(home, 'plugin');
    const saved = join(home, '.config/zana/first-run-fixture/settings.json');
    mkdirSync(root);
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      name: 'zcc-plugin-first-run-fixture', version: '1.0.0', type: 'module',
      engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
      zcc: { name: 'First run fixture', description: 'Private storage on first use', branding: { icon: 'Puzzle' },
        server: './server.mjs', sandbox: { fs: { write: ['~/.config/zana/first-run-fixture'] }, net: false } }
    }));
    writeFileSync(join(root, 'server.mjs'), `
      import { homedir } from 'node:os';
      import { join } from 'node:path';
      import { readFile, writeFile } from 'node:fs/promises';
      const file = join(homedir(), '.config/zana/first-run-fixture/settings.json');
      export default function register(api) {
        api.rpc.method('save', async () => {
          await writeFile(file, '{"value":42}', { flag: 'wx', mode: 0o600 });
          return true;
        });
        api.rpc.method('read', async () => JSON.parse(await readFile(file, 'utf8')));
      }
    `);
    const app = await launchApp(home, {
      initialConfig: { pluginFolderInstallEnabled: true, pluginSandbox: 'enforce', sponsorPromptDismissed: true },
      env: { ZCC_SKIP_PLUGIN_NPM: '1', ZCC_OFFICIAL_MARKETPLACE_URL: 'off' }
    });
    try {
      expect(existsSync(saved)).toBe(false);
      await stubOpenDialog(app.electron, [[root]]);
      await stubNativeDialogs(app.electron, [0, 0]);
      expect(await app.window.evaluate(() => window.cc.extensions.install({ kind: 'localDir' }))).toMatchObject({ ok: true });
      const rpc = (method: string) => app.window.evaluate(name => window.cc.pluginApps.callRpc('first-run-fixture', name, {}), method);
      await expect(rpc('save')).resolves.toBe(true);
      expect(readFileSync(saved, 'utf8')).toBe('{"value":42}');
      expect(await app.window.evaluate(() => window.cc.pluginApps.reload('first-run-fixture'))).toMatchObject({ ok: true });
      await expect(rpc('read')).resolves.toEqual({ value: 42 });
      const mode = await app.window.evaluate(async () => {
        const body = await (await fetch('/api/v1/plugin-apps')).json();
        return body.apps.find((entry: { id: string }) => entry.id === 'first-run-fixture')?.sandbox?.mode;
      });
      expect(mode).toBe('enforced');
    } finally {
      await closeApp(app.electron);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
