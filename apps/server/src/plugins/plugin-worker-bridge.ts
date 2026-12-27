import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { PLUGIN_INTERACTION_MAX_TIMEOUT_MS } from '@zana-ai/zcc-domain/thread-runtime';
import type { PeerGrantLease } from '../services/peers/pair-store.js';

type Wire = any;
/**
 * Message endpoint the bridge talks through: a forked child's IPC channel in production
 * (`plugin-process-port.ts`), a `MessagePort` in tests. The bridge never assumes shared memory.
 */
export interface BridgePort {
  postMessage(message: unknown, transfer?: unknown[]): unknown;
  on(event: 'message', listener: (message: any) => void): unknown;
  off(event: 'message', listener: (message: any) => void): unknown;
}
type Port = BridgePort;
const TAG = '__zcc_plugin_wire';
const MAX_PENDING = 64;
const MAX_FUNCTIONS = 4096;
// Calls the SDK types as returning void (log, rpc.method, ...) are not awaited by plugins, so a burst of them is
// legitimately in flight at once. They get their own, larger bound than awaited calls.
const MAX_DEFERRED = 4096;
const CALL_TIMEOUT_MS = 120_000;
const TOOL_APPROVAL_TIMEOUT_MS = 5 * 60_000;
// A call carrying a live AbortSignal belongs to its caller and may wait on a person
// (a tool asking a question), so it is bounded by that signal and the longest
// interaction a plugin may open instead of the plain RPC deadline.
const SIGNALLED_CALL_TIMEOUT_MS = PLUGIN_INTERACTION_MAX_TIMEOUT_MS + 60_000;

/** The first live signal passed directly or as an options/context field. */
function callerSignal(args: readonly unknown[]): AbortSignal | undefined {
  for (const arg of args) {
    if (arg instanceof AbortSignal) return arg.aborted ? undefined : arg;
    if (!arg || typeof arg !== 'object' || Array.isArray(arg)) continue;
    const signal = (arg as { signal?: unknown }).signal;
    if (signal instanceof AbortSignal && !signal.aborted) return signal;
  }
  return undefined;
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return Object.assign(new Error('Plugin call aborted'), { name: 'AbortError' });
}

export const PEER_WORKER_COMMIT_TIMEOUT_MS = 10_000;
// Supported 24MiB Design Docs can exceed 5s when a full test suite contends for CPU. Keep the
// synchronous VM fence below the caller's 10s commit deadline so a wedged plugin stays bounded.
export const PEER_WORKER_EXECUTION_TIMEOUT_MS = 8_000;
type Observation = { asynchronous: boolean; value: any };
const workerCommits = new WeakMap<Function, { observe(gate: SharedArrayBuffer, preflight: () => void): Promise<Observation>; release(): void }>();
const hostCommitFunctions = new WeakMap<Function, AbortSignal>();
const peerCommitFailures = new WeakMap<AbortSignal, Error>();

/** Only host-created proxies qualify. Plugin properties and renderer flags cannot opt in. */
export function createPluginPeerCommit(lease: PeerGrantLease, signal: AbortSignal, lifetime = signal): PeerGrantLease['commitSync'] {
  const fenced: PeerGrantLease['commitSync'] = commit => {
    const observed = workerCommits.get(commit);
    let failure: Error | undefined;
    const operation = signal.aborted || lifetime.aborted ? Promise.reject(signal.reason ?? new Error('Peer request finished'))
      : observed ? lease.commitWorkerSync(async (gate, preflight) => {
        try { return await observed.observe(gate, preflight); }
        catch (error) {
          // Lease failure aborts the caller before the handler's error reply arrives.
          failure = error as Error; peerCommitFailures.set(signal, failure);
          throw error;
        }
      }, signal)
        : lease.commitSync(commit.constructor.name === 'AsyncFunction' ? commit : () => { signal.throwIfAborted(); return commit(); });
    return operation.finally(() => {
      if (failure && peerCommitFailures.get(signal) === failure) peerCommitFailures.delete(signal);
      observed?.release();
    });
  };
  hostCommitFunctions.set(fenced, lifetime);
  return fenced;
}

