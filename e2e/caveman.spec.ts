import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { test, expect } from './fixtures/app.js';

test.use({ initialConfig: { sponsorPromptDismissed: true }, launchEnv: { ZCC_FAKE_PROVIDER: '1' } });
test('Caveman installs off and persists the Project mode in built Electron', async ({ app, home }) => {
  test.setTimeout(120000);
  const win = app.window;
  const dir = join(home, 'Caveman pilot');
  mkdirSync(dir, { recursive: true });
  const projectId = await win.evaluate(async (path) => {
    const p = await window.cc.projects.add(path);
    if (!p.ok) throw Error(p.message);
    return p.value.id;
  }, dir);
  const cli =
    (await app.electron.evaluate(({ app }) =>
      app.isPackaged ? process.resourcesPath + '/zcc-cli/bin/zcc' : null,
    )) ?? resolve(process.env.ZCC_E2E_APP_ROOT ?? '.', 'packages/cli/dist/bin/zcc');
  const env = {
    ...process.env,
    HOME: home,
    ZCC_DATA_DIR: join(home, '.zcc'),
    ZCC_SERVER_URL: new URL(win.url()).origin,
    ZCC_PROJECT_ID: projectId,
    ZCC_THREAD_ID: undefined,
    BB_THREAD_ID: undefined,
    ZCC_SESSION_ID: undefined,
    ZCC_SESSION_TOKEN: undefined,
  };
  const run = (args: string[], input = '') =>
    new Promise<string>((ok, fail) => {
      const child = execFile(
        process.execPath,
        [cli, 'caveman', ...args, '--json'],
        {
          cwd: dir,
          timeout: 30000,
          env,
        },
        (error, out, err) => (error ? fail(Error(err)) : ok(out)),
      );
      child.stdin?.end(input);
    });
  expect(
    await win.evaluate(() => window.cc.extensions.install({ kind: 'bundled', id: 'caveman' })),
  ).toMatchObject({ ok: true });
  await expect
    .poll(
      () => win.evaluate(async () => (await window.cc.pluginApps.list()).find((row) => row.id === 'caveman')),
      { timeout: 60000 },
    )
    .toMatchObject({ enabled: true, status: 'running' });
  await win.evaluate(() => {
    history.pushState({}, '', '/settings/plugins/caveman');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await win.getByRole('button', { name: 'Project', exact: true }).click();
  await win.getByRole('option', { name: 'Caveman pilot' }).click();
  const picker = win.getByRole('button', { name: 'Caveman mode' });
  await expect(picker).toContainText('Off');
  await win.getByText('Measurement details', { exact: true }).click();
  await expect(win.getByText(/Reported tool bytes/)).toContainText('0 of 0 observed calls');
  await expect(win.getByRole('button', { name: 'Clear history' })).toBeDisabled();
  await expect(win.getByRole('region', { name: 'Tool activity' })).toHaveCount(0);
  for (const mode of ['Compact', 'Off']) {
    await picker.click();
    await win.getByRole('option', { name: mode, exact: true }).click();
    await expect(picker).toContainText(mode);
    await win.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(picker).toBeEnabled();
    await expect(picker).toContainText(mode);
    if (mode === 'Compact') {
      const preview = win.getByLabel('Output preview');
      await expect(preview).toContainText('FAIL session.test.ts:42');
      await win.getByRole('button', { name: 'Original', exact: true }).click();
      await expect(preview).toContainText('PASS parser-54.test.ts');
      await win.getByRole('button', { name: 'Summary', exact: true }).click();
      await expect(preview).not.toContainText('PASS parser-54.test.ts');
      const big =
        'PASS test with unicode ✓ and text\n'.repeat(1100) +
        'FAIL worker.test.ts:22\nexpected 2 received 1\n';
      const result = JSON.parse(await run(['compact', 'tests', '--zcc-stdin'], big));
      expect(result.compacted).toBe(true);
      expect(result.text).toContain('FAIL worker.test.ts:22');
      expect(result.text.length).toBeLessThan(1000);
      let offset = 0,
        original = '';
      do {
        const page = JSON.parse(await run(['show', result.reference, String(offset)]));
        original += page.text;
        offset = page.next;
      } while (offset !== null && original.length <= big.length);
      expect(original === big).toBe(true);
      const excerpt = JSON.parse(await run(['show', result.reference, '--lines', '1101-1102']));
      expect(excerpt.text).toBe('FAIL worker.test.ts:22\nexpected 2 received 1\n');
      await win.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(win.getByText(/1 of 1 piped results shortened/)).toBeVisible();
      if (process.platform !== 'win32') {
        const status = await new Promise<number | string | null | undefined>((ok, fail) => {
          execFile(
            '/bin/bash',
            [
              '-c',
              'set -o pipefail; (echo FAIL >&2; exit 17) 2>&1 | "$1" "$2" caveman compact tests --zcc-stdin',
              'test',
              process.execPath,
              cli,
            ],
            { cwd: dir, env, timeout: 30000 },
            (error, stdout, stderr) => {
              if (stdout.trim() !== 'FAIL') fail(Error('Missing diagnostic ' + stderr));
              else ok(error?.code);
            },
          );
        });
        expect(status).toBe(17);
      }
    }
  }
});
