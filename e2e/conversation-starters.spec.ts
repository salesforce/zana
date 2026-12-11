/**
 * Conversation starters: a real in-process plugin registers starters with
 * `zcc.ui.registerStarter`; the server evaluates them and Basic Home shows a
 * live card plus chips under the composer. Picking one fills the draft and
 * never sends.
 */
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { test, expect } from './fixtures/app.js';
import { selectTitlebarControl } from './fixtures/titlebar-controls.js';

const exec = promisify(execFile);
test.use({ initialConfig: { sponsorPromptDismissed: true, pluginFolderInstallEnabled: true } });

const PROMPT = 'Summarize the E2E review queue for me.';
const STARTER_PLUGIN = {
  repoName: 'starter-sample',
  files: {
    'package.json': JSON.stringify({
      name: 'starter-sample',
      version: '1.0.0',
      type: 'module',
      engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
      zcc: { name: 'starter-sample', description: 'Conversation starter E2E fixture', branding: { icon: 'Sparkles' }, server: './server.mjs' }
    }, null, 2),
    'server.mjs': `export default function plugin(zcc) {
  zcc.ui.registerStarter({
    id: 'queue', title: 'Catch up on the E2E queue', prompt: ${JSON.stringify(PROMPT)},
    icon: 'GitPullRequest', sources: ['E2E'], order: 1,
    signal: () => ({ value: '7', label: 'reviews waiting on you', attention: true })
  });
  zcc.ui.registerStarter({ id: 'plain', title: 'E2E plain starter', prompt: 'Plain prompt.', order: 2 });
  zcc.ui.registerStarter({ id: 'hidden', title: 'E2E hidden starter', prompt: 'Never shown.', available: () => false });
}
`
  }
};

test.describe('conversation starters', () => {
  test('a plugin starter shows a live card on Basic Home and fills the draft without sending', async ({ app, home }, testInfo) => {
    test.setTimeout(180_000);
    const page = app.window;
    const source = join(home, STARTER_PLUGIN.repoName);
    mkdirSync(source, { recursive: true });
    for (const [name, body] of Object.entries(STARTER_PLUGIN.files)) writeFileSync(join(source, name), body);
    const shippedCli = await app.electron.evaluate(({ app }) => app.isPackaged ? `${process.resourcesPath}/zcc-cli/bin/zcc` : null);
    const copiedCli = join(home, 'cli');
    if (!shippedCli) cpSync(resolve(process.env.ZCC_E2E_APP_ROOT ?? '.', 'packages/cli/dist'), copiedCli, { recursive: true, dereference: true });
    const cli = shippedCli ?? join(copiedCli, 'bin/zcc');
    expect(existsSync(cli)).toBe(true);
    const env = {
      ...process.env, HOME: home, ZCC_DATA_DIR: join(home, '.zcc'),
      ZCC_SERVER_URL: new URL(page.url()).origin,
      ZCC_SESSION_ID: undefined, ZCC_SESSION_TOKEN: undefined, ZCC_SKIP_PLUGIN_NPM: '1', NODE_PATH: ''
    };
    const installed = await exec(process.execPath, [cli, 'plugin', 'install', source], { cwd: source, env, timeout: 120_000 })
      .then(() => ({ code: 0, stderr: '' }), (error: { code?: number; stderr?: string }) => ({ code: error.code ?? 1, stderr: error.stderr ?? String(error) }));
    expect(installed.code, installed.stderr).toBe(0);

    await expect.poll(async () => page.evaluate(async () => {
      const response = await fetch('/api/v1/starters?projectId=not-a-project');
      const body = await response.json() as { starters: Array<{ key: string; signal: { value: string } | null }> };
      return body.starters.filter(row => row.key.startsWith('starter-sample:')).map(row => `${row.key}=${row.signal?.value ?? '-'}`);
    }), { timeout: 30_000 }).toEqual(['starter-sample:queue=7', 'starter-sample:plain=-']);

    await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
    await page.evaluate(() => { history.pushState({}, '', '/'); dispatchEvent(new PopStateEvent('popstate')); });

    const starters = page.getByRole('region', { name: 'Conversation starters' });
    const card = starters.getByRole('button', { name: /Catch up on the E2E queue/ });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText('7');
    await expect(card).toContainText('reviews waiting on you');
    await expect(starters.getByRole('img', { name: 'Needs you' })).toBeVisible();
    await expect(starters.getByRole('button', { name: 'E2E plain starter' })).toBeVisible();
    await expect(starters.getByRole('button', { name: 'Plan my day' })).toBeVisible();
    await expect(starters.getByText('E2E hidden starter')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('conversation-starters.png') });

    const threadsBefore = await page.evaluate(async () => (await (await fetch('/api/v1/threads')).json() as { threads?: unknown[] }).threads?.length ?? 0);
    await card.click();
    const editor = page.locator('.thread-command-editor').first();
    await expect(editor).toContainText(PROMPT);
    await expect(editor).toBeFocused();
    await expect(starters).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe('/');
    const threadsAfter = await page.evaluate(async () => (await (await fetch('/api/v1/threads')).json() as { threads?: unknown[] }).threads?.length ?? 0);
    expect(threadsAfter).toBe(threadsBefore);
  });
});
