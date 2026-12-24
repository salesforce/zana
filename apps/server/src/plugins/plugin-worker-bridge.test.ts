import { MessageChannel } from 'node:worker_threads';
import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import { PLUGIN_INTERACTION_MAX_TIMEOUT_MS } from '@zana-ai/zcc-domain/thread-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginPeerCommit, createPluginWorkerBridge, PEER_WORKER_COMMIT_TIMEOUT_MS } from './plugin-worker-bridge';
const closes: (() => void)[] = [];
afterEach(() => { closes.splice(0).forEach(close => close()); vi.restoreAllMocks(); });
function pair() { const ports = new MessageChannel(); const a = createPluginWorkerBridge(ports.port1, 'server'), b = createPluginWorkerBridge(ports.port2, 'plugin'); closes.push(() => { a.dispose(); b.dispose(); ports.port1.close(); ports.port2.close(); }); return { a, b, ports }; }
it('roundtrips callbacks, bound methods, types, undefined and exceptions', async () => {
  const { a, b } = pair(); const object = { n: 3, async echo(input: unknown) { return { n: this.n, input }; }, async fail() { throw Object.assign(new Error('no'), { code: 'E_NO' }); } };
  const decoded = b.decode(a.encode(object)); const data = { bytes: new Uint8Array([1, 2]), date: new Date(0), value: 4n, missing: undefined };
  expect(await decoded.echo(data)).toEqual({ n: 3, input: data }); await expect(decoded.fail()).rejects.toMatchObject({ message: 'no', code: 'E_NO' });
  for (let i = 0; i < 4200; i++) a.encode(object); // stable bound methods never exhaust the registry
});
it('forwards live cancellation and rejects pending calls on disposal', async () => {
  const { a, b } = pair(); const controller = new AbortController(); const signal = b.decode(a.encode(controller.signal)); controller.abort();
  await new Promise(resolve => setTimeout(resolve, 10)); expect(signal.aborted).toBe(true);
  const remote = a.decode(b.encode(() => new Promise(() => {}))); expect(a.isBusy()).toBe(false);
  const pending = remote(); expect(a.isBusy()).toBe(true); a.dispose(); await expect(pending).rejects.toThrow('stopped'); expect(a.isBusy()).toBe(false);
  await expect(remote()).rejects.toThrow('stopped');
});

it('releases receiver slots for requests cancelled before signal encoding', async () => {
  const { a, b } = pair();
  for (let i = 0; i < 4201; i++) {
    const cancelled = AbortSignal.abort(new Error('cancelled before dispatch'));
    expect(b.decode(a.encode(cancelled)).aborted).toBe(true);
  }
  const controller = new AbortController();
  const live = b.decode(a.encode(controller.signal));
  expect(live.aborted).toBe(false);
  controller.abort();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(live.aborted).toBe(true);
});
it('rejects cyclic, overly deep and oversized collections', () => {
  const { a } = pair(); const cyclic: any = {}; cyclic.self = cyclic; expect(() => a.encode(cyclic)).toThrow('Cyclic');
  let nested: any = {}; for (let i = 0; i < 34; i++) nested = { nested }; expect(() => a.encode(nested)).toThrow('nesting');
  expect(() => a.encode(Array(100001).fill(0))).toThrow('array'); expect(() => a.encode(Object.fromEntries(Array.from({ length: 10001 }, (_, i) => [i, 0])))).toThrow('object');
});

it('sends calls the SDK types as synchronous without blocking and collects their failures', async () => {
  const sent: any[] = []; const listeners = new Set<Function>();
  const port: any = { on(_name: string, fn: Function) { listeners.add(fn); }, off(_name: string, fn: Function) { listeners.delete(fn); }, postMessage(message: any) { sent.push(message); } };
  const failures: Error[] = [];
  const bridge = createPluginWorkerBridge(port, 'plugin', { onDeferredFailure: error => failures.push(error) }); closes.push(() => bridge.dispose());
  expect(await bridge.drainDeferred()).toBeUndefined(); // activation is over: later failures go to the hook
  const fn = bridge.decode({ __zcc_plugin_wire: 'function', side: 'server', id: 1, async: false });
  const result = fn('a');
  expect(result).toBeInstanceOf(Promise);
  expect(sent).toEqual([{ kind: 'call', id: 1, fn: 1, args: ['a'], observe: false }]);
  expect(sent[0]).not.toHaveProperty('shared');
  for (const listener of listeners) listener({ kind: 'reply', id: 1, error: { message: 'bad API' } });
  await expect(result).rejects.toThrow('bad API');
  await Promise.resolve();
  expect(failures.map(error => error.message)).toEqual(['bad API']);
});

it('reports unawaited failures when draining, and bounds a burst of unawaited calls separately', async () => {
  const sent: any[] = []; const listeners = new Set<Function>();
  const port: any = { on(_name: string, fn: Function) { listeners.add(fn); }, off() {}, postMessage(message: any) { sent.push(message); } };
  const bridge = createPluginWorkerBridge(port, 'plugin'); closes.push(() => bridge.dispose());
  const quiet = bridge.decode({ __zcc_plugin_wire: 'function', side: 'server', id: 1, async: false });
  const awaited = bridge.decode({ __zcc_plugin_wire: 'function', side: 'server', id: 2, async: true });
  for (let i = 0; i < 200; i++) void quiet(i); // well past the awaited-call bound of 64
  expect(sent).toHaveLength(200);
  const inFlight = Array.from({ length: 64 }, () => awaited().catch(() => undefined));
  await expect(awaited()).rejects.toThrow('busy');
  const drained = bridge.drainDeferred();
  for (const [index, message] of sent.entries()) for (const listener of listeners) listener(index === 3 || message.fn === 2 ? { kind: 'reply', id: message.id, error: { message: 'duplicate command' } } : { kind: 'reply', id: message.id, value: null });
  await Promise.all(inFlight);
  expect(await drained).toMatchObject({ message: 'duplicate command' });
  expect(await bridge.drainDeferred()).toBeUndefined();
});

