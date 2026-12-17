import { createRequire } from 'node:module';
import type { PluginSandboxDenials } from './plugin-sandbox.js';

/**
 * Denial visibility for the H7 sandbox (#1214 PR 4). Neither Seatbelt nor bubblewrap gives the host a denial log, and a
 * plugin that catches EPERM exits cleanly, so the signal has to come from inside the worker: this shim wraps the Node
 * APIs that reach the filesystem, child processes and sockets, notes any EPERM, EACCES or EROFS, and rethrows the
 * original error untouched. It sees the error before the plugin's own `catch`, which is what makes swallowed denials
 * visible. It reports; it never changes a result.
 *
 * Known gaps, pinned by tests where they can be: native addons and spawned children are not seen; EACCES can be an
 * ordinary file mode rather than the sandbox, so a report says "possible denial"; bubblewrap withholds a path by not
 * mounting it, which surfaces as ENOENT and is not counted.
 */

/** Errors that mean "the sandbox (or a file mode) refused this". */
export const DENIAL_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EROFS']);
const MAX_PATH = 300;
const MAX_OP = 40;
/** Messages a worker sends before it goes quiet; the host counts what arrives, so the total is a floor. */
const MAX_REPORTS = 1000;
/** Distinct (op, path, code) samples the host keeps per worker. */
export const MAX_DENIAL_SAMPLES = 50;

export interface DenialReport { op: string; code: string; path?: string }

/** The members of each Node module this shim patches; tests pass fakes, the worker passes the real modules. */
export interface ShimModules {
  fs: Record<string, any>;
  fsPromises: Record<string, any>;
  childProcess: Record<string, any>;
  net: Record<string, any>;
}

// Not wrapped: `exists` calls back with no error, watchers and stream factories return objects whose errors are caught by the emit patch.
const SKIP = new Set(['exists', 'watch', 'watchFile', 'unwatchFile', 'createReadStream', 'createWriteStream', 'promises', 'constants']);
// FileHandle members that are not plain promise methods (stream and line factories, close).
const HANDLE_SKIP = new Set(['createReadStream', 'createWriteStream', 'readLines', 'readableWebStream', 'close']);
const SYNC_THROWERS = ['execSync', 'execFileSync'];

function copyProps(from: Function, to: Function): void {
  for (const key of Reflect.ownKeys(from)) {
    if (key === 'length' || key === 'name' || key === 'prototype' || key === 'arguments' || key === 'caller') continue;
    try { Object.defineProperty(to, key, Object.getOwnPropertyDescriptor(from, key)!); } catch { /* non-configurable: leave it off the wrapper */ }
  }
}

