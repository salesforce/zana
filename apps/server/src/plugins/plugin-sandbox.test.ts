import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, statSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync, openSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginAppSnapshotSchema } from '@zana-ai/zcc-contracts/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  preparePluginDirectories, authorizeSpawnCommand, ancestorNodeModules, pluginWorkerStdio, SECCOMP_FD, buildBwrapArgs, buildPluginWorkerProfile, canonicalPath, collapseAsarPath, resolveSandboxDenyRoots, isSandboxAvailable, planPluginWorkerLaunch, probeBwrap, resetBwrapProbeCache, resolveSandboxGrants, declaresSandboxGrants, describeSandboxAccess, pluginSandboxEnforced, describeSandboxUnavailable, gateSpawnCommand,
  SANDBOX_EXEC, workerRuntimeReadRoots
} from './plugin-sandbox';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tmp = () => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-sandbox-'))); dirs.push(dir); return dir; };

/** Feeds `plan.seccomp` to bubblewrap the way the runtime does, but from a file: stdio index `SECCOMP_FD` is its read end. */
function seccompStdio(plan: { seccomp?: Buffer }, base: Array<'ignore' | 'pipe' | 'inherit' | 'ipc'>): Array<'ignore' | 'pipe' | 'inherit' | 'ipc' | number> {
  if (!plan.seccomp) return base;
  const file = join(tmp(), 'seccomp.bpf');
  writeFileSync(file, plan.seccomp);
  const padded: Array<'ignore' | 'pipe' | 'inherit' | 'ipc' | number> = [...base];
  while (padded.length < SECCOMP_FD) padded.push('ignore');
  padded[SECCOMP_FD] = openSync(file, 'r');
  return padded;
}

const spec = { pluginRoot: '/p/root', dataDir: '/p/data', homeDir: '/h', execPath: '/rt/node' };

// Path literals and the `/var` symlink are POSIX facts; `/var` canonicalises only on macOS.
describe.skipIf(process.platform === 'win32')('profile', () => {
  it('denies HOME reads and writes, re-allows the worker needs, and orders deny before allow', () => {
    const profile = buildPluginWorkerProfile({ ...spec, readRoots: ['/rt/lib'], denyReadRoots: ['/h/.zcc'] });
    const lines = profile.split('\n');
    expect(lines[0]).toBe('(version 1)');
    expect(lines[1]).toBe('(allow default)');
    const at = (text: string) => lines.indexOf(text);
    expect(at('(deny file-read-data (subpath "/h"))')).toBeGreaterThan(-1);
    // Later rules win, so every allow-back must follow the denies it overrides.
    expect(at('(allow file-read-data (subpath "/p/data"))')).toBeGreaterThan(at('(deny file-read-data (subpath "/h/.zcc"))'));
    expect(at('(deny file-read-data (subpath "/h/.zcc"))')).toBeGreaterThan(at('(deny file-read-data (subpath "/h"))'));
    expect(at('(allow file-read-data (subpath "/p/root"))')).toBeGreaterThan(-1);
    expect(at('(allow file-read-data (subpath "/rt/lib"))')).toBeGreaterThan(-1);
    expect(at('(allow file-write* (subpath "/p/data"))')).toBeGreaterThan(at('(deny file-write*)'));
    expect(at('(allow process-exec* (literal "/rt/node"))')).toBeGreaterThan(at('(deny process-exec*)'));
    expect(profile).toContain('(deny process-fork)');
    expect(profile).toContain('(deny process-info* (target others))');
    // Network is left open: plugins call plain fetch.
    expect(profile).not.toContain('network');
  });

  it('escapes quotes and backslashes in paths', () => {
    expect(buildPluginWorkerProfile({ ...spec, pluginRoot: '/p/"a\\b' })).toContain('(allow file-read-data (subpath "/p/\\"a\\\\b"))');
  });

  it('defaults HOME to the current user and treats missing paths as given', () => {
    expect(buildPluginWorkerProfile({ pluginRoot: '/p/root', dataDir: '/p/data', execPath: '/rt/node' })).toMatch(/\(deny file-read-data \(subpath "\/.+"\)\)/);
    expect(canonicalPath('/definitely/not/here')).toBe('/definitely/not/here');
  });

  it('canonicalises a symlinked path', () => {
    const dir = tmp();
    expect(canonicalPath(dir)).toBe(dir);
  });

  it.runIf(process.platform === 'darwin')('resolves the /var symlink', () => {
    expect(canonicalPath('/var')).toBe('/private/var');
  });

  it('canonicalises a path that does not exist yet through its nearest existing ancestor', () => {
    const dir = tmp();
    const link = join(dir, 'link');
    mkdirSync(join(dir, 'real'));
    symlinkSync(join(dir, 'real'), link);
    expect(canonicalPath(join(link, 'not', 'yet'))).toBe(join(dir, 'real', 'not', 'yet'));
    const profile = buildPluginWorkerProfile({ ...spec, dataDir: join(link, 'data') });
    expect(profile).toContain(`(allow file-write* (subpath "${join(dir, 'real', 'data')}"))`);
  });
});

describe.skipIf(process.platform === 'win32')('read roots', () => {
  it('finds each ancestor node_modules, nearest first', () => {
    const dir = tmp();
    mkdirSync(join(dir, 'a', 'b', 'node_modules'), { recursive: true });
    mkdirSync(join(dir, 'node_modules'));
    expect(ancestorNodeModules(join(dir, 'a', 'b', 'c')).slice(0, 2)).toEqual([join(dir, 'a', 'b', 'node_modules'), join(dir, 'node_modules')]);
  });

  it('stops at the filesystem root with an injected probe', () => {
    expect(ancestorNodeModules('/x/y', (path) => path === '/node_modules')).toEqual(['/node_modules']);
    expect(workerRuntimeReadRoots('/x/y/worker.js', ['/extra'], () => false)).toEqual(['/x/y', '/extra']);
  });
});

describe('availability and launch plan', () => {
  const base = { execPath: '/rt/node', execArgv: ['--max-old-space-size=384'], entry: '/w/worker.js', entryArgs: ['--flag'], spec: { pluginRoot: '/p/root', dataDir: '/p/data', homeDir: '/h' } };

  it('checks platform and the sandbox-exec binary', () => {
    expect(isSandboxAvailable({ platform: 'darwin', exists: (path) => path === SANDBOX_EXEC })).toBe(true);
    expect(isSandboxAvailable({ platform: 'darwin', exists: () => false })).toBe(false);
    expect(isSandboxAvailable({ platform: 'linux', exists: () => true })).toBe(false);
    expect(typeof isSandboxAvailable()).toBe('boolean');
  });

  it('is off and unchanged unless enforcement is requested', () => {
    expect(planPluginWorkerLaunch({ ...base, enforce: false })).toEqual({ command: '/rt/node', args: ['--max-old-space-size=384', '/w/worker.js', '--flag'], state: { mode: 'off' } });
  });

  it('reports an unsupported OS visibly and runs the worker unsandboxed', () => {
    const plan = planPluginWorkerLaunch({ ...base, enforce: true, probe: { platform: 'win32' } });
    expect(plan.state).toEqual({ mode: 'unavailable', reason: 'plugin sandbox is not supported on win32 yet' });
    expect(plan.command).toBe('/rt/node');
  });

  it('refuses on macOS when sandbox-exec is missing', () => {
    expect(() => planPluginWorkerLaunch({ ...base, enforce: true, probe: { platform: 'darwin', exists: () => false } })).toThrow('Plugin sandbox unavailable');
  });

  it('computes extra read roots only when the profile is built', () => {
    let calls = 0;
    const resolveReadRoots = () => { calls++; return ['/extra/root']; };
    planPluginWorkerLaunch({ ...base, enforce: false, resolveReadRoots });
    planPluginWorkerLaunch({ ...base, enforce: true, resolveReadRoots, probe: { platform: 'win32' } });
    expect(() => planPluginWorkerLaunch({ ...base, enforce: true, resolveReadRoots, probe: { platform: 'linux', bwrap: () => ({ ok: false, reason: 'no userns' }) } })).toThrow('no userns');
    expect(() => planPluginWorkerLaunch({ ...base, enforce: true, resolveReadRoots, probe: { platform: 'darwin', exists: () => false } })).toThrow();
    expect(calls).toBe(0);
    const plan = planPluginWorkerLaunch({ ...base, enforce: true, resolveReadRoots, probe: { platform: 'darwin', exists: () => true } });
    expect(calls).toBe(1);
    expect(plan.args[1]).toContain('(allow file-read-data (subpath "/extra/root"))');
  });

  it('wraps the worker in sandbox-exec on macOS', () => {
    const plan = planPluginWorkerLaunch({ ...base, enforce: true, probe: { platform: 'darwin', exists: () => true } });
    expect(plan.state).toEqual({ mode: 'enforced' });
    expect(plan.command).toBe(SANDBOX_EXEC);
    expect(plan.args.slice(0, 1)).toEqual(['-p']);
    expect(plan.args[1]).toContain('(allow process-exec* (literal "/rt/node"))');
    expect(plan.args.slice(2)).toEqual(['/rt/node', '--max-old-space-size=384', '/w/worker.js', '--flag']);
  });
});

