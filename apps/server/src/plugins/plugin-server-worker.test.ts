import type { PluginSshConnectionProvider } from '@zana-ai/zcc-plugin-sdk/server';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { sqliteWorkerConfiguration } from '@zana-ai/zcc-db';
import { callPluginService } from './isolated-plugin-runtime.js';

const transport = vi.hoisted(() => ({ dispose: vi.fn(), commitSync: undefined as ((callback: () => any) => any) | undefined, exitProcess: undefined as (() => void) | undefined, drain: undefined as unknown, onDeferredFailure: undefined as ((error: Error) => void) | undefined }));
// These tests exercise worker startup/API behavior without blocking this test
// thread on a real synchronous bridge. Real transport and ABI run in Electron.
vi.mock('./plugin-worker-bridge.js', () => ({ PEER_WORKER_EXECUTION_TIMEOUT_MS: 5000, createPluginWorkerBridge: (_port: unknown, _side: unknown, options: any) => {
  transport.commitSync = options.commitSync; transport.exitProcess = options.exitProcess; transport.onDeferredFailure = options.onDeferredFailure;
  return { decode: (value: unknown) => value, dispose: transport.dispose, drainDeferred: async () => transport.drain };
} }));
const shim = vi.hoisted(() => ({ install: vi.fn<(sink: (denial: { op: string; code: string }) => void) => void>() }));
vi.mock('./plugin-denial-shim.js', () => ({ installDenialShim: shim.install }));
import { runPluginWorker } from './plugin-server-worker';
import type { ProcessPort } from './plugin-process-port';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); transport.dispose.mockClear(); transport.drain = undefined; });

async function fixture(source: string, extension = 'mjs', apiExtra: Record<string, unknown> = {}, extraData: Record<string, unknown> = {}, exitProcess?: () => void) {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-worker-api-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, `server.${extension}`); await writeFile(entry, source);
  const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
  cleanups.push(async () => { port.emit('close'); });
  const handlers = new Map<string, (input: unknown) => unknown>();
  const api = {
    storage: { database: () => { throw Error('parent database must not be used'); } },
    rpc: { method: (name: string, handler: (input: unknown) => unknown) => { handlers.set(name, handler); } },
    services: { use: () => ({}) },
    ...apiExtra
  };
  const sdk: Record<string, unknown> = { version: 2, sync: () => 'sync', lazy: () => Promise.resolve('lazy') };
  // Same shape the production services adapter presents: a function member is called, a data member is read with no arguments.
  const providerProxy = new Proxy({}, { get: (_t, name: string) => async (...args: unknown[]) => typeof sdk[name] === 'function' ? (sdk[name] as (...a: unknown[]) => unknown)(...args) : sdk[name] });
  const running = runPluginWorker(port as unknown as ProcessPort, { exitProcess });
  port.emit('message', { kind: 'initialize', data: {
    api, entry, generation: 1, databasePath: join(dir, 'plugin.sqlite'), sqlite: sqliteWorkerConfiguration(),
    serviceCall: (id: string, method: string, args: unknown[]) => callPluginService({ use: () => providerProxy } as never, id, method, args),
    ...extraData
  } });
  await running;
  return { dir, api, port, handlers };
}

it('initializes local SQLite transactions, service returns and RPC contract handlers', async () => {
  const f = await fixture(`export default async api => {
    const db = api.storage.database(); if (db !== api.storage.database()) throw Error('unstable database');
    db.migrate(['CREATE TABLE values_table (id INTEGER PRIMARY KEY, value TEXT)']);
    db.runScript("INSERT INTO values_table VALUES (1, 'local')");
    db.transaction(() => db.prepare('UPDATE values_table SET value = ?').run('transaction'));
    const sdk = api.services.use('trusted');
    api.rpc.register({}, { read: async () => ({ row: db.prepare('SELECT value FROM values_table').get(), sync: await sdk.sync(), lazy: await sdk.lazy(), version: await sdk.version(), present: 'version' in sdk, then: sdk.then, symbol: sdk[Symbol.iterator] }) });
  }`);
  expect(f.port.postMessage).toHaveBeenCalledWith({ kind: 'ready' });
  expect(await f.handlers.get('read')!({})).toEqual({ row: { value: 'transaction' }, sync: 'sync', lazy: 'lazy', version: 2, present: true, then: undefined, symbol: undefined });
  await new Promise(resolve => setTimeout(resolve, 120));
  expect(f.port.postMessage).toHaveBeenCalledWith({ kind: 'heartbeat' });
  f.port.emit('close'); expect(transport.dispose).toHaveBeenCalled();
});