it('keeps unawaited failures for activation even when a failure hook is installed, then reports later ones to the hook', async () => {
  const sent: any[] = []; const listeners = new Set<Function>();
  const port: any = { on(_name: string, fn: Function) { listeners.add(fn); }, off() {}, postMessage(message: any) { sent.push(message); } };
  const hook = vi.fn();
  const bridge = createPluginWorkerBridge(port, 'plugin', { onDeferredFailure: hook }); closes.push(() => bridge.dispose());
  const quiet = bridge.decode({ __zcc_plugin_wire: 'function', side: 'server', id: 1, async: false });
  const reply = (message: any, error: string) => { for (const listener of listeners) listener({ kind: 'reply', id: message.id, error: { message: error } }); };
  void quiet(); reply(sent[0], 'refused registration');
  expect(await bridge.drainDeferred()).toMatchObject({ message: 'refused registration' });
  expect(hook).not.toHaveBeenCalled();
  void quiet(); reply(sent[1], 'late failure');
  await Promise.resolve(); await Promise.resolve();
  expect(hook).toHaveBeenCalledOnce();
  expect(hook.mock.calls[0]![0]).toMatchObject({ message: 'late failure' });
  expect(await bridge.drainDeferred()).toBeUndefined();
});

it('retains the shutdown reason for callbacks invoked after disposal', async () => {
  const { a, b } = pair();
  const remote = a.decode(b.encode(() => 1));
  const error = Error('Plugin event loop stopped responding');
  a.dispose(error);
  a.dispose();
  expect(a.fault).toBe(error);
  await expect(remote()).rejects.toBe(error);
});
it('releases signal slots after cancellation and rejects a raw oversized reply', async () => {
  const { a, b } = pair(); for (let i = 0; i < 1100; i++) { const controller = new AbortController(); a.encode(controller.signal); controller.abort(); }
  const fn = a.decode(b.encode(() => 'x'.repeat(4 * 1024 * 1024 + 1))); await expect(fn()).rejects.toThrow('byte limit');
});
it('bounds unconsumed async service continuations and releases them on teardown', () => {
  const { a } = pair();
  const wire = (id: number) => ({ __zcc_plugin_wire: 'function', side: 'plugin', id, async: true, once: true });
  for (let id = 0; id < 4096; id++) a.decode(wire(id));
  expect(a.isBusy()).toBe(true); expect(() => a.decode(wire(4096))).toThrow('result limit');
  expect(() => a.decode(wire(0))).not.toThrow(); a.dispose(); expect(a.isBusy()).toBe(false);
});

it('observes actual Promise returns and releases their temporary callback slots', async () => {
  const { a, b } = pair();
  const sync = a.decode(b.encode(() => 7));
  expect(await sync.__zccPluginInvokeObserved()).toEqual({ asynchronous: false, value: 7 });
  const lazy = a.decode(b.encode(() => Promise.resolve('lazy')));
  for (let i = 0; i < 4200; i++) {
    const result = await lazy.__zccPluginInvokeObserved();
    expect(result.asynchronous).toBe(true);
    expect(a.isBusy()).toBe(true);
    expect(await result.value()).toBe('lazy');
    expect(a.isBusy()).toBe(false);
  }
  const failing = a.decode(b.encode(() => Promise.reject(Error('rejected'))));
  const result = await failing.__zccPluginInvokeObserved();
  await expect(result.value()).rejects.toThrow('rejected');
});

describe('caller-owned calls', () => {
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  afterEach(() => { vi.useRealTimers(); });

  it('releases per-call signals that never abort once their call settles', async () => {
    const { a, b } = pair();
    const tool = a.decode(b.encode({ async execute(_input: unknown, ctx: { signal: AbortSignal }) { return ctx.signal.aborted; } }));
    for (let i = 0; i < 1100; i++) {
      expect(await tool.execute({}, { threadId: 't', signal: new AbortController().signal })).toBe(false);
    }
  });

  it('keeps a shared signal live until the last call carrying it settles', async () => {
    const { a, b } = pair();
    const seen: AbortSignal[] = []; const finish: Array<() => void> = [];
    const remote = a.decode(b.encode((options: { signal: AbortSignal }) => new Promise<void>(resolve => { seen.push(options.signal); finish.push(resolve); })));
    const controller = new AbortController();
    const first = remote({ signal: controller.signal }); const second = remote({ signal: controller.signal });
    await flush();
    expect(seen[0]).toBe(seen[1]);
    finish[0]!(); await first;
    controller.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    await flush();
    expect(seen[1]!.aborted).toBe(true);
    // Re-encoding the signal after its slot was released registers it afresh.
    const later = new AbortController();
    const third = remote({ signal: later.signal }); await flush(); finish[1]!(); finish.splice(0, 2);
    later.abort(); await expect(third).rejects.toMatchObject({ name: 'AbortError' }); await flush();
    expect(seen[2]!.aborted).toBe(true);
  });

  it('bounds signal-owned calls by the interaction ceiling rather than the plain RPC deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { a, b } = pair();
    const hang = a.decode(b.encode(() => new Promise(() => {})));
    const plain = hang(); const owned = hang({}, { signal: new AbortController().signal });
    const plainResult = expect(plain).rejects.toThrow('timed out');
    let ownedSettled = false; void owned.catch(() => { ownedSettled = true; });
    await flush();
    vi.advanceTimersByTime(120_001);
    await plainResult; await flush();
    expect(ownedSettled).toBe(false);
    vi.advanceTimersByTime(PLUGIN_INTERACTION_MAX_TIMEOUT_MS + 60_000);
    await expect(owned).rejects.toThrow('timed out');
  });

  it('rejects a signal-owned call as soon as its caller aborts, with the abort reason when one is given', async () => {
    const { a, b } = pair();
    let remoteSignal: AbortSignal | undefined;
    const hang = a.decode(b.encode((options: { signal: AbortSignal }) => { remoteSignal = options.signal; return new Promise(() => {}); }));
    const controller = new AbortController();
    const call = hang({ signal: controller.signal }); await flush();
    controller.abort(new Error('round-trip closed'));
    await expect(call).rejects.toThrow('round-trip closed'); await flush();
    expect(remoteSignal?.aborted).toBe(true);
    // An already-aborted signal does not own the call; the remote sees it aborted.
    const settled = a.decode(b.encode((options: { signal: AbortSignal }) => options.signal.aborted));
    expect(await settled({ signal: AbortSignal.abort() })).toBe(true);
  });

  it('releases signals and the abort listener when encoding the call fails', async () => {
    const { a, b } = pair();
    const remote = a.decode(b.encode(() => 'ok'));
    const controller = new AbortController(); const cyclic: any = { signal: controller.signal }; cyclic.self = cyclic;
    await expect(remote(cyclic)).rejects.toThrow('Cyclic');
    for (let i = 0; i < 1100; i++) {
      const once: any = { signal: new AbortController().signal }; once.self = once;
      await expect(remote(once)).rejects.toThrow('Cyclic');
    }
    expect(await remote({ signal: controller.signal })).toBe('ok');
  });
});

