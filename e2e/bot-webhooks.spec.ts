import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from './fixtures/app.js';

const exec = promisify(execFile);
const fixtureDir = mkdtempSync(join(tmpdir(), 'zcc-webhook-e2e-'));
const assistant = join(fixtureDir, 'assistant');
writeFileSync(assistant, "#!/usr/bin/env node\nconsole.log(process.argv.includes('--version') ? '2.1.220' : 'Release v2.8 is ready.');\n", { mode: 0o700 });
test.afterAll(() => rmSync(fixtureDir, { force: true, recursive: true }));
test.use({
  initialConfig: { sponsorPromptDismissed: true, claudeBinary: assistant, defaultHarness: 'claude', defaultThreadProviderId: 'fake' },
  launchEnv: { ZCC_FAKE_PROVIDER: '1' }
});

test('a bot webhook accepts authenticated input and runs one report through the built desktop', async ({ app, home }) => {
  const page = app.window;
  await expect(page.getByRole('button', { name: 'Organize bots', exact: true })).toBeVisible({ timeout: 45_000 });
  const cli = resolve(process.env.ZCC_E2E_APP_ROOT ?? '.', 'packages/cli/dist/bin/zcc');
  const run = (args: string[]) => exec(process.execPath, [cli, ...args], {
    cwd: home, timeout: 30_000,
    env: {
      ...process.env, HOME: home, ZCC_DATA_DIR: join(home, '.zcc'), ZCC_SERVER_URL: new URL(page.url()).origin,
      ZCC_SESSION_ID: undefined, ZCC_SESSION_TOKEN: undefined, ZCC_THREAD_ID: undefined, BB_THREAD_ID: undefined,
      ZCC_PROJECT_ID: undefined, BB_PROJECT_ID: undefined, ZCC_SKIP_PLUGIN_NPM: '1'
    }
  });
  await run(['bots', 'create', 'Release Scout']);
  const { stdout } = await run([
    'bots', 'webhook', 'add', 'release-scout', '--name', 'Release summary', '--fields', 'release.tag_name',
    '--event', 'release', '--prompt', 'Report the release.', '--json'
  ]);
  const { url, secret } = JSON.parse(stdout) as { url: string; secret: string };

  await page.getByRole('button', { name: 'Organize bots', exact: true }).click();
  await page.getByRole('dialog', { name: 'Organize bots' }).getByRole('link', { name: 'All bots', exact: true }).click();
  const panel = page.locator('.bt-root');
  await panel.getByRole('button', { name: /^Release Scout/ }).click();
  const routine = panel.getByRole('group', { name: 'Release summary', exact: true });
  await expect(routine).toBeVisible();
  await routine.getByRole('button', { name: 'Setup', exact: true }).click();
  await expect(routine.getByRole('textbox', { name: 'Webhook URL', exact: true })).toHaveValue(url);
  await routine.getByText('Recent deliveries', { exact: true }).click();

  const deliver = (id: string, testOnly = false) => page.request.post(url + (testOnly ? '&test=1' : ''), {
    headers: { authorization: `Bearer ${secret}`, 'idempotency-key': id },
    data: { event: 'release', release: { tag_name: 'v2.8' }, discarded: 'do not report' }
  });
  const ping = await deliver('setup-1', true);
  expect(ping.status()).toBe(202);
  expect(await ping.json()).toMatchObject({ status: 'test' });
  await expect(routine.getByText(/setup-1.*Test received/)).toBeVisible();

  const accepted = await deliver('release-v28');
  expect(accepted.status()).toBe(202);
  const receipt = await accepted.json();
  expect(receipt).toMatchObject({ status: 'queued', duplicate: false });
  expect(await (await deliver('release-v28')).json()).toMatchObject({ id: receipt.id, duplicate: true });
  await expect(routine.getByText(/release-v28.*Completed/)).toBeVisible({ timeout: 45_000 });
  await expect(routine.getByText(/release-v28.*Completed/)).toHaveCount(1);

  await routine.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(routine.getByText(/Webhook.*Paused/)).toBeVisible();
  expect((await deliver('release-v29')).status()).toBe(409);
});
