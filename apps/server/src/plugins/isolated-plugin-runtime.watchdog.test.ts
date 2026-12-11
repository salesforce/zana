import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@zana-ai/zcc-db', () => ({ sqliteWorkerConfiguration: () => ({}) }));

const state = vi.hoisted(() => ({ activeCommits: 0, workers: [] as Array<any>, exitOnKill: true }));
class FakeChild extends EventEmitter {
  exitCode: number | null = null; signalCode: string | null = null; pid: number | undefined = 4242; connected = true; channel = { unref() {} };
  killed: string[] = [];
  send() { return true; }
  unref() {}
  kill(signal: string) {
    this.killed.push(signal);
    if (state.exitOnKill) queueMicrotask(() => { this.signalCode = signal; this.emit('exit', null, signal); });
    return true;
  }
}
const fakeFork = ((..._args: unknown[]) => { const child = new FakeChild(); state.workers.push(child); return child; }) as never;
vi.mock('./plugin-worker-bridge.js', () => ({
  PEER_WORKER_COMMIT_TIMEOUT_MS: 10_000,
  createPluginWorkerBridge: () => ({ get activeCommits() { return state.activeCommits; }, dispose: vi.fn(), encode: vi.fn(() => ({})), retainedFunctions: 0 })
}));
const { createIsolatedPluginRuntime, PLUGIN_HEARTBEAT_TIMEOUT_MS, PLUGIN_STARTUP_TIMEOUT_MS, PLUGIN_WORKER_KILL_TIMEOUT_MS, pluginWorkerProcessEnv, resolvePluginWorkerExecArgv } = await import('./isolated-plugin-runtime.js');

afterEach(() => { vi.useRealTimers(); state.activeCommits = 0; state.exitOnKill = true; state.workers.length = 0; });

function initialize(options: { entry?: string; heartbeatTimeoutMs?: number; startupTimeoutMs?: number } = {}) {
  const onFailure = vi.fn();
  const runtime = createIsolatedPluginRuntime({ api: {} as never, entry: 'x', generation: 1, databasePath: 'db', onFailure, fork: fakeFork, ...options });
  const worker = state.workers.at(-1) as EventEmitter;
  return { runtime, onFailure, worker };
}

function start(timeout: { heartbeatTimeoutMs?: number } = { heartbeatTimeoutMs: 1_000 }) {
  const f = initialize(timeout);
  f.worker.emit('message', { kind: 'ready' });
  return f;
}

it.each(['server.ts', 'server.tsx'])('allows a cold source import during the default startup window: %s', async entry => {
  vi.useFakeTimers();
  const f = initialize({ entry });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.onFailure).not.toHaveBeenCalled();
  f.worker.emit('message', { kind: 'ready' });
  await expect(f.runtime.started).resolves.toBeUndefined();
  // A slow source import must not extend the watchdog once the plugin is ready.
  await vi.advanceTimersByTimeAsync(20_000);
  expect(f.onFailure).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(250);
  expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Plugin event loop stopped responding' }));
  await f.runtime.dispose();
});

it.each(['server.mjs', 'server.js', 'server.ts.mjs'])('keeps the compiled startup deadline bounded: %s', async entry => {
  vi.useFakeTimers();
  const f = initialize({ entry });
  expect(PLUGIN_STARTUP_TIMEOUT_MS).toBe(40_000);
  await vi.advanceTimersByTimeAsync(39_999);
  expect(f.onFailure).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(f.runtime.started).rejects.toThrow('Plugin factory timed out');
  expect(f.onFailure).toHaveBeenCalledOnce();
  await f.runtime.dispose();
});

it('still terminates a source factory that exceeds its bounded startup allowance', async () => {
  vi.useFakeTimers();
  const f = initialize({ entry: 'server.ts' });
  // Heartbeats during imports do not waive the absolute startup deadline.
  for (let i = 0; i < 3; i++) {
    await vi.advanceTimersByTimeAsync(10_000);
    f.worker.emit('message', { kind: 'heartbeat' });
  }
  await vi.advanceTimersByTimeAsync(9_999);
  expect(f.onFailure).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(f.runtime.started).rejects.toThrow('Plugin factory timed out');
  expect(f.onFailure).toHaveBeenCalledOnce();
  await f.runtime.dispose();
});