// Real Seatbelt: the kernel must deny what the profile says. macOS only.
describe.runIf(process.platform === 'darwin' && existsSync(SANDBOX_EXEC))('enforcement under sandbox-exec', () => {
  it('lets the worker use its own dirs and denies HOME reads, writes elsewhere, exec and fork', () => {
    const root = tmp();
    const home = join(root, 'home'); const pluginRoot = join(home, 'plugin'); const dataDir = join(home, 'data'); const secret = join(home, 'secret.txt');
    mkdirSync(pluginRoot, { recursive: true }); mkdirSync(dataDir);
    writeFileSync(join(pluginRoot, 'a.txt'), 'plugin'); writeFileSync(join(dataDir, 'own.txt'), 'own'); writeFileSync(secret, 'secret');
    const outside = join(process.cwd(), `.sandbox-test-${process.pid}`);
    const script = `
      const fs = require('fs'), cp = require('child_process');
      const t = (f) => { try { return f() ?? 'ok'; } catch (e) { return e.code || 'ERR'; } };
      console.log(JSON.stringify({
        plugin: t(() => fs.readFileSync(${JSON.stringify(join(pluginRoot, 'a.txt'))}, 'utf8')),
        own: t(() => fs.readFileSync(${JSON.stringify(join(dataDir, 'own.txt'))}, 'utf8')),
        writeOwn: t(() => fs.writeFileSync(${JSON.stringify(join(dataDir, 'w.txt'))}, 'x')),
        secret: t(() => fs.readFileSync(${JSON.stringify(secret)}, 'utf8')),
        list: t(() => fs.readdirSync(${JSON.stringify(home)}).length),
        writeOutside: t(() => fs.writeFileSync(${JSON.stringify(outside)}, 'x')),
        exec: t(() => cp.execFileSync('/bin/echo', ['hi']).toString())
      }));`;
    const profile = buildPluginWorkerProfile({ pluginRoot, dataDir, homeDir: home, execPath: process.execPath, readRoots: [] });
    const run = spawnSync(SANDBOX_EXEC, ['-p', profile, process.execPath, '-e', script], { encoding: 'utf8' });
    try {
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout.trim().split('\n').at(-1)!)).toEqual({
        plugin: 'plugin', own: 'own', writeOwn: 'ok', secret: 'EPERM', list: 'EPERM', writeOutside: 'EPERM', exec: 'EPERM'
      });
      expect(existsSync(outside)).toBe(false);
    } finally { rmSync(outside, { force: true }); }
  });

  it('cannot read or rewrite the config file that holds pluginSandbox (server data dir is a deny root)', () => {
    const root = tmp();
    const home = join(root, 'home'); const pluginRoot = join(home, 'plugin'); const dataDir = join(home, 'data');
    // Outside the temp scratch the profile leaves writable, like the real data dir under the user's home.
    const serverData = join(process.cwd(), `.sandbox-test-cfg-${process.pid}`);
    mkdirSync(pluginRoot, { recursive: true }); mkdirSync(dataDir); mkdirSync(serverData, { recursive: true });
    const config = join(serverData, 'config.json');
    writeFileSync(config, '{"pluginSandbox":"enforce"}');
    const script = `
      const fs = require('fs');
      const t = (f) => { try { return f() ?? 'ok'; } catch (e) { return e.code || 'ERR'; } };
      console.log(JSON.stringify({
        read: t(() => fs.readFileSync(${JSON.stringify(config)}, 'utf8')),
        write: t(() => fs.writeFileSync(${JSON.stringify(config)}, '{"pluginSandbox":"off"}')),
        replace: t(() => { fs.writeFileSync(${JSON.stringify(config + '.tmp')}, '{}'); fs.renameSync(${JSON.stringify(config + '.tmp')}, ${JSON.stringify(config)}); })
      }));`;
    const profile = buildPluginWorkerProfile({ pluginRoot, dataDir, homeDir: home, execPath: process.execPath, readRoots: [], denyReadRoots: resolveSandboxDenyRoots({ ZCC_DATA_DIR: serverData }, home) });
    const run = spawnSync(SANDBOX_EXEC, ['-p', profile, process.execPath, '-e', script], { encoding: 'utf8' });
    try {
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout.trim().split('\n').at(-1)!)).toEqual({ read: 'EPERM', write: 'EPERM', replace: 'EPERM' });
      expect(readFileSync(config, 'utf8')).toBe('{"pluginSandbox":"enforce"}');
    } finally { rmSync(serverData, { recursive: true, force: true }); }
  });

  it('production deny roots include the config dir with and without the env overrides', () => {
    expect(resolveSandboxDenyRoots({}, '/h')).toEqual([join('/h', '.zcc')]);
    expect(resolveSandboxDenyRoots({ ZCC_DATA_DIR: '/d' }, '/h')).toEqual(['/d']);
    expect(resolveSandboxDenyRoots({ ZCC_DATA_DIR: '/d', ZCC_CENTER_DIR: '/c' }, '/h')).toEqual(['/d', '/c']);
    expect(resolveSandboxDenyRoots({ ZCC_CENTER_DIR: '/c' }, '/h')).toEqual(['/c']);
    expect(resolveSandboxDenyRoots({ ZCC_DATA_DIR: '  ' }, '/h')).toEqual([join('/h', '.zcc')]);
  });

  it('does not deny anything without the wrapper', () => {
    expect(execFileSync(process.execPath, ['-e', 'console.log(1)'], { encoding: 'utf8' }).trim()).toBe('1');
  });
});

// Linux bubblewrap. The argv and the states are pure and run everywhere; only the last block needs a working bwrap.
describe('bubblewrap argv', () => {
  const linuxSpec = { pluginRoot: '/p/root', dataDir: '/p/data', homeDir: '/h', execPath: '/rt/node', readRoots: ['/p/node_modules'], denyReadRoots: ['/srv/zcc', '/srv/token'] };
  const present = new Set(['/h', '/srv/zcc', '/srv/token']);
  const probe = { exists: (path: string) => present.has(path), isDirectory: (path: string) => path !== '/srv/token' };

  it('isolates pid and user, starts from a read-only root, and ends with the data dir the only writable bind', () => {
    const args = buildBwrapArgs(linuxSpec, probe);
    expect(args.slice(0, 4)).toEqual(['--unshare-user', '--unshare-pid', '--die-with-parent', '--new-session']);
    expect(args).not.toContain('--unshare-net');
    expect(args.join(' ')).toContain('--ro-bind / / --dev /dev --proc /proc --tmpfs /tmp');
    expect(args.slice(-3)).toEqual(['--bind-try', '/p/data', '/p/data']);
    expect(args.filter((arg) => arg === '--bind-try')).toHaveLength(1);
  });

  it('hides HOME and deny roots (a directory with a tmpfs, a file with /dev/null) before binding the allowed roots back', () => {
    const joined = buildBwrapArgs(linuxSpec, probe).join(' ');
    expect(joined).toContain('--tmpfs /h --tmpfs /srv/zcc --ro-bind /dev/null /srv/token --ro-bind-try /p/root /p/root');
    expect(joined).toContain('--ro-bind-try /rt /rt');
    expect(joined).toContain('--ro-bind-try /p/node_modules /p/node_modules');
  });

  it('binds the .asar archive, not a path inside it, which the kernel cannot see (packaged app read roots)', () => {
    const spec = { ...linuxSpec, readRoots: ['/app/resources/app.asar/out/main', '/app/resources/app.asar/node_modules/x', '/p/plain'] };
    const args = buildBwrapArgs(spec, probe);
    expect(args.join(' ')).not.toContain('.asar/');
    expect(args.filter((arg) => arg === '/app/resources/app.asar').length).toBe(4);
    expect(args.join(' ')).toContain('--ro-bind-try /p/plain /p/plain');
  });

  it('hides a deny root nested inside an allowed root again after the allowed roots are bound back', () => {
    const spec = { ...linuxSpec, denyReadRoots: ['/p/root/.secrets', '/srv/zcc'] };
    const args = buildBwrapArgs(spec, { exists: () => true, isDirectory: () => true });
    const rebind = args.indexOf('/p/root');
    const hides = args.map((arg, i) => (arg === '/p/root/.secrets' ? i : -1)).filter((i) => i >= 0);
    expect(hides).toHaveLength(2);
    expect(hides[1]).toBeGreaterThan(rebind);
    expect(args.slice(hides[1] - 1, hides[1] + 1)).toEqual(['--tmpfs', '/p/root/.secrets']);
    expect(args.filter((arg) => arg === '/srv/zcc')).toHaveLength(1);
    expect(args.slice(-3)).toEqual(['--bind-try', '/p/data', '/p/data']);
  });

  it('skips hiding paths that do not exist', () => {
    const joined = buildBwrapArgs(linuxSpec, { exists: () => false, isDirectory: () => true }).join(' ');
    expect(joined).not.toContain('--tmpfs /h');
    expect(joined).not.toContain('/dev/null');
  });

  it('decides file or directory from the real filesystem by default', () => {
    const home = tmp();
    const file = join(home, 'token');
    writeFileSync(file, 'x');
    const args = buildBwrapArgs({ ...linuxSpec, homeDir: home, denyReadRoots: [file, join(home, 'missing')] });
    expect(args.join(' ')).toContain(`--tmpfs ${home} --ro-bind /dev/null ${file} --ro-bind-try`);
    expect(args.join(' ')).not.toContain('missing');
  });
});

