import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultCloneGit, defaultGitPluginChanged, defaultSpawnNpm, ensureDir } from './plugin-process.js';
import { pnpmLockIntegrity } from './pnpm-lock-integrity.js';

const roots: string[] = [];
function root() { const dir = mkdtempSync(join(tmpdir(), 'plugin-git-')); roots.push(dir); return dir; }
function repository() {
  const dir = root();
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, timeout: 5000, stdio: 'pipe' }).toString().trim();
  git(['init', '-b', 'main']); writeFileSync(join(dir, 'fixture'), 'first'); git(['add', '.']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'first']);
  const first = git(['rev-parse', 'HEAD']); git(['-c', 'tag.gpgsign=false', 'tag', 'v1.0.0']); // a global tag.gpgsign would open an editor
  writeFileSync(join(dir, 'fixture'), 'second'); git(['add', '.']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'second']);
  return { url: pathToFileURL(dir).href, first, head: git(['rev-parse', 'HEAD']) };
}
afterEach(() => roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));
describe('plugin source materialization commands', () => {
  it('records branch and tag identity and fetches an exact non-HEAD commit', async () => {
    const repo = repository();
    expect(await defaultCloneGit(repo.url, join(root(), 'head'), 'HEAD')).toEqual({ commit: repo.head, refKind: 'branch' });
    expect(await defaultCloneGit(repo.url, join(root(), 'branch'), 'ref:main')).toEqual({ commit: repo.head, refKind: 'branch' });
    expect(await defaultCloneGit(repo.url, join(root(), 'tag'), 'v1.0.0')).toEqual({ commit: repo.first, refKind: 'tag' });
    expect(await defaultCloneGit(repo.url, join(root(), 'sha'), `commit:${repo.first}`)).toEqual({ commit: repo.first, refKind: 'commit' });
    expect(await defaultCloneGit(repo.url, join(root(), 'bare-sha'), repo.first)).toEqual({ commit: repo.first, refKind: 'commit' });
  });
  it('rejects unresolved ranges, invalid commits, missing refs and fetch failures', async () => {
    const repo = repository();
    await expect(defaultCloneGit(repo.url, join(root(), 'range'), 'semver:^1')).rejects.toThrow(/resolved/);
    await expect(defaultCloneGit(repo.url, join(root(), 'invalid'), 'commit:bad-option')).rejects.toThrow(/Invalid/);
    await expect(defaultCloneGit(repo.url, join(root(), 'missing'), 'missing')).rejects.toThrow(/clone failed/);
    await expect(defaultCloneGit(repo.url, join(root(), 'missing-sha'), `commit:${'f'.repeat(40)}`)).rejects.toThrow(/materialize/);
  });
  it('resolves the bundled pnpm JavaScript entry without shell pnpm and creates its cwd', async () => {
    const cwd = join(root(), 'npm');
    const result = await defaultSpawnNpm(['--version'], cwd);
    expect(result.code, result.stderr).toBe(0); expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/); expect(existsSync(cwd)).toBe(true);
    const dir = join(root(), 'existing'); ensureDir(dir); ensureDir(dir); expect(existsSync(dir)).toBe(true);
  });
  it('installs a registry package with scripts disabled and records its tarball integrity in pnpm-lock.yaml', async () => {
    const pkg = root();
    const tarballs = new Map<string, { data: Buffer; integrity: string }>();
    for (const version of ['1.0.0', '1.1.0']) {
      mkdirSync(join(pkg, version, 'package'), { recursive: true });
      writeFileSync(join(pkg, version, 'package/package.json'), JSON.stringify({
        name: 'zcc-plugin-fixture', version, scripts: { postinstall: 'node -e "require(\'fs\').writeFileSync(\'ran\',\'1\')"' }
      }));
      execFileSync('tar', ['-czf', `${version}.tgz`, 'package'], { cwd: join(pkg, version) });
      const data = readFileSync(join(pkg, version, `${version}.tgz`));
      tarballs.set(version, { data, integrity: `sha512-${createHash('sha512').update(data).digest('base64')}` });
    }
    const registry = createServer((req, res) => {
      const tarball = /\/(\d+\.\d+\.\d+)\.tgz$/.exec(req.url ?? '')?.[1];
      if (tarball) { res.setHeader('content-type', 'application/octet-stream'); res.end(tarballs.get(tarball)!.data); return; }
      const port = (registry.address() as { port: number }).port;
      res.setHeader('content-type', 'application/json');
      // 1.1.0 was "published" a minute ago: pnpm 11's default 24h cooldown would skip it.
      res.end(JSON.stringify({ name: 'zcc-plugin-fixture', 'dist-tags': { latest: '1.1.0' },
        time: { '1.0.0': '2020-01-01T00:00:00.000Z', '1.1.0': new Date(Date.now() - 60_000).toISOString() },
        versions: Object.fromEntries([...tarballs].map(([version, { integrity }]) => [version, {
          name: 'zcc-plugin-fixture', version, dist: { integrity, tarball: `http://127.0.0.1:${port}/${version}.tgz` }
        }])) }));
    });
    await new Promise<void>(resolve => registry.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(registry.address() as { port: number }).port}`;
    const dest = realpathSync(root());
    try {
      writeFileSync(join(dest, 'package.json'), '{"name":"zcc-plugin-install","private":true}');
      const result = await defaultSpawnNpm(['add', 'zcc-plugin-fixture@^1.0.0', '--ignore-scripts', '--save-exact', '--dir', dest, '--registry', url], dest);
      expect(result.code, result.stderr || result.stdout).toBe(0);
      const installed = JSON.parse(readFileSync(join(dest, 'node_modules/zcc-plugin-fixture/package.json'), 'utf8')) as { version: string };
      expect(installed.version).toBe('1.1.0'); // the version `view` reports, not an older "mature" one
      expect(existsSync(join(dest, 'node_modules/zcc-plugin-fixture/ran'))).toBe(false);
      expect(pnpmLockIntegrity(readFileSync(join(dest, 'pnpm-lock.yaml'), 'utf8'), 'zcc-plugin-fixture', '1.1.0')).toBe(tarballs.get('1.1.0')!.integrity);
      const failed = await defaultSpawnNpm(['add', 'zcc-plugin-fixture@9.9.9', '--ignore-scripts', '--dir', dest, '--registry', url], dest);
      expect(failed.code).not.toBe(0);
      expect(`${failed.stderr}${failed.stdout}`).not.toContain('\u001b');
    } finally { registry.closeAllConnections(); registry.close(); }
  }, 60_000);
  it('honours the npm_config_registry environment variable that pnpm itself ignores', async () => {
    const previous = process.env.npm_config_registry;
    process.env.npm_config_registry = 'https://registry.example.test/';
    try {
      const result = await defaultSpawnNpm(['config', 'get', 'registry'], root());
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe('https://registry.example.test/');
    } finally { if (previous === undefined) delete process.env.npm_config_registry; else process.env.npm_config_registry = previous; }
  });
  it('reports pnpm\'s own error text when the caller forces colour on', async () => {
    const saved = { force: process.env.FORCE_COLOR, none: process.env.NO_COLOR };
    process.env.FORCE_COLOR = '1'; process.env.NO_COLOR = '1';
    try {
      const result = await defaultSpawnNpm(['add', 'zcc-plugin-fixture@9.9.9', '--dir', root(), '--registry', 'http://127.0.0.1:9'], root());
      const text = `${result.stderr}${result.stdout}`;
      expect(result.code).not.toBe(0);
      expect(text).not.toContain('\u001b');
      expect(text).not.toMatch(/NO_COLOR/);
    } finally {
      if (saved.force === undefined) delete process.env.FORCE_COLOR; else process.env.FORCE_COLOR = saved.force;
      if (saved.none === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = saved.none;
    }
  });
  it('requires fresh npm metadata and reports an offline registry instead of cached success', async () => {
    const registry = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ name: 'zcc-plugin-fixture', 'dist-tags': { latest: '1.1.0' }, versions: {
        '1.1.0': { name: 'zcc-plugin-fixture', version: '1.1.0', dist: { integrity: 'sha512-fixture' } }
      } }));
    });
    await new Promise<void>(resolve => registry.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(registry.address() as { port: number }).port}`;
    const cwd = root();
    try {
      const args = ['view', 'zcc-plugin-fixture@*', 'version', 'dist.integrity', '--json', '--registry', url];
      const result = await defaultSpawnNpm(args, cwd);
      expect(result.code, result.stderr).toBe(0); expect(JSON.parse(result.stdout)).toMatchObject({ version: '1.1.0' });
      registry.closeAllConnections(); await new Promise<void>(resolve => registry.close(() => resolve()));
      expect((await defaultSpawnNpm(args, cwd)).code).not.toBe(0);
    } finally { registry.closeAllConnections(); registry.close(); }
  });
});