describe('host-owned invocation correlation', () => {
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('restores concurrent host scopes after worker awaits without trusting request fields', async () => {
    const { a, b } = pair();
    const scopes = new AsyncLocalStorage<string>();
    const read = b.decode(a.encode(async (_forged: unknown) => scopes.getStore()));
    const finish: Array<() => void> = [];
    const execute = a.decode(b.encode(async () => {
      await new Promise<void>(resolve => finish.push(resolve));
      return read({ threadId: 'forged', invocationId: 'forged', context: 'forged' });
    }));
    const first = scopes.run('host-one', () => execute());
    const second = scopes.run('host-two', () => execute());
    await flush();
    finish[1]!(); expect(await second).toBe('host-two');
    finish[0]!(); expect(await first).toBe('host-one');
    expect(await read({ threadId: 'host-one' })).toBeUndefined();
  });

  it.each(['success', 'failure', 'abort', 'timeout'] as const)('revokes correlation after %s and refuses forged or absent correlations', async outcome => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { a, b, ports } = pair();
    const scopes = new AsyncLocalStorage<string>();
    const readScope = vi.fn(async () => scopes.getStore());
    const wire = a.encode(readScope, 'sdk.readScope');
    const read = b.decode(wire);
    let correlation: string | undefined;
    ports.port2.on('message', message => { if (message.kind === 'call') correlation = message.context; });
    let late!: () => Promise<unknown>;
    let finish!: () => void;
    const execute = a.decode(b.encode(async () => {
      late = () => read();
      await new Promise<void>((resolve, reject) => { finish = outcome === 'failure' ? () => reject(new Error('failed')) : resolve; });
      return read();
    }));
    const controller = new AbortController();
    const result = scopes.run('host-scope', () => execute({ signal: controller.signal }));
    const rejected = outcome === 'success' ? undefined : expect(result).rejects.toThrow();
    await flush();
    expect(correlation).toMatch(/^[a-f0-9-]{36}$/);
    // A random or missing capability cannot restore an otherwise live scope.
    for (const context of [undefined, 'forged']) {
      ports.port2.postMessage({ kind: 'call', id: 999, fn: wire.id, args: [], context });
      await flush();
      await expect(readScope.mock.results.at(-1)?.value).resolves.toBeUndefined();
    }
    if (outcome === 'abort') controller.abort();
    else if (outcome === 'timeout') vi.advanceTimersByTime(PLUGIN_INTERACTION_MAX_TIMEOUT_MS + 60_001);
    else finish();
    if (rejected) await rejected; else expect(await result).toBe('host-scope');
    expect(await late()).toBeUndefined();
    ports.port2.postMessage({ kind: 'call', id: 1000, fn: wire.id, args: [], context: correlation });
    await flush();
    await expect(readScope.mock.results.at(-1)?.value).resolves.toBeUndefined();
  });

  it('destroys captured resources on disposal and encode/post errors', async () => {
    const destroy = vi.spyOn(AsyncResource.prototype, 'emitDestroy');
    const { a, b } = pair();
    const execute = a.decode(b.encode(async () => new Promise(() => {})));
    const pending = execute();
    const rejected = expect(pending).rejects.toThrow('stopped');
    a.dispose(); await rejected;
    expect(destroy).toHaveBeenCalledTimes(1);
    a.dispose(); expect(destroy).toHaveBeenCalledTimes(1);

    const port: any = { on() {}, off() {}, postMessage() { throw new Error('disconnected'); } };
    const bridge = createPluginWorkerBridge(port, 'server'); closes.push(() => bridge.dispose());
    const remote = bridge.decode({ __zcc_plugin_wire: 'function', side: 'plugin', id: 1, async: true });
    await expect(remote()).rejects.toThrow('disconnected');
    expect(destroy).toHaveBeenCalledTimes(2);
    const cyclic: any = {}; cyclic.self = cyclic;
    await expect(remote(cyclic)).rejects.toThrow('Cyclic');
    expect(destroy).toHaveBeenCalledTimes(3);
    bridge.dispose(); expect(destroy).toHaveBeenCalledTimes(3);
  });

  it('extends only approval API deadlines, leaving ordinary calls at two minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { a, b } = pair();
    const hang = async () => new Promise(() => {});
    const ui = b.decode(a.encode({ ui: { requestToolApproval: hang, requestApproval: hang, experimental_requestApproval: hang, other: hang } })).ui;
    const approvalCalls = [ui.requestToolApproval(), ui.requestApproval(), ui.experimental_requestApproval()];
    const failures = approvalCalls.map(call => expect(call).rejects.toThrow('timed out'));
    let settled = false; void Promise.all(approvalCalls).catch(() => { settled = true; });
    const plain = expect(ui.other()).rejects.toThrow('timed out');
    await flush(); vi.advanceTimersByTime(120_001); await plain; await flush();
    expect(settled).toBe(false);
    vi.advanceTimersByTime(180_000); await Promise.all(failures);
    expect(settled).toBe(true);
  });
});