describe('bubblewrap launch plan', () => {
  const base = { execPath: '/rt/node', execArgv: ['--max-old-space-size=384'], entry: '/w/worker.js', entryArgs: ['--flag'], spec: { pluginRoot: '/p/root', dataDir: '/p/data', homeDir: '/h' } };
  const probe = { platform: 'linux' as const, exists: () => false };

  it('refuses with the probe reason when bubblewrap cannot start', () => {
    expect(() => planPluginWorkerLaunch({ ...base, enforce: true, probe: { ...probe, bwrap: () => ({ ok: false, reason: 'bwrap: No permissions to create a new namespace' }) } }))
      .toThrow('Plugin sandbox unavailable: bwrap: No permissions to create a new namespace');
  });

  it('gives a reason even when the probe omitted one', () => {
    expect(() => planPluginWorkerLaunch({ ...base, enforce: true, probe: { ...probe, bwrap: () => ({ ok: false }) } })).toThrow('bubblewrap is not usable');
  });

  it('refuses an ok probe with no binary path', () => {
    expect(() => planPluginWorkerLaunch({ ...base, enforce: true, probe: { ...probe, bwrap: () => ({ ok: true }) } })).toThrow('Plugin sandbox unavailable');
  });

  it('does not probe or refuse when enforcement is off', () => {
    const bwrap = vi.fn(() => ({ ok: false }));
    expect(planPluginWorkerLaunch({ ...base, enforce: false, probe: { ...probe, bwrap } }).state).toEqual({ mode: 'off' });
    expect(bwrap).not.toHaveBeenCalled();
  });

  it('wraps the worker in bwrap with the probed path and puts the worker command after --', () => {
    let calls = 0;
    const plan = planPluginWorkerLaunch({ ...base, enforce: true, resolveReadRoots: () => { calls++; return ['/extra/root']; }, probe: { ...probe, bwrap: () => ({ ok: true, path: '/usr/bin/bwrap' }) } });
    expect(plan.state).toEqual({ mode: 'enforced' });
    expect(plan.command).toBe('/usr/bin/bwrap');
    expect(calls).toBe(1);
    expect(plan.args.join(' ')).toContain('--ro-bind-try /extra/root /extra/root');
    expect(plan.args.slice(plan.args.indexOf('--') + 1)).toEqual(['/rt/node', '--max-old-space-size=384', '/w/worker.js', '--flag']);
  });

  it('adds a seccomp program on fd 4 that denies fork when the plugin declares no exec grant', () => {
    const filter = Buffer.from('filter');
    const bwrap = () => ({ ok: true, path: '/usr/bin/bwrap' });
    for (const grants of [undefined, { readRoots: [], writeRoots: [], execPaths: [], network: true, dropped: [] }]) {
      const plan = planPluginWorkerLaunch({ ...base, spec: { ...base.spec, ...(grants ? { grants } : {}) }, enforce: true, seccomp: () => filter, probe: { ...probe, bwrap } });
      expect(plan.seccomp).toBe(filter);
      expect(plan.args.join(' ')).toContain(`--seccomp ${SECCOMP_FD} -- /rt/node`);
    }
  });

  it('leaves exec-grant plugins without a seccomp program (bubblewrap cannot filter by path)', () => {
    const grants = { readRoots: [], writeRoots: [], execPaths: ['/usr/bin/git'], network: true, dropped: [] };
    const seccomp = vi.fn(() => Buffer.from('x'));
    const plan = planPluginWorkerLaunch({ ...base, spec: { ...base.spec, grants }, enforce: true, seccomp, probe: { ...probe, bwrap: () => ({ ok: true, path: '/usr/bin/bwrap' }) } });
    expect(plan.seccomp).toBeUndefined();
    expect(plan.args).not.toContain('--seccomp');
    expect(seccomp).not.toHaveBeenCalled();
  });

  it('builds the worker stdio in one place; the seccomp pipe sits at SECCOMP_FD, right after the IPC channel', () => {
    expect(pluginWorkerStdio(false)).toEqual(['ignore', 'inherit', 'inherit', 'ipc']);
    expect(pluginWorkerStdio(true)[SECCOMP_FD]).toBe('pipe');
    expect(pluginWorkerStdio(true)).toHaveLength(SECCOMP_FD + 1);
    expect(pluginWorkerStdio(true)[SECCOMP_FD - 1]).toBe('ipc');
  });

  it('refuses when no seccomp program exists for this architecture', () => {
    expect(() => planPluginWorkerLaunch({ ...base, enforce: true, seccomp: () => undefined, probe: { ...probe, bwrap: () => ({ ok: true, path: '/usr/bin/bwrap' }) } }))
      .toThrow('Plugin sandbox unavailable: seccomp filter is not available for this CPU architecture');
  });

  it('runs the real probe once per process when none is injected', () => {
    resetBwrapProbeCache();
    const run = () => { try { return planPluginWorkerLaunch({ ...base, enforce: true, probe: { platform: 'linux' } }); } catch (error) { return (error as Error).message; } };
    const first = run();
    const second = run();
    expect(typeof first === 'string' ? first : first.state.mode).toMatch(/enforced|Plugin sandbox unavailable/);
    expect(second).toEqual(first);
    resetBwrapProbeCache();
  });
});