it('loads TypeScript factories through jiti', async () => {
  const f = await fixture(`export default (api: any) => { const result: number = 42; api.rpc.method('value', () => result); };`, 'ts');
  expect(f.port.postMessage).toHaveBeenCalledWith({ kind: 'ready' });
  expect(f.handlers.get('value')!({})).toBe(42);
});

it('waits for the SSH provider in the worker to release its resources before preparing again', async () => {
  const cleanup = Promise.withResolvers<{ status: 'ready' }>();
  const prepare = vi.fn<PluginSshConnectionProvider['prepare']>().mockReturnValueOnce(cleanup.promise).mockResolvedValue({ status: 'ready' });
  const register = vi.fn<(provider: PluginSshConnectionProvider) => void>();
  await fixture('export default api => api.sshConnections.register({ owns: () => true, prepare: api.prepare })', 'mjs', {
    sshConnections: { register }, prepare
  });
  const provider = register.mock.calls[0]![0];
  const remote = { host: 'box' };
  const request = new AbortController();
  const first = provider.prepare(remote, request.signal);
  request.abort();
  const retry = provider.prepare(remote, new AbortController().signal);
  expect(prepare).toHaveBeenCalledOnce();
  cleanup.resolve({ status: 'ready' });
  await first;
  await expect(retry).resolves.toEqual({ status: 'ready' });
  expect(prepare).toHaveBeenCalledTimes(2);
});

it('delegates legacy setup without executing it in the worker', async () => {
  const f = await fixture(`export default { setup() { throw Error('legacy setup must use its existing process host'); } };`);
  expect(f.port.postMessage).toHaveBeenCalledWith({ kind: 'ready', legacy: true });
});

it.each([
  ['export default 3;', 'must default-export a factory'],
  ['export default () => { throw Error("factory failed"); };', 'factory failed'],
  ['export default () => { throw "string failure"; };', 'string failure'],
  ['invalid JavaScript ???', 'Parse']
])('reports import/factory failures without admitting a ready runtime', async (source, expected) => {
  const f = await fixture(source);
  expect(f.port.postMessage).toHaveBeenCalledWith({ kind: 'failure', message: expect.stringContaining(expected) });
  expect(f.port.postMessage).not.toHaveBeenCalledWith({ kind: 'ready' });
});

it('requires a parent port', async () => {
  await expect(runPluginWorker(null as never)).rejects.toThrow('requires a parent port');
});

it('rejects prototype-reaching service members before they cross the bridge', async () => {
  const f = await fixture(`export default api => { api.rpc.method('bad', () => api.services.use('trusted').constructor()); };`);
  await expect(f.handlers.get('bad')!({})).rejects.toThrow('Invalid plugin service method');
});

it('fails activation when a deferred registration was refused, and passes the exit hook to the bridge', async () => {
  const exit = vi.fn();
  transport.drain = new Error('duplicate command');
  const f = await fixture('export default () => {};', 'mjs', {}, {}, exit);
  expect(f.port.postMessage).toHaveBeenCalledWith({ kind: 'failure', message: 'duplicate command' });
  expect(f.port.postMessage).not.toHaveBeenCalledWith({ kind: 'ready' });
  transport.exitProcess!(); expect(exit).toHaveBeenCalledOnce();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  transport.onDeferredFailure!(new Error('late')); expect(log).toHaveBeenCalled(); log.mockRestore();
});

