import { runInNewContext } from 'node:vm';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { installDenialShim } from './plugin-denial-shim.js';
import { applyPluginSqliteMigrations } from './plugin-database-migrations.js';
import { serializeSshPreparation } from './ssh-connection-providers.js';
import { backupCopyHandle, createPluginDatabaseBackup } from './plugin-database-backup.js';
import { createPluginWorkerBridge, PEER_WORKER_EXECUTION_TIMEOUT_MS } from './plugin-worker-bridge.js';
import { parentProcessPort, PLUGIN_WORKER_PROCESS_FLAG, type ProcessPort } from './plugin-process-port.js';
import type { ZccPluginApi, PluginDatabase } from '@zana-ai/zcc-plugin-sdk';

export interface PluginWorkerOptions {
  /**
   * Ends this process. Explicit because `isMainThread` is true in a forked child, so a thread check cannot tell a
   * worker process from the server. Absent in tests, which must never exit their runner.
   */
  exitProcess?: () => void;
}

export async function runPluginWorker(port: ProcessPort | undefined = parentProcessPort(), options: PluginWorkerOptions = {}) {
  if (!port) throw new Error('Plugin worker requires a parent port');
  const workerData = await new Promise<any>(resolve => port.once('message', message => resolve(message.data)));
  let database: any;
  let databaseApi: PluginDatabase | undefined;
  let commitState: { asyncInvalid: boolean } | undefined;
  const bridge = createPluginWorkerBridge(port, 'plugin', { commitSync: callback => {
    const state = { asyncInvalid: false };
    commitState = state;
    try {
      const run = () => {
        const result = runInNewContext('callback()', { callback }, { timeout: PEER_WORKER_EXECUTION_TIMEOUT_MS });
        if (result && typeof result.then === 'function') {
          state.asyncInvalid = true;
          void Promise.resolve(result).catch(() => {});
          throw new Error('peer commit fence requires synchronous callback');
        }
        if (state.asyncInvalid) throw new Error('peer commit fence requires synchronous callback');
        return result;
      };
      // Open the worker-owned database before the callback so first-use writes roll back too.
      api.storage.database();
      return database.transaction(run)();
    } catch (error) {
      if (state.asyncInvalid || (error as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
        // A rejected async continuation must never get another turn to write.
        port.postMessage({ kind: 'failure', message: error instanceof Error ? error.message : String(error) });
        database?.close();
        options.exitProcess?.();
      }
      throw error;
    } finally { commitState = undefined; }
  }, exitProcess: options.exitProcess,
  onDeferredFailure: error => { console.error('[plugin-worker] host call failed', error.message); } });
  const api = bridge.decode(workerData.api) as ZccPluginApi;
  if (api.sshConnections) {
    const register = api.sshConnections.register;
    api.sshConnections.register = provider => register(serializeSshPreparation(provider));
  }
  const serviceCall = bridge.decode(workerData.serviceCall) as (id: string, method: string, args: unknown[]) => Promise<unknown>;
  const require = createRequire(import.meta.url);

  api.storage.database = (): PluginDatabase => {
    if (databaseApi) return databaseApi;
    if (!database) {
      const Sqlite = require(workerData.sqlite.modulePath);
      database = new Sqlite(workerData.databasePath, { nativeBinding: workerData.sqlite.nativeBinding, timeout: 25 });
      database.pragma('journal_mode = WAL');
    }
    const db = database;
    databaseApi = {
      prepare: sql => db.prepare(sql),
      runScript: sql => { db.exec(sql); },
      transaction: fn => db.transaction(() => {
        if (fn.constructor.name === 'AsyncFunction') throw new Error('Plugin database transaction requires synchronous callback');
        const result = fn();
        if (result && typeof (result as { then?: unknown }).then === 'function') {
          if (commitState) commitState.asyncInvalid = true;
          void Promise.resolve(result).catch(() => {});
          throw new Error('Plugin database transaction requires synchronous callback');
        }
        if (commitState?.asyncInvalid) throw new Error('Plugin database transaction requires synchronous callback');
        return result;
      })(),
      migrate: statements => applyPluginSqliteMigrations(sql => db.exec(sql), sql => db.prepare(sql), fn => db.transaction(fn)(), statements)
    };
    return databaseApi;
  };
  // Backups stay in the worker: the parent never opens the isolated plugin's database.
  const backupLifetime = new AbortController();
  api.storage.backupDatabase = createPluginDatabaseBackup({
    pluginId: String(api.pluginId ?? 'plugin'),
    pluginDir: dirname(workerData.databasePath),
    lifetime: backupLifetime.signal,
    source: () => { api.storage.database(); return database; },
    openCopy: (file) => backupCopyHandle(new (require(workerData.sqlite.modulePath))(file, { nativeBinding: workerData.sqlite.nativeBinding, timeout: 25 }))
  });
  // A Promise cannot cross the bridge: the host hands back wait(), and the exit promise is rebuilt here.
  if (api.process?.spawn) {
    const hostSpawn = api.process.spawn as unknown as (command: string, args: string[], options?: unknown) => Promise<{ pid: number; wait(): Promise<number | null> }>;
    api.process.spawn = async (command, args, options) => {
      const handle = await hostSpawn(command, args, options);
      return { pid: handle.pid, exited: Promise.resolve(handle.wait()).catch(() => null) };
    };
  }
  // Another plugin lives in another process, so every cross-plugin call is asynchronous. A member that is not a function
  // is read by calling it with no arguments; membership cannot be known without a round trip, so `in` is always true.
  api.services.use = <T extends object>(id: string): T => new Proxy({} as T, {
    get(_target, method) {
      if (method === 'then' || typeof method === 'symbol') return undefined;
      return (...args: unknown[]) => serviceCall(id, method, args);
    },
    has(_target, method) { return typeof method === 'string'; }
  });
  installLocalHandles(api, workerData.localHttpBase as string | undefined);
  // Contracts are advisory in core; validation wrappers and closures stay in the worker.
  api.rpc.register = (_contract, handlers) => { for (const [name, handler] of Object.entries(handlers)) api.rpc.method(name, handler as (args: unknown) => unknown); };

  const heartbeat = setInterval(() => port.postMessage({ kind: 'heartbeat' }), 100);
  heartbeat.unref();
  port.on('close', () => { clearInterval(heartbeat); backupLifetime.abort(); bridge.dispose(); database?.close(); });
  try {
    // Before the plugin is imported, so every module it loads sees the wrapped APIs.
    if (workerData.denialReport === true) installDenialShim(denial => port.postMessage({ kind: 'denial', ...denial }));
    const entry = workerData.entry as string;
    let mod: { default?: unknown };
    if (/\.tsx?$/.test(entry)) {
      const imported = await import('jiti');
      const createJiti = imported.createJiti ?? (imported.default as any)?.createJiti ?? imported.default;
      if (typeof createJiti !== 'function') throw new Error('jiti createJiti is unavailable');
      mod = await createJiti(import.meta.url, { moduleCache: false, fsCache: false }).import(entry);
    } else { mod = await import(`${pathToFileURL(entry).href}?v=${workerData.generation}`); }
    if (typeof mod.default === 'function') {
      await mod.default(api);
      // Registration calls are not awaited by plugins; a refused one fails activation here instead of being lost.
      const refused = await bridge.drainDeferred();
      if (refused) throw refused;
      port.postMessage({ kind: 'ready' });
    } else if (mod.default && typeof mod.default === 'object' && typeof (mod.default as any).setup === 'function') {
      // Legacy MainModule setup still belongs to its existing desktop process host.
      port.postMessage({ kind: 'ready', legacy: true });
    } else { throw new Error(`plugin server entry must default-export a factory: ${entry}`); }
  } catch (error) {
    port.postMessage({ kind: 'failure', message: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * SDK members that return a value the plugin uses on the spot cannot wait for a reply. The worker answers them from
 * state it owns and forwards the effect to the host; the host call still happens, only its result is not awaited.
 */
function installLocalHandles(api: ZccPluginApi, localHttpBase: string | undefined) {
  const quiet = <T,>(promise: Promise<T>) => { promise.catch(() => undefined); return promise; };
  if (api.settings?.define) {
    const define = api.settings.define as unknown as (descriptors: unknown) => Promise<{ get(): Promise<unknown>; onChange(listener: unknown): void }>;
    (api.settings as any).define = (descriptors: unknown) => {
      const remote = define(descriptors);
      quiet(remote);
      return { get: () => remote.then(handle => handle.get()), onChange: (listener: unknown) => { void remote.then(handle => handle.onChange(listener)).catch(() => undefined); } };
    };
  }
  const agents = api.agents as any;
  for (const name of ['experimental_registerProvider', 'experimental_registerPtyHarness']) {
    const register = agents?.[name] as ((declaration: unknown) => Promise<{ unregister(): void; refreshServerEnvironment?(): Promise<void> }>) | undefined;
    if (!register) continue;
    agents[name] = (declaration: unknown) => {
      const remote = register(declaration);
      quiet(remote);
      return {
        unregister: () => { void remote.then(handle => handle.unregister()).catch(() => undefined); },
        ...(name === 'experimental_registerProvider' ? {
          refreshServerEnvironment: () => remote.then(handle => handle.refreshServerEnvironment?.())
        } : {})
      };
    };
  }
  const host = api.host as any;
  if (host?.experimental_client) {
    const client = host.experimental_client as (options?: unknown) => Promise<Record<string, (...args: any[]) => any>>;
    // The SDK types this as returning the client itself; the host call it stands for is asynchronous here.
    host.experimental_client = (options?: unknown) => {
      const remote = client(options);
      quiet(remote);
      return {
        call: (...args: unknown[]) => remote.then(handle => handle.call!(...args)),
        experimental_onSignal: (...args: unknown[]) => { const off = remote.then(handle => handle.experimental_onSignal!(...args)); quiet(off); return () => { void off.then(stop => stop()).catch(() => undefined); }; },
        experimental_onWorkerExit: (...args: unknown[]) => { const off = remote.then(handle => handle.experimental_onWorkerExit!(...args)); quiet(off); return () => { void off.then(stop => stop()).catch(() => undefined); }; }
      };
    };
  }
  const connections = (api.sdk as any)?.peers?.connections;
  for (const name of ['onChange', 'onConnectionRemoving']) {
    const subscribe = connections?.[name] as ((handler: unknown) => Promise<() => void>) | undefined;
    if (!subscribe) continue;
    // The SDK types these as returning the unsubscribe itself. The host call is asynchronous here, so hand back a
    // function now; it releases the subscription once the host has answered. A refused subscription is logged.
    connections[name] = (handler: unknown) => {
      const remote = Promise.resolve(subscribe.call(connections, handler));
      remote.catch(error => { console.error('[plugin-worker] host call failed', error instanceof Error ? error.message : String(error)); });
      return () => { void remote.then(off => off()).catch(() => undefined); };
    };
  }
  if (api.http) {
    const routes = new Set<string>();
    const route = api.http.route as unknown as (method: string, path: string, handler: unknown) => Promise<void>;
    (api.http as any).route = (method: string, path: string, handler: unknown) => {
      // The host rejects a bad path asynchronously; mirror the cheap check so the plugin still throws at the call.
      if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('http route path must start with /');
      // Record the path only once the host accepts it, so localUrl never names a refused route.
      return route(method, path, handler).then(() => { routes.add(path); });
    };
    (api.http as any).localUrl = (path: string) => localHttpBase && routes.has(path) ? `${localHttpBase}${path}` : null;
  }
}

if (process.argv.includes(PLUGIN_WORKER_PROCESS_FLAG) && typeof process.send === 'function') {
  const port = parentProcessPort();
  // An orphaned worker (server gone) must not linger.
  port.on('close', () => process.exit(0));
  void runPluginWorker(port, { exitProcess: () => process.exit(1) }).catch(error => port.postMessage({ kind: 'failure', message: error instanceof Error ? error.message : String(error) }));
}