describe.skipIf(process.platform === 'win32')('bubblewrap probe', () => {
  const fakeBwrap = (body: string) => {
    const path = join(tmp(), 'bwrap');
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };

  it('reports a missing binary with the install hint', () => {
    expect(probeBwrap(['/nope/bwrap'], () => false)).toEqual({ ok: false, reason: 'bubblewrap (bwrap) not found; install the bubblewrap package' });
  });

  it('passes with the first candidate that exists', () => {
    const path = fakeBwrap('exit 0');
    expect(probeBwrap(['/nope/bwrap', path])).toEqual({ ok: true, path });
  });

  it('turns the first stderr line of a failed probe into the reason', () => {
    const path = fakeBwrap('echo >&2; echo "bwrap: No permissions to create new namespace" >&2; echo more >&2; exit 1');
    expect(probeBwrap([path])).toEqual({ ok: false, reason: 'bubblewrap cannot create a sandbox here: bwrap: No permissions to create new namespace' });
  });

  it('falls back to the exit status when the probe printed nothing', () => {
    expect(probeBwrap([fakeBwrap('exit 3')]).reason).toBe('bubblewrap cannot create a sandbox here: exit 3');
  });

  it('loads the seccomp program on stdin, and skips it when the architecture has none', () => {
    const log = join(tmp(), 'args');
    const path = fakeBwrap(`echo "$@" > ${log}; cat > ${log}.in`);
    expect(probeBwrap([path], undefined, Buffer.from('prog')).ok).toBe(true);
    expect(readFileSync(log, 'utf8')).toContain('--seccomp 0');
    expect(readFileSync(`${log}.in`, 'utf8')).toBe('prog');
    expect(probeBwrap([path], undefined, null).ok).toBe(true);
    expect(readFileSync(log, 'utf8')).not.toContain('--seccomp');
  });

  it('keeps the real reason when bubblewrap exits before it reads the filter (stdin closed early)', () => {
    const big = Buffer.alloc(4 * 1024 * 1024, 1); // larger than the pipe buffer, so the write is still pending when the child exits
    const failing = fakeBwrap('echo "bwrap: No permissions to create new namespace" >&2; exit 1');
    expect(probeBwrap([failing], undefined, big)).toEqual({ ok: false, reason: 'bubblewrap cannot create a sandbox here: bwrap: No permissions to create new namespace' });
    expect(probeBwrap([fakeBwrap('exit 0')], undefined, big).ok).toBe(true);
  });

  it('reports a binary that cannot be started', () => {
    const path = join(tmp(), 'bwrap');
    writeFileSync(path, 'not executable');
    chmodSync(path, 0o644);
    expect(probeBwrap([path]).reason).toMatch(/^bubblewrap probe could not run: /);
  });
});