function gate() {
  const result = new SharedArrayBuffer(16);
  Atomics.store(new BigInt64Array(result, 8), 0, BigInt(Date.now() + 1000));
  return result;
}
function fencedPair() {
  let server!: (message: any) => void, plugin!: (message: any) => void;
  // Both directions are asynchronous, as over a process IPC channel: admission is a real round trip.
  const aPort: any = { on(_name: string, fn: any) { server = fn; }, off() {}, postMessage(message: any) { setImmediate(() => plugin(message)); } };
  const bPort: any = { on(_name: string, fn: any) { plugin = fn; }, off() {}, postMessage(message: any) { setImmediate(() => server(message)); } };
  const execute = vi.fn(callback => callback());
  const a = createPluginWorkerBridge(aPort, 'server', { terminate: async () => {} });
  const b = createPluginWorkerBridge(bPort, 'plugin', { commitSync: execute });
  closes.push(() => { a.dispose(); b.dispose(); });
  return { a, b, execute };
}
function preflight(word: SharedArrayBuffer) {
  return () => { if (Atomics.compareExchange(new Int32Array(word), 0, 0, 1) !== 0) throw Error('inactive'); };
}
it('uses host identity, not forged observation properties, for worker fences', async () => {
  const { a, b, execute } = fencedPair();
  const sync = vi.fn(async callback => callback());
  const worker = vi.fn(async observe => { const word = gate(); return (await observe(word, preflight(word))).value; });
  const commit = createPluginPeerCommit({ commitSync: sync, commitWorkerSync: worker } as never, new AbortController().signal);
  const wire = a.encode({ commitSync: commit });
  expect(wire.commitSync.async).toBe(true); // Worker must not block while waiting for its own callback.
  const remote = a.decode(b.encode(() => 'applied'));
  expect(await commit(remote)).toBe('applied');
  expect(worker).toHaveBeenCalledOnce(); expect(execute).toHaveBeenCalledOnce(); expect(sync).not.toHaveBeenCalled();
  const forged = Object.assign(() => 'local', { __zccPluginInvokeObserved: () => ({ asynchronous: false, value: 'fake' }) });
  expect(await commit(forged)).toBe('local'); expect(sync).toHaveBeenCalledOnce();
});

it.each(['cancelled', 'expired', 'async'] as const)('rejects %s worker callback before invoking', async mode => {
  const { a, b } = fencedPair();
  const called = vi.fn();
  const callback = mode === 'async' ? async () => called() : () => called();
  const remote = a.decode(b.encode(callback));
  const commit = createPluginPeerCommit({ commitWorkerSync: async observe => {
    const word = gate();
    if (mode === 'cancelled') Atomics.store(new Int32Array(word), 0, 2);
    if (mode === 'expired') Atomics.store(new BigInt64Array(word, 8), 0, 0n);
    return (await observe(word, preflight(word))).value;
  } } as never, new AbortController().signal);
  await expect(commit(remote)).rejects.toThrow(mode === 'async' ? 'synchronous' : 'active');
  expect(called).not.toHaveBeenCalled();
});

it.each(['promise', 'thenable', 'callable thenable'])('rolls back a plain callback returning %s before stopping its async continuation', async kind => {
  const posted: any[] = []; let listener!: (message: any) => void;
  const events: string[] = []; let continued = false;
  const port: any = { on(_name: string, fn: any) { listener = fn; }, off() {}, postMessage(message: any) { posted.push(message); } };
  const exitProcess = vi.fn(() => { events.push(continued ? 'exited-after-continuation' : 'exited-before-continuation'); });
  const bridge = createPluginWorkerBridge(port, 'plugin', { exitProcess, commitSync(callback) {
    events.push('begin');
    try { const value = callback(); events.push('committed'); return value; }
    catch (error) { events.push('rolled-back'); throw error; }
  } });
  closes.push(() => bridge.dispose());
  const callback = function () {
    void Promise.resolve().then(() => { continued = true; });
    if (kind === 'promise') return Promise.resolve(42);
    if (kind === 'thenable') return { then(resolve: (value: number) => void) { resolve(42); } };
    return Object.assign(function () {}, { then(resolve: (value: number) => void) { resolve(42); } });
  };
  expect(callback.constructor.name).toBe('Function');
  const wire = bridge.encode(callback);
  listener({ kind: 'call', id: 1, fn: wire.id, args: [], commit: { id: 'c1', deadline: Date.now() + 1000 } });
  expect(posted).toEqual([{ kind: 'admit', id: 1, commitId: 'c1' }]);
  expect(events).toEqual([]); // nothing runs before the host's go
  listener({ kind: 'admit-reply', id: 1, ok: true });
  // Rollback and exit happen synchronously in the go handler, before the continuation gets a turn.
  expect(events).toEqual(['begin', 'rolled-back', 'exited-before-continuation']);
  expect(posted.at(-2)).toEqual({ kind: 'failure', message: 'peer commit fence requires synchronous callback' });
  expect(posted.at(-1)).toMatchObject({ kind: 'reply', id: 1, error: { message: 'peer commit fence requires synchronous callback' } });
  await Promise.resolve();
  expect(continued).toBe(true);
});