export function installDenialShim(report: (denial: DenialReport) => void, modules?: ShimModules): () => void {
  const require = createRequire(import.meta.url);
  const target: ShimModules = modules ?? {
    fs: require('node:fs'), fsPromises: require('node:fs/promises'),
    childProcess: require('node:child_process'), net: require('node:net')
  };
  let sent = 0;
  // Node's own implementations call back into the public module object (a stream opens through `fs.open`, `readFileSync`
  // without an encoding through `fs.openSync`), so one refusal passes through several wrappers as the same error object.
  const noted = new WeakSet<object>();
  const note = (op: string, error: unknown): void => {
    const code = (error as { code?: unknown } | null | undefined)?.code;
    if (typeof code !== 'string' || !DENIAL_CODES.has(code) || sent >= MAX_REPORTS) return;
    if (typeof error === 'object' && error !== null) { if (noted.has(error)) return; noted.add(error); }
    sent++;
    const raw = (error as { path?: unknown; dest?: unknown }).path ?? (error as { dest?: unknown }).dest;
    try { report({ op: op.slice(0, MAX_OP), code, ...(typeof raw === 'string' ? { path: raw.slice(0, MAX_PATH) } : {}) }); } catch { /* reporting must never break the plugin */ }
  };

  const restores: Array<() => void> = [];
  const replace = (owner: Record<string, any>, key: string, value: unknown): void => {
    const original = owner[key];
    try { owner[key] = value; restores.push(() => { owner[key] = original; }); } catch { /* read-only member: skip */ }
  };
  const isPlainFunction = (value: unknown, key: string): value is Function =>
    typeof value === 'function' && !SKIP.has(key) && !/^[A-Z]/.test(key);

  const wrapSync = (name: string, fn: Function) => {
    const wrapper = function (this: unknown, ...args: unknown[]) {
      try { return fn.apply(this, args); } catch (error) { note(name, error); throw error; }
    };
    copyProps(fn, wrapper);
    return wrapper;
  };
  const wrapCallback = (name: string, fn: Function) => {
    const wrapper = function (this: unknown, ...args: unknown[]) {
      const last = args.length - 1;
      if (last >= 0 && typeof args[last] === 'function') {
        const callback = args[last] as Function;
        args[last] = function (this: unknown, error: unknown, ...rest: unknown[]) { if (error) note(name, error); return callback.call(this, error, ...rest); };
      }
      try { return fn.apply(this, args); } catch (error) { note(name, error); throw error; }
    };
    copyProps(fn, wrapper);
    return wrapper;
  };
  const wrapPromise = (name: string, fn: Function) => {
    const wrapper = function (this: unknown, ...args: unknown[]) {
      const result = fn.apply(this, args);
      return result && typeof result.then === 'function' ? result.then((value: unknown) => value, (error: unknown) => { note(name, error); throw error; }) : result;
    };
    copyProps(fn, wrapper);
    return wrapper;
  };

  // `fs.promises.open` hands back a FileHandle whose own methods (chmod, write, truncate ...) refuse independently of
  // the open, so the handle's prototype is wrapped once, from the first handle seen.
  const handlePrototypes = new WeakSet<object>();
  const wrapHandle = (handle: unknown): void => {
    const proto = handle && typeof handle === 'object' ? Object.getPrototypeOf(handle) : undefined;
    if (!proto || proto === Object.prototype || handlePrototypes.has(proto)) return;
    handlePrototypes.add(proto);
    for (const key of Object.getOwnPropertyNames(proto)) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, key);
      if (!descriptor || typeof descriptor.value !== 'function' || key === 'constructor' || key === 'close' || HANDLE_SKIP.has(key)) continue;
      replace(proto, key, wrapPromise(`FileHandle.${key}`, descriptor.value));
    }
  };

  for (const key of Object.keys(target.fs)) {
    const value = target.fs[key];
    if (!isPlainFunction(value, key)) continue;
    replace(target.fs, key, key.endsWith('Sync') ? wrapSync(`fs.${key}`, value) : wrapCallback(`fs.${key}`, value));
  }
  for (const key of Object.keys(target.fsPromises)) {
    const value = target.fsPromises[key];
    if (!isPlainFunction(value, key)) continue;
    const wrapped = wrapPromise(`fs.promises.${key}`, value);
    if (key !== 'open') { replace(target.fsPromises, key, wrapped); continue; }
    replace(target.fsPromises, key, function (this: unknown, ...args: unknown[]) {
      const result = wrapped.apply(this, args);
      return result && typeof result.then === 'function' ? result.then((handle: unknown) => { wrapHandle(handle); return handle; }) : result;
    });
  }
  for (const key of SYNC_THROWERS) {
    if (typeof target.childProcess[key] === 'function') replace(target.childProcess, key, wrapSync(`child_process.${key}`, target.childProcess[key]));
  }
  // spawnSync reports through its result, not a throw.
  if (typeof target.childProcess.spawnSync === 'function') {
    const spawnSync = target.childProcess.spawnSync as Function;
    const wrapper = function (this: unknown, ...args: unknown[]) {
      const result = spawnSync.apply(this, args);
      if (result?.error) note('child_process.spawnSync', result.error);
      return result;
    };
    copyProps(spawnSync, wrapper);
    replace(target.childProcess, 'spawnSync', wrapper);
  }

  // Asynchronous failures arrive as an 'error' event, so the event is observed on the way to the plugin's listeners.
  const patchEmit = (owner: { prototype?: Record<string, any> } | undefined, op: string): void => {
    const proto = owner?.prototype;
    if (!proto || typeof proto.emit !== 'function') return;
    const emit = proto.emit as Function;
    replace(proto, 'emit', function (this: unknown, event: unknown, ...args: unknown[]) {
      if (event === 'error') note(op, args[0]);
      return emit.call(this, event, ...args);
    });
  };
  patchEmit(target.fs.ReadStream, 'fs.ReadStream');
  patchEmit(target.fs.WriteStream, 'fs.WriteStream');
  patchEmit(target.childProcess.ChildProcess, 'child_process.spawn');
  patchEmit(target.net.Socket, 'net.Socket');

  // `import { readFile } from 'node:fs'` binds at import time; this re-syncs the named exports with the patched object.
  if (!modules) syncNamedExports(require);
  return () => {
    for (const restore of restores.splice(0).reverse()) restore();
    if (!modules) syncNamedExports(require);
  };
}

function syncNamedExports(require: NodeRequire): void {
  (require('node:module') as { syncBuiltinESMExports(): void }).syncBuiltinESMExports();
}

/** Host side: fold one worker message into the per-plugin summary. The worker is untrusted, so every field is validated. */
export function recordDenial(state: { denials?: PluginSandboxDenials }, message: { op?: unknown; code?: unknown; path?: unknown }): void {
  if (typeof message.op !== 'string' || typeof message.code !== 'string' || !DENIAL_CODES.has(message.code)) return;
  const path = typeof message.path === 'string' ? message.path.slice(0, MAX_PATH) : undefined;
  const denials = state.denials ??= { total: 0, samples: [] };
  denials.total++;
  const op = message.op.slice(0, MAX_OP);
  if (denials.samples.length < MAX_DENIAL_SAMPLES && !denials.samples.some(sample => sample.op === op && sample.code === message.code && sample.path === path)) {
    denials.samples.push({ op, code: message.code, ...(path !== undefined ? { path } : {}) });
  }
}
