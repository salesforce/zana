import type {
  QuickJSContext,
  QuickJSDeferredPromise,
  QuickJSHandle,
  QuickJSRuntime
} from 'quickjs-emscripten-core';

export interface CodeModeTool {
  name: string;
  namespace?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
}

export interface ProgramLimits {
  timeoutMs: number;
  /** Maximum uninterrupted VM burst, in elapsed milliseconds. Defaults to 150, hard cap 400. */
  cpuBurstMs?: number;
  maxCalls: number;
  maxConcurrent: number;
  maxOutputBytes: number;
  maxInputBytes: number;
  maxStoreBytes: number;
  memoryBytes: number;
}

export interface ProgramOptions {
  /** Isolated, host-admitted jobs only. CPU and call limits do not change. */
  durable?: boolean;
  /** Enable the two conversation-local control messages for a managed program. */
  jobControls?: boolean;
  code: string;
  tools: readonly CodeModeTool[];
  /** The caller is responsible for authorizing and validating every live request. */
  call?: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  /** When defined, even an empty fixture table disables every live callback. */
  fixtures?: Readonly<Record<string, unknown>>;
  store?: Readonly<Record<string, unknown>>;
  signal?: AbortSignal;
  limits?: Partial<ProgramLimits>;
}

export interface ProgramResult {
  value: unknown;
  store: Record<string, unknown>;
  calls: number;
}

// Each running program owns a separate WASM heap. Refuse excess work rather
// than holding arbitrary source, tool descriptors and callback contexts in a queue.
const MAX_PROGRAMS = 16;
let activePrograms = 0;

const maximum: Required<ProgramLimits> = {
  cpuBurstMs: 400,
  timeoutMs: 60_000,
  maxCalls: 100,
  maxConcurrent: 16,
  maxOutputBytes: 256 * 1024,
  maxInputBytes: 8 * 1024 * 1024,
  maxStoreBytes: 64 * 1024,
  memoryBytes: 64 * 1024 * 1024
};

const defaults: Required<ProgramLimits> = {
  ...maximum,
  cpuBurstMs: 150,
  timeoutMs: 15_000,
  maxCalls: 16,
  maxConcurrent: 4,
  maxOutputBytes: 16 * 1024,
  maxInputBytes: 2 * 1024 * 1024,
  memoryBytes: 32 * 1024 * 1024
};

function limitsFor(input: ProgramOptions['limits'],durable=false): Required<ProgramLimits> {
  const limits = { ...defaults };
  for (const key of Object.keys(input ?? {}) as (keyof ProgramLimits)[]) {
    const value = input?.[key];
    if (
      !Object.hasOwn(maximum, key) ||
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value > (durable && key === "timeoutMs" ? 3600000 : maximum[key]) ||
      value < (key === 'memoryBytes' ? 1024 * 1024 : 1)
    ) {
      throw new Error('Invalid Code Mode limit: ' + key);
    }
    limits[key] = value;
  }
  return limits;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function bounded(text: string, maxBytes: number, label: string): string {
  if (Buffer.byteLength(text) > maxBytes) throw new Error(label + ' exceeds ' + maxBytes + ' bytes');
  return text;
}

function encode(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (
      ['undefined', 'function', 'symbol', 'bigint'].includes(typeof item) ||
      (typeof item === 'number' && !Number.isFinite(item))
    ) {
      throw new Error('Expected a JSON value');
    }
    return item;
  });
}

// Only JSON strings and the one checked call bridge cross the WASM boundary.
// Keep the program in its own lexical scope, separate from the bridge's state.
const bootstrap = `
(async () => {
  const { code, catalog, initial, jobControls } = JSON.parse(globalThis.__input);
  const dispatch = globalThis.__dispatch;
  delete globalThis.__input;
  delete globalThis.__dispatch;
  const state = Object.assign(Object.create(null), initial);
  const available = Object.create(null);
  const names = [...new Set(catalog.map(tool => tool.namespace))].sort();
  function api(namespace) {
    if (namespace === undefined) return names.slice();
    if (!names.includes(namespace)) throw Error("Unknown namespace. Call api() for available names.");
    return catalog.filter(tool => tool.namespace === namespace);
  }
  function encode(value) {
    return JSON.stringify(value, (_, item) => {
      if (["function","undefined","symbol","bigint"].includes(typeof item)
        || typeof item === "number" && !Number.isFinite(item)) throw Error("Expected a JSON value");
      return item;
    });
  }
  function store(key, value) {
    if (typeof key !== "string" || !key.length) throw Error("store needs a non-empty string key");
    state[key] = JSON.parse(encode(value));
  }
  function load(key) {
    if (Object.hasOwn(state, key)) return JSON.parse(encode(state[key]));
  }
  for (const { name } of catalog) {
    available[name] = async (input = {}) => {
      const response = JSON.parse(await dispatch(name, encode(input)));
      if (!response.ok) throw Error(response.error);
      return response.value;
    };
  }
  const tools = new Proxy(Object.freeze(available), {
    get(obj, name) {
      if (!Object.hasOwn(obj, name)) throw Error("Unknown tool. Call api() and api(namespace) to discover available tools.");
      return obj[name];
    }
  });
  try {
    const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
    const control = async (method, input) => {
      const reply = JSON.parse(await dispatch(method, encode(input)));
      if (!reply.ok) throw Error(reply.error);
      return reply.value;
    };
    const names = jobControls ? ['yieldControl','notify'] : [];
    const run = new AsyncFunction("tools", "api", "store", "load", ...names, '"use strict";\\n' + code);
    const value = await run(tools, api, store, load, ...(jobControls ? [()=>control('@yield',{}),value=>control('@notify',{value})] : []));
    return encode({ value: value === undefined ? null : value, store: state });
  } catch (error) {
    throw String(error).slice(0, 320);
  }
})()
`;