// Real bubblewrap: the kernel must hide what the argv says. Linux with usable user namespaces only.
const realBwrap = process.platform === 'linux' ? probeBwrap() : { ok: false };
describe.runIf(realBwrap.ok)('enforcement under bubblewrap', () => {
  const launch = (script: string, entryArgs: string[], extra: { home: string; dataDir: string; root: string }) => {
    const entry = join(extra.root, 'worker.js');
    writeFileSync(entry, script);
    return planPluginWorkerLaunch({
      enforce: true, execPath: process.execPath, execArgv: [], entry, entryArgs,
      spec: { pluginRoot: extra.root, dataDir: extra.dataDir, homeDir: extra.home }, resolveReadRoots: () => [extra.root]
    });
  };
  const dirsFor = () => { const home = tmp(), dataDir = tmp(), root = tmp(); writeFileSync(join(home, 'secret.txt'), 'secret'); return { home, dataDir, root }; };

  it('lets the worker use its own dirs and hides HOME, other writes and other processes', () => {
    const dirs = dirsFor();
    const plan = launch(`const fs = require('fs'); const out = {};
      try { fs.readFileSync(process.argv[2] + '/secret.txt'); out.secret = 'readable'; } catch (e) { out.secret = e.code; }
      try { fs.writeFileSync(process.argv[3] + '/ok', 'x'); out.data = 'written'; } catch (e) { out.data = e.code; }
      try { fs.writeFileSync('/usr/zz-plugin', 'x'); out.outside = 'written'; } catch (e) { out.outside = e.code; }
      out.pids = fs.readdirSync('/proc').filter((name) => /^\\d+$/.test(name)).length;
      console.log(JSON.stringify(out));`, [dirs.home, dirs.dataDir], dirs);
    const run = spawnSync(plan.command, plan.args, { encoding: 'utf8', timeout: 30_000, stdio: seccompStdio(plan, ['pipe', 'pipe', 'pipe']) as never });
    const result = JSON.parse(run.stdout.trim().split('\n').at(-1)!);
    expect(result).toMatchObject({ secret: 'ENOENT', data: 'written' });
    expect(['EROFS', 'EACCES', 'EPERM']).toContain(result.outside);
    expect(result.pids).toBeLessThan(6);
    expect(existsSync(join(dirs.dataDir, 'ok'))).toBe(true);
  });

  it('enforces declared grants: granted read and write binds, hidden rest, deny roots, and net on or off', async () => {
    const dirs = dirsFor();
    const zcc = tmp();
    const [read, write, other] = ['gr', 'gw', 'other'].map((name) => { const dir = join(dirs.home, name); mkdirSync(dir); return dir; });
    writeFileSync(join(read, 'r.txt'), 'r'); writeFileSync(join(other, 'o.txt'), 'o'); writeFileSync(join(zcc, 'auth.json'), 'z');
    const server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const script = `const fs = require('fs'), net = require('net'); const out = {};
      const t = (key, fn) => { try { out[key] = fn(); } catch (e) { out[key] = e.code; } };
      t('read', () => fs.readFileSync(${JSON.stringify(join(read, 'r.txt'))}, 'utf8'));
      t('other', () => fs.readFileSync(${JSON.stringify(join(other, 'o.txt'))}, 'utf8'));
      t('write', () => { fs.writeFileSync(${JSON.stringify(join(write, 'w'))}, 'x'); return 'ok'; });
      t('writeOther', () => { fs.writeFileSync(${JSON.stringify(join(other, 'w'))}, 'x'); return 'ok'; });
      t('deny', () => fs.readFileSync(${JSON.stringify(join(zcc, 'auth.json'))}, 'utf8'));
      const done = () => { console.log(JSON.stringify(out)); process.exit(0); };
      const socket = net.connect(Number(process.argv[2]), '127.0.0.1');
      socket.on('connect', () => { out.net = 'connected'; done(); }); socket.on('error', (e) => { out.net = e.code; done(); });`;
    const run = (network: boolean) => {
      const grants = resolveSandboxGrants({ fs: { read: [read], write: [write] }, net: network }, { homeDir: dirs.home, denyReadRoots: [zcc] });
      writeFileSync(join(dirs.root, 'worker.js'), script);
      const plan = planPluginWorkerLaunch({
        enforce: true, execPath: process.execPath, execArgv: [], entry: join(dirs.root, 'worker.js'), entryArgs: [String(port)],
        spec: { pluginRoot: dirs.root, dataDir: dirs.dataDir, homeDir: dirs.home, denyReadRoots: [zcc], grants }, resolveReadRoots: () => [dirs.root]
      });
      return new Promise<Record<string, string>>((resolve, reject) => {
        let stdout = '';
        const child = spawn(plan.command, plan.args, { stdio: seccompStdio(plan, ['ignore', 'pipe', 'inherit']) as never });
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.once('error', reject);
        child.once('exit', () => resolve(JSON.parse(stdout.trim().split('\n').at(-1)!)));
      });
    };
    try {
      expect(await run(false)).toEqual({ read: 'r', other: 'ENOENT', write: 'ok', writeOther: 'ENOENT', deny: 'ENOENT', net: 'ECONNREFUSED' });
      expect((await run(true)).net).toBe('connected');
      expect(existsSync(join(write, 'w'))).toBe(true);
    } finally { server.close(); }
  });

  // #1214 PR 4: the shim inside a real bubblewrap worker. bubblewrap withholds HOME by not mounting it (ENOENT, not a
  // denial) and makes the rest of the root read-only (EROFS, a denial).
  it('the denial shim reports a read-only-root write but not a withheld path', async () => {
    const dirs = dirsFor();
    const { transformSync } = await import('esbuild');
    writeFileSync(join(dirs.root, 'shim.mjs'), transformSync(readFileSync(new URL('./plugin-denial-shim.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'esm', target: 'node22' }).code);
    const plan = launch(`import('./shim.mjs').then(async ({ installDenialShim }) => {
      const fs = require('fs'); const reports = []; const seen = {};
      installDenialShim((d) => reports.push(d));
      const t = (key, fn) => { try { fn(); seen[key] = 'ok'; } catch (e) { seen[key] = e.code; } };
      t('home', () => fs.readFileSync(process.argv[2] + '/secret.txt'));
      t('root', () => fs.writeFileSync('/usr/zz-plugin', 'x'));
      try { await fs.promises.writeFile('/usr/zz-plugin2', 'x'); } catch (e) { seen.promise = e.code; }
      console.log(JSON.stringify({ seen, reports }));
    });`, [dirs.home, dirs.dataDir], dirs);
    const run = spawnSync(plan.command, plan.args, { encoding: 'utf8', timeout: 30_000, stdio: seccompStdio(plan, ['pipe', 'pipe', 'pipe']) as never });
    const { seen, reports } = JSON.parse(run.stdout.trim().split('\n').at(-1)!) as { seen: Record<string, string>; reports: Array<{ op: string; code: string; path?: string }> };
    expect(seen.home).toBe('ENOENT');
    expect(['EROFS', 'EACCES', 'EPERM']).toContain(seen.root);
    expect(reports.map(r => r.op)).toEqual(['fs.writeFileSync', 'fs.promises.writeFile']);
    expect(reports.map(r => r.path)).toEqual(['/usr/zz-plugin', '/usr/zz-plugin2']);
    expect(reports.every(r => r.code === seen.root)).toBe(true);
  });

  it('keeps the IPC channel to the parent working through the wrapper', async () => {
    const dirs = dirsFor();
    const plan = launch(`process.send({ hello: 'from worker' }); setTimeout(() => process.exit(0), 50);`, [], dirs);
    const child = spawn(plan.command, plan.args, { stdio: seccompStdio(plan, ['ignore', 'inherit', 'inherit', 'ipc']) as never, serialization: 'advanced' });
    const message = await new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); setTimeout(() => reject(new Error('no IPC message')), 15_000); });
    expect(message).toEqual({ hello: 'from worker' });
    child.kill('SIGKILL');
  });

  it('dies with the wrapper: killing bwrap stops the worker heartbeat', async () => {
    const dirs = dirsFor();
    // The worker is in its own pid namespace, so watch it from outside: it rewrites a heartbeat file in its data dir.
    const plan = launch(`const fs = require('fs'); setInterval(() => fs.writeFileSync(process.argv[2] + '/beat', String(process.hrtime.bigint())), 50);`, [dirs.dataDir], dirs);
    const beat = join(dirs.dataDir, 'beat');
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const child = spawn(plan.command, plan.args, { stdio: seccompStdio(plan, ['ignore', 'inherit', 'inherit', 'ipc']) as never });
    await sleep(1000);
    const alive = readFileSync(beat, 'utf8');
    await sleep(300);
    expect(readFileSync(beat, 'utf8')).not.toBe(alive); // the worker is running and beating
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await exited;
    await sleep(500); // allow the worker to die and any in-flight write to land
    const stopped = readFileSync(beat, 'utf8');
    await sleep(500);
    expect(readFileSync(beat, 'utf8')).toBe(stopped);
  });
});

// H7 S4: declared `zcc.sandbox` grants.
describe.skipIf(process.platform === 'win32')('resolveSandboxGrants', () => {
  const base = { homeDir: '/h', denyReadRoots: ['/h/.zcc'], exists: (path: string) => path === '/usr/bin/gh' || path === '/opt/x/tool' };
  it('expands ~/, makes a write root readable too, and defaults net to false', () => {
    const grants = resolveSandboxGrants({ fs: { read: ['~/.config/gh'], write: ['~/.codex'] } }, base);
    expect(grants.readRoots).toEqual(['/h/.config/gh', '/h/.codex']);
    expect(grants.writeRoots).toEqual(['/h/.codex']);
    expect(grants.network).toBe(false);
    expect(grants.dropped).toEqual([]);
  });
  it('keeps net only when declared true', () => {
    expect(resolveSandboxGrants({ net: true }, base).network).toBe(true);
  });
  it('refuses relative and .. paths, the root, HOME, a parent of HOME, and anything overlapping a deny root', () => {
    const grants = resolveSandboxGrants({ fs: { read: ['rel', '/a/../etc', '/', '~', '/h/.zcc/token', '/h'], write: ['/'] } }, base);
    expect(grants.readRoots).toEqual([]);
    expect(grants.writeRoots).toEqual([]);
    expect(grants.dropped).toHaveLength(7);
    expect(grants.dropped.join('\n')).toContain('protected root');
    expect(grants.dropped.join('\n')).toContain('too broad');
  });
  it('refuses a parent of a deny root', () => {
    expect(resolveSandboxGrants({ fs: { read: ['/h/.zcc/..'] } }, base).dropped).toHaveLength(1);
    expect(resolveSandboxGrants({ fs: { read: ['/h/.zcc'] } }, { ...base, homeDir: '/x' }).dropped[0]).toContain('protected root');
  });
  it('de-duplicates roots', () => {
    expect(resolveSandboxGrants({ fs: { read: ['/opt/a', '/opt/a'] } }, base).readRoots).toEqual(['/opt/a']);
  });
  it('resolves a bare name through PATH and an absolute path as given, and drops what it cannot find or a relative path', () => {
    const grants = resolveSandboxGrants({ exec: ['gh', '/opt/x/tool', 'missing', './rel'] }, { ...base, pathEnv: '/bin:/usr/bin' });
    expect(grants.execPaths).toEqual(['/usr/bin/gh', '/opt/x/tool']);
    expect(grants.dropped.some((d) => d.startsWith('missing:'))).toBe(true);
    expect(grants.dropped.some((d) => d.startsWith('./rel:'))).toBe(true);
  });
  it('reads PATH from the process when none is given', () => {
    expect(resolveSandboxGrants({ exec: ['node'] }, { homeDir: '/h', exists: (p) => p.endsWith('/node') }).execPaths).toHaveLength(1);
    expect(resolveSandboxGrants({}, { homeDir: '/h' })).toMatchObject({ readRoots: [], execPaths: [], network: false });
  });
  it('uses the real home and filesystem by default', () => {
    expect(resolveSandboxGrants({ fs: { read: [process.execPath] } }).readRoots).toHaveLength(1);
  });
});

describe.skipIf(process.platform === 'win32')('grants in profiles', () => {
  const grants = { readRoots: ['/h/.codex'], writeRoots: ['/h/.codex'], execPaths: ['/usr/bin/gh'], network: false, dropped: [] };
  it('seatbelt: allows granted reads, writes and exec, keeps fork on, and denies IP network', () => {
    const lines = buildPluginWorkerProfile({ ...spec, grants }).split('\n');
    expect(lines).toContain('(allow file-read-data (subpath "/h/.codex"))');
    expect(lines).toContain('(allow file-write* (subpath "/h/.codex"))');
    expect(lines).toContain('(allow process-exec* (literal "/usr/bin/gh"))');
    expect(lines).not.toContain('(deny process-fork)');
    expect(lines).toContain('(deny network-outbound (remote ip))');
    expect(lines.indexOf('(allow file-write* (subpath "/h/.codex"))')).toBeGreaterThan(lines.indexOf('(deny file-write*)'));
    expect(lines.indexOf('(allow process-exec* (literal "/usr/bin/gh"))')).toBeGreaterThan(lines.indexOf('(deny process-exec*)'));
  });
  it('seatbelt: net true leaves the network open; no grants keeps the old profile', () => {
    expect(buildPluginWorkerProfile({ ...spec, grants: { ...grants, network: true } })).not.toContain('network');
    const plain = buildPluginWorkerProfile(spec);
    expect(plain).not.toContain('network');
    expect(plain).toContain('(deny process-fork)');
  });
  it('bubblewrap: binds read roots, binds write roots writable last-but-data, and unshares the network', () => {
    const exists = () => true;
    const args = buildBwrapArgs({ ...spec, grants }, { exists, isDirectory: () => true });
    expect(args).toContain('--unshare-net');
    const ro = args.findIndex((a, i) => a === '--ro-bind-try' && args[i + 1] === '/h/.codex');
    const rw = args.findIndex((a, i) => a === '--bind-try' && args[i + 1] === '/h/.codex');
    expect(ro).toBeGreaterThan(-1);
    expect(rw).toBeGreaterThan(ro);
    expect(buildBwrapArgs({ ...spec, grants: { ...grants, network: true } }, { exists, isDirectory: () => true })).not.toContain('--unshare-net');
    expect(buildBwrapArgs(spec, { exists, isDirectory: () => true })).not.toContain('--unshare-net');
  });
});

describe.runIf(process.platform === 'darwin' && existsSync(SANDBOX_EXEC))('granted access under sandbox-exec', () => {
  it('lets a granted executable run and write a granted dir, and still denies the rest', () => {
    const root = tmp();
    const home = join(root, 'home'); const pluginRoot = join(home, 'plugin'); const dataDir = join(home, 'data'); const granted = join(home, 'granted');
    for (const dir of [pluginRoot, dataDir, granted]) mkdirSync(dir, { recursive: true });
    // Outside the scratch roots (the tmp dir is writable by design), so the denial is about the grant.
    const outside = join(process.cwd(), `.sandbox-grant-test-${process.pid}`);
    const grants = resolveSandboxGrants({ fs: { write: [granted] }, exec: ['/bin/echo'] }, { homeDir: home });
    const script = `
      const fs = require('fs'), cp = require('child_process');
      const t = (f) => { try { return f() ?? 'ok'; } catch (e) { return e.code || 'ERR'; } };
      console.log(JSON.stringify({
        echo: t(() => cp.execFileSync('/bin/echo', ['hi']).toString().trim()),
        cat: t(() => cp.execFileSync('/bin/cat', ['/dev/null']).toString()),
        writeGranted: t(() => fs.writeFileSync(${JSON.stringify(join(granted, 'w.txt'))}, 'x')),
        writeOther: t(() => fs.writeFileSync(${JSON.stringify(outside)}, 'x'))
      }));`;
    const profile = buildPluginWorkerProfile({ pluginRoot, dataDir, homeDir: home, execPath: process.execPath, readRoots: [], grants });
    const run = spawnSync(SANDBOX_EXEC, ['-p', profile, process.execPath, '-e', script], { encoding: 'utf8' });
    try {
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout.trim().split('\n').at(-1)!)).toEqual({ echo: 'hi', cat: 'EPERM', writeGranted: 'ok', writeOther: 'EPERM' });
    } finally { rmSync(outside, { force: true }); }
  });
});

