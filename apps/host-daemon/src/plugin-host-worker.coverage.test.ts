import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';

const originalArgv = process.argv;
const originalSend = process.send;
const originalConnected = process.connected;
const originalDisconnect = process.disconnect;
const originalMessages = new Set(process.listeners('message'));
const originalDisconnects = new Set(process.listeners('disconnect'));
let directory: string | undefined;

afterEach(async () => {
  for (const listener of process.listeners('message')) {
    if (!originalMessages.has(listener)) process.removeListener('message', listener);
  }
  for (const listener of process.listeners('disconnect')) {
    if (!originalDisconnects.has(listener)) process.removeListener('disconnect', listener);
  }
  process.argv = originalArgv;
  Object.defineProperty(process, 'send', { configurable: true, value: originalSend });
  Object.defineProperty(process, 'connected', { configurable: true, value: originalConnected });
  Object.defineProperty(process, 'disconnect', { configurable: true, value: originalDisconnect });
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('abandons only the requested call, releases its environment once, and accepts the next call', async () => {
  directory = await mkdtemp(join(tmpdir(), 'zcc-worker-cancellation-'));
  const artifact = join(directory, 'entry.mjs');
  const envKey = 'ZCC_PLUGIN_WORKER_CANCELLATION_FIXTURE';
  vi.stubEnv(envKey, 'original');
  await writeFile(artifact, `
    export const calls = new Map();
    export default function(api) {
      api.methods.register('hold', (id, context) => new Promise(resolve => {
        calls.set(id, { signal: context.signal, finish: () => resolve(id) });
      }));
      api.methods.register('read', () => process.env.${envKey});
    }
  `);
  const messages: Record<string, unknown>[] = [];
  process.argv = ['node', 'worker', artifact, 'fixture', 'generation-1', directory, directory, '5000'];
  Object.defineProperty(process, 'connected', { configurable: true, value: true });
  Object.defineProperty(process, 'send', { configurable: true, value: (message: Record<string, unknown>) => messages.push(message) });
  Object.defineProperty(process, 'disconnect', { configurable: true, value: () => {} });
  vi.resetModules();
  await import('./plugin-host-worker.js');
  const { calls } = await import(pathToFileURL(artifact).href);
  const emit = (message: Record<string, unknown>) => process.emit('message', message, null);
  const call = (callId: string, method: string, value: string) => emit({
    type: 'call', callId, method, input: callId, envVars: { [envKey]: value },
  });
  call('first', 'hold', 'shared');
  call('second', 'hold', 'shared');
  await vi.waitFor(() => expect(calls.size).toBe(2));
  emit({ type: 'cancel', callId: 'first' });
  expect(calls.get('first').signal.aborted).toBe(true);
  expect(calls.get('second').signal.aborted).toBe(false);
  expect(process.env[envKey]).toBe('shared');

  emit({ type: 'abandon', callId: 'first' });
  emit({ type: 'abandon', callId: 'missing' });
  emit({ type: 'abandon', callId: 42 });
  emit({ type: 'watch-ready', watchId: 'missing' });
  expect(calls.get('second').signal.aborted).toBe(false);
  expect(process.env[envKey]).toBe('shared');
  calls.get('second').finish();
  await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ callId: 'second', ok: true })));
  expect(process.env[envKey]).toBe('original');

  call('probe', 'read', 'next');
  await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ callId: 'probe', ok: true, output: 'next' })));
  expect(process.env[envKey]).toBe('original');
  calls.get('first').finish();
  await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ callId: 'first', ok: true })));
  emit({ type: 'abandon', callId: 'first' });
  expect(process.env[envKey]).toBe('original');
});

it('confines project roots in worker IPC and supplies valid scope to handlers', async () => {
  directory = await mkdtemp(join(tmpdir(), 'zcc-worker-coverage-'));
  const artifact = join(directory, 'entry.mjs');
  await writeFile(artifact, `export default function(api) {
    api.methods.register('paths', (_, context) => context.experimental_paths);
  }`);
  const messages: Record<string, unknown>[] = [];
  process.argv = ['node', 'worker', artifact, 'fixture', 'generation-1', directory, directory, '5000'];
  Object.defineProperty(process, 'connected', { configurable: true, value: true });
  Object.defineProperty(process, 'send', { configurable: true, value: (message: Record<string, unknown>) => messages.push(message) });
  Object.defineProperty(process, 'disconnect', { configurable: true, value: () => {} });
  vi.resetModules();
  await import('./plugin-host-worker.js');
  expect(messages).toContainEqual(expect.objectContaining({ type: 'ready', pluginId: 'fixture' }));

  const call = (callId: string, projectRoot?: unknown) => process.emit('message', {
    type: 'call', callId, method: 'paths', input: null, envVars: {},
    ...(projectRoot === undefined ? {} : { projectRoot }),
  }, null);
  call('relative', '../escape');
  call('number', 42);
  call('default');
  call('absolute', directory);
  await vi.waitFor(() => expect(messages.filter(message => message.type === 'result')).toHaveLength(2));
  expect(messages).not.toContainEqual(expect.objectContaining({ callId: 'relative' }));
  expect(messages).not.toContainEqual(expect.objectContaining({ callId: 'number' }));
  expect(messages).toContainEqual(expect.objectContaining({ callId: 'default', ok: true, output: expect.objectContaining({ projectRoot: null }) }));
  expect(messages).toContainEqual(expect.objectContaining({ callId: 'absolute', ok: true, output: expect.objectContaining({ projectRoot: directory }) }));
});

