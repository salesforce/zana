import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ancestorNodeModules, buildPluginWorkerProfile, canonicalPath, isSandboxAvailable, planPluginWorkerLaunch, SANDBOX_EXEC, workerRuntimeReadRoots
} from './plugin-sandbox';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tmp = () => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-sandbox-'))); dirs.push(dir); return dir; };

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
    const plan = planPluginWorkerLaunch({ ...base, enforce: true, probe: { platform: 'linux' } });
    expect(plan.state).toEqual({ mode: 'unavailable', reason: 'plugin sandbox is not supported on linux yet' });
    expect(plan.command).toBe('/rt/node');
  });

  it('refuses on macOS when sandbox-exec is missing', () => {
    expect(() => planPluginWorkerLaunch({ ...base, enforce: true, probe: { platform: 'darwin', exists: () => false } })).toThrow('Plugin sandbox unavailable');
  });

  it('computes extra read roots only when the profile is built', () => {
    let calls = 0;
    const resolveReadRoots = () => { calls++; return ['/extra/root']; };
    planPluginWorkerLaunch({ ...base, enforce: false, resolveReadRoots });
    planPluginWorkerLaunch({ ...base, enforce: true, resolveReadRoots, probe: { platform: 'linux' } });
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

  it('does not deny anything without the wrapper', () => {
    expect(execFileSync(process.execPath, ['-e', 'console.log(1)'], { encoding: 'utf8' }).trim()).toBe('1');
  });
});