it('answers value-returning SDK members from worker-local handles while still calling the host', async () => {
  const unregister = vi.fn(), stop = vi.fn(), onChange = vi.fn(), onSignal = vi.fn(async () => stop);
  const define = vi.fn(async () => ({ get: async () => ({ greeting: 'hi' }), onChange }));
  const register = vi.fn(async () => ({ unregister }));
  const client = { call: vi.fn(async () => 'called'), experimental_onSignal: onSignal, experimental_onWorkerExit: vi.fn(async () => stop) };
  const route = vi.fn(async () => {});
  const f = await fixture(`export default api => {
    const settings = api.settings.define({ greeting: {} });
    const provider = api.agents.experimental_registerProvider({ id: 'p' });
    const harness = api.agents.experimental_registerPtyHarness({ id: 'h' });
    const client = api.host.experimental_client({});
    api.rpc.method('run', async () => {
      const off = client.experimental_onSignal('s', () => {}); const offExit = client.experimental_onWorkerExit(() => {});
      settings.onChange(() => {});
      const called = await client.call('x');
      const greeting = (await settings.get()).greeting;
      await new Promise(r => setTimeout(r, 5));
      off(); offExit(); provider.unregister(); harness.unregister();
      await new Promise(r => setTimeout(r, 5));
      let badRoute; try { api.http.route('GET', 'nope', () => {}); } catch (error) { badRoute = error.message; }
      await api.http.route('GET', '/ok', () => {});
      return { called, greeting, badRoute, ok: api.http.localUrl('/ok'), unknown: api.http.localUrl('/other') };
    });
  }`, 'mjs', { settings: { define }, agents: { experimental_registerProvider: register, experimental_registerPtyHarness: register }, host: { experimental_client: async () => client }, http: { route } }, { localHttpBase: 'http://127.0.0.1:1/p' });
  expect(await f.handlers.get('run')!({})).toEqual({ called: 'called', greeting: 'hi', badRoute: 'http route path must start with /', ok: 'http://127.0.0.1:1/p/ok', unknown: null });
  expect(unregister).toHaveBeenCalledTimes(2); expect(stop).toHaveBeenCalledTimes(2); expect(onChange).toHaveBeenCalledOnce(); expect(route).toHaveBeenCalledOnce();
});