/** Function ids belong to this authenticated runtime only; no method/path comes from a renderer. */
export function createPluginWorkerBridge(port: Port, side: 'server' | 'plugin', options?: {
  terminate?: () => Promise<unknown>;
  commitSync?: (callback: () => any) => any;
  /** Throws to refuse a new outbound call (e.g. while the plugin is being updated). */
  admitCall?: () => void;
  /**
   * Plugin side only. Ends the plugin process after a rolled-back commit whose callback turned out to be asynchronous,
   * so a rejected continuation never gets another turn to write. Must be an explicit hook: `isMainThread` is true in a
   * forked child, so the old thread-based guard would silently skip the exit.
   */
  exitProcess?: () => void;
  /** Plugin side only. Receives a failure of a call the SDK types as `void`, which nobody awaits. */
  onDeferredFailure?: (error: Error) => void;
}) {
  let nextId = 0;
  let stopped = false;
  let fault: Error | undefined;
  let pluginId: string | undefined;
  let committing = false;
  let activeCommits = 0;
  const functions = new Map<number, (...args: any[]) => any>();
  const boundMethods = new WeakMap<object, Map<Function, Function>>();
  const functionIds = new WeakMap<Function, number>();
  const temporaryFunctions = new WeakSet<Function>();
  const temporaryIds = new Set<number>();
  const removeFunctionListeners = new Map<number, () => void>();
  const signals = new Map<number, AbortController>();
  const signalIds = new WeakMap<AbortSignal, number>();
  const removeSignalListeners = new Map<number, () => void>();
  // Live signals encoded into in-flight calls. A signal's slot (here and on the
  // remote side) is released once the last call carrying it settles, so per-call
  // signals that never abort do not exhaust the signal limit.
  const signalRefs = new Map<number, number>();
  let collectedSignals: number[] | null = null;
  const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void; cancel(error: Error): void }>();
  // Correlations are bridge-owned capabilities, never SDK-supplied invocation fields.
  const contexts = new Map<string, AsyncResource>();
  const incomingContext = new AsyncLocalStorage<string>();
  // Observed async service results cross the bridge in two calls. Keep their
  // one-shot continuation admitted across the gap between those calls.
  const remoteResults = new Set<number>();
  // Host-side admission seam for fenced commits (host-issued, single-use commit id -> call id + host preflight).
  // The gate itself never leaves the host, and the worker only echoes an id the host chose.
  const fences = new Map<string, { callId: number; preflight: () => void }>();
  // Plugin-side commits waiting for the host's go (call id -> the synchronous run).
  const admissions = new Map<number, { run(): void; fail(error: Error): void }>();
  // Calls the plugin does not await (typed void in the SDK). Failures are collected so activation can report them.
  const deferred = new Set<Promise<unknown>>();
  const deferredFailures: Error[] = [];
  // Until activation has drained them, failures are kept for it (a refused registration must fail activation).
  // Afterwards nothing drains them, so they go to the plugin-side hook instead.
  let activationDrained = false;
  const deferredIds = new Set<number>();

  function encode(value: any, path = '', depth = 0, seen = new Set<object>()): Wire {
    if (side === 'server' && depth === 0 && typeof value?.pluginId === 'string') pluginId = value.pluginId;
    if (typeof value === 'string' && value.length > 4 * 1024 * 1024) throw new Error('Plugin string exceeds the byte limit');
    if (depth > 32) throw new Error('Plugin value exceeds the nesting limit');
    if (typeof value === 'function') {
      let id = functionIds.get(value);
      if (id === undefined || !functions.has(id)) {
        if (functions.size >= MAX_FUNCTIONS) throw new Error('Plugin callback limit exceeded');
        id = ++nextId; functions.set(id, value); functionIds.set(value, id);
        if (temporaryFunctions.has(value)) temporaryIds.add(id);
        const lifetime = hostCommitFunctions.get(value);
        if (lifetime) {
          const functionId = id;
          const release = () => releaseFunction(functionId);
          lifetime.addEventListener('abort', release, { once: true });
          removeFunctionListeners.set(id, () => lifetime.removeEventListener('abort', release));
          if (lifetime.aborted) release();
        }
      }
      const async = side === 'plugin' || hostCommitFunctions.has(value) || value.__zccPluginOnce === true || value.constructor?.name === 'AsyncFunction' || /^(sdk|host|storage\.kv)(\.|$)/.test(path);
      return { [TAG]: 'function', side, id, async, once: value.__zccPluginOnce === true || temporaryFunctions.has(value), peerCommit: hostCommitFunctions.has(value),
        ...(/^ui\.(requestToolApproval|requestApproval|experimental_requestApproval)$/.test(path) && side === 'server'
          ? { approval: true } : {}) };
    }
    if (typeof value === 'bigint') return { [TAG]: 'bigint', value: String(value) };
    if (!value || typeof value !== 'object') return value;
    if (value instanceof AbortSignal) {
      let id = signalIds.get(value);
      if (id === undefined) {
        if (signalIds && removeSignalListeners.size >= 1024) throw new Error('Plugin signal limit exceeded');
        id = ++nextId; signalIds.set(value, id);
        const signalId = id;
        const onAbort = () => { removeSignalListeners.delete(signalId); if (!stopped) port.postMessage({ kind: 'abort', id: signalId }, []); };
        value.addEventListener('abort', onAbort, { once: true });
        if (!value.aborted) removeSignalListeners.set(id, () => { value.removeEventListener('abort', onAbort); signalIds.delete(value); });
      }
      if (removeSignalListeners.has(id)) collectedSignals?.push(id);
      return { [TAG]: 'signal', id, aborted: value.aborted };
    }
    if (value instanceof Uint8Array) return { [TAG]: 'bytes', value: Buffer.from(value).toString('base64') };
    if (value instanceof Date) return { [TAG]: 'date', value: value.toISOString() };
    if (seen.has(value)) throw new Error('Cyclic plugin values are unsupported');
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        if (value.length > 100_000) throw new Error('Plugin array exceeds the limit');
        return value.map(item => encode(item, path, depth + 1, seen));
      }
      const out: Record<string, Wire> = Object.create(null);
      const entries = Object.entries(value);
      if (entries.length > 10_000) throw new Error('Plugin object exceeds the limit');
      for (const [key, item] of entries) {
        let bound = item;
        if (typeof item === 'function') {
          let methods = boundMethods.get(value); if (!methods) { methods = new Map(); boundMethods.set(value, methods); }
          bound = methods.get(item); if (!bound) { bound = item.bind(value); if (Reflect.get(item, '__zccPluginOnce')) Object.defineProperty(bound, '__zccPluginOnce', { value: true }); methods.set(item, bound as Function); }
          const lifetime = hostCommitFunctions.get(item);
          if (lifetime) hostCommitFunctions.set(bound as Function, lifetime);
        }
        out[key] = encode(bound, path ? `${path}.${key}` : key, depth + 1, seen);
      }
      return out;
    } finally { seen.delete(value); }
  }

  function decode(value: Wire, depth = 0): any {
    if (depth > 32) throw new Error('Plugin value exceeds the nesting limit');
    if (typeof value === 'string' && value.length > 4 * 1024 * 1024) throw new Error('Plugin string exceeds the byte limit');
    if (!value || typeof value !== 'object') return value;
    if (value[TAG] === 'function') {
      if (value.side === side) return functions.get(value.id);
      if (value.once) {
        if (remoteResults.size >= MAX_FUNCTIONS && !remoteResults.has(value.id)) throw new Error('Plugin pending service result limit exceeded');
        remoteResults.add(value.id);
      }
      const invokeResult = (args: any[], observe = false, isDeferred = false) => {
        const result = invoke(value.id, args, observe, undefined, side === 'plugin' && value.approval === true, isDeferred);
        return value.once ? result.finally(() => remoteResults.delete(value.id)) : result;
      };
      const remote = (...args: any[]) => {
        if (side === 'plugin' && value.peerCommit) {
          if (typeof args[0] !== 'function') return Promise.reject(new Error('Peer commit requires a callback'));
          // Each call owns a disposable slot; the request's commit method remains reusable.
          const callback = args[0].bind(undefined);
          temporaryFunctions.add(callback);
          return invoke(value.id, [callback]).finally(() => {
            const id = functionIds.get(callback); if (id !== undefined) releaseFunction(id);
          });
        }
        // Every host call is asynchronous across the process boundary. A function the SDK types as synchronous is
        // sent without being awaited; its failure is collected instead of becoming an unhandled rejection.
        if (side === 'plugin' && !value.async) return trackDeferred(invokeResult(args, false, true));
        return invokeResult(args);
      };
      Object.defineProperty(remote, '__zccPluginInvokeObserved', { value: (...args: any[]) => invokeResult(args, true) });
      Object.defineProperty(remote, '__zccPluginOnce', { value: value.once });
      if (side === 'server' && options?.terminate) workerCommits.set(remote, {
        // A fenced commit is invoked directly rather than through invokeResult, so it settles its own
        // one-shot admission slot; release covers a commit that was never observed.
        observe: (gate, preflight) => invoke(value.id, [], true, { gate, preflight }).finally(() => remoteResults.delete(value.id)),
        release: () => { remoteResults.delete(value.id); if (!stopped) port.postMessage({ kind: 'release-function', id: value.id }, []); }
      });
      return remote;
    }
    if (value[TAG] === 'signal') {
      // A signal already cancelled at serialization time has no future abort event.
      // Return it without reserving a receiver slot that could never be released.
      if (value.aborted) {
        const existing = signals.get(value.id);
        existing?.abort();
        signals.delete(value.id);
        return existing?.signal ?? AbortSignal.abort();
      }
      let controller = signals.get(value.id);
      if (!controller) { if (signals.size >= 1024) throw new Error('Plugin signal limit exceeded'); controller = new AbortController(); signals.set(value.id, controller); }
      return controller.signal;
    }
    if (value[TAG] === 'bytes') return new Uint8Array(Buffer.from(value.value, 'base64'));
    if (value[TAG] === 'date') return new Date(value.value);
    if (value[TAG] === 'bigint') return BigInt(value.value);
    if (Array.isArray(value)) { if (value.length > 100_000) throw new Error('Plugin array exceeds the limit'); return value.map(item => decode(item, depth + 1)); }
    const result: Record<string, any> = Object.create(null);
    const entries = Object.entries(value); if (entries.length > 10_000) throw new Error('Plugin object exceeds the limit');
    for (const [key, item] of entries) result[key] = decode(item, depth + 1);
    return result;
  }
  // `status` rides along (4xx only) so a thrown `{ status: 404 }` still classifies as an expected error host-side.
  // `CliAgentWriteError` details (#861): a closed set of scalars so `retryAfterMs`, `index`, `codepoint` and `reason` reach the plugin worker.
  const ERROR_DETAIL_KEYS = ['retryAfterMs', 'index', 'codepoint', 'reason', 'max', 'length'] as const;
  function errorDetails(error: any): Record<string, number | string> {
    const out: Record<string, number | string> = {};
    for (const key of ERROR_DETAIL_KEYS) { const value = error?.[key]; if (typeof value === 'number' && Number.isFinite(value) || typeof value === 'string' && value.length <= 64) out[key] = value; }
    return out;
  }
  function errorValue(error: any) { return { message: error?.message ?? String(error), code: error?.code, name: error?.name, ...(typeof error?.status === 'number' ? { status: error.status } : {}), ...errorDetails(error) }; }
  function errorFrom(error: any): Error { return Object.assign(new Error(error.message), { code: error.code, name: error.name ?? 'Error' }, typeof error.status === 'number' ? { status: error.status } : {}, errorDetails(error)); }
  function releaseFunction(id: number) {
    const callback = functions.get(id);
    if (callback) functionIds.delete(callback);
    functions.delete(id); temporaryIds.delete(id);
    removeFunctionListeners.get(id)?.(); removeFunctionListeners.delete(id);
  }

  function releaseSignals(ids: readonly number[]) {
    for (const id of ids) {
      const refs = (signalRefs.get(id) ?? 1) - 1;
      if (refs > 0) { signalRefs.set(id, refs); continue; }
      signalRefs.delete(id);
      const remove = removeSignalListeners.get(id);
      if (!remove) continue; // aborted: the abort message already freed the remote slot
      removeSignalListeners.delete(id); remove();
      if (!stopped) port.postMessage({ kind: 'release', id }, []);
    }
  }

  function trackDeferred<T>(promise: Promise<T>): Promise<T> {
    const settled: Promise<unknown> = promise.then(() => undefined, (error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (!activationDrained) { if (deferredFailures.length < 64) deferredFailures.push(failure); }
      else options?.onDeferredFailure?.(failure);
    }).finally(() => deferred.delete(settled));
    deferred.add(settled);
    return promise;
  }
  /** Waits for every unawaited call made so far and returns the first failure, if any (activation reports it). */
  async function drainDeferred(): Promise<Error | undefined> {
    while (deferred.size) await Promise.all([...deferred]);
    activationDrained = true;
    return deferredFailures.splice(0)[0];
  }

  function invoke(fn: number, args: any[], observe = false, fence?: { gate: SharedArrayBuffer; preflight: () => void }, approval = false, isDeferred = false): Promise<any> {
    const gate = fence?.gate;
    if (committing) throw new Error('Plugin commit callback cannot call host APIs');
    try { options?.admitCall?.(); } catch (error) { return Promise.reject(error); }
    if (stopped) return Promise.reject(fault ?? new Error('Plugin runtime stopped'));
    // Unawaited calls (log lines, registrations) are bounded apart from awaited ones so a burst cannot starve real calls.
    if (isDeferred ? deferredIds.size >= MAX_DEFERRED : pending.size - deferredIds.size >= MAX_PENDING) return Promise.reject(new Error('Plugin runtime is busy'));
    const id = ++nextId;
    if (isDeferred) deferredIds.add(id);
    const owner = callerSignal(args);
    const context = side === 'server' ? randomUUID() : incomingContext.getStore();
    const resource = side === 'server' ? new AsyncResource('PluginWorkerInvocation', { requireManualDestroy: true }) : undefined;
    if (resource) contexts.set(context!, resource);
    return new Promise((resolve, reject) => {
      if (gate) activeCommits++;
      let carried: number[] = [];
      let settled = false;
      let finished = false;
      const commitId = fence ? randomUUID() : undefined;
      const finishCall = (run: () => void) => { if (finished) return; finished = true; if (gate) activeCommits--; run(); };
      const settle = (finish: () => void) => {
        if (settled) return;
        settled = true; pending.delete(id); deferredIds.delete(id); clearTimeout(timer); owner?.removeEventListener('abort', onAbort);
        if (resource) { contexts.delete(context!); resource.emitDestroy(); }
        if (commitId) fences.delete(commitId);
        // An observed call replies before the remote work ends, so its signals stay live.
        if (!observe) releaseSignals(carried);
        finish();
      };
      // Detach replies immediately, but keep the watchdog exemption until quiescence.
      const cancel = (error: Error) => settle(() => rejectFenced(gate, error => finishCall(() => reject(error)), error, id, fn));
      const onAbort = () => cancel(peerCommitFailures.get(owner!) ?? abortError(owner!));
      let timer = setTimeout(() => cancel(new Error('Plugin callback timed out')), gate ? PEER_WORKER_COMMIT_TIMEOUT_MS : approval ? TOOL_APPROVAL_TIMEOUT_MS : owner ? SIGNALLED_CALL_TIMEOUT_MS : CALL_TIMEOUT_MS);
      pending.set(id, { resolve: value => settle(() => finishCall(() => resolve(value))), reject: error => settle(() => finishCall(() => reject(error))), cancel });
      try {
        const outer = collectedSignals;
        collectedSignals = [];
        let wire: Wire;
        try { wire = encode(args); }
        finally {
          carried = collectedSignals; collectedSignals = outer;
          for (const signalId of carried) signalRefs.set(signalId, (signalRefs.get(signalId) ?? 0) + 1);
        }
        owner?.addEventListener('abort', onAbort, { once: true });
        if (fence) {
          // Admission is the CAS inside the host preflight. The execution deadline starts there, not at queueing, so a
          // commit that waited behind the pair-store mutex still gets its full run budget (and a late go changes nothing).
          fences.set(commitId!, { callId: id, preflight: () => {
            fence.preflight();
            if (settled) return;
            clearTimeout(timer);
            timer = setTimeout(() => cancel(new Error('Plugin callback timed out')), PEER_WORKER_COMMIT_TIMEOUT_MS);
          } });
          // The worker never sees the gate. It receives the host-issued commit id and the wall-clock deadline, and must ask the host to admit it.
          port.postMessage({ kind: 'call', id, fn, args: wire, observe, ...(context ? { context } : {}), commit: { id: commitId, deadline: Number(Atomics.load(new BigInt64Array(fence.gate, 8), 0)) } }, []);
        } else {
          port.postMessage({ kind: 'call', id, fn, args: wire, observe, ...(context ? { context } : {}) }, []);
        }
      } catch (error) { cancel(error as Error); }
    });
  }
  function rejectFenced(gate: SharedArrayBuffer | undefined, reject: (error: Error) => void, error: Error, callId: number, functionId: number) {
    // Never release an executing lease while its worker can still write SQLite.
    if (gate && Atomics.compareExchange(new Int32Array(gate), 0, 0, 2) === 1) {
      // Once termination failed the runtime is poisoned and every RUNNING commit stays held: rejecting would unwind
      // the pair-store transaction and release the mutex while a worker may still be writing.
      if ((fault as { code?: string } | undefined)?.code === 'PLUGIN_TERMINATION_FAILED') return;
      const failed = (cause: unknown) => {
        // Quiescence is unproven: invalidate admission permanently and hold this commit (never reject, never succeed).
        Atomics.store(new Int32Array(gate), 0, 2);
        fault = Object.assign(new Error(`Plugin worker termination failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause }), { code: 'PLUGIN_TERMINATION_FAILED' });
        stopped = true;
        console.error('[plugin-worker-bridge] Worker termination failed', { pluginId, callId, functionId, cause });
        for (const call of [...pending.values()]) call.cancel(fault);
      };
      // The process is confirmed gone, but its done/error reply never arrived: the commit may or may not have been applied.
      const unknown = () => reject(Object.assign(new Error(`Plugin commit outcome unknown: ${error.message}`, { cause: error }), { code: 'PLUGIN_COMMIT_OUTCOME_UNKNOWN' }));
      try { void options!.terminate!().then(unknown, failed); }
      catch (cause) { failed(cause); }
    } else { reject(error); }
  }
  const onMessage = (message: any) => {
    if (!message || typeof message !== 'object') return;
    if (message.kind === 'release-function') { if (temporaryIds.has(message.id)) releaseFunction(message.id); return; }
    if (message.kind === 'abort') { signals.get(message.id)?.abort(); signals.delete(message.id); return; }
    if (message.kind === 'release') { signals.delete(message.id); return; }
    if (message.kind === 'reply') {
      const call = pending.get(message.id); if (!call) return;
      try { if (message.error) call.reject(errorFrom(message.error)); else call.resolve(decode(message.value)); } catch (error) { call.reject(error as Error); }
      return;
    }
    // Commit admission seam. Host: the worker asks to be admitted; the host runs its preflight (the lease CAS) and answers.
    if (message.kind === 'admit') {
      if (side !== 'server' || stopped) return;
      // Single use: the id is consumed by its first admit, so a repeat, a forged id or a cancelled call is refused.
      const fence = typeof message.commitId === 'string' ? fences.get(message.commitId) : undefined;
      if (fence) fences.delete(message.commitId);
      let denial: unknown;
      if (!fence || fence.callId !== message.id) denial = new Error('peer grant lease no longer active');
      else { try { fence.preflight(); } catch (error) { denial = error; } }
      port.postMessage({ kind: 'admit-reply', id: message.id, ...(denial ? { error: errorValue(denial) } : { ok: true }) }, []);
      return;
    }
    // Plugin: the host's go. The commit runs synchronously inside this handler: no await sits between admission and
    // the worker-local transaction.
    if (message.kind === 'admit-reply') {
      const admission = admissions.get(message.id);
      if (side !== 'plugin' || !admission) return;
      admissions.delete(message.id);
      if (message.error) admission.fail(errorFrom(message.error)); else admission.run();
      return;
    }
    if (message.kind !== 'call' || stopped) return;
    const reply = (value?: any, error?: any) => {
      if (stopped) return;
      let result: any;
      try { result = error ? { error: errorValue(error) } : { value: encode(value) }; }
      catch (cause) { result = { error: errorValue(cause) }; }
      port.postMessage({ kind: 'reply', id: message.id, ...result }, []);
    };
    const callback = functions.get(message.fn);
    if (!callback) { reply(undefined, new Error('Unknown plugin callback')); return; }
    try {
      if (Reflect.get(callback, '__zccPluginOnce') || temporaryIds.has(message.fn)) releaseFunction(message.fn);
      const context = typeof message.context === 'string' ? message.context : undefined;
      const resource = side === 'server' && context ? contexts.get(context) : undefined;
      const call = () => callback(...decode(message.args));
      if (message.commit) {
        const deadline = Number(message.commit.deadline), commitId = message.commit.id;
        if (side !== 'plugin' || !options?.commitSync || !Number.isFinite(deadline) || typeof commitId !== 'string' || !commitId) throw new Error('Invalid plugin commit fence');
        if (Date.now() >= deadline) throw new Error('peer grant lease no longer active');
        if (callback.constructor.name === 'AsyncFunction') throw new Error('peer commit fence requires synchronous callback');
        if (admissions.size >= MAX_PENDING) throw new Error('Plugin runtime is busy');
        admissions.set(message.id, { fail: error => reply(undefined, error), run: () => {
          try {
            if (Date.now() >= deadline) throw new Error('peer grant lease no longer active');
            reply(runCommit(callback, message.args));
          } catch (error) { reply(undefined, error); }
        } });
        port.postMessage({ kind: 'admit', id: message.id, commitId }, []);
        return;
      }
      const result = side === 'plugin' && context ? incomingContext.run(context, call) : resource ? resource.runInAsyncScope(call) : call();
      if (message.observe) {
        if (result && typeof result.then === 'function') {
          const promise = Promise.resolve(result); void promise.catch(() => {});
          const follow = () => promise; Object.defineProperty(follow, '__zccPluginOnce', { value: true });
          reply({ asynchronous: true, value: follow });
        } else { reply({ asynchronous: false, value: result }); }
        return;
      }
      Promise.resolve(result).then(value => reply(value), error => reply(undefined, error));
    } catch (error) { reply(undefined, error); }
  };
  /** Plugin side: the admitted, worker-local synchronous transaction. Returns the observed (synchronous) result. */
  function runCommit(callback: (...args: any[]) => any, wireArgs: Wire): any {
    // Trusted host admission has already happened (the host's go); nothing here may await.
    committing = true;
    let asyncInvalid = false;
    try {
      const result = options!.commitSync!(() => {
        const value = callback(...decode(wireArgs));
        if (value && typeof value.then === 'function') {
          asyncInvalid = true;
          throw new Error('peer commit fence requires synchronous callback');
        }
        return value;
      });
      return { asynchronous: false, value: result };
    } finally {
      committing = false;
      if (asyncInvalid) {
        // Rollback has finished; exit before a rejected continuation gets another turn.
        port.postMessage({ kind: 'failure', message: 'peer commit fence requires synchronous callback' }, []);
        options?.exitProcess?.();
      }
    }
  }

  port.on('message', onMessage);
  function dispose(error = new Error('Plugin runtime stopped')) {
    fault ??= error;
    stopped = true; port.off('message', onMessage);
    remoteResults.clear(); fences.clear();
    for (const admission of [...admissions.values()]) admission.fail(error);
    admissions.clear();
    for (const call of [...pending.values()]) call.cancel(error);
    pending.clear(); deferredIds.clear(); functions.clear();
    for (const resource of contexts.values()) resource.emitDestroy();
    contexts.clear(); incomingContext.disable();
    temporaryIds.clear();
    for (const remove of removeFunctionListeners.values()) remove();
    removeFunctionListeners.clear();
    for (const remove of removeSignalListeners.values()) remove();
    removeSignalListeners.clear(); signalRefs.clear();
    for (const controller of signals.values()) controller.abort();
    signals.clear();
  }
  return {
    encode, decode,
    get fault() { return fault; },
    get activeCommits() { return activeCommits; },
    get retainedFunctions() { return functions.size; },
    isBusy: () => pending.size > 0 || remoteResults.size > 0,
    drainDeferred,
    dispose
  };
}