interface Request {
  id: number;
  name: string;
  args: Record<string, unknown>;
  deferred: QuickJSDeferredPromise;
}

// A callback can ignore cancellation. Keep its continuation independent of all
// guest handles so it cannot access or retain a disposed VM after a timeout.
async function invoke(
  id: number,
  name: string,
  args: Record<string, unknown>,
  options: ProgramOptions,
  signal: AbortSignal
) {
  try {
    let value: unknown;
    if (options.fixtures !== undefined) {
      if (!record(options.fixtures) || !Object.hasOwn(options.fixtures, name)) {
        return { id, response: encode({ ok: false, error: 'Missing fixture for ' + name }) };
      }
      value = options.fixtures[name];
    } else {
      if (!options.call) return { id, response: encode({ ok: false, error: 'No live tool dispatcher' }) };
      value = await options.call(name, args, signal);
    }
    if (signal.aborted) return { id, response: '' };
    return { id, response: encode({ ok: true, value }) };
  } catch {
    return { id, response: encode({ ok: false, error: 'Tool failed or returned invalid JSON: ' + name }) };
  }
}

function readResult(text: string, limits: ProgramLimits, calls: number): ProgramResult {
  // Reject a giant envelope before parsing it into host-side arrays and objects.
  bounded(text, limits.maxOutputBytes + limits.maxStoreBytes + 32, 'Program result and store');
  const result: unknown = JSON.parse(text);
  if (!record(result) || !record(result.store)) throw new Error('Expected JSON state and result');
  bounded(encode(result.value), limits.maxOutputBytes, 'Program result');
  bounded(encode(result.store), limits.maxStoreBytes, 'Program store');
  return { value: result.value, store: result.store, calls };
}

