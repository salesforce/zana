import { mkdirSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginAppEntry } from '@zana-ai/zcc-domain/product';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';

/**
 * H7 dev harness (macOS Seatbelt, Linux bubblewrap). Starts the built app with `pluginSandbox: 'enforce'`, installs every shipped plugin
 * that runs a server worker, reloads each one, and reports what broke.
 *
 * Seatbelt denials from profile-wrapped processes do not reach the unified log on managed machines (verified with
 * plain `ls` under a deny profile: EPERM, no log entry), so this is behavioral: a plugin that needs a path the profile
 * withholds degrades, or logs EPERM/EACCES from its worker (stderr is inherited by the app). The report lists
 * plugins that are not running, EPERM-style stderr grouped by plugin, and the denials the in-worker shim reported
 * (it sees errors a plugin catches and ignores). It goes in the PR body.
 *
 * It is also a gate (#1214 PR 7; the release workflow runs it against the packaged app via ZCC_E2E_EXECUTABLE_PATH):
 * it fails when any plugin is missing, did not install or reload, is not running after reload, runs in a mode other
 * than `enforced`, or reports a denial not listed in ACCEPTED_DENIALS. Blocked stderr stays report-only (the pattern is broad).
 */
// Linux needs bubblewrap and unprivileged user namespaces, which the Playwright CI container and Docker's default
// profile do not allow. Only the bare-runner CI job and the local `ZCC_E2E_DOCKER_USERNS=1` run opt in.
const linuxOptIn = process.env.ZCC_E2E_PLUGIN_SANDBOX_LINUX === '1';
test.skip(process.platform !== 'darwin' && !(process.platform === 'linux' && linuxOptIn),
  'macOS (Seatbelt) always; Linux (bubblewrap) only with ZCC_E2E_PLUGIN_SANDBOX_LINUX=1');

/** Reviewed denials a plugin may report under enforce, as plugin ids. Empty: add an id only with a written reason; never loosen the checks below. */
const ACCEPTED_DENIALS: ReadonlySet<string> = new Set<string>([]);

type Row = { id: string; status: string; statusDetail?: string | null; sandbox?: PluginAppEntry['sandbox'] };
const BLOCKED = /EPERM|EACCES|operation not permitted|permission denied|sandbox/i;

