import { fork, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { sqliteWorkerConfiguration } from '@zana-ai/zcc-db';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk';
import { createPluginWorkerBridge, PEER_WORKER_COMMIT_TIMEOUT_MS } from './plugin-worker-bridge.js';
import { isDeniedPluginEnvName, pluginWorkerEnv } from './plugin-env.js';
import { childProcessPort } from './plugin-process-port.js';
import { PLUGIN_WORKER_PROCESS_FLAG } from './plugin-process-port.js';
import { recordDenial } from './plugin-denial-shim.js';
import { planPluginWorkerLaunch, pluginWorkerStdio, SECCOMP_FD, workerRuntimeReadRoots, type PluginSandboxSpec, type PluginSandboxState, type PluginSandboxProbe } from './plugin-sandbox.js';

/**
 * Silence tolerated from a ready plugin worker before it is declared hung. The worker runs off the server thread, so
 * synchronous plugin work never stalls the app; this only has to separate a wedged worker from a busy one. Plugins
 * legitimately do synchronous SQLite work (Design Docs journals a supported 24MiB paired document in ~0.75s on fast
 * hardware), so the budget keeps several-fold headroom for slower machines and
 * concurrent test runners.
 */
/** Dispatches one cross-plugin call from a worker; members that could reach a prototype are never invoked. */
export async function callPluginService(services: Pick<ZccPluginApi['services'], 'use'>, id: string, method: string, args: unknown[]): Promise<unknown> {
  if (['constructor', 'prototype', '__proto__'].includes(method)) throw new Error('Invalid plugin service method');
  const service = services.use<Record<string, (...args: unknown[]) => Promise<unknown>>>(id);
  return await service[method]!(...args);
}
export const PLUGIN_HEARTBEAT_TIMEOUT_MS = 20_000;
// Electron startup can launch several isolated workers while loading plugin manifests. Keep activation below the
// product's 45s readiness probe, but allow one bounded contention window on shared CI runners.
export const PLUGIN_STARTUP_TIMEOUT_MS = 40_000;
// A 24MiB paired document needs multiple transient closure/hash copies during a rewrite.
export const PLUGIN_WORKER_MAX_OLD_GENERATION_SIZE_MB = 384;
// How long a killed worker may take to be reaped before termination is reported as unproven.
export const PLUGIN_WORKER_KILL_TIMEOUT_MS = 10_000;

let active = 0;
function workerEntry(): string {
  for (const relative of ['./plugin-server-worker.js', '../plugin-server-worker.js', './plugin-server-worker.ts']) {
    const file = fileURLToPath(new URL(relative, import.meta.url));
    if (existsSync(file)) return file;
  }
  throw new Error('Plugin server worker entry is unavailable');
}

export function resolvePluginWorkerExecArgv(entry: string, requireFn = createRequire(import.meta.url), sandboxed = false): string[] {
  // A process, unlike a worker thread, has no resourceLimits: the heap cap is a V8 flag. Stack size is the V8 default.
  const argv = [`--max-old-space-size=${PLUGIN_WORKER_MAX_OLD_GENERATION_SIZE_MB}`];
  if (!entry.endsWith('.ts')) return argv;
  // A sandboxed source worker cannot spawn esbuild on a cache miss. Use
  // the existing in-process transpiler and resolve the workspace SDK sources.
  if (sandboxed) return [...argv, '--conditions=source', '--import', import.meta.resolve('jiti/register')];
  return [...argv, '--import', pathToFileURL(requireFn.resolve('tsx')).href];
}

/** Environment for the forked worker: the allowlist, plus what Electron needs to run a script instead of the app. */
export function pluginWorkerProcessEnv(source: Readonly<Record<string, string | undefined>> = process.env, electron = Boolean(process.versions.electron), legacy = false, declared: readonly string[] = []): Record<string, string> {
  return { ...pluginWorkerEnv(source, { legacy, declared }), ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) };
}

/** Paths the sandboxed worker reads besides its plugin: the entry's package, every `node_modules`, the SQLite addon. */
function sandboxReadRoots(entry: string): string[] {
  const sqlite = sqliteWorkerConfiguration();
  return workerRuntimeReadRoots(entry, [sqlite.modulePath, sqlite.nativeBinding].filter((path): path is string => typeof path === 'string'));
}

/**
 * A sandboxed worker starts in the plugin's own data directory, not the server's cwd. The server cwd is usually under the
 * home directory, which the profile denies reading; with `--import jiti/register` (source workers) the loader thread
 * then wedges until the 40s startup timeout instead of failing. The data directory is always readable and writable.
 */
export function sandboxWorkerCwd(dataDir: string | undefined): string | undefined {
  return dataDir && existsSync(dataDir) ? dataDir : undefined;
}