it('forwards server environment refreshes only to provider handles and propagates failures', async () => {
  const refresh = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('disabled'));
  const f = await fixture(`export default api => {
    const provider = api.agents.experimental_registerProvider({ id: 'p' });
    const harness = api.agents.experimental_registerPtyHarness({ id: 'h' });
    api.rpc.method('refresh', async () => {
      await provider.refreshServerEnvironment();
      return 'refreshServerEnvironment' in harness;
    });
  }`, 'mjs', { agents: {
    experimental_registerProvider: async () => ({ unregister() {}, refreshServerEnvironment: refresh }),
    experimental_registerPtyHarness: async () => ({ unregister() {} })
  } });
  await expect(f.handlers.get('refresh')!({})).resolves.toBe(false);
  await expect(f.handlers.get('refresh')!({})).rejects.toThrow('disabled');
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('does not report a local URL for a route the host refused', async () => {
  const f = await fixture(`export default api => { api.rpc.method('u', async () => { try { await api.http.route('GET', '/dup', () => {}); } catch {} return api.http.localUrl('/dup'); }); };`, 'mjs', { http: { route: async () => { throw new Error('duplicate'); } } }, { localHttpBase: 'http://127.0.0.1:1/p' });
  expect(await f.handlers.get('u')!({})).toBeNull();
});

it('dispatches through the production service guard', async () => {
  const use = () => ({ x: async () => 1 });
  await expect(callPluginService({ use } as never, 'p', '__proto__', [])).rejects.toThrow('Invalid plugin service method');
  expect(await callPluginService({ use } as never, 'p', 'x', [])).toBe(1);
});

it('returns a null local URL when the host gave no HTTP base', async () => {
  const f = await fixture(`export default api => { api.http.route('GET', '/a', () => {}); api.rpc.method('u', () => api.http.localUrl('/a')); };`, 'mjs', { http: { route: async () => {} } });
  expect(f.handlers.get('u')!({})).toBeNull();
});

it('rolls back failed peer commits and rejects Promise-returning SQLite transactions', async () => {
  const f = await fixture(`export default api => {
    const db = api.storage.database(); db.migrate(['CREATE TABLE receipts (value TEXT)']);
    api.rpc.method('insert', () => db.prepare('INSERT INTO receipts VALUES (?)').run('committed'));
    api.rpc.method('read', () => db.prepare('SELECT value FROM receipts').all());
    api.rpc.method('asyncTxn', () => db.transaction(() => { db.prepare('INSERT INTO receipts VALUES (?)').run('rollback'); return Promise.resolve(); }));
  }`);
  const execute = transport.commitSync!;
  expect(execute(() => { f.handlers.get('insert')!({}); return 42; })).toBe(42);
  expect(() => execute(() => { f.handlers.get('insert')!({}); throw Error('failed'); })).toThrow('failed');
  expect(() => f.handlers.get('asyncTxn')!({})).toThrow('requires synchronous');
  expect(f.handlers.get('read')!({})).toEqual([{ value: 'committed' }]);
});

it('rolls back Promise peer results and retires worker before async continuations', async () => {
  const f = await fixture(`export default api => {
    const db = api.storage.database(); db.migrate(['CREATE TABLE receipts (value TEXT)']);
    api.rpc.method('insert', () => db.prepare('INSERT INTO receipts VALUES (?)').run('rollback'));
  }`);
  expect(() => transport.commitSync!(() => { f.handlers.get('insert')!({}); return Promise.resolve(42); })).toThrow('requires synchronous');
  expect(f.port.postMessage).toHaveBeenCalledWith({ kind: 'failure', message: 'peer commit fence requires synchronous callback' });
  expect(() => f.handlers.get('insert')!({})).toThrow(/not open/);
});

it('keeps nested async invalidation sticky when peer callback catches the transaction error', async () => {
  const f = await fixture(`export default api => {
    const db = api.storage.database(); db.migrate(['CREATE TABLE receipts (value TEXT)']);
    api.rpc.method('nested', () => db.transaction(() => {
      db.prepare('INSERT INTO receipts VALUES (?)').run('rollback');
      return Promise.resolve().then(() => db.prepare('INSERT INTO receipts VALUES (?)').run('late'));
    }));
    api.rpc.method('insert', () => db.prepare('INSERT INTO receipts VALUES (?)').run('caught'));
  }`);
  expect(() => transport.commitSync!(() => {
    try { f.handlers.get('nested')!({}); } catch {}
    f.handlers.get('insert')!({});
    return 42;
  })).toThrow('requires synchronous');
  expect(f.port.postMessage).toHaveBeenCalledWith({ kind: 'failure', message: 'peer commit fence requires synchronous callback' });
  await Promise.resolve();
  const { createSqliteDatabase } = await import('@zana-ai/zcc-db');
  const db = createSqliteDatabase(join(f.dir, 'plugin.sqlite'));
  try { expect(db.prepare('SELECT value FROM receipts').all()).toEqual([]); }
  finally { db.close(); }
});

it('takes database backups inside the worker from the worker-owned connection', async () => {
  const f = await fixture(`export default api => {
    const db = api.storage.database(); db.migrate(['CREATE TABLE receipts (value TEXT)']);
    db.prepare('INSERT INTO receipts VALUES (?)').run('in-copy');
    api.rpc.method('backup', () => api.storage.backupDatabase({ name: 'worker' }));
  }`);
  const result = await f.handlers.get('backup')!({}) as { path: string; name: string };
  expect(result).toMatchObject({ name: 'worker', path: expect.stringMatching(/backups\/worker\.db$/) });
  const { createSqliteDatabase } = await import('@zana-ai/zcc-db');
  const copy = createSqliteDatabase(result.path, { readonly: true });
  try {
    expect(copy.prepare('SELECT value FROM receipts').all()).toEqual([{ value: 'in-copy' }]);
    expect(copy.prepare('SELECT plugin_id FROM _zcc_backup').get()).toEqual({ plugin_id: 'plugin' });
  } finally { copy.close(); }
  f.port.emit('close');
  await expect(f.handlers.get('backup')!({})).rejects.toMatchObject({ code: 'aborted' });
});

it('rebuilds the spawn exit promise from the host wait() handle', async () => {
  const hostSpawn = vi.fn(async (_c: string, _a: string[], _o?: unknown) => ({ pid: 7, wait: () => Promise.resolve(3) }));
  const f = await fixture(`export default api => { api.rpc.method('run', async () => { const h = await api.process.spawn('echo', ['x'], { cwd: '/' }); return { pid: h.pid, code: await h.exited, keys: Object.keys(h).sort() }; }); };`, 'mjs', { process: { spawn: hostSpawn } });
  expect(await f.handlers.get('run')!({})).toEqual({ pid: 7, code: 3, keys: ['exited', 'pid'] });
  expect(hostSpawn).toHaveBeenCalledWith('echo', ['x'], { cwd: '/' });
});

it('resolves exited with null when the host wait() rejects', async () => {
  const hostSpawn = vi.fn(async () => ({ pid: 9, wait: () => Promise.reject(new Error('gone')) }));
  const f = await fixture(`export default api => { api.rpc.method('run', async () => (await api.process.spawn('x', [])).exited); };`, 'mjs', { process: { spawn: hostSpawn } });
  expect(await f.handlers.get('run')!({})).toBeNull();
});

it('leaves a plugin api without process.spawn untouched', async () => {
  const f = await fixture(`export default api => { api.rpc.method('has', () => 'process' in api); };`);
  expect(f.handlers.get('has')!({})).toBe(false);
});

it('returns a synchronous unsubscribe for peer connection subscriptions and logs a refused one', async () => {
  const release = vi.fn();
  const onChange = vi.fn(async () => release);
  const onConnectionRemoving = vi.fn(async () => { throw new Error('only one handler'); });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const f = await fixture(`export default api => {
    const off = api.sdk.peers.connections.onChange(() => {});
    const refused = api.sdk.peers.connections.onConnectionRemoving(async () => {});
    api.rpc.method('run', async () => { const kinds = [typeof off, typeof refused]; off(); refused(); await new Promise(r => setTimeout(r, 10)); return kinds; });
  }`, 'mjs', { sdk: { peers: { connections: { onChange, onConnectionRemoving } } } });
  expect(await f.handlers.get('run')!({})).toEqual(['function', 'function']);
  expect(release).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith('[plugin-worker] host call failed', 'only one handler');
  log.mockRestore();
});

it('leaves peer connection members alone when the host does not provide them', async () => {
  const f = await fixture(`export default api => { api.rpc.method('has', () => api.sdk?.peers?.connections === undefined); }`, 'mjs', { sdk: {} });
  expect(f.handlers.get('has')!({})).toBe(true);
});

it('installs the denial shim before the plugin loads only when the host asks, and forwards each denial to the host', async () => {
  shim.install.mockClear();
  const quiet = await fixture('export default () => {};');
  expect(shim.install).not.toHaveBeenCalled();
  expect(quiet.port.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'denial' }));
  let installedBeforeLoad = false;
  shim.install.mockImplementation(() => { installedBeforeLoad = !(globalThis as { __pluginLoaded?: boolean }).__pluginLoaded; });
  const loud = await fixture('globalThis.__pluginLoaded = true; export default () => {};', 'mjs', {}, { denialReport: true });
  delete (globalThis as { __pluginLoaded?: boolean }).__pluginLoaded;
  expect(shim.install).toHaveBeenCalledOnce();
  expect(installedBeforeLoad).toBe(true);
  shim.install.mock.calls[0][0]({ op: 'fs.readFile', code: 'EPERM' });
  expect(loud.port.postMessage).toHaveBeenCalledWith({ kind: 'denial', op: 'fs.readFile', code: 'EPERM' });
});