// Characterisation of today's behaviour, not a requirement. Skipped only when sandbox-exec is absent (non-macOS).
describe('swallowed denials under sandbox-exec', () => {
  const available = process.platform === 'darwin' && existsSync(SANDBOX_EXEC);

  // Plan item 7 (detecting swallowed denials): this documents the gap that detection has to close. A plugin that catches
  // every error sees EPERM, carries on and exits 0; nothing in the exit status, stdout or stderr tells the host.
  it('swallowed denial is invisible to the host today', async (context) => {
    if (!available) context.skip();
    const root = tmp();
    const home = join(root, 'home'); const pluginRoot = join(home, 'plugin'); const dataDir = join(home, 'data'); const secret = join(home, 'secret.txt');
    mkdirSync(pluginRoot, { recursive: true }); mkdirSync(dataDir); writeFileSync(secret, 'secret');
    const outside = join(process.cwd(), `.sandbox-swallow-test-${process.pid}`);
    const sock = join(root, 's.sock');
    const listener = createServer((conn) => conn.end()); // unix socket reachable from the host: only the sandbox stops the connect
    await new Promise<void>((done) => listener.listen(sock, done));
    // Worker-like: every failure is caught and ignored; no log line, no rethrow, no non-zero exit.
    const script = `
      const fs = require('fs'), cp = require('child_process'), net = require('net');
      const seen = {};
      const swallow = (name, f) => { try { f(); seen[name] = 'ok'; } catch (e) { seen[name] = e.code || String(e); } };
      swallow('read', () => fs.readFileSync(${JSON.stringify(secret)}, 'utf8'));
      swallow('write', () => fs.writeFileSync(${JSON.stringify(outside)}, 'x'));
      swallow('exec', () => cp.execFileSync('/bin/echo', ['hi']));
      const done = () => { require('fs').writeSync(3, JSON.stringify(seen)); };
      const c = net.connect(${JSON.stringify(sock)});
      c.on('connect', () => { seen.connect = 'ok'; c.destroy(); done(); });
      c.on('error', (e) => { seen.connect = e.code || String(e); done(); });
      `;
    const profile = buildPluginWorkerProfile({ pluginRoot, dataDir, homeDir: home, execPath: process.execPath, readRoots: [] });
    const probeFile = join(root, 'seen.json');
    const wrapped = script.replace("require('fs').writeSync(3, JSON.stringify(seen))", `require('fs').writeFileSync(${JSON.stringify(probeFile)}, JSON.stringify(seen))`);
    const child = spawn(SANDBOX_EXEC, ['-p', profile, process.execPath, '-e', wrapped], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; });
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => child.on('exit', (code, signal) => resolveExit({ code, signal })));
    listener.close();
    try {
      // The operations really were denied (the sandbox did its job) ...
      const seen = JSON.parse(readFileSync(probeFile, 'utf8')) as Record<string, string>;
      expect(seen).toEqual({ read: 'EPERM', write: 'EPERM', exec: 'EPERM', connect: seen.connect });
      // ... a unix-socket connect outside the allowed roots is not part of today's profile: network stays open, so it succeeds.
      expect(seen.connect).toBe('ok');
      expect(existsSync(outside)).toBe(false);
      // ... and the host sees nothing: clean exit, no signal, empty stdout and stderr.
      expect(exit).toEqual({ code: 0, signal: null });
      expect(stdout).toBe('');
      expect(stderr).toBe('');
    } finally { rmSync(outside, { force: true }); }
  });

  // #1214 PR 4: the in-worker shim closes the gap above. The same swallowing script, run with the real shim installed
  // inside the real Seatbelt profile, reports each denial to the host while the plugin still sees (and ignores) EPERM.
  it('the denial shim reports swallowed denials from a real sandboxed process', async (context) => {
    if (!available) context.skip();
    const root = tmp();
    const home = join(root, 'home'); const pluginRoot = join(home, 'plugin'); const dataDir = join(home, 'data'); const secret = join(home, 'secret.txt');
    mkdirSync(pluginRoot, { recursive: true }); mkdirSync(dataDir); writeFileSync(secret, 'secret');
    const outside = join(process.cwd(), `.sandbox-shim-test-${process.pid}`);
    const shimDir = join(root, 'shim'); mkdirSync(shimDir);
    const { transformSync } = await import('esbuild');
    const source = readFileSync(new URL('./plugin-denial-shim.ts', import.meta.url), 'utf8');
    writeFileSync(join(shimDir, 'shim.mjs'), transformSync(source, { loader: 'ts', format: 'esm', target: 'node22' }).code);
    const reportFile = join(root, 'report.json');
    const script = `
      import { installDenialShim } from ${JSON.stringify(join(shimDir, 'shim.mjs'))};
      import fs from 'node:fs';
      const reports = [];
      installDenialShim((d) => reports.push(d));
      const seen = {};
      const swallow = (name, f) => { try { f(); seen[name] = 'ok'; } catch (e) { seen[name] = e.code; } };
      swallow('read', () => fs.readFileSync(${JSON.stringify(secret)}, 'utf8'));
      swallow('write', () => fs.writeFileSync(${JSON.stringify(outside)}, 'x'));
      swallow('missing', () => fs.readFileSync(${JSON.stringify(join(home, 'nope'))}));
      try { await fs.promises.readFile(${JSON.stringify(secret)}); } catch (e) { seen.promise = e.code; }
      fs.writeFileSync(${JSON.stringify(reportFile)}, JSON.stringify({ seen, reports }));
      `;
    const profile = buildPluginWorkerProfile({ pluginRoot, dataDir, homeDir: home, execPath: process.execPath, readRoots: [shimDir] });
    const child = spawn(SANDBOX_EXEC, ['-p', profile, process.execPath, '--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = ''; child.stderr.on('data', (chunk) => { stderr += chunk; });
    const exit = await new Promise<number | null>((resolveExit) => child.on('exit', (code) => resolveExit(code)));
    try {
      expect(stderr).toBe('');
      expect(exit).toBe(0);
      const { seen, reports } = JSON.parse(readFileSync(reportFile, 'utf8')) as { seen: Record<string, string>; reports: Array<{ op: string; code: string; path?: string }> };
      // The plugin still sees the original errors; ENOENT is not reported.
      expect(seen).toEqual({ read: 'EPERM', write: 'EPERM', missing: 'ENOENT', promise: 'EPERM' });
      expect(reports).toEqual([
        { op: 'fs.readFileSync', code: 'EPERM', path: secret },
        { op: 'fs.writeFileSync', code: 'EPERM', path: outside },
        { op: 'fs.promises.readFile', code: 'EPERM', path: secret }
      ]);
    } finally { rmSync(outside, { force: true }); }
  });

  // Plan item 8 (herdr design): herdr-preview declares an exception-only block, which keeps this legacy profile (no grants).
  // These are the things it does today that the legacy profile denies if enforcement were switched on for it.
  it('legacy profile denies exec under HOME and ~/.config / ~/.local/state writes, allows /tmp scratch, and does NOT block a HOME unix-socket connect', async (context) => {
    if (!available) context.skip();
    const realHome = canonicalPath(homedir());
    const probeDir = realpathSync(mkdtempSync(join(realHome, '.zcc-s4-probe-')));
    dirs.push(probeDir);
    const bin = join(probeDir, 'bin'); mkdirSync(bin);
    // Stand-ins for herdr, a python3 shim (pyenv-style) and pi, located under HOME like a user-chosen install.
    for (const name of ['herdr', 'python3', 'pi']) { writeFileSync(join(bin, name), '#!/bin/sh\necho stub\n'); chmodSync(join(bin, name), 0o755); }
    const sock = join(probeDir, 'herdr.sock');
    const listener = createServer((conn) => conn.end());
    await new Promise<void>((done) => listener.listen(sock, done));
    const configFile = join(realHome, '.config', `.zcc-s4-probe-${process.pid}`);
    const stateFile = join(realHome, '.local', 'state', `.zcc-s4-probe-${process.pid}`);
    const scratch = join(tmp(), 'scratch.txt');
    const dataDir = join(tmp(), 'data'); mkdirSync(dataDir);
    const script = `
      const fs = require('fs'), cp = require('child_process'), net = require('net');
      const t = (f) => { try { f(); return 'ok'; } catch (e) { return (e.code || 'ERR') + ': ' + e.message.split('\\n')[0]; } };
      const out = {};
      for (const name of ['herdr', 'python3', 'pi']) out['exec ' + name] = t(() => cp.execFileSync(${JSON.stringify(bin)} + '/' + name));
      out.writeConfig = t(() => fs.writeFileSync(${JSON.stringify(configFile)}, 'x'));
      out.writeState = t(() => fs.writeFileSync(${JSON.stringify(stateFile)}, 'x'));
      out.writeTmp = t(() => fs.writeFileSync(${JSON.stringify(scratch)}, 'x'));
      const c = net.connect(${JSON.stringify(sock)});
      c.on('connect', () => { out.connect = 'ok'; c.destroy(); fs.writeFileSync(${JSON.stringify(join(dataDir, 'out.json'))}, JSON.stringify(out)); });
      c.on('error', (e) => { out.connect = (e.code || 'ERR') + ': ' + e.message; fs.writeFileSync(${JSON.stringify(join(dataDir, 'out.json'))}, JSON.stringify(out)); });`;
    // The runtime lives under HOME (nvm); its install dir is a read root, as the real launcher adds the runtime's roots.
    const profile = buildPluginWorkerProfile({ pluginRoot: probeDir, dataDir, homeDir: realHome, execPath: process.execPath, readRoots: [join(process.execPath, '..', '..')] });
    const run = spawnSync(SANDBOX_EXEC, ['-p', profile, process.execPath, '-e', script], { encoding: 'utf8' });
    listener.close();
    try {
      expect(run.status, run.stderr).toBe(0);
      const out = JSON.parse(readFileSync(join(dataDir, 'out.json'), 'utf8')) as Record<string, string>;
      for (const name of ['herdr', 'python3', 'pi']) expect(out[`exec ${name}`], name).toMatch(/^EPERM/);
      expect(out.writeConfig).toMatch(/^EPERM/);
      expect(out.writeState).toMatch(/^EPERM/);
      expect(out.writeTmp).toBe('ok');
      // Observed on macOS: network stays open in the legacy profile and the HOME read deny does not cover connect(2), so the socket works.
      expect(out.connect).toBe('ok');
      console.info('herdr-shape observations', JSON.stringify(out));
    } finally { rmSync(configFile, { force: true }); rmSync(stateFile, { force: true }); }
  });
});