describe('commit admission', () => {
  function plugin(options: { commitSync?: (callback: () => any) => any } = { commitSync: callback => callback() }) {
    const posted: any[] = []; let listener!: (message: any) => void;
    const port: any = { on(_name: string, fn: any) { listener = fn; }, off() {}, postMessage(message: any) { posted.push(message); } };
    const bridge = createPluginWorkerBridge(port, 'plugin', options); closes.push(() => bridge.dispose());
    return { bridge, posted, send: (message: any) => listener(message) };
  }
  const call = (fn: number, extra: object = {}) => ({ kind: 'call', id: 5, fn, args: [], observe: true, ...extra });

  it('runs the commit only after the host admits it, and replies with the observed result', () => {
    const { bridge, posted, send } = plugin();
    const wire = bridge.encode(() => 'applied');
    send(call(wire.id, { commit: { id: 'c1', deadline: Date.now() + 1000 } }));
    expect(posted).toEqual([{ kind: 'admit', id: 5, commitId: 'c1' }]);
    send({ kind: 'admit-reply', id: 5, ok: true });
    expect(posted.at(-1)).toEqual({ kind: 'reply', id: 5, value: { asynchronous: false, value: 'applied' } });
    send({ kind: 'admit-reply', id: 5, ok: true }); // a second go for the same call is ignored
    expect(posted).toHaveLength(2);
  });

  it('never runs a denied, expired, malformed or unconfigured commit', () => {
    const run = vi.fn(() => 1);
    const denied = plugin({ commitSync: run }); const deniedId = denied.bridge.encode(() => 1).id;
    denied.send(call(deniedId, { commit: { id: 'c1', deadline: Date.now() + 1000 } }));
    denied.send({ kind: 'admit-reply', id: 5, error: { message: 'peer grant lease no longer active' } });
    expect(denied.posted.at(-1)).toMatchObject({ kind: 'reply', id: 5, error: { message: 'peer grant lease no longer active' } });
    const late = plugin({ commitSync: run }); const lateId = late.bridge.encode(() => 1).id;
    late.send(call(lateId, { commit: { id: 'c1', deadline: Date.now() + 5 } }));
    return new Promise<void>(resolve => setTimeout(() => {
      late.send({ kind: 'admit-reply', id: 5, ok: true });
      expect(late.posted.at(-1)).toMatchObject({ error: { message: 'peer grant lease no longer active' } });
      const malformed = plugin({ commitSync: run }); const malformedId = malformed.bridge.encode(() => 1).id;
      malformed.send(call(malformedId, { commit: { id: 'c1', deadline: 'soon' } }));
      expect(malformed.posted.at(-1)).toMatchObject({ error: { message: 'Invalid plugin commit fence' } });
      const bare = plugin({}); const bareId = bare.bridge.encode(() => 1).id;
      bare.send(call(bareId, { commit: { id: 'c1', deadline: Date.now() + 1000 } }));
      expect(bare.posted.at(-1)).toMatchObject({ error: { message: 'Invalid plugin commit fence' } });
      expect(run).not.toHaveBeenCalled();
      resolve();
    }, 20));
  });

  it('refuses admission requests with no live fence and ignores admission traffic on the wrong side', () => {
    const endpoint = (side: 'server' | 'plugin') => {
      const posted: any[] = []; let listener!: (message: any) => void;
      const port: any = { on(_name: string, fn: any) { listener = fn; }, off() {}, postMessage(message: any) { posted.push(message); } };
      const bridge = createPluginWorkerBridge(port, side, side === 'server' ? { terminate: async () => {} } : {}); closes.push(() => bridge.dispose());
      return { bridge, posted, send: (message: any) => listener(message) };
    };
    const host = endpoint('server');
    host.send({ kind: 'admit', id: 7, commitId: 'forged' });
    expect(host.posted).toEqual([{ kind: 'admit-reply', id: 7, error: expect.objectContaining({ message: 'peer grant lease no longer active' }) }]);
    host.send({ kind: 'admit', id: 8 }); // no commit id at all
    expect(host.posted.at(-1)).toMatchObject({ kind: 'admit-reply', id: 8, error: { message: 'peer grant lease no longer active' } });
    host.send({ kind: 'admit-reply', id: 7, ok: true }); // a go only means something on the plugin side
    expect(host.posted).toHaveLength(2);
    const worker = endpoint('plugin');
    worker.send({ kind: 'admit', id: 7, commitId: 'forged' }); // the host admits, not the plugin
    worker.send({ kind: 'admit-reply', id: 99, ok: true }); // no commit is waiting for this go
    expect(worker.posted).toEqual([]);
    host.bridge.dispose();
    host.send({ kind: 'admit', id: 9, commitId: 'late' });
    expect(host.posted).toHaveLength(2); // a stopped host answers nothing
  });

  it('bounds queued admissions and fails them on disposal', () => {
    const { bridge, posted, send } = plugin();
    const wire = bridge.encode(() => 1);
    for (let id = 1; id <= 64; id++) send({ ...call(wire.id, { commit: { id: 'c1', deadline: Date.now() + 1000 } }), id });
    send({ ...call(wire.id, { commit: { id: 'c1', deadline: Date.now() + 1000 } }), id: 65 });
    expect(posted.at(-1)).toMatchObject({ kind: 'reply', id: 65, error: { message: 'Plugin runtime is busy' } });
    bridge.dispose();
    expect(posted.filter(message => message.kind === 'admit')).toHaveLength(64);
  });

  it('blocks host calls made from inside an admitted commit', () => {
    let inside: unknown;
    const { bridge, send } = plugin({ commitSync: callback => callback() });
    const remote = bridge.decode({ __zcc_plugin_wire: 'function', side: 'server', id: 9, async: true });
    const wire = bridge.encode(() => { try { remote(); } catch (error) { inside = error; } return 1; });
    send(call(wire.id, { commit: { id: 'c1', deadline: Date.now() + 1000 } }));
    send({ kind: 'admit-reply', id: 5, ok: true });
    expect(inside).toMatchObject({ message: 'Plugin commit callback cannot call host APIs' });
  });
});

it('rejects thenable results inside an injected transaction', async () => {
  const { a, b, execute } = fencedPair();
  let rolledBack = false;
  execute.mockImplementation(callback => {
    try { return callback(); }
    catch (error) { rolledBack = true; throw error; }
  });
  const remote = a.decode(b.encode(() => ({ then() {} })));
  const commit = createPluginPeerCommit({ commitWorkerSync: async observe => {
    const word = gate(); return (await observe(word, preflight(word))).value;
  } } as never, new AbortController().signal);
  await expect(commit(remote)).rejects.toThrow('synchronous callback');
  expect(rolledBack).toBe(true);
  expect(a.activeCommits).toBe(0);
});

