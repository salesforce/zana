import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';

// Real Electron production boundary for the bundled pnpm: `npm:` registry installs spawn the
// bundled pnpm.mjs with ELECTRON_RUN_AS_NODE=1 from Electron main. The registry metadata is
// padded past the historical 8192-byte pipe-truncation boundary.
test('npm: plugin install runs the bundled pnpm in built Electron, records integrity and skips scripts', async ({ home }) => {
  test.setTimeout(240_000);
  const name = 'zcc-plugin-pnpm-runtime';
  const pkgDir = join(home, 'npm-pkg', 'package');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name, version: '1.0.0',
    // Would drop a marker beside the package if the install ran lifecycle scripts.
    scripts: { postinstall: 'node -e "require(\'fs\').writeFileSync(\'postinstall-ran\',\'1\')"' },
    zcc: { name: 'Pnpm Runtime', description: 'Registry install fixture', branding: { icon: 'Puzzle' }, server: './server.mjs' }
  }));
  writeFileSync(join(pkgDir, 'server.mjs'), "export default zcc => { zcc.rpc.method('ping', () => 'pong'); };");
  const tarPath = join(home, 'npm-pkg', 'package.tgz');
  execFileSync('tar', ['-czf', tarPath, '-C', join(home, 'npm-pkg'), 'package']);
  const tarball = readFileSync(tarPath);
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  let registryUrl = '';
  const requests: string[] = [];
  const registry = createServer((req, res) => {
    requests.push(req.url ?? '');
    if (req.url === '/package.tgz') { res.setHeader('content-type', 'application/octet-stream'); res.end(tarball); return; }
    if (req.url?.startsWith(`/${name}`)) {
      const base = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
      const versions: Record<string, unknown> = {};
      const time: Record<string, string> = { '1.0.0': '2020-01-01T00:00:00.000Z' };
      // Extra old versions push the metadata response well beyond 8192 bytes.
      for (let i = 0; i < 120; i++) { time[`0.0.${i}`] = '2019-01-01T00:00:00.000Z'; versions[`0.0.${i}`] = { name, version: `0.0.${i}`, description: 'x'.repeat(100), dist: { tarball: `${registryUrl}/missing.tgz`, integrity: 'sha512-AAAA' } }; }
      versions['1.0.0'] = { ...base, dist: { tarball: `${registryUrl}/package.tgz`, integrity } };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ name, 'dist-tags': { latest: '1.0.0' }, time, versions }));
      return;
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise<void>(resolve => registry.listen(0, '127.0.0.1', resolve));
  registryUrl = `http://127.0.0.1:${(registry.address() as { port: number }).port}`;
  const app = await launchApp(home, {
    initialConfig: { sponsorPromptDismissed: true },
    env: { ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off', ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off',
      ZCC_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD: '0', npm_config_registry: registryUrl }
  });
  try {
    const win = app.window;
    const ok = await win.evaluate(spec => window.cc.extensions.install({ kind: 'npm', spec }), `${name}@1.0.0`);
    expect(ok, JSON.stringify(ok)).toMatchObject({ ok: true });
    expect(await win.evaluate(id => window.cc.pluginApps.callRpc(id, 'ping'), 'pnpm-runtime')).toBe('pong');

    const installed = JSON.parse(readFileSync(join(home, '.zcc/plugins/installed.json'), 'utf8')).plugins as Array<Record<string, unknown>>;
    const row = installed.find(entry => entry.id === 'pnpm-runtime');
    expect(row).toMatchObject({ npmResolvedVersion: '1.0.0', npmIntegrity: integrity });
    // Scripts must not have run anywhere under the plugin's install root.
    const root = String(row!.rootDir);
    expect(existsSync(join(root, 'postinstall-ran'))).toBe(false);
    expect(readdirSync(root)).not.toContain('postinstall-ran');
    expect(requests.some(url => url === '/package.tgz')).toBe(true);

    // Failure path: an unpublished version surfaces an error naming the version, not a hang or a JS stack trace.
    const bad = await win.evaluate(spec => window.cc.extensions.install({ kind: 'npm', spec }), `${name}@9.9.9`);
    expect(bad).toMatchObject({ ok: false });
    const text = JSON.stringify(bad);
    expect(text).toContain('9.9.9');
    expect(text).not.toContain('\\u001b');
    expect(text).not.toMatch(/WARN/);
    expect(text).not.toMatch(/\.mjs:\d+|\n\s+at (Object|async|Module|node:)/);
    console.log(`[plugin-pnpm-runtime] failure payload: ${text.slice(0, 400)}`);
  } finally {
    await closeApp(app.electron);
    registry.closeAllConnections();
    await new Promise<void>(resolve => registry.close(() => resolve()));
  }
});