describe.skipIf(process.platform === 'win32')('sandbox access description', () => {
  // #1214 PR 6: herdr-preview runs terminals (herdr socket layout.apply takes a pane command), so no fixed profile can confine it.
  it('pins herdr-preview as a reviewed exception on the legacy profile', () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, '../../../../plugins/herdr-preview/package.json'), 'utf8')) as { zcc: { sandbox?: Record<string, unknown> } };
    const block = manifest.zcc.sandbox as { exception?: string } | undefined;
    expect(Object.keys(block ?? {})).toEqual(['exception']);
    expect(block?.exception).toMatch(/^Not confined\. Runs terminals and can run commands as you/);
    expect(declaresSandboxGrants(block)).toBe(false);
    expect(describeSandboxAccess(block, []).exception).toBe(block?.exception);
  });
  it('tells grants from an exception-only block', () => {
    expect(declaresSandboxGrants(undefined)).toBe(false);
    expect(declaresSandboxGrants({ exception: 'why' })).toBe(false);
    for (const block of [{ fs: {} }, { net: false }, { netHosts: ['a.example'] }, { exec: ['gh'] }, { env: ['X'] }, { envFrom: [{ name: 'X', command: 'gh' }] }, { hostFiles: [{ name: 'a', file: 'a.json', keys: ['k'] }] }, { hostServices: [] }]) expect(declaresSandboxGrants(block)).toBe(true);
  });
  it('lists what was declared and what the launcher refuses, never silently', () => {
    const access = describeSandboxAccess({ fs: { read: ['~/.config/gh', '/'], write: ['~/.codex'] }, net: true, netHosts: ['api.github.com'], exec: ['gh'], env: ['GH_HOST'] }, ['/srv/zcc']);
    expect(access).toMatchObject({ fsRead: ['~/.config/gh', '/'], fsWrite: ['~/.codex'], net: true, netHosts: ['api.github.com'], exec: ['gh'], env: ['GH_HOST'], declaresGrants: true });
    expect(access.dropped.some((entry) => entry.startsWith('/:'))).toBe(true);
    expect(access).not.toHaveProperty('exception');
  });
  it('describes host files as name, file and keys', () => {
    expect(describeSandboxAccess({ net: true, hostFiles: [{ name: 'bridge', file: 'b.json', keys: ['port', 'token'] }] }, []).hostFiles).toEqual(['bridge <- b.json (port, token)']);
  });
  it('describes host services as service and action names only, and fits the snapshot contract at the maximum', () => {
    const action = (name: string) => ({ name, path: '/api/x', timeoutMs: 1000 });
    const one = { name: 'calendar', hostFile: 'bridge', portKey: 'port', tokenKey: 'token', actions: [action('events'), action('status')] };
    const access = describeSandboxAccess({ net: false, hostFiles: [{ name: 'bridge', file: 'b.json', keys: ['port', 'token'] }], hostServices: [one] }, []);
    expect(access.hostServices).toEqual(['calendar: events, status']);
    expect(JSON.stringify(access)).not.toContain('/api/x');
    const big = { ...one, name: 'n'.repeat(32), actions: Array.from({ length: 16 }, (_, i) => action(`${'a'.repeat(46)}${String(i).padStart(2, '0')}`)) };
    const wide = describeSandboxAccess({ hostServices: [big] }, []);
    const row = { id: 'p', name: 'P', description: '', icon: 'Puzzle', enabled: true, provenance: 'direct', status: 'running', appUrl: null, sandboxAccess: wide };
    expect(PluginAppSnapshotSchema.safeParse(row).success).toBe(true);
  });
  it('keeps a maximal host-file entry inside the snapshot contract', () => {
    const entry = { name: 'n'.repeat(32), file: `${'f'.repeat(123)}.json`, keys: Array.from({ length: 8 }, (_, i) => `${i}`.repeat(64)) };
    const access = describeSandboxAccess({ net: true, hostFiles: [entry] }, []);
    expect(access.hostFiles?.[0]?.length).toBeGreaterThan(512);
    const row = { id: 'p', name: 'P', description: '', icon: 'Puzzle', enabled: true, provenance: 'direct', status: 'running', appUrl: null, sandboxAccess: access };
    expect(PluginAppSnapshotSchema.safeParse(row).success).toBe(true);
  });
  it('passes an exception through and defaults net to false', () => {
    expect(describeSandboxAccess({ fs: { read: ['~/.config/gh'] }, exec: ['gh'] }, [], 'win32').dropped).toEqual([]);
    expect(describeSandboxAccess({ exception: 'Runs a downloaded binary' }, [])).toEqual({
      declaresGrants: false, fsRead: [], fsWrite: [], net: false, netHosts: [], exec: [], env: [], envFrom: [], hostFiles: [], hostServices: [], exception: 'Runs a downloaded binary', dropped: []
    });
  });
});