it('waits for worker termination before releasing a timed-out running fence', async () => {
  let listener!: (message: any) => void, finish!: () => void;
  const terminated = new Promise<void>(resolve => { finish = resolve; });
  const terminate = vi.fn(() => terminated);
  const word = gate();
  const port: any = { on(_name: string, fn: any) { listener = fn; }, off() {}, postMessage(message: any) {
    if (message.commit) listener({ kind: 'admit', id: message.id, commitId: message.commit.id }); // host admits: gate is now RUNNING
  } };
  const a = createPluginWorkerBridge(port, 'server', { terminate }); closes.push(() => a.dispose());
  const remote = a.decode({ __zcc_plugin_wire: 'function', side: 'plugin', id: 1 });
  const commit = createPluginPeerCommit({ commitWorkerSync: async observe => (await observe(word, preflight(word))).value } as never, new AbortController().signal);
  let settled = false;
  const operation = commit(remote).finally(() => { settled = true; });
  const rejected = expect(operation).rejects.toThrow('timed out');
  await new Promise(resolve => setTimeout(resolve, PEER_WORKER_COMMIT_TIMEOUT_MS + 100));
  expect(terminate).toHaveBeenCalledOnce(); expect(settled).toBe(false);
  finish(); await rejected;
  // Late result cannot resurrect timed-out operation.
  listener({ kind: 'reply', id: 1, value: 1 });
}, 20_000);

it('cancels queued fenced calls on disposal without terminating worker', async () => {
  const terminate = vi.fn(async () => {});
  const port: any = { on() {}, off() {}, postMessage() {} };
  const a = createPluginWorkerBridge(port, 'server', { terminate });
  const remote = a.decode({ __zcc_plugin_wire: 'function', side: 'plugin', id: 1 });
  const word = gate();
  const commit = createPluginPeerCommit({ commitWorkerSync: async observe => (await observe(word, preflight(word))).value } as never, new AbortController().signal);
  const pending = commit(remote); a.dispose();
  await expect(pending).rejects.toThrow('stopped');
  expect(Atomics.load(new Int32Array(word), 0)).toBe(2); expect(terminate).not.toHaveBeenCalled();
});

it.each(['reject', 'throw'])('faults fail-closed and holds running commits unsettled when termination fails by %s', async mode => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  closes.push(() => logged.mockRestore());
  const terminate = vi.fn(() => { if (mode === 'throw') throw Error('cannot prove stopped'); return Promise.reject(Error('cannot prove stopped')); });
  let commitCall: any;
  const word = gate();
  const port: any = { on() {}, off() {}, postMessage(message: any) {
    if (message.commit) { commitCall = message; Atomics.compareExchange(new Int32Array(word), 0, 0, 1); }
  } };
  const a = createPluginWorkerBridge(port, 'server', { terminate });
  closes.push(() => a.dispose());
  a.encode({ pluginId: 'fixture-plugin' });
  const remote = a.decode({ __zcc_plugin_wire: 'function', side: 'plugin', id: 1 });
  const commit = createPluginPeerCommit({ commitWorkerSync: async observe => (await observe(word, () => {})).value } as never, new AbortController().signal);
  const unrelated = remote().catch((error: Error) => error);
  let failure: any;
  void commit(remote).catch(error => { failure = error; });
  expect(a.activeCommits).toBe(1);
  a.dispose(); await new Promise(resolve => setImmediate(resolve));
  // Quiescence is unproven: the commit is neither rejected nor resolved, so the pair-store transaction cannot unwind
  // and release its mutex while the worker may still write.
  expect(failure).toBeUndefined();
  expect(a.activeCommits).toBe(1);
  expect(a.fault).toMatchObject({ code: 'PLUGIN_TERMINATION_FAILED', message: expect.stringContaining('cannot prove stopped') });
  await expect(unrelated).resolves.toMatchObject({ message: 'Plugin runtime stopped' });
  expect(Atomics.load(new Int32Array(word), 0)).toBe(2);
  expect(logged).toHaveBeenCalledWith('[plugin-worker-bridge] Worker termination failed', {
    pluginId: 'fixture-plugin', callId: commitCall.id, functionId: 1, cause: expect.any(Error)
  });
  await expect(remote()).rejects.toBe(a.fault);
  expect(terminate).toHaveBeenCalledOnce();
  expect(failure).toBeUndefined();
});

it.each(['success', 'error', 'cancel'])('releases request method and one-shot callback slots after %s', async outcome => {
  const { a, b } = fencedPair();
  const lease = { commitWorkerSync: async observe => {
    const word = gate();
    return (await observe(word, preflight(word))).value;
  } } as never;
  const lifetime = new AbortController(), signal = new AbortController();
  const request = b.decode(a.encode({ commitSync: createPluginPeerCommit(lease, signal.signal, lifetime.signal) }));
  expect(a.retainedFunctions).toBe(1);
  const before = b.retainedFunctions;
  if (outcome === 'cancel') signal.abort(new Error('cancelled'));
  const operation = request.commitSync(() => { if (outcome === 'error') throw Error('failed'); return 42; });
  if (outcome === 'success') { expect(await operation).toBe(42); expect(await request.commitSync(() => 43)).toBe(43); }
  else await expect(operation).rejects.toThrow(outcome === 'error' ? 'failed' : 'cancelled');
  await new Promise(resolve => setImmediate(resolve));
  expect(b.retainedFunctions).toBe(before);
  lifetime.abort(); expect(a.retainedFunctions).toBe(0);
});