test('bundled plugin workers start and reload under the enforcing sandbox', async ({ home }, testInfo) => {
  test.setTimeout(420_000);
  // Plugins that run a server worker (the only thing the sandbox wraps). The id list comes from `plugins/*/server.{ts,mjs}`
  // under ZCC_E2E_APP_ROOT, else this checkout; it is not read from the packaged app's Resources. The app installs each id
  // from its own bundled catalog, so a plugin the packaging omits is reported as missing and fails the gate (intended).
  const source = process.env.ZCC_E2E_APP_ROOT ?? fileURLToPath(new URL('../', import.meta.url));
  const ids = readdirSync(join(source, 'plugins'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && ['server.ts', 'server.mjs'].some(file => existsSync(join(source, 'plugins', entry.name, file)))).map(entry => entry.name);
  const app = await launchApp(home, { env: {
    ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off', ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off'
  }, initialConfig: { sponsorPromptDismissed: true, pluginSandbox: 'enforce' } });
  let stderr = '';
  app.electron.process()?.stderr?.on('data', (chunk: Buffer | string) => { stderr = (stderr + String(chunk)).slice(-4 * 1024 * 1024); });
  try {
    const win = app.window;
    const list = (): Promise<Row[]> => win.evaluate(async () => (await (await fetch('/api/v1/plugin-apps')).json()).apps as Row[]);

    const installFailures: string[] = [];
    for (const id of ids) {
      const result = await win.evaluate(id => window.cc.extensions.install({ kind: 'bundled', id }), id) as { ok?: boolean; error?: string };
      if (!result?.ok) installFailures.push(`${id}: ${result?.error ?? 'install failed'}`);
    }

    // Bounded wait for the list to stop changing; never throws, so the report is written even when plugins stay unsettled.
    const settle = async (): Promise<Row[]> => {
      let previous = '', rows: Row[] = [];
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline) {
        rows = await list();
        const key = JSON.stringify(rows.map(row => [row.id, row.status]));
        if (key === previous && ids.every(id => rows.some(row => row.id === id))) break;
        previous = key;
        await win.waitForTimeout(3_000);
      }
      return rows;
    };
    const started = await settle();

    // Exercise: reloading restarts the worker, which re-reads the plugin and its dependencies under the profile.
    const reloadFailures: string[] = [];
    for (const id of ids) {
      const result = await win.evaluate(id => window.cc.pluginApps.reload(id), id) as { ok?: boolean; error?: string };
      if (!result?.ok) reloadFailures.push(`${id}: ${result?.error ?? 'reload failed'}`);
    }
    const reloaded = await settle();

    // Stderr from the workers, grouped by the `[plugin:<id>]` tag when a line carries one.
    const blocked = new Map<string, { plugin: string; message: string; count: number }>();
    for (const line of stderr.split('\n').filter(line => BLOCKED.test(line))) {
      const plugin = /\[plugin:([^\]]+)\]/.exec(line)?.[1] ?? 'unattributed';
      const message = line.replace(/\[plugin:[^\]]+\]\s*/, '').replace(/\d{2,}/g, 'N').trim().slice(0, 240);
      const key = `${plugin}\0${message}`;
      const row = blocked.get(key);
      if (row) row.count++; else blocked.set(key, { plugin, message, count: 1 });
    }

    const notRunning = (rows: Row[]) => rows.filter(row => row.status !== 'running').map(row => ({ id: row.id, status: row.status, detail: row.statusDetail ?? null }));
    const enforced = reloaded.filter(row => row.sandbox?.mode === 'enforced');
    const report = {
      plugins: reloaded.length, runningAtStart: started.filter(row => row.status === 'running').length,
      runningAfterReload: reloaded.filter(row => row.status === 'running').length, enforced: enforced.length,
      sandboxModes: [...new Set(reloaded.map(row => row.sandbox?.mode ?? 'none'))],
      notRunningAtStart: notRunning(started), notRunningAfterReload: notRunning(reloaded),
      installFailures, reloadFailures, missing: ids.filter(id => !reloaded.some(row => row.id === id)),
      // The in-worker shim sees EPERM/EACCES/EROFS even when the plugin catches it (#1214 PR 4). EACCES may be a file mode, so these are possible denials.
      denials: reloaded.filter(row => row.sandbox?.denials?.total).map(row => ({ id: row.id, total: row.sandbox!.denials!.total, samples: row.sandbox!.denials!.samples })),
      blockedStderr: [...blocked.values()].sort((a, b) => b.count - a.count).slice(0, 60),
      // Workers that exit before logging anything matching BLOCKED (bubblewrap's own `bwrap: ...` setup errors) otherwise leave only "Plugin worker exited".
      bwrapStderr: [...new Set(stderr.split('\n').filter(line => /^bwrap:/.test(line.trim())).map(line => line.trim().slice(0, 240)))].slice(0, 20)
    };
    mkdirSync(testInfo.outputDir, { recursive: true });
    const file = join(testInfo.outputDir, 'sandbox-report.json');
    writeFileSync(file, JSON.stringify(report, null, 2));
    await testInfo.attach('sandbox-report', { path: file, contentType: 'application/json' });
    console.log(`sandbox harness: ${report.runningAfterReload}/${report.plugins} running after reload (${report.runningAtStart} at start), ${report.enforced} enforced, ${report.blockedStderr.length} distinct blocked-stderr lines, ${report.denials.length} plugins with reported denials -> ${file}`);

    // The profile must actually have been applied; a silent `off` would make the report meaningless.
    expect(enforced.length).toBeGreaterThan(0);
    // Gate: every shipped plugin starts, reloads and stays confined with no unexpected denial. Each field is checked separately so a failure names the cause.
    expect(report.missing, 'plugins shipped in the checkout but absent from the app').toEqual([]);
    expect(report.installFailures, 'install failures').toEqual([]);
    expect(report.reloadFailures, 'reload failures').toEqual([]);
    expect(report.notRunningAfterReload, 'plugins not running after reload').toEqual([]);
    expect(reloaded.filter(row => row.sandbox?.mode !== 'enforced').map(row => `${row.id}: ${row.sandbox?.mode ?? 'none'}`), 'plugins not enforced').toEqual([]);
    expect(report.denials.filter(row => !ACCEPTED_DENIALS.has(row.id)), 'unexpected denials').toEqual([]);
  } finally { await closeApp(app.electron); }
});
