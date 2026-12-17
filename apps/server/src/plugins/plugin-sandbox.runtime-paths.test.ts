import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sqliteWorkerConfiguration } from '@zana-ai/zcc-db';
import {
  authorizeSpawnCommand, buildBwrapArgs, buildPluginWorkerProfile, canonicalPath, gateSpawnCommand, isExecutableFile, planPluginWorkerLaunch, probeBwrap, resolveSandboxGrants,
  SANDBOX_EXEC, SECCOMP_FD, workerRuntimeReadRoots
} from './plugin-sandbox';
import { createPluginProcessTracker } from './plugin-process-tracker';

// #1214 PR 2: runtime-path coverage matrix. Each test pins one row.
const posix = process.platform !== 'win32';
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tmp = () => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-rt-'))); dirs.push(dir); return dir; };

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

/** A fake bin dir with executable stubs, so PATH lookups are deterministic. */
function binDir(...names: string[]): string {
  const dir = tmp();
  for (const name of names) { const file = join(dir, name); writeFileSync(file, '#!/bin/sh\n'); chmodSync(file, 0o755); }
  return dir;
}

describe.skipIf(!posix)('process.spawn gate: authorizeSpawnCommand', () => {
  it('refuses every command when the plugin has no sandbox block, only an exception, or grants without exec', () => {
    const bin = binDir('tool');
    const options = { pathEnv: bin };
    for (const declared of [undefined, { exception: 'needs raw access' }, { net: true }, { fs: { read: [bin] } }]) {
      expect(() => authorizeSpawnCommand('tool', declared, options)).toThrow(/process\.spawn denied: 'tool' is not allowed: the plugin declares no zcc\.sandbox exec grant/);
    }
  });

  it('allows a declared bare name and returns the canonical path that was checked', () => {
    const bin = binDir('tool');
    expect(authorizeSpawnCommand('tool', { exec: ['tool'] }, { pathEnv: bin })).toBe(canonicalPath(join(bin, 'tool')));
  });

  it('allows a declared absolute path, including a spelling that only resolves to it', () => {
    const bin = binDir('tool');
    const declared = { exec: [join(bin, 'tool')] };
    expect(authorizeSpawnCommand(join(bin, 'tool'), declared)).toBe(canonicalPath(join(bin, 'tool')));
    expect(authorizeSpawnCommand(join(bin, '..', bin.split('/').pop()!, 'tool'), declared)).toBe(canonicalPath(join(bin, 'tool')));
  });

  it('refuses a binary that is not in the declared grants, even when another one is', () => {
    const bin = binDir('tool', 'other');
    expect(() => authorizeSpawnCommand('other', { exec: ['tool'] }, { pathEnv: bin })).toThrow(/is not in the plugin's declared exec grants/);
  });

  it('does not let a same-named binary earlier on the spawn-time PATH stand in for the declared one', () => {
    const real = binDir('tool'); const decoy = binDir('tool');
    const declared = resolveSandboxGrants({ exec: ['tool'] }, { pathEnv: real });
    expect(declared.execPaths).toEqual([canonicalPath(join(real, 'tool'))]);
    expect(() => authorizeSpawnCommand('tool', { exec: [join(real, 'tool')] }, { pathEnv: `${decoy}:${real}` })).toThrow(/is not in the plugin's declared exec grants/);
  });

  it('skips a non-executable file earlier on PATH, as a shell does, for the grant and the spawn alike', () => {
    const shadow = tmp(); const real = binDir('tool');
    writeFileSync(join(shadow, 'tool'), 'not executable'); chmodSync(join(shadow, 'tool'), 0o644);
    mkdirSync(join(shadow, 'dir-tool'));
    const pathEnv = `${shadow}:${real}`;
    expect(resolveSandboxGrants({ exec: ['tool'] }, { pathEnv }).execPaths).toEqual([canonicalPath(join(real, 'tool'))]);
    expect(authorizeSpawnCommand('tool', { exec: ['tool'] }, { pathEnv })).toBe(canonicalPath(join(real, 'tool')));
    expect(isExecutableFile(join(shadow, 'tool'))).toBe(false);
    expect(isExecutableFile(join(shadow, 'dir-tool'))).toBe(false);
    expect(isExecutableFile(join(shadow, 'missing'))).toBe(false);
    expect(isExecutableFile(join(real, 'tool'))).toBe(true);
  });

  it('refuses relative paths with a slash and commands that cannot be found', () => {
    const bin = binDir('tool');
    expect(() => authorizeSpawnCommand('./tool', { exec: ['tool'] }, { pathEnv: bin })).toThrow(/absolute path or a bare command name/);
    expect(() => authorizeSpawnCommand('missing', { exec: ['tool'] }, { pathEnv: bin })).toThrow(/was not found/);
  });

  it('treats a grant that resolves to nothing as no grant', () => {
    expect(() => authorizeSpawnCommand('tool', { exec: ['not-installed'] }, { pathEnv: binDir('tool') })).toThrow(/declares no zcc\.sandbox exec grant/);
  });
});

describe('process.spawn gate: gateSpawnCommand', () => {
  it('leaves the command alone when enforcement is off or on Windows', () => {
    expect(gateSpawnCommand('anything', { enforce: false, declared: undefined, platform: 'darwin' })).toBe('anything');
    expect(gateSpawnCommand('anything', { enforce: true, declared: undefined, platform: 'win32' })).toBe('anything');
  });
  it.skipIf(!posix)('enforces on POSIX', () => {
    expect(() => gateSpawnCommand('anything', { enforce: true, declared: undefined, platform: 'linux' })).toThrow(/process\.spawn denied/);
    expect(() => gateSpawnCommand('anything', { enforce: true, declared: { exception: 'x' }, denyReadRoots: [], platform: 'darwin' })).toThrow(/process\.spawn denied/);
  });
});

describe('process.spawn gate: tracker wiring', () => {
  it('spawns the command the gate returned, not the one the plugin asked for', async () => {
    const spawnFn = vi.fn(() => { throw new Error('stop after recording'); });
    const tracker = createPluginProcessTracker({ pluginId: 'p', authorize: () => '/checked/path', spawnFn: spawnFn as never });
    await expect(tracker.spawn('tool', ['a'])).rejects.toThrow('stop after recording');
    expect(spawnFn.mock.calls[0]?.[0]).toBe('/checked/path');
    expect(tracker.size).toBe(0);
  });

  it('keeps the name the plugin used as argv[0] when the gate rewrites the path', async () => {
    const spawnFn = vi.fn(() => { throw new Error('stop after recording'); });
    const rewritten = createPluginProcessTracker({ pluginId: 'p', authorize: () => '/checked/path', spawnFn: spawnFn as never });
    await expect(rewritten.spawn('tool', [])).rejects.toThrow('stop after recording');
    expect((spawnFn.mock.calls[0] as unknown as [string, string[], { argv0?: string }])[2].argv0).toBe('tool');
    spawnFn.mockClear();
    const same = createPluginProcessTracker({ pluginId: 'p', authorize: (command) => command, spawnFn: spawnFn as never });
    await expect(same.spawn('/bin/tool', [])).rejects.toThrow('stop after recording');
    expect((spawnFn.mock.calls[0] as unknown as [string, string[], { argv0?: string }])[2].argv0).toBeUndefined();
  });

  it('never spawns or claims a slot when the gate refuses', async () => {
    const spawnFn = vi.fn();
    const tracker = createPluginProcessTracker({ pluginId: 'p', authorize: () => { throw new Error('process.spawn denied: nope'); }, spawnFn: spawnFn as never, maxProcesses: 1 });
    for (let i = 0; i < 3; i += 1) await expect(tracker.spawn('tool', [])).rejects.toThrow('process.spawn denied: nope');
    expect(spawnFn).not.toHaveBeenCalled();
    expect(tracker.size).toBe(0);
  });
});

// Characterisation, not a requirement: a spawned child is a host process, so a declared binary is not confined by the worker profile.
describe.skipIf(!posix)('process.spawn children are host processes (residual gap)', () => {
  it('can write where the worker profile would deny writes', async () => {
    const outside = join(process.cwd(), `.spawn-gap-${process.pid}`);
    const tracker = createPluginProcessTracker({ pluginId: 'gap', authorize: (command) => command });
    try {
      const handle = await tracker.spawn('/bin/sh', ['-c', `echo x > ${JSON.stringify(outside)}`]);
      await handle.exited;
      expect(readFileSync(outside, 'utf8').trim()).toBe('x');
    } finally { rmSync(outside, { force: true }); await tracker.reapAll(); }
  });
});

// Skills and MCP launch (#1214 PR 2): the host reads the plugin's manifest and SKILL.md back on reload and deploys them for CLI
// agents outside the worker, so a worker that can rewrite its own root can escalate grants or inject MCP commands.
describe.skipIf(!posix)('plugin root is never writable by the worker (argv and profile)', () => {
  const spec = { pluginRoot: '/p/root', dataDir: '/p/data', homeDir: '/h', execPath: '/rt/node' };
  it('Seatbelt: denies the root after every write allow, and keeps a nested data dir writable', () => {
    const profile = buildPluginWorkerProfile({ ...spec, grants: { readRoots: [], writeRoots: ['/p'], execPaths: [], network: true, dropped: [] } });
    const lines = profile.split('\n');
    const deny = lines.indexOf('(deny file-write* (subpath "/p/root"))');
    expect(deny).toBeGreaterThan(lines.indexOf('(allow file-write* (subpath "/p"))'));
    expect(deny).toBeGreaterThan(lines.indexOf('(allow file-write* (subpath "/p/data"))'));
    const nested = buildPluginWorkerProfile({ ...spec, dataDir: '/p/root/data' }).split('\n');
    expect(nested.lastIndexOf('(allow file-write* (subpath "/p/root/data"))')).toBeGreaterThan(nested.indexOf('(deny file-write* (subpath "/p/root"))'));
  });
  it('bubblewrap: re-binds the root read-only after write grants and before the data dir', () => {
    const args = buildBwrapArgs({ ...spec, grants: { readRoots: [], writeRoots: ['/p'], execPaths: [], network: true, dropped: [] } }, { exists: () => true, isDirectory: () => true });
    const at = (...needle: string[]) => args.map((_, i) => i).filter((i) => needle.every((part, k) => args[i + k] === part)).at(-1) ?? -1;
    expect(at('--ro-bind-try', '/p/root', '/p/root')).toBeGreaterThan(at('--bind-try', '/p', '/p'));
    expect(at('--ro-bind-try', '/p/root', '/p/root')).toBeLessThan(at('--bind-try', '/p/data', '/p/data'));
  });
});

// Real enforcement: Seatbelt on macOS, bubblewrap on Linux hosts with usable user namespaces.
const backend = process.platform === 'darwin' && existsSync(SANDBOX_EXEC) ? 'seatbelt' : process.platform === 'linux' && probeBwrap().ok ? 'bwrap' : null;

const hasBash = existsSync('/bin/bash');
describe.runIf(backend !== null)(`worker runtime paths under the real sandbox (${backend})`, () => {
  const sqlite = sqliteWorkerConfiguration();
  const run = (script: string, args: string[], extra: { home: string; dataDir: string; root: string; grants?: ReturnType<typeof resolveSandboxGrants> }) => {
    const entry = join(extra.root, 'worker.js');
    writeFileSync(entry, script);
    const plan = planPluginWorkerLaunch({
      enforce: true, execPath: process.execPath, execArgv: [], entry, entryArgs: args,
      spec: { pluginRoot: extra.root, dataDir: extra.dataDir, homeDir: extra.home, ...(extra.grants ? { grants: extra.grants } : {}) },
      resolveReadRoots: () => workerRuntimeReadRoots(entry, [sqlite.modulePath, sqlite.nativeBinding].filter((path): path is string => typeof path === 'string'))
    });
    const result = spawnSync(plan.command, plan.args, { encoding: 'utf8', timeout: 60_000, stdio: seccompStdio(plan, ['pipe', 'pipe', 'pipe']) as never });
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout.trim().split('\n').at(-1)!);
  };
  const layout = () => {
    const home = tmp(); const dataDir = join(home, 'data'); const root = join(home, 'plugin');
    mkdirSync(dataDir); mkdirSync(root);
    writeFileSync(join(home, 'secret.txt'), 'secret');
    return { home, dataDir, root };
  };

  it('SQLite: opens, writes WAL and reads back inside the data dir, and cannot open a database elsewhere', () => {
    const dirs = layout();
    // Outside the data dir and outside the scratch the profile leaves writable: cwd on macOS, a read-only root on Linux.
    const outside = backend === 'seatbelt' ? join(process.cwd(), `.sqlite-outside-${process.pid}.db`) : `/usr/zz-outside-${process.pid}.db`;
    const script = `
      const Sqlite = require(${JSON.stringify(sqlite.modulePath)});
      const fs = require('fs'); const path = require('path');
      const open = (file) => new Sqlite(file, { nativeBinding: ${JSON.stringify(sqlite.nativeBinding)}, timeout: 25 });
      const out = {};
      const db = open(path.join(process.argv[2], 'data.db'));
      db.pragma('journal_mode = WAL');
      db.exec('CREATE TABLE t (v TEXT)'); db.prepare('INSERT INTO t VALUES (?)').run('kept');
      out.rows = db.prepare('SELECT v FROM t').all().map((row) => row.v);
      out.sidecars = fs.readdirSync(process.argv[2]).filter((name) => name.startsWith('data.db-')).sort();
      db.close();
      try { const other = open(${JSON.stringify(outside)}); other.exec('CREATE TABLE t (v TEXT)'); other.close(); out.outside = 'opened'; }
      catch (e) { out.outside = e.code || e.message; }
      console.log(JSON.stringify(out));`;
    try {
      const result = run(script, [dirs.dataDir], dirs);
      expect(result.rows).toEqual(['kept']);
      expect(result.sidecars).toEqual(expect.arrayContaining(['data.db-wal', 'data.db-shm']));
      expect(result.outside).not.toBe('opened');
      expect(existsSync(outside)).toBe(false);
    } finally { rmSync(outside, { force: true }); }
  });

  it.skipIf(!hasBash)('exec grant: a granted child is confined like its parent (no HOME read, no write outside the grants)', () => {
    const dirs = layout();
    const granted = join(dirs.home, 'granted'); mkdirSync(granted);
    const outside = backend === 'seatbelt' ? join(process.cwd(), `.child-outside-${process.pid}`) : `/usr/zz-child-${process.pid}`;
    // bash, not sh: macOS /bin/sh re-execs /bin/bash, which a one-binary exec grant would deny and fail every probe for the wrong reason.
    const shell = '/bin/bash';
    const grants = resolveSandboxGrants({ fs: { write: [granted] }, exec: [shell] }, { homeDir: dirs.home });
    expect(grants.execPaths.length).toBe(1);
    const script = `
      const cp = require('child_process'); const out = {};
      const sh = (cmd) => cp.spawnSync(${JSON.stringify(shell)}, ['-c', cmd], { encoding: 'utf8' }).status;
      out.readSecret = sh('read x < ' + JSON.stringify(process.argv[2] + '/secret.txt'));
      out.writeOutside = sh(': > ' + JSON.stringify(${JSON.stringify(outside)}));
      out.writeGranted = sh(': > ' + JSON.stringify(process.argv[3] + '/ok'));
      console.log(JSON.stringify(out));`;
    try {
      const result = run(script, [dirs.home, granted], { ...dirs, grants });
      expect(result.readSecret).not.toBe(0);
      expect(result.writeOutside).not.toBe(0);
      expect(result.writeGranted).toBe(0);
      expect(existsSync(join(granted, 'ok'))).toBe(true);
      expect(existsSync(outside)).toBe(false);
    } finally { rmSync(outside, { force: true }); }
  });

  it('exec: a plugin with no exec grant cannot start a child (fork denied), but threads still work', () => {
    const dirs = layout();
    const script = `
      const cp = require('child_process'); const out = {};
      const r = cp.spawnSync('/bin/echo', ['hi']);
      out.spawn = r.error ? r.error.code : 'started';
      const { Worker } = require('worker_threads');
      const w = new Worker('require("worker_threads").parentPort.postMessage("thread-ok")', { eval: true });
      w.once('message', (m) => { out.thread = m; console.log(JSON.stringify(out)); process.exit(0); });
      w.once('error', (e) => { out.thread = e.code || e.message; console.log(JSON.stringify(out)); process.exit(0); });`;
    for (const grants of [undefined, resolveSandboxGrants({ fs: { read: [dirs.root] } }, { homeDir: dirs.home })]) {
      const result = run(script, [], { ...dirs, ...(grants ? { grants } : {}) });
      expect(result.spawn).toBe('EPERM');
      expect(result.thread).toBe('thread-ok');
    }
  });

  it.skipIf(backend !== 'bwrap')('exec: the sandbox init at pid 1 runs under the filter too (the worker cannot use it to fork)', () => {
    const dirs = layout();
    const script = `const fs = require('fs'); const seccomp = (pid) => (fs.readFileSync('/proc/' + pid + '/status', 'utf8').match(/^Seccomp:\\s*(\\d)/m) || [])[1];
      console.log(JSON.stringify({ self: seccomp('self'), init: seccomp(1) }));`;
    expect(run(script, [], dirs)).toEqual({ self: '2', init: '2' });
  });

  // Pinned gap: Linux cannot filter exec by path (design doc: Landlock follow-up), so a plugin that declares any exec grant
  // may start other binaries there. Seatbelt does filter. The test records the platform difference instead of hiding it.
  it.skipIf(!hasBash)('exec grant: a binary outside the grants is denied on Seatbelt, and a documented gap on bubblewrap', () => {
    const dirs = layout();
    const grants = resolveSandboxGrants({ exec: ['/bin/bash'] }, { homeDir: dirs.home });
    const script = `const r = require('child_process').spawnSync('/bin/echo', ['hi']); console.log(JSON.stringify({ spawn: r.error ? r.error.code : 'started' }));`;
    expect(run(script, [], { ...dirs, grants }).spawn).toBe(backend === 'seatbelt' ? 'EPERM' : 'started');
  });

  it('plugin root: the worker cannot rewrite its manifest, from a scratch location or under an overlapping write grant', () => {
    const dirs = layout();
    const probe = (file: string) => `try { require('fs').writeFileSync(${JSON.stringify(file)}, 'x'); out.push('written'); } catch (e) { out.push(e.code || 'ERR'); }`;
    const script = `const out = []; ${probe(join(dirs.root, 'package.json'))} ${probe(join(dirs.root, 'new.txt'))} ${probe(join(dirs.dataDir, 'ok.txt'))} console.log(JSON.stringify(out));`;
    // layout() sits under the temp dir, which the Seatbelt profile leaves writable (the scratch case). The second run adds a grant over the root.
    for (const grants of [undefined, resolveSandboxGrants({ fs: { write: [dirs.root] } }, { homeDir: dirs.home })]) {
      const [manifest, created, data] = run(script, [], { ...dirs, ...(grants ? { grants } : {}) }) as string[];
      expect(manifest).not.toBe('written');
      expect(created).not.toBe('written');
      expect(data).toBe('written');
    }
    expect(existsSync(join(dirs.root, 'package.json'))).toBe(false);
  });

  it('network: a block without net cannot reach a listener on the host loopback; no block still can', async () => {
    const dirs = layout();
    // The listener lives in this process, outside the sandbox. A new network namespace has its own loopback, so it cannot see it;
    // Seatbelt denies the connect. The kernel completes the handshake from the backlog even while spawnSync blocks this event loop.
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const script = `
      const socket = require('net').connect(Number(process.argv[2]), '127.0.0.1');
      socket.once('connect', () => { console.log(JSON.stringify({ net: 'connected' })); process.exit(0); });
      socket.once('error', (e) => { console.log(JSON.stringify({ net: e.code || 'ERR' })); process.exit(0); });`;
    try {
      const grants = resolveSandboxGrants({ fs: { read: [dirs.root] } }, { homeDir: dirs.home });
      expect(run(script, [String(port)], { ...dirs, grants }).net).not.toBe('connected');
      expect(run(script, [String(port)], dirs).net).toBe('connected');
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
});