it('preserves the worker commit error when lease failure aborts its caller before the handler replies', async () => {
  const { a, b } = fencedPair();
  const controller = new AbortController();
  const error = Object.assign(new Error('commit rejected'), { name: 'CommitError', code: 'E_COMMIT' });
  const commitSync = createPluginPeerCommit({ commitWorkerSync: async observe => {
    const word = gate();
    try { return (await observe(word, preflight(word))).value; }
    catch (cause) { controller.abort(); throw cause; }
  } } as never, controller.signal);
  const handler = a.decode(b.encode(async (request: any) => request.commitSync(() => { throw error; })));
  await expect(handler({ signal: controller.signal, commitSync })).rejects.toMatchObject({
    message: error.message, name: error.name, code: error.code
  });
  expect(controller.signal.aborted).toBe(true);
  expect(a.activeCommits).toBe(0);
});

it('clears a handled worker commit failure before later caller cancellation', async () => {
  const { a, b } = fencedPair();
  const controller = new AbortController();
  const commitSync = createPluginPeerCommit({ commitWorkerSync: async observe => {
    const word = gate();
    try { return (await observe(word, preflight(word))).value; }
    catch { return 'handled'; }
  } } as never, controller.signal);
  const handler = a.decode(b.encode(async (request: any) => request.commitSync(() => { throw Error('old commit error'); })));
  expect(await handler({ signal: controller.signal, commitSync })).toBe('handled');
  const hang = a.decode(b.encode(() => new Promise(() => {})));
  const later = hang({ signal: controller.signal });
  controller.abort();
  await expect(later).rejects.toMatchObject({ name: 'AbortError', message: 'This operation was aborted' });
  expect(a.activeCommits).toBe(0);
});