it.each(['server.ts', 'server.mjs'])('honors an explicit startup deadline for %s', async entry => {
  vi.useFakeTimers();
  const f = initialize({ entry, startupTimeoutMs: 700 });
  await vi.advanceTimersByTimeAsync(699);
  expect(f.onFailure).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(f.runtime.started).rejects.toThrow('Plugin factory timed out');
  expect(f.onFailure).toHaveBeenCalledOnce();
  await f.runtime.dispose();
});

it('tolerates bounded synchronous plugin work by default and still fails a wedged worker', async () => {
  vi.useFakeTimers();
  expect(PLUGIN_HEARTBEAT_TIMEOUT_MS).toBe(20_000);
  const f = start({});
  // A supported 24MiB Design Docs journal blocks a contended runner for seconds.
  await vi.advanceTimersByTimeAsync(19_500);
  expect(f.onFailure).not.toHaveBeenCalled();
  // A heartbeat restarts the budget.
  f.worker.emit('message', { kind: 'heartbeat' });
  await vi.advanceTimersByTimeAsync(19_500);
  expect(f.onFailure).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Plugin event loop stopped responding' }));
  f.runtime.dispose();
});

it('allows a heartbeat after the server resumes without hiding a worker that stays hung', async () => {
  vi.useFakeTimers();
  const f = start();
  // Jump wall time without running timers, as on laptop sleep or a server stall.
  vi.setSystemTime(Date.now() + 60_000);
  await vi.advanceTimersByTimeAsync(250);
  expect(f.onFailure).not.toHaveBeenCalled();
  f.worker.emit('message', { kind: 'heartbeat' });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.onFailure).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(250);
  expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Plugin event loop stopped responding' }));
  await f.runtime.dispose();
});

it('bounds the resume allowance even when no queued heartbeat arrives', async () => {
  vi.useFakeTimers();
  const f = start();
  vi.setSystemTime(Date.now() + 60_000);
  await vi.advanceTimersByTimeAsync(1_250);
  expect(f.onFailure).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(250);
  expect(f.onFailure).toHaveBeenCalledOnce();
  await f.runtime.dispose();
});

it('exempts an in-flight peer commit from the heartbeat check only for a bounded grace', async () => {
  vi.useFakeTimers();
  const f = start();
  state.activeCommits = 1;
  // Well past the heartbeat timeout but inside the commit grace: a blocking commit is not a hung worker.
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.onFailure).not.toHaveBeenCalled();
  // A commit count that never moves (e.g. the worker failed to terminate) no longer disables the watchdog.
  await vi.advanceTimersByTimeAsync(5_500);
  expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Plugin event loop stopped responding' }));
  f.runtime.dispose();
});

it('treats a changing commit count as progress and restarts the grace', async () => {
  vi.useFakeTimers();
  const f = start();
  for (let i = 0; i < 4; i++) {
    state.activeCommits = 1 + (i % 2);
    await vi.advanceTimersByTimeAsync(10_000);
  }
  expect(f.onFailure).not.toHaveBeenCalled();
  // With no commits in flight the ordinary heartbeat check applies immediately.
  state.activeCommits = 0;
  await vi.advanceTimersByTimeAsync(500);
  expect(f.onFailure).toHaveBeenCalledOnce();
  f.runtime.dispose();
});

// Creates runtimes until capacity is exhausted, then lets every worker end so later tests see the same capacity.
function fillCapacity() {
  const children: EventEmitter[] = [];
  for (;;) {
    try { createIsolatedPluginRuntime({ api: {} as never, entry: 'x', generation: 1, databasePath: 'db', onFailure: vi.fn(), fork: fakeFork }); }
    catch (error) { expect((error as Error).message).toBe('Plugin worker capacity exceeded'); break; }
    children.push(state.workers.at(-1) as EventEmitter);
  }
  for (const child of children) child.emit('exit', 0, null);
  return children.length;
}

it('releases the capacity slot of a spawn that fails (error then close, no exit) and never releases twice', async () => {
  const baseline = fillCapacity();
  for (let i = 0; i < baseline + 3; i++) {
    const f = initialize();
    (f.worker as unknown as { pid: undefined }).pid = undefined;
    f.worker.emit('error', new Error('spawn ENOENT'));
    f.worker.emit('close', null, null);
    expect(f.onFailure).toHaveBeenCalledOnce();
  }
  expect(fillCapacity()).toBe(baseline);
  // A normal end emits exit and close: still one release.
  const f = initialize();
  f.worker.emit('exit', 0, null); f.worker.emit('close', 0, null);
  expect(fillCapacity()).toBe(baseline);
});