it('compares only the selected plugin and shared build inputs across real Git commits', async () => {
  const dir=root();
  const git=(args:string[])=>execFileSync('git',args,{cwd:dir,stdio:'pipe'}).toString().trim();
  git(['init','-b','main']);
  const commit=(path:string,text:string)=>{writeFileSync(join(dir,path),text);git(['add','.']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m',text]);return git(['rev-parse','HEAD']);};
  mkdirSync(join(dir,'plugins/selected'),{recursive:true}); mkdirSync(join(dir,'plugins/sibling'),{recursive:true});
  const first=commit('plugins/selected/server.ts','one');
  const sibling=commit('plugins/sibling/server.ts','two');
  const own=commit('plugins/selected/server.ts','three');
  const shared=commit('package.json','{}');
  const url=pathToFileURL(dir).href;
  expect(await defaultGitPluginChanged(url,'plugins/selected',first,sibling)).toBe(false);
  expect(await defaultGitPluginChanged(url,'plugins/selected',sibling,own)).toBe(true);
  expect(await defaultGitPluginChanged(url,'plugins/selected',own,shared)).toBe(true);
  await expect(defaultGitPluginChanged(url,'../escape',first,shared)).rejects.toThrow(/Invalid/);
  await expect(defaultGitPluginChanged(url,'plugins/selected',first,'f'.repeat(40))).rejects.toThrow(/unavailable/);
});