describe('caller abort during a running peer commit', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each(['reply', 'timeout', 'dispose', 'termination failure'] as const)('preserves the lease and watchdog fence after caller abort with %s', async outcome => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    closes.push(() => logged.mockRestore());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let listener!: (message: any) => void, commitCall: any;
    let finish!: () => void, fail!: (error: Error) => void;
    const terminated = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    const terminate = vi.fn(() => terminated);
    let commit!: ReturnType<typeof createPluginPeerCommit>, remote: any, operation!: Promise<unknown>;
    let released = false;
    const port: any = { on(_name: string, fn: any) { listener = fn; }, off() {}, postMessage(message: any) {
      if (message.commit) {
        commitCall = message;
        // Trusted host admission, with the worker still running and no reply.
        listener({ kind: 'admit', id: message.id, commitId: message.commit.id });
      } else if (message.kind === 'call' && message.fn === 1) {
        operation = commit(remote);
        void operation.then(value => listener({ kind: 'reply', id: message.id, value }), error =>
          listener({ kind: 'reply', id: message.id, error: { message: error.message } }));
      }
    } };
    const a = createPluginWorkerBridge(port, 'server', { terminate }); closes.push(() => a.dispose());
    remote = a.decode({ __zcc_plugin_wire: 'function', side: 'plugin', id: 2 });
    const controller = new AbortController(), word = gate();
    commit = createPluginPeerCommit({ commitWorkerSync: async observe => {
      try { return (await observe(word, preflight(word))).value; }
      finally { released = true; }
    } } as never, controller.signal);
    const request = a.decode({ __zcc_plugin_wire: 'function', side: 'plugin', id: 1 });
    const call = request({ signal: controller.signal });
    expect(Atomics.load(new Int32Array(word), 0)).toBe(1);
    expect(a.activeCommits).toBe(1);
    controller.abort(new Error('caller cancelled'));
    await expect(call).rejects.toThrow('caller cancelled');
    expect(released).toBe(false); expect(a.activeCommits).toBe(1);
    expect(terminate).not.toHaveBeenCalled();

    if (outcome === 'reply') {
      listener({ kind: 'reply', id: commitCall.id, value: { asynchronous: false, value: 42 } });
      expect(await operation).toBe(42);
      expect(released).toBe(true); expect(a.activeCommits).toBe(0);
      expect(terminate).not.toHaveBeenCalled();
    } else {
      const rejected = outcome === 'termination failure' ? Promise.resolve() : expect(operation).rejects.toThrow(outcome === 'dispose' ? 'stopped' : 'timed out');
      if (outcome === 'dispose') a.dispose();
      else vi.advanceTimersByTime(PEER_WORKER_COMMIT_TIMEOUT_MS);
      expect(terminate).toHaveBeenCalledOnce();
      expect(released).toBe(false); expect(a.activeCommits).toBe(1);
      expect(a.retainedFunctions).toBe(0); // Preflight retired on cancellation.
      listener({ kind: 'reply', id: commitCall.id, value: { asynchronous: false, value: 99 } });
      await Promise.resolve();
      expect(released).toBe(false); expect(a.activeCommits).toBe(1);
      if (outcome !== 'termination failure') {
        finish(); await rejected;
        expect(released).toBe(true); expect(a.activeCommits).toBe(0);
      } else {
        let settled = false; void operation.then(() => { settled = true; }, () => { settled = true; });
        fail(new Error('cannot prove stopped')); await rejected;
        for (let turn = 0; turn < 5; turn++) await Promise.resolve();
        a.dispose();
        expect(a.fault).toMatchObject({ code: 'PLUGIN_TERMINATION_FAILED' });
        expect(Atomics.load(new Int32Array(word), 0)).toBe(2);
        // Held: the lease (and the pair-store mutex behind it) is never released on an unproven kill.
        expect(settled).toBe(false); expect(released).toBe(false); expect(a.activeCommits).toBe(1);
        expect(terminate).toHaveBeenCalledOnce();
      }
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('host commit fence protocol', () => {
  afterEach(() => { vi.useRealTimers(); });
  function host(terminate: () => Promise<unknown> = async () => {}) {
    const posted: any[] = []; let listener!: (message: any) => void;
    const port: any = { on(_name: string, fn: any) { listener = fn; }, off() {}, postMessage(message: any) { posted.push(message); } };
    const bridge = createPluginWorkerBridge(port, 'server', { terminate }); closes.push(() => bridge.dispose());
    const remote = bridge.decode({ __zcc_plugin_wire: 'function', side: 'plugin', id: 1 });
    const word = gate();
    const commit = createPluginPeerCommit({ commitWorkerSync: async observe => (await observe(word, preflight(word))).value } as never, new AbortController().signal);
    return { bridge, posted, remote, word, commit, send: (message: any) => listener(message), state: () => Atomics.load(new Int32Array(word), 0) };
  }
  const commitCall = (posted: any[]) => posted.find(message => message.commit);

  it('issues a distinct host-chosen single-use commit id per call', () => {
    const a = host(), b = host();
    void a.commit(a.remote).catch(() => {}); void b.commit(b.remote).catch(() => {});
    const first = commitCall(a.posted).commit.id, second = commitCall(b.posted).commit.id;
    expect(first).toEqual(expect.any(String)); expect(first).not.toBe(second);
  });

  it('admits once: unknown, mismatched, missing and repeated ids are refused without taking the lease', () => {
    const h = host();
    void h.commit(h.remote).catch(() => {});
    const call = commitCall(h.posted);
    const admit = (extra: object) => { h.send({ kind: 'admit', id: call.id, ...extra }); return h.posted.at(-1); };
    expect(admit({ commitId: 'forged' })).toMatchObject({ kind: 'admit-reply', error: { message: 'peer grant lease no longer active' } });
    expect(admit({})).toMatchObject({ error: expect.anything() });
    h.send({ kind: 'admit', id: call.id + 99, commitId: call.commit.id });
    expect(h.posted.at(-1)).toMatchObject({ error: expect.anything() });
    expect(h.state()).toBe(0);
    // The mismatched-call attempt consumed the id, so even the right call id can no longer be admitted with it.
    expect(admit({ commitId: call.commit.id })).toMatchObject({ error: expect.anything() });
    expect(h.state()).toBe(0);
  });

  it('refuses a second admit for an already admitted id and refuses a cancelled call', async () => {
    const h = host();
    void h.commit(h.remote).catch(() => {});
    const call = commitCall(h.posted);
    h.send({ kind: 'admit', id: call.id, commitId: call.commit.id });
    expect(h.posted.at(-1)).toMatchObject({ kind: 'admit-reply', ok: true }); expect(h.state()).toBe(1);
    h.send({ kind: 'admit', id: call.id, commitId: call.commit.id });
    expect(h.posted.at(-1)).toMatchObject({ error: expect.anything() });
    const c = host(); const cancelled = c.commit(c.remote).catch((error: Error) => error);
    const queued = commitCall(c.posted); c.bridge.dispose();
    await cancelled;
    c.send({ kind: 'admit', id: queued.id, commitId: queued.commit.id });
    expect(c.state()).toBe(2); // cancelled stays cancelled; a late go is harmless
  });

  it('starts the execution deadline at admission, not at queueing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const terminate = vi.fn(async () => {});
    const h = host(terminate);
    const outcome = h.commit(h.remote).catch((error: Error) => error);
    const call = commitCall(h.posted);
    vi.advanceTimersByTime(PEER_WORKER_COMMIT_TIMEOUT_MS - 1_000); // queued behind the mutex almost to the limit
    h.send({ kind: 'admit', id: call.id, commitId: call.commit.id });
    vi.advanceTimersByTime(PEER_WORKER_COMMIT_TIMEOUT_MS - 1_000);
    expect(terminate).not.toHaveBeenCalled(); expect(h.state()).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(terminate).toHaveBeenCalledOnce();
    expect(await outcome).toMatchObject({ code: 'PLUGIN_COMMIT_OUTCOME_UNKNOWN', message: expect.stringContaining('timed out') });
  });

  it('reports an outcome-unknown error, only after the process exit is confirmed, when the worker dies while RUNNING', async () => {
    let confirm!: () => void;
    const exited = new Promise<void>(resolve => { confirm = resolve; });
    const h = host(() => exited);
    let settled: unknown;
    const outcome = h.commit(h.remote).catch((error: Error) => error).then(error => { settled = error; return error; });
    const call = commitCall(h.posted);
    h.send({ kind: 'admit', id: call.id, commitId: call.commit.id });
    h.bridge.dispose(new Error('Plugin worker exited')); // exit with no failure message and no reply having arrived
    await new Promise(resolve => setImmediate(resolve));
    expect(settled).toBeUndefined(); expect(h.bridge.activeCommits).toBe(1);
    confirm();
    expect(await outcome).toMatchObject({ code: 'PLUGIN_COMMIT_OUTCOME_UNKNOWN', message: 'Plugin commit outcome unknown: Plugin worker exited' });
    expect(h.bridge.activeCommits).toBe(0);
  });

  it('keeps every RUNNING commit held once termination has failed', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    closes.push(() => logged.mockRestore());
    const h = host(() => Promise.reject(new Error('unkillable')));
    let settled = false;
    void h.commit(h.remote).then(() => { settled = true; }, () => { settled = true; });
    const call = commitCall(h.posted);
    h.send({ kind: 'admit', id: call.id, commitId: call.commit.id });
    h.bridge.dispose();
    await new Promise(resolve => setImmediate(resolve));
    expect(h.bridge.fault).toMatchObject({ code: 'PLUGIN_TERMINATION_FAILED' }); expect(settled).toBe(false);
  });
});

it('carries whitelisted typed error details across the bridge and drops the rest', async () => {
  const { a, b } = pair();
  const remote = a.decode(b.encode(async () => {
    throw Object.assign(new Error('slow down'), { code: 'RATE_LIMITED', retryAfterMs: 1500, index: 3, reason: 'esc', secret: 'x', nested: { a: 1 } });
  }));
  const error = await remote().catch((e: any) => e);
  expect(error).toMatchObject({ message: 'slow down', code: 'RATE_LIMITED', retryAfterMs: 1500, index: 3, reason: 'esc' });
  expect(error.secret).toBeUndefined();
  expect(error.nested).toBeUndefined();
});
