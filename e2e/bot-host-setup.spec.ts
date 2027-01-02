import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { HOST_RPC_PROTOCOL_VERSION } from '../packages/contracts/src/host-rpc.js';
import { expect, test } from './fixtures/app.js';

test.use({ initialConfig: { pluginFolderInstallEnabled: true, sponsorPromptDismissed: true }, launchEnv: { ZCC_FAKE_PROVIDER: '1' } });
async function installLab(page: import('@playwright/test').Page, home: string) {
  test.setTimeout(120_000);
  const cli = resolve(process.env.ZCC_E2E_APP_ROOT ?? '.', 'packages/cli/dist/bin/zcc');
  const run = (args: string[], cwd = home) => promisify(execFile)(process.execPath, [cli, ...args], { cwd, timeout: 60_000,
    env: { ...process.env, HOME: home, ZCC_DATA_DIR: join(home, '.zcc'), ZCC_SERVER_URL: new URL(page.url()).origin,
      ZCC_SESSION_ID: undefined, ZCC_SESSION_TOKEN: undefined, ZCC_THREAD_ID: undefined, ZCC_PROJECT_ID: undefined, ZCC_SKIP_PLUGIN_NPM: '1' } });
  const folder = join(home, 'lab-setup');
  mkdirSync(folder);
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'zcc-plugin-lab-setup', version: '0.1.0', type: 'module',
    engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: 'Lab setup', description: 'Test connection provider', branding: { icon: 'Cloud' }, server: './server.ts', app: './app.tsx' } }));
  writeFileSync(join(folder, 'server.ts'), `export default function plugin(api) {
    api.rpc.method('connect', () => 'Connected to Lab Cloud');
  }`);
  writeFileSync(join(folder, 'app.tsx'), `import { definePluginApp, useRpc } from '@zana-ai/zcc-plugin-sdk/app';
    import {useState} from 'react';
    function Setup({machineSetup}) {
      const rpc=useRpc(), [message,set]=useState('');
      return <div><button type="button" disabled={!machineSetup?.active} onClick={async()=>set(await rpc.call('connect',{}))}>Reconnect lab</button>
        <p role="status">{message}</p></div>;
    }
    export default definePluginApp(app=>app.slots.settingsSection({id:'setup', title:'Lab Cloud', experimental_machineSetup:true, component:Setup}));`);
  await run(['plugin','install','.'], folder);
  return run;
}

test('Fix connection opens the enrolled machine provider without binding SSH', async ({ app, home }) => {
  const page = app.window;
  await installLab(page, home);
  const origin = new URL(page.url()).origin;
  const scratch = await page.evaluate(() => window.cc.projects.ensureQuickAgent());
  if (!scratch.ok) throw new Error(scratch.message);
  const grant = await page.evaluate(async () => (await fetch('/api/v1/hosts/join-codes', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  })).json());
  const enrolled = await fetch(`${origin}/internal/hosts/enroll`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${grant.joinCode}` },
    body: JSON.stringify({ protocolVersion: HOST_RPC_PROTOCOL_VERSION, hostName: 'Lab Cloud · study',
      hostId: grant.hostId, instanceId: '22222222-2222-4222-8222-222222222222' })
  });
  expect(enrolled.ok, await enrolled.text()).toBe(true);
  await page.goto(`${origin}/threads/new?locationProject=${scratch.value.id}&host=${grant.hostId}`);
  const fix = page.getByTestId('composer-host-action');
  await expect(fix).toHaveText('Fix connection');
  await fix.click();
  const dialog = page.getByRole('dialog', { name: 'Reconnect Lab Cloud · study' });
  await dialog.getByRole('button', { name: 'Reconnect lab' }).click();
  await expect(dialog.getByText('Connected to Lab Cloud')).toBeVisible();
  await expect(page.getByPlaceholder('Filter hosts')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(fix).toBeFocused();
  await page.goto(`${origin}/settings/machines`);
  await page.getByTestId(`machine-reconnect-${grant.hostId}`).click();
  await expect(dialog.getByRole('button', { name: 'Reconnect lab' })).toBeVisible();
});

test('bot host connection opens an independent provider and preserves the bot draft', async ({ app, home }) => {
  const page = app.window;
  const run = await installLab(page, home);
  await run(['bots','create','Release Scout']);
  await page.getByRole('button', { name: 'Organize bots', exact: true }).click();
  await page.getByRole('link', { name: 'All bots', exact: true }).click();
  const panel = page.locator('.bt-root');
  await panel.getByRole('button', { name: /^Release Scout/ }).click();
  await panel.getByRole('tab', { name: 'Settings' }).click();
  const name = panel.getByLabel('Name', { exact: true });
  await name.fill('Draft name');
  await panel.getByText('Add a bot host', { exact: true }).click();
  const trigger = panel.getByRole('button', { name: /Lab Cloud.*Connect/ });
  await trigger.click();
  const dialog = page.getByRole('dialog', {name:'Lab Cloud'});
  await dialog.getByRole('button', {name:'Reconnect lab'}).click();
  await expect(dialog.getByText('Connected to Lab Cloud')).toBeVisible();
  await dialog.getByRole('button',{name:'Done'}).click();
  await expect(trigger).toBeFocused();
  await expect(name).toHaveValue('Draft name');
  await panel.getByRole('button', {name:/SSH machine/}).click();
  await expect(page.getByRole('tab',{name:'SSH',exact:true})).toHaveAttribute('aria-selected','true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(name).toHaveValue('Draft name');
});
