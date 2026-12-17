import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@zana-ai/zcc-db', () => ({ sqliteWorkerConfiguration: () => ({ modulePath: '/addon/pkg', nativeBinding: '/addon/pkg/b.node' }) }));

const state = vi.hoisted(() => ({ workers: [] as Array<any> }));
class FakeChild extends EventEmitter {
  exitCode: number | null = null; signalCode: string | null = null; pid = 4242; connected = true; channel = { unref() {} };
  send() { return true; }
  unref() {}
  kill(signal: string) { queueMicrotask(() => { this.signalCode = signal; this.emit('exit', null, signal); }); return true; }
}
const launcher = () => vi.fn((..._args: unknown[]) => { const child = new FakeChild(); state.workers.push(child); return child; });
vi.mock('./plugin-worker-bridge.js', () => ({
  PEER_WORKER_COMMIT_TIMEOUT_MS: 10_000,
  createPluginWorkerBridge: () => ({ activeCommits: 0, dispose: vi.fn(), encode: vi.fn(() => ({})), retainedFunctions: 0, isBusy: () => false })
}));
const { createIsolatedPluginRuntime } = await import('./isolated-plugin-runtime.js');
const { SECCOMP_FD } = await import('./plugin-sandbox.js');

afterEach(() => { state.workers.length = 0; });

const base = { api: {} as never, entry: '/w/server.mjs', generation: 1, databasePath: 'db', onFailure: vi.fn() };
const sandbox = { spec: { pluginRoot: '/p/root', dataDir: '/p/data', homeDir: '/h' } };

it('forks as before and reports state off when the sandbox is not requested', async () => {
  const fork = launcher(); const spawn = launcher();
  const runtime = createIsolatedPluginRuntime({ ...base, fork: fork as never, spawn: spawn as never });
  expect(runtime.sandbox).toEqual({ mode: 'off' });
  expect(fork).toHaveBeenCalledOnce();
  expect(spawn).not.toHaveBeenCalled();
  await runtime.dispose();
});

it('spawns the worker through sandbox-exec when enforcement is on', async () => {
  const fork = launcher(); const spawn = launcher();
  const runtime = createIsolatedPluginRuntime({ ...base, fork: fork as never, spawn: spawn as never, sandbox: { ...sandbox, enforce: true, probe: { platform: 'darwin', exists: () => true } } });
  expect(runtime.sandbox).toEqual({ mode: 'enforced' });
  expect(fork).not.toHaveBeenCalled();
  const [command, args, options] = spawn.mock.calls[0] as [string, string[], { serialization: string; stdio: unknown[] }];
  expect(command).toBe('/usr/bin/sandbox-exec');
  expect(args[0]).toBe('-p');
  expect(args[1]).toContain('(allow file-read-data (subpath "/addon/pkg"))');
  expect(args[2]).toBe(process.execPath);
  expect(options.serialization).toBe('advanced');
  expect(options.stdio).toContain('ipc');
  await runtime.dispose();
});

it('runs unsandboxed with a visible reason where the OS has no sandbox yet', async () => {
  const fork = launcher(); const spawn = launcher();
  const runtime = createIsolatedPluginRuntime({ ...base, fork: fork as never, spawn: spawn as never, sandbox: { ...sandbox, enforce: true, probe: { platform: 'win32' } } });
  expect(runtime.sandbox.mode).toBe('unavailable');
  expect(fork).toHaveBeenCalledOnce();
  await runtime.dispose();
});

it('refuses to start, spawning nothing, when Linux bubblewrap is unusable', () => {
  const fork = launcher(); const spawn = launcher();
  expect(() => createIsolatedPluginRuntime({ ...base, fork: fork as never, spawn: spawn as never, sandbox: { ...sandbox, enforce: true, probe: { platform: 'linux', bwrap: () => ({ ok: false, reason: 'bwrap: denied' }) } } })).toThrow('bwrap: denied');
  expect(fork).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
});

it('refuses to start, spawning nothing, when macOS has no sandbox-exec', () => {
  const fork = launcher(); const spawn = launcher();
  expect(() => createIsolatedPluginRuntime({ ...base, fork: fork as never, spawn: spawn as never, sandbox: { ...sandbox, enforce: true, probe: { platform: 'darwin', exists: () => false } } })).toThrow('Plugin sandbox unavailable');
  expect(fork).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
});

const linuxProbe = { platform: 'linux' as const, exists: () => false, bwrap: () => ({ ok: true, path: '/usr/bin/bwrap' }) };
const grants = { readRoots: [], writeRoots: [], execPaths: ['/usr/bin/git'], network: true, dropped: [] };