describe('collapseAsarPath', () => {
  it('collapses paths inside an archive and leaves others alone', () => {
    expect(collapseAsarPath('/a/app.asar/out/main')).toBe('/a/app.asar');
    expect(collapseAsarPath('/a/app.asar')).toBe('/a/app.asar');
    expect(collapseAsarPath('/a/plain/dir')).toBe('/a/plain/dir');
  });
});

describe('pluginSandboxEnforced (#1214 PR 8)', () => {
  it('enforces when config is unset or enforce', () => {
    expect(pluginSandboxEnforced(undefined, {})).toBe(true);
    expect(pluginSandboxEnforced({}, {})).toBe(true);
    expect(pluginSandboxEnforced({ pluginSandbox: 'enforce' }, {})).toBe(true);
  });
  it('config off disables', () => {
    expect(pluginSandboxEnforced({ pluginSandbox: 'off' }, {})).toBe(false);
  });
  it('env off wins over config, case and whitespace tolerant', () => {
    expect(pluginSandboxEnforced({ pluginSandbox: 'enforce' }, { ZCC_PLUGIN_SANDBOX: ' OFF ' })).toBe(false);
    expect(pluginSandboxEnforced({}, { ZCC_PLUGIN_SANDBOX: 'on' })).toBe(true);
  });
});

describe('describeSandboxUnavailable (#1214 PR 8)', () => {
  it('gives the sysctl fix for a restricted Linux namespace and keeps the raw reason last', () => {
    const out = describeSandboxUnavailable('Plugin sandbox unavailable: bwrap: setting up uid map: Permission denied. Plugin workers cannot start', 'linux');
    expect(out.subject).toBe('Plugins are turned off on this computer');
    expect(out.comments).toContain('sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0');
    expect(out.comments).toContain('ZCC_PLUGIN_SANDBOX=off');
    expect(out.comments.trimEnd().split('\n').pop()).toMatch(/^Technical detail: bwrap: setting up uid map/);
  });
  it('gives no sysctl for other Linux failures such as a generic EPERM', () => {
    const out = describeSandboxUnavailable('Plugin sandbox unavailable: bwrap: Failed to make / slave: Operation not permitted', 'linux');
    expect(out.comments).not.toContain('sysctl');
    expect(out.comments).toContain('bubblewrap');
    expect(out.comments).toContain('IT admin');
  });
  it('gives sandbox-exec guidance on macOS, with no bubblewrap or namespace advice', () => {
    const out = describeSandboxUnavailable('Plugin sandbox unavailable: /usr/bin/sandbox-exec not found', 'darwin');
    expect(out.comments).toContain('/usr/bin/sandbox-exec');
    expect(out.comments).toContain('IT admin');
    expect(out.comments).not.toMatch(/bubblewrap|sysctl|namespace/i);
  });
  it('gives generic admin guidance on other platforms', () => {
    const out = describeSandboxUnavailable('Plugin sandbox unavailable: nope', 'freebsd');
    expect(out.comments).not.toMatch(/bubblewrap|sysctl|sandbox-exec/i);
    expect(out.comments).toContain('IT admin');
  });
});

describe('gateSpawnCommand on Windows (#1214 PR 8)', () => {
  it('never gates process.spawn on win32, even when enforcement is the default', () => {
    expect(gateSpawnCommand('anything', { enforce: true, declared: undefined, platform: 'win32' })).toBe('anything');
  });
});


it('leaves Windows launch behavior unchanged when a plugin declares a home helper', () => {
  const declared = { exec: ['~/.local/share/example/helper'] };
  expect(gateSpawnCommand('native.exe', { enforce: true, declared, platform: 'win32' })).toBe('native.exe');
  expect(describeSandboxAccess(declared, [], 'win32')).toMatchObject({ exec: declared.exec, dropped: [] });
});

describe.skipIf(process.platform === 'win32')('home-relative worker executables', () => {
  it('resolves only the named executable and rechecks after installation', () => {
    const homeDir = tmp();
    const tool = join(homeDir, 'helper-1');
    const declared = { exec: ['~/helper-1'] };
    expect(resolveSandboxGrants(declared, { homeDir }).dropped).toHaveLength(1);
    writeFileSync(tool, 'fixture', { mode: 0o700 });
    const grants = resolveSandboxGrants(declared, { homeDir });
    expect(grants).toMatchObject({ execPaths: [tool], readRoots: [], writeRoots: [], dropped: [] });
    chmodSync(tool, 0o600);
    expect(resolveSandboxGrants(declared, { homeDir }).execPaths).toEqual([]);
  });

  it('does not extend host process permissions to a helper inside HOME', () => {
    expect(() => authorizeSpawnCommand(join(homedir(), 'helper'), { exec: ['~/helper'] }, { exists: () => true }))
      .toThrow(/no zcc.sandbox exec grant/);
  });

  it('keeps a helper worker-only even if a compatibility alias is on PATH', () => {
    const homeDir = tmp();
    const bin = join(homeDir, 'bin');
    mkdirSync(bin);
    const tool = join(homeDir, 'helper');
    writeFileSync(tool, 'fixture', { mode: 0o700 });
    writeFileSync(join(bin, 'other'), 'fixture', { mode: 0o700 });
    symlinkSync(tool, join(bin, 'old-helper'));
    const options = { homeDir, pathEnv: bin };
    const grants = { exec: ['old-helper', '~/helper', 'other'] };
    expect(resolveSandboxGrants(grants, options).execPaths).toContain(tool);
    expect(() => authorizeSpawnCommand('old-helper', grants, options)).toThrow(/worker-only/);
    expect(() => authorizeSpawnCommand(tool, grants, options)).toThrow(/worker-only/);
    expect(authorizeSpawnCommand('other', grants, options)).toBe(join(bin, 'other'));
  });

  it('refuses traversal, symlink escapes and protected roots', () => {
    const homeDir = tmp();
    const protectedDir = join(homeDir, 'protected');
    mkdirSync(protectedDir);
    symlinkSync(tmp(), join(homeDir, 'escape'), 'dir');
    const declared = { exec: ['~/escape/tool', '~/protected/tool', '~/x/../tool', '~//tool', '~/./tool', '~/'] };
    const grants = resolveSandboxGrants(declared, { homeDir, denyReadRoots: [protectedDir], exists: () => true });
    expect(grants.execPaths).toEqual([]);
    expect(grants.dropped).toHaveLength(declared.exec.length);
  });
});


describe.skipIf(process.platform === 'win32')('sandbox first-run storage', () => {
  it('prepares only granted plugin directories once and preserves existing files', async () => {
    const homeDir = tmp();
    const root = join(homeDir, '.config/zana/sample');
    const tools = join(homeDir, '.local/share/zana-sample/runtime');
    const grants = resolveSandboxGrants({ fs: { write: [
      '~/.config/zana/sample', '~/.local/share/zana-sample/runtime', '~/.config/zana/another', '~/Downloads/a-file'
    ] } }, { homeDir });
    await Promise.all([1, 2].map(() => preparePluginDirectories('sample', { homeDir, grants })));
    expect(statSync(root).mode & 0o777).toBe(0o700);
    expect(statSync(tools).isDirectory()).toBe(true);
    expect(existsSync(join(homeDir, '.config/zana/another'))).toBe(false);
    expect(existsSync(join(homeDir, 'Downloads'))).toBe(false);
    writeFileSync(join(root, 'existing'), 'saved');
    await preparePluginDirectories('sample', { homeDir, grants });
    expect(readFileSync(join(root, 'existing'), 'utf8')).toBe('saved');
  });
  it('does not prepare ungranted, protected, or redirected folders', async () => {
    const homeDir = tmp();
    const grants = resolveSandboxGrants({ fs: { write: ['~/.config/zana/sample'] } }, { homeDir });
    await preparePluginDirectories('sample', { homeDir });
    await preparePluginDirectories('../sample', { homeDir, grants });
    await preparePluginDirectories('sample', { homeDir, grants, denyReadRoots: [join(homeDir, '.config')] });
    expect(existsSync(join(homeDir, '.config'))).toBe(false);
    const outside = tmp();
    symlinkSync(outside, join(homeDir, '.config'), 'dir');
    await expect(preparePluginDirectories('sample', { homeDir, grants })).rejects.toThrow(/symbolic links/);
    expect(existsSync(join(outside, 'zana'))).toBe(false);
  });
});