export function createIsolatedPluginRuntime(options: {
  api: ZccPluginApi; entry: string; generation: number; databasePath: string;
  onFailure(error: Error): void; startupTimeoutMs?: number; heartbeatTimeoutMs?: number;
  admitCall?: () => void;
  /** Base URL of this plugin's HTTP routes (no trailing slash), for the worker-local `http.localUrl`. */
  localHttpBase?: string;
  /** Test seam: replaces `child_process.fork`. */
  fork?: typeof fork;
  /** Test seam: replaces `child_process.spawn`, used when the worker starts under the sandbox launcher. */
  spawn?: typeof spawn;
  /**
   * H7 sandbox. `enforce` is on by default for users (#1214 PR 8); `AppConfig.pluginSandbox: 'off'` or ZCC_PLUGIN_SANDBOX=off turns it off, and the e2e fixture pins it off. The spec
   * names the paths this worker may read and write; the launcher adds the runtime and `node_modules` roots itself.
   */
  sandbox?: { enforce: boolean; spec: Omit<PluginSandboxSpec, 'execPath' | 'readRoots'>; probe?: PluginSandboxProbe };
  /** Opt-in: give the worker the server environment minus the credential denylist instead of the allowlist. */
  legacyEnv?: boolean;
  /** Extra exact variable names for the worker (bundled plugins only; see `parseDeclaredEnvNames`). */
  declaredEnv?: readonly string[];
  /** Values the host already resolved (`zcc.sandbox.envFrom`, bundled plugins only); added after the allowlist, denylist still wins. */
  resolvedEnv?: Readonly<Record<string, string>>;
}) {
  if (active >= 64) throw new Error('Plugin worker capacity exceeded');
  const entry = workerEntry();
  const execArgv = resolvePluginWorkerExecArgv(entry, undefined, options.sandbox?.enforce === true);
  // Encode without exposing filesystem access or authority from a caller's free text.
  // The proxy binds each function to this already authenticated API instance.
  let bridge!: ReturnType<typeof createPluginWorkerBridge>;
  const workerEnv = {
    ...pluginWorkerProcessEnv(process.env, Boolean(process.versions.electron), options.legacyEnv === true, options.declaredEnv),
    ...Object.fromEntries(Object.entries(options.resolvedEnv ?? {}).filter(([name]) => !isDeniedPluginEnvName(name)))
  };
  // macOS: a refused sandbox throws before anything is spawned, so no slot is taken and the plugin fails visibly (D2).
  // Linux: an unusable bwrap throws the same way (#1214). Only an OS with no backend (Windows) starts unsandboxed via fork.
  const launch = planPluginWorkerLaunch({
    enforce: options.sandbox?.enforce === true,
    execPath: process.execPath, execArgv, entry, entryArgs: [PLUGIN_WORKER_PROCESS_FLAG],
    spec: options.sandbox?.spec ?? { pluginRoot: '', dataDir: '' },
    resolveReadRoots: () => sandboxReadRoots(entry),
    probe: options.sandbox?.probe
  });
  // A copy: the denial summary is mutated as the worker reports, and the launch plan's state may be shared.
  const sandboxState: PluginSandboxState = { ...launch.state };
  const worker: ChildProcess = launch.state.mode === 'enforced'
    ? (options.spawn ?? spawn)(launch.command, launch.args, { env: workerEnv, cwd: sandboxWorkerCwd(options.sandbox?.spec.dataDir), serialization: 'advanced', stdio: pluginWorkerStdio(Boolean(launch.seccomp)), windowsHide: true })
    : (options.fork ?? fork)(entry, [PLUGIN_WORKER_PROCESS_FLAG], { execArgv, env: workerEnv, serialization: 'advanced', stdio: pluginWorkerStdio(false), windowsHide: true });
  // bubblewrap reads its seccomp program from this pipe until end of file, then loads it before starting the worker.
  // Without the program the worker would run unfiltered or not start, so a missing pipe stops the launch.
  if (launch.seccomp) {
    const pipe = worker.stdio?.[SECCOMP_FD];
    if (!pipe || !('end' in pipe)) {
      try { worker.kill('SIGKILL'); } catch { /* already gone */ }
      throw new Error(`Plugin sandbox unavailable: the seccomp program could not be delivered to bubblewrap (no pipe on fd ${SECCOMP_FD})`);
    }
    pipe.on('error', (error: Error) => console.warn(`[plugin-sandbox] seccomp program delivery on fd ${SECCOMP_FD} failed: ${error.message}`));
    pipe.end(launch.seccomp);
  }
  active++;
  // A failed spawn emits `error` then `close` and never `exit`, so the slot is released on whichever ends the process first.
  let slotReleased = false;
  const releaseSlot = () => { if (!slotReleased) { slotReleased = true; active--; } };
  worker.once('close', releaseSlot);
  // One exit promise, created at spawn, observes the real end of the process for every later decision.
  const exited = new Promise<void>(resolve => {
    if (worker.exitCode !== null || worker.signalCode !== null) { resolve(); return; }
    worker.once('exit', () => resolve());
    worker.once('error', () => { if (worker.exitCode !== null || worker.signalCode !== null || worker.pid === undefined) resolve(); });
  });
  const exitedFlag = () => worker.exitCode !== null || worker.signalCode !== null;
  // Killing is not proof of death: terminate resolves only once the process has been reaped, and rejects otherwise so
  // the bridge's commit fence keeps its poison path (it never releases an executing lease on an unproven kill).
  let workerTermination: Promise<void> | undefined;
  const terminate = () => workerTermination ??= (async () => {
    if (!exitedFlag()) {
      try { worker.kill('SIGKILL'); } catch (cause) { if (!exitedFlag()) throw cause; return; }
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Plugin worker did not exit after SIGKILL')), PLUGIN_WORKER_KILL_TIMEOUT_MS); timer.unref(); });
      try { await Promise.race([exited, timeout]); } finally { clearTimeout(timer); }
    }
  })();
  const port = childProcessPort(worker);
  bridge = createPluginWorkerBridge(port, 'server', { terminate, admitCall: options.admitCall });
  let stopped = false;
  let ready = false;
  let lastHeartbeat = Date.now();
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const started = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // Disposal can race the installer attaching its await during application shutdown.
  void started.catch(() => {});
  // Source installs also pay for uncached TypeScript graph loading before their factory runs. Compiled workers can
  // contend with startup's other plugin workers, so both get one bounded allowance before activation degrades.
  const startupTimeoutMs = options.startupTimeoutMs ?? PLUGIN_STARTUP_TIMEOUT_MS;
  const startup = setTimeout(() => fail(new Error('Plugin factory timed out')), startupTimeoutMs);
  // A synchronous peer commit blocks worker heartbeats, so it is exempt — but only for a bounded grace. The bridge
  // terminates a commit at PEER_WORKER_COMMIT_TIMEOUT_MS; a count that stops moving past that (e.g. a failed
  // termination) must not disable the watchdog forever. Any change in the count is progress and restarts the grace.
  let commitCount = 0, commitProgressAt = 0;
  const commitGraceActive = (now: number) => {
    const count = bridge.activeCommits;
    if (count !== commitCount) { commitCount = count; commitProgressAt = now; }
    return count > 0 && now - commitProgressAt < PEER_WORKER_COMMIT_TIMEOUT_MS + 5_000;
  };
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? PLUGIN_HEARTBEAT_TIMEOUT_MS;
  let lastWatchdogCheck = Date.now();
  const watchdog = setInterval(() => {
    const now = Date.now();
    // Sleep and a stalled server delay this timer as well as worker messages. Give
    // queued heartbeats a bounded chance to arrive before blaming the worker.
    if (now - lastWatchdogCheck > Math.max(1_000, heartbeatTimeoutMs)) lastHeartbeat = now;
    lastWatchdogCheck = now;
    if (ready && !commitGraceActive(now) && now - lastHeartbeat > heartbeatTimeoutMs) fail(new Error('Plugin event loop stopped responding'));
  }, 250);
  watchdog.unref();
  let termination: Promise<void> | undefined;
  function dispose(error = new Error('Plugin runtime stopped')): Promise<void> {
    if (termination) return termination;
    stopped = true; clearTimeout(startup); clearInterval(watchdog);
    bridge.dispose(error); if (!ready) rejectReady(error);
    termination = terminate().then(() => undefined);
    void termination.catch(() => {}); // Observe failure immediately; strict teardown still awaits the original promise.
    return termination;
  }
  function fail(error: Error) { if (stopped) return; dispose(error); options.onFailure(error); }
  worker.on('message', (message: any) => {
    if (!message || typeof message !== 'object') return;
    if (message.kind === 'heartbeat') lastHeartbeat = Date.now();
    if (message.kind === 'ready') { ready = true; lastHeartbeat = Date.now(); clearTimeout(startup); resolveReady(); if (message.legacy) dispose(); }
    if (message.kind === 'failure') fail(new Error(message.message));
    if (message.kind === 'denial' && sandboxState.mode === 'enforced') recordDenial(sandboxState, message);
  });
  worker.once('error', error => { if (worker.pid === undefined) releaseSlot(); fail(error instanceof Error ? error : new Error(String(error))); });
  worker.once('exit', () => { releaseSlot(); fail(new Error('Plugin worker exited')); });
  worker.unref(); worker.channel?.unref?.();
  // Providers live in other plugin processes, so a call always settles asynchronously. The services adapter calls a
  // function member, reads a non-function member when called with no arguments, and rejects an unknown method.
  const serviceCall = (id: string, method: string, args: unknown[]) => callPluginService(options.api.services, id, method, args);
  // A first message supplies the API after the endpoint is listening.
  try { port.postMessage({ kind: 'initialize', data: {
    api: bridge.encode(options.api),
    serviceCall: bridge.encode(serviceCall),
    ...(sandboxState.mode === 'enforced' ? { denialReport: true } : {}),
    entry: options.entry, generation: options.generation, databasePath: options.databasePath, sqlite: sqliteWorkerConfiguration(),
    ...(options.localHttpBase ? { localHttpBase: options.localHttpBase } : {})
  }}); } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
  return { sandbox: sandboxState, started, dispose, isAlive: () => !stopped && (bridge.fault as { code?: string } | undefined)?.code !== 'PLUGIN_TERMINATION_FAILED', isBusy: () => bridge.isBusy(), get retainedFunctions() { return bridge.retainedFunctions; } };
}