it('Linux: puts a pipe at the seccomp fd and writes the program to it, ending the stream', () => {
  const written: unknown[] = [];
  const spawn = vi.fn(() => { const child = new FakeChild() as FakeChild & { stdio?: unknown[] }; child.stdio = [null, null, null, null, { on: vi.fn(), end: (data: unknown) => written.push(data) }]; state.workers.push(child); return child; });
  createIsolatedPluginRuntime({ ...base, fork: launcher() as never, spawn: spawn as never, sandbox: { ...sandbox, enforce: true, probe: linuxProbe } });
  const [, args, options] = spawn.mock.calls[0] as unknown as [string, string[], { stdio: unknown[] }];
  expect(options.stdio).toEqual(['ignore', 'inherit', 'inherit', 'ipc', 'pipe']);
  expect(options.stdio[SECCOMP_FD]).toBe('pipe');
  expect(args).toContain('--seccomp');
  expect(args[args.indexOf('--seccomp') + 1]).toBe(String(SECCOMP_FD));
  expect(written).toHaveLength(1);
  expect(Buffer.isBuffer(written[0])).toBe(true);
});

it('Linux: logs a failed delivery of the program instead of swallowing it', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const pipe = new EventEmitter() as EventEmitter & { end: () => void };
  pipe.end = () => {};
  const spawn = vi.fn(() => { const child = new FakeChild() as FakeChild & { stdio?: unknown[] }; child.stdio = [null, null, null, null, pipe]; state.workers.push(child); return child; });
  createIsolatedPluginRuntime({ ...base, fork: launcher() as never, spawn: spawn as never, sandbox: { ...sandbox, enforce: true, probe: linuxProbe } });
  pipe.emit('error', new Error('EPIPE'));
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('seccomp program delivery on fd 4 failed: EPIPE'));
  warn.mockRestore();
});

it('Linux: stops the launch and kills the worker when the seccomp pipe is missing', async () => {
  const spawn = launcher();
  expect(() => createIsolatedPluginRuntime({ ...base, fork: launcher() as never, spawn: spawn as never, sandbox: { ...sandbox, enforce: true, probe: linuxProbe } }))
    .toThrow('seccomp program could not be delivered');
  await Promise.resolve();
  expect(state.workers[0]?.signalCode).toBe('SIGKILL');
});

it('Linux: a plugin that declares exec gets the four plain stdio entries and no seccomp program', () => {
  const spawn = launcher();
  createIsolatedPluginRuntime({ ...base, fork: launcher() as never, spawn: spawn as never, sandbox: { spec: { ...sandbox.spec, grants }, enforce: true, probe: linuxProbe } });
  const [, args, options] = spawn.mock.calls[0] as unknown as [string, string[], { stdio: unknown[] }];
  expect(options.stdio).toEqual(['ignore', 'inherit', 'inherit', 'ipc']);
  expect(args).not.toContain('--seccomp');
});

it('asks an enforced worker for denial reports and records them; an unsandboxed worker is never asked and its reports are ignored', async () => {
  const spawn = launcher(); const fork = launcher();
  const sent = vi.spyOn(FakeChild.prototype, 'send');
  const enforced = createIsolatedPluginRuntime({ ...base, fork: fork as never, spawn: spawn as never, sandbox: { ...sandbox, enforce: true, probe: { platform: 'darwin', exists: () => true } } });
  expect(sent.mock.calls[0][0]).toMatchObject({ kind: 'initialize', data: { denialReport: true } });
  expect(enforced.sandbox.denials).toBeUndefined();
  state.workers[0].emit('message', { kind: 'denial', op: 'fs.readFile', code: 'EPERM', path: '/secret' });
  state.workers[0].emit('message', { kind: 'denial', op: 'fs.readFile', code: 'ENOENT', path: '/ignored' });
  expect(enforced.sandbox.denials).toEqual({ total: 1, samples: [{ op: 'fs.readFile', code: 'EPERM', path: '/secret' }] });
  await enforced.dispose();
  const off = createIsolatedPluginRuntime({ ...base, fork: fork as never, spawn: spawn as never });
  state.workers[1].emit('message', { kind: 'denial', op: 'fs.readFile', code: 'EPERM' });
  expect(off.sandbox).toEqual({ mode: 'off' });
  expect(sent.mock.calls[1][0]).not.toHaveProperty('data.denialReport');
  await off.dispose();
  sent.mockRestore();
});