it('retains the Project queue across calls and isolates saved jobs by canonical root', async () => {
  const { realpath } = await import('node:fs/promises');
  const { randomUUID } = await import('node:crypto');
  directory = await realpath(await mkdtemp(join(tmpdir(), 'zcc-worker-background-')));
  const artifact = join(directory, 'entry.mjs');
  await writeFile(artifact, `
    const schema = { '~standard': { validate: value => ({value}) } };
    export default {
      experimental_apiVersion: 1,
      experimental_backgroundJob: {
        version: 'fixture-1',
        async execute({input,root}, signal) {
          if (input === 'pause') throw Object.assign(Error('Check the worker'), {pauseQueue:true});
          await new Promise(r => setTimeout(r,150));
          return {input,root,aborted:signal.aborted};
        },
      },
      contract: { job: {input:schema, output:schema} },
      handlers: { job({op,id,input},ctx) {
        const q = ctx.experimental_backgroundJobs;
        return q ? q[op](id,input) : null;
      } },
    };`);
  const messages: Record<string, unknown>[] = [];
  process.argv = ['node', 'worker', artifact, 'fixture', 'generation-1', directory, directory];
  Object.defineProperty(process, 'connected', { configurable: true, value: true });
  Object.defineProperty(process, 'send', { configurable: true, value: (message: Record<string, unknown>) => messages.push(message) });
  vi.resetModules();
  await import('./plugin-host-worker.js');
  const call = async (op: string, id: string, input?: string, projectRoot: string | null = directory!) => {
    const callId = randomUUID();
    process.emit('message', { type: 'call', method: 'job', callId, input: { op, id, input },
      ...(projectRoot && { projectRoot }), envVars: {} }, null);
    await vi.waitFor(() => expect(messages.some(m => m.callId === callId)).toBe(true));
    const reply = messages.find(m => m.callId === callId)!;
    expect(reply.ok, String(reply.error)).toBe(true);
    return reply.output;
  };
  const id = randomUUID(), other = randomUUID();
  expect(await call('status', id, undefined, null)).toBeNull();
  await call('enqueue', id, 'first');
  await call('enqueue', other, 'second');
  expect(await call('cancel', other)).toMatchObject({ state: 'cancelled' });
  expect(await call('status', id, undefined, '/')).toBeNull();
  await vi.waitFor(() => {
    const count = (name: string) => messages.filter(m => m.type === name).length;
    expect(count('lease-acquire')).toBeGreaterThan(0);
    expect(count('lease-release')).toBe(count('lease-acquire'));
  });
  expect(await call('status', id)).toMatchObject({ state: 'succeeded', result: { root: directory, input: 'first', aborted: false } });
  const pending = randomUUID();
  await call('enqueue', randomUUID(), 'pause');
  expect(await call('enqueue', pending, 'after')).toMatchObject({ state: 'queued', paused: true });
  expect(await call('resume', pending, undefined, '/')).toBeNull();
  await call('resume', pending);
  await vi.waitFor(async () => {
    expect(await call('status', pending)).toMatchObject({ state: 'succeeded', result: { input: 'after' } });
  });
});

it.each(['null', '{}', '{execute() {}, version: 1}', '{execute() {}, version: "../unsafe"}'])(
  'refuses malformed background registration %s before accepting calls',
  async definition => {
    directory = await mkdtemp(join(tmpdir(), 'zcc-worker-invalid-job-'));
    const artifact = join(directory, 'entry.mjs');
    await writeFile(artifact, `export default {
      experimental_apiVersion: 1, contract: {}, handlers: {}, experimental_backgroundJob: ${definition}
    };`);
    const messages: unknown[] = [];
    process.argv = ['node', 'worker', artifact, 'fixture', 'generation-1', directory, directory];
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
    Object.defineProperty(process, 'send', { configurable: true, value: (message: unknown) => messages.push(message) });
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw Error('worker stopped'); });
    vi.resetModules();
    await expect(import('./plugin-host-worker.js')).rejects.toThrow('worker stopped');
    expect(exit).toHaveBeenCalledWith(1);
    expect(messages).toEqual([{ type: 'startup-error', error: 'invalid background job handler' }]);
  },
);
