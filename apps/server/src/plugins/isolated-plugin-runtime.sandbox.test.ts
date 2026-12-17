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