it('forks the worker with the allowlisted environment, a heap cap and the worker flag', () => {
  const calls: unknown[][] = [];
  const spy = ((...args: unknown[]) => { calls.push(args); return fakeFork(...args); }) as never;
  process.env.ZCC_TEST_UNLISTED_SECRET = 'secret-value-0123456789';
  try {
    const runtime = createIsolatedPluginRuntime({ api: {} as never, entry: 'x', generation: 1, databasePath: 'db', onFailure: vi.fn(), fork: spy });
    const [, args, options] = calls[0] as [string, string[], any];
    expect(args).toEqual(['--zcc-plugin-worker']);
    expect(options.env.ZCC_TEST_UNLISTED_SECRET).toBeUndefined();
    expect(options.execArgv).toContain('--max-old-space-size=384');
    expect(options.serialization).toBe('advanced');
    expect(options.stdio).toEqual(['ignore', 'inherit', 'inherit', 'ipc']);
    void runtime.dispose();
  } finally { delete process.env.ZCC_TEST_UNLISTED_SECRET; }
});

it('builds the process environment and exec argv', () => {
  expect(pluginWorkerProcessEnv({ PATH: '/bin', ZCC_HOST_ENROLL_TOKEN: 'x' }, false)).not.toHaveProperty('ZCC_HOST_ENROLL_TOKEN');
  expect(pluginWorkerProcessEnv({ PATH: '/bin' }, false)).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
  expect(pluginWorkerProcessEnv({ PATH: '/bin' }, true).ELECTRON_RUN_AS_NODE).toBe('1');
  expect(resolvePluginWorkerExecArgv('/w/worker.js')).toEqual(['--max-old-space-size=384']);
  const ts = resolvePluginWorkerExecArgv('/w/worker.ts', { resolve: () => '/x/tsx/index.js' } as never);
  expect(ts.slice(1)).toEqual(['--import', 'file:///x/tsx/index.js']);
});

it('terminates by killing the process and waiting for its exit, once', async () => {
  const f = start();
  const first = f.runtime.dispose();
  expect(f.runtime.dispose()).toBe(first);
  await first;
  expect(f.worker.killed).toEqual(['SIGKILL']);
});

it('does not kill a process that already exited', async () => {
  const f = start();
  f.worker.exitCode = 0;
  await f.runtime.dispose();
  expect(f.worker.killed).toEqual([]);
});

it('treats a kill that throws on an already-dead process as terminated', async () => {
  const f = start();
  f.worker.kill = () => { f.worker.signalCode = 'SIGKILL'; throw new Error('ESRCH'); };
  await expect(f.runtime.dispose()).resolves.toBeUndefined();
});

it('reports termination as unproven when the process never exits after SIGKILL', async () => {
  vi.useFakeTimers();
  state.exitOnKill = false;
  const f = start();
  const termination = f.runtime.dispose();
  const assertion = expect(termination).rejects.toThrow('did not exit after SIGKILL');
  await vi.advanceTimersByTimeAsync(PLUGIN_WORKER_KILL_TIMEOUT_MS);
  await assertion;
});

it('fails the runtime when the worker process exits or errors, ignoring junk messages', async () => {
  const exited = start();
  exited.worker.emit('message', null); exited.worker.emit('message', 'junk');
  exited.worker.exitCode = 1; exited.worker.emit('exit', 1, null);
  expect(exited.onFailure).toHaveBeenCalledWith(expect.objectContaining({ message: 'Plugin worker exited' }));
  const errored = start();
  errored.worker.emit('error', new Error('spawn failed'));
  expect(errored.onFailure).toHaveBeenCalledWith(expect.objectContaining({ message: 'spawn failed' }));
  const reported = start();
  reported.worker.emit('message', { kind: 'failure', message: 'factory broke' });
  expect(reported.onFailure).toHaveBeenCalledWith(expect.objectContaining({ message: 'factory broke' }));
});

it('disposes a legacy-ready worker without failing', async () => {
  const f = initialize();
  f.worker.emit('message', { kind: 'ready', legacy: true });
  await f.runtime.started;
  expect(f.runtime.isAlive()).toBe(false);
  expect(f.onFailure).not.toHaveBeenCalled();
});