async function execute(
  options: ProgramOptions,
  limits: Required<ProgramLimits>,
  runtime: QuickJSRuntime,
  vm: QuickJSContext,
  signal: AbortSignal,
  deadline: number
): Promise<ProgramResult> {
  const allowed = new Set<string>();
  const catalog = options.tools.map(
    ({ name, namespace = 'project', description = '', inputSchema = {}, outputSchema = {} }) => {
      if (
        !name ||
        typeof name !== 'string' ||
        !namespace ||
        typeof namespace !== 'string' ||
        allowed.has(name)
      ) {
        throw new Error('Expected unique tool names and non-empty namespaces');
      }
      allowed.add(name);
      return { name, namespace, description, inputSchema, outputSchema };
    }
  );
  if(options.jobControls){
    allowed.add('@yield');allowed.add('@notify');
  }
  const initial = options.store ?? {};
  if (!record(initial)) throw new Error('Expected a JSON store object');
  bounded(encode(initial), limits.maxStoreBytes, 'Program store');
  const seed = bounded(encode({ code: options.code, catalog, initial, jobControls: options.jobControls===true }), 1024 * 1024, 'Program setup');
  const queue: Request[] = [];
  const active = new Map<number, { request: Request; response: ReturnType<typeof invoke> }>();
  let submitted = 0;
  let remaining = limits.maxInputBytes;
  let cpuDeadline = 0;
  function check() {
    if (signal.aborted) throw new Error('Program cancelled');
    if (performance.now() >= deadline) throw new Error('Program timed out');
  }
  function enter() {
    check();
    cpuDeadline = Math.min(deadline, performance.now() + limits.cpuBurstMs);
  }
  runtime.setInterruptHandler(() => signal.aborted || performance.now() >= cpuDeadline);
  function receive(text: string) {
    remaining -= Buffer.byteLength(text);
    if (remaining < 0) throw new Error('Program input limit exceeded');
    return text;
  }

  const input = vm.newString(seed);
  vm.setProp(vm.global, '__input', input);
  input.dispose();
  const bridge = vm.newFunction('__dispatch', (tool, data) => {
    if (!tool || !data || vm.typeof(tool) !== 'string' || vm.typeof(data) !== 'string') {
      throw new Error('Expected a tool name and JSON arguments');
    }
    const name = vm.getString(tool);
    if (!allowed.has(name)) throw new Error('Unknown tool');
    if (submitted >= limits.maxCalls) throw new Error('Program tool call limit exceeded');
    const args: unknown = JSON.parse(receive(bounded(vm.getString(data), 64 * 1024, 'Tool arguments')));
    if (!record(args)) throw new Error('Tool arguments must be an object');
    const deferred = vm.newPromise();
    submitted++;
    queue.push({ id: submitted, name, args, deferred });
    return deferred.handle.dup();
  });
  vm.setProp(vm.global, '__dispatch', bridge);
  bridge.dispose();

  let promise: QuickJSHandle | undefined;
  let wake!: () => void;
  const cancelled = new Promise<void>((resolve) => {
    wake = resolve;
  });
  signal.addEventListener('abort', wake, { once: true });
  try {
    enter();
    const started = vm.evalCode(bootstrap);
    if (started.error) {
      started.error.dispose();
      throw new Error('Unable to start program within execution limits');
    }
    promise = started.value;
    for (;;) {
      enter();
      const jobs = runtime.executePendingJobs(64);
      if (jobs.error) {
        jobs.error.dispose();
        throw new Error('Program execution limit exceeded');
      }
      check();
      const result = vm.getPromiseState(promise);
      if (result.type === 'rejected') {
        try {
          throw new Error(
            vm.typeof(result.error) === 'string'
              ? vm.getString(result.error)
              : 'Program execution limit exceeded'
          );
        } finally {
          result.error.dispose();
        }
      }
      if (result.type === 'fulfilled') {
        try {
          if (queue.length || active.size) throw new Error('Await all tool calls before returning');
          if (vm.typeof(result.value) !== 'string') throw new Error('Expected a JSON result');
          return readResult(vm.getString(result.value), limits, submitted);
        } finally {
          result.value.dispose();
        }
      }
      while (queue.length && active.size < limits.maxConcurrent) {
        check();
        const request = queue.shift()!;
        active.set(request.id, {
          request,
          response: invoke(request.id, request.name, request.args, options, signal)
        });
      }
      if (runtime.hasPendingJob()) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        continue;
      }
      if (!active.size) throw new Error('Program is waiting on an unresolved promise');
      const ready = await Promise.race([
        cancelled,
        ...Array.from(active.values(), (entry) => entry.response)
      ]);
      check();
      if (!ready) throw new Error('Program cancelled');
      const { request } = active.get(ready.id)!;
      enter();
      const handle = vm.newString(receive(ready.response));
      try {
        request.deferred.resolve(handle);
      } finally {
        handle.dispose();
        active.delete(request.id);
        request.deferred.dispose();
      }
    }
  } finally {
    signal.removeEventListener('abort', wake);
    promise?.dispose();
    for (const request of queue) request.deferred.dispose();
    for (const { request } of active.values()) request.deferred.dispose();
  }
}

export async function runProgram(options: ProgramOptions): Promise<ProgramResult> {
  if (typeof options.code !== 'string' || !options.code.trim())
    throw new Error('Expected a JavaScript function body');
  bounded(options.code, 64 * 1024, 'Program');
  const limits = limitsFor(options.limits,options.durable===true);
  const deadline = performance.now() + limits.timeoutMs;
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  if (signal.aborted) throw new Error('Program cancelled');
  if (activePrograms >= MAX_PROGRAMS) throw new Error('Code Mode is busy. Wait for a program to finish.');
  activePrograms++;
  const timeout = setTimeout(() => controller.abort(), limits.timeoutMs);
  try {
    const [core, variant] = await Promise.all([
      import('quickjs-emscripten-core'),
      import('@jitl/quickjs-singlefile-cjs-release-sync')
    ]);
    const module = await core.newQuickJSWASMModuleFromVariant(Promise.resolve(variant.default));
    if (signal.aborted) throw new Error('Program cancelled');
    const runtime = module.newRuntime();
    try {
      runtime.setMemoryLimit(limits.memoryBytes);
      runtime.setMaxStackSize(512 * 1024);
      const vm = runtime.newContext();
      try {
        return await execute(options, limits, runtime, vm, signal, deadline);
      } finally {
        vm.dispose();
      }
    } finally {
      runtime.dispose();
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Program timed out');
    throw error;
  } finally {
    clearTimeout(timeout);
    activePrograms--;
    controller.abort();
  }
}
