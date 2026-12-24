import { chmod, copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundJobs } from './background-jobs.js';

// Limits from the approved plan (module constants, not exported).
const MAX_INPUT_BYTES = 128 * 1024;
const MAX_RESULT_BYTES = 16 * 1024;
const MAX_SUMMARY_CHARS = 1000;
const MAX_PENDING = 100;
const MAX_RETAINED_FINISHED = 100;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const STATE_FILE = 'background-jobs.json';
const SNAPSHOT_KEYS = ['id', 'state', 'position', 'result', 'summary'];
const canChmod = process.platform !== 'win32' && process.getuid?.() !== 0;

interface Deferred<T> { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void }
function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Fake `execute`: records calls; ids with a gate block until released or aborted. */
function executor() {
  const calls: string[] = [];
  const gates = new Map<string, Deferred<unknown>>();
  const startedById = new Map<string, Deferred<AbortSignal>>();
  const outcomes = new Map<string, () => unknown>();
  let active = 0;
  let maxActive = 0;
  const started = (id: string) => {
    let entry = startedById.get(id);
    if (!entry) { entry = deferred<AbortSignal>(); startedById.set(id, entry); }
    return entry.promise;
  };
  const execute = async (job: { id: string; root: string; input: unknown }, signal: AbortSignal): Promise<unknown> => {
    calls.push(job.id);
    active += 1; maxActive = Math.max(maxActive, active);
    void started(job.id);
    startedById.get(job.id)!.resolve(signal);
    try {
      const gate = gates.get(job.id);
      if (gate) {
        await new Promise((resolve, reject) => {
          if (signal.aborted) reject(new Error('aborted'));
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          gate.promise.then(resolve, reject);
        });
      }
      const outcome = outcomes.get(job.id);
      return outcome ? outcome() : { ok: job.id };
    } finally { active -= 1; }
  };
  return {
    calls, execute, started, outcomes,
    hold: (id: string) => { const gate = deferred<unknown>(); gates.set(id, gate); return gate; },
    get maxActive() { return maxActive; },
  };
}

let dir: string;
let rootA: string;
let rootB: string;
let instances: BackgroundJobs[];
let unhandled: unknown[];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

function engine(directory: string, exec: ReturnType<typeof executor>): BackgroundJobs {
  const jobs = new BackgroundJobs(directory, exec.execute);
  instances.push(jobs);
  return jobs;
}
/** Snapshot the directory as a crashed process would leave it, without touching the live instance. */
async function crashCopy(): Promise<string> {
  const copy = await mkdtemp(join(tmpdir(), 'zcc-bg-jobs-copy-'));
  // Copy just the committed journal. A running writer can rename a temporary
  // file between directory enumeration and a recursive copy.
  await copyFile(join(dir, STATE_FILE), join(copy, STATE_FILE));
  return copy;
}
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const copies: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zcc-bg-jobs-'));
  rootA = join(dir, 'project-a');
  rootB = join(dir, 'project-b');
  instances = [];
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});
afterEach(async () => {
  if (canChmod) await chmod(dir, 0o700).catch(() => undefined);
  await Promise.allSettled(instances.map(jobs => jobs.close()));
  await flush();
  process.off('unhandledRejection', onUnhandled);
  for (const copy of copies.splice(0)) await rm(copy, { recursive: true, force: true });
  await rm(dir, { recursive: true, force: true });
  expect(unhandled).toEqual([]);
});
async function copyDir(): Promise<string> { const copy = await crashCopy(); copies.push(copy); return copy; }

describe('BackgroundJobs enqueue and idempotency', () => {
  it('persists a job before acknowledging it and returns snapshot fields only', async () => {
    const exec = executor();
    exec.hold('job-1');
    const jobs = engine(dir, exec);
    const ack = await jobs.enqueue(rootA, 'job-1', { task: 'build' });
    expect(ack.id).toBe('job-1');
    expect(['queued', 'running']).toContain(ack.state);
    for (const key of Object.keys(ack)) expect(SNAPSHOT_KEYS).toContain(key);

    const other = engine(await copyDir(), executor());
    await other.start();
    const seen = await other.status(rootA, 'job-1');
    expect(seen).not.toBeNull();
    expect(seen!.id).toBe('job-1');
  });

  it('replays an identical enqueue without re-executing and rejects a conflicting input', async () => {
    const exec = executor();
    const gate = exec.hold('job-1');
    exec.hold('job-2');
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'job-1', { a: 1, b: [1, 2] });
    await jobs.enqueue(rootA, 'job-2', { x: true });
    await exec.started('job-1');

    expect((await jobs.enqueue(rootA, 'job-1', { b: [1, 2], a: 1 })).state).toBe('running');
    expect((await jobs.enqueue(rootA, 'job-2', { x: true })).state).toBe('queued');
    await expect(jobs.enqueue(rootA, 'job-1', { a: 2, b: [1, 2] })).rejects.toThrow();
    await expect(jobs.enqueue(rootA, 'job-2', { x: false })).rejects.toThrow();

    exec.outcomes.set('job-1', () => ({ done: 1 }));
    await jobs.cancel(rootA, 'job-2');
    gate.resolve(undefined);
    await jobs.idle();
    const replay = await jobs.enqueue(rootA, 'job-1', { a: 1, b: [1, 2] });
    expect(replay).toMatchObject({ id: 'job-1', state: 'succeeded', result: { done: 1 } });
    expect(exec.calls).toEqual(['job-1']);
    expect((await jobs.status(rootA, 'job-1'))!.state).toBe('succeeded');
  });

  it.skipIf(!canChmod)('rejects every concurrent enqueue when the state cannot be written, without acknowledging it', async () => {
    const exec = executor();
    const jobs = engine(dir, exec);
    await jobs.start();
    await chmod(dir, 0o500);
    const results = await Promise.allSettled([
      jobs.enqueue(rootA, 'job-1', { n: 1 }),
      jobs.enqueue(rootA, 'job-1', { n: 1 }),
    ]);
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    const status = await jobs.status(rootA, 'job-1').catch(() => null);
    expect(status).toBeNull();
    await jobs.idle();
    expect(exec.calls).toEqual([]);

    await chmod(dir, 0o700);
    const retried = await jobs.enqueue(rootA, 'job-1', { n: 1 });
    expect(retried.id).toBe('job-1');
    await jobs.idle();
    expect((await jobs.status(rootA, 'job-1'))!.state).toBe('succeeded');
    expect(exec.calls).toEqual(['job-1']);
  });
});

describe('BackgroundJobs isolation', () => {
  it('keeps the same id under different roots independent', async () => {
    const exec = executor();
    const jobs = engine(dir, exec);
    exec.outcomes.set('shared', () => ({ ran: true }));
    await jobs.enqueue(rootA, 'shared', { project: 'a' });
    await jobs.enqueue(rootB, 'shared', { project: 'b' });
    await jobs.idle();
    expect(exec.calls).toEqual(['shared', 'shared']);
    expect((await jobs.status(rootA, 'shared'))!.state).toBe('succeeded');
    expect((await jobs.status(rootB, 'shared'))!.state).toBe('succeeded');
  });

  it('passes the owning root and input to execute', async () => {
    const seen: unknown[] = [];
    const jobs = new BackgroundJobs(dir, async job => { seen.push(job); return null; });
    instances.push(jobs);
    await jobs.enqueue(rootB, 'job-1', { k: 'v' });
    await jobs.idle();
    expect(seen).toEqual([{ id: 'job-1', root: rootB, input: { k: 'v' } }]);
  });

  it('returns null for the wrong root or an unknown id, and rejects invalid roots and ids', async () => {
    const exec = executor();
    exec.hold('job-1');
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'job-1', {});
    expect(await jobs.status(rootB, 'job-1')).toBeNull();
    expect(await jobs.cancel(rootB, 'job-1')).toBeNull();
    expect(await jobs.status(rootA, 'missing')).toBeNull();
    expect(await jobs.cancel(rootA, 'missing')).toBeNull();
    expect((await jobs.status(rootA, 'job-1'))!.state).toBe('running');
    await expect(jobs.enqueue('relative/project', 'job-2', {})).rejects.toThrow();
    await expect(jobs.enqueue(rootA, '', {})).rejects.toThrow();
    await expect(jobs.enqueue(rootA, 'x'.repeat(10_000), {})).rejects.toThrow();
    await expect(jobs.enqueue('/' + 'r'.repeat(10_000), 'job-3', {})).rejects.toThrow();
  });
});

describe('BackgroundJobs execution', () => {
  it('runs jobs one at a time in FIFO order across roots without timers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    try {
      const exec = executor();
      const gateA1 = exec.hold('a1');
      const gateB1 = exec.hold('b1');
      const jobs = engine(dir, exec);
      await jobs.enqueue(rootA, 'a1', 1);
      await jobs.enqueue(rootB, 'b1', 2);
      await jobs.enqueue(rootA, 'a2', 3);
      await exec.started('a1');
      const b1 = await jobs.status(rootB, 'b1');
      const a2 = await jobs.status(rootA, 'a2');
      expect(b1!.state).toBe('queued');
      expect(a2!.state).toBe('queued');
      expect(b1!.position).toBeGreaterThan(0);
      expect(a2!.position).toBeGreaterThan(b1!.position!);
      expect(exec.calls).toEqual(['a1']);

      gateA1.resolve(undefined);
      await exec.started('b1');
      expect(exec.calls).toEqual(['a1', 'b1']);
      expect((await jobs.status(rootA, 'a2'))!.position).toBe(a2!.position! - 1);

      gateB1.resolve(undefined);
      await exec.started('a2');
      await jobs.idle();
      expect(exec.calls).toEqual(['a1', 'b1', 'a2']);
      expect(exec.maxActive).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it('stores resolved values (including task-level blockers) and rejections without retrying, across restart', async () => {
    const exec = executor();
    const blocker = { status: 'blocked', reason: 'needs sign-in', steps: ['open settings'] };
    exec.outcomes.set('blocker', () => blocker);
    exec.outcomes.set('fails', () => { throw new Error('e'.repeat(10_000)); });
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'blocker', {});
    await jobs.enqueue(rootA, 'fails', {});
    await jobs.idle();

    const check = async (target: BackgroundJobs) => {
      expect(await target.status(rootA, 'blocker')).toMatchObject({ state: 'succeeded', result: blocker });
      const failed = await target.status(rootA, 'fails');
      expect(failed!.state).toBe('blocked');
      expect(typeof failed!.summary).toBe('string');
      expect(failed!.summary!.length).toBeGreaterThan(0);
      expect(failed!.summary!.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
    };
    await check(jobs);
    expect(exec.calls).toEqual(['blocker', 'fails']);

    const restartedExec = executor();
    const restarted = engine(await copyDir(), restartedExec);
    await restarted.start();
    await restarted.idle();
    await check(restarted);
    expect(restartedExec.calls).toEqual([]);
  });
});

describe('BackgroundJobs limits', () => {
  it('rejects an oversized input', async () => {
    const jobs = engine(dir, executor());
    await expect(jobs.enqueue(rootA, 'big', 'x'.repeat(MAX_INPUT_BYTES + 1))).rejects.toThrow();
    expect(await jobs.status(rootA, 'big')).toBeNull();
  });

  it('blocks jobs whose result is oversized or unserializable, storing no result', async () => {
    const exec = executor();
    exec.outcomes.set('big', () => 'y'.repeat(MAX_RESULT_BYTES + 1));
    exec.outcomes.set('bigint', () => ({ value: 1n }));
    exec.outcomes.set('cycle', () => { const value: Record<string, unknown> = {}; value.self = value; return value; });
    const jobs = engine(dir, exec);
    for (const id of ['big', 'bigint', 'cycle']) await jobs.enqueue(rootA, id, {});
    await jobs.idle();
    for (const id of ['big', 'bigint', 'cycle']) {
      const snapshot = await jobs.status(rootA, id);
      expect(snapshot!.state).toBe('blocked');
      expect(snapshot!.result).toBeUndefined();
    }
    expect(exec.calls).toEqual(['big', 'bigint', 'cycle']);
  });

  it('rejects enqueue once the pending limit is reached', async () => {
    const exec = executor();
    exec.hold('job-0');
    const jobs = engine(dir, exec);
    for (let i = 0; i < MAX_PENDING; i += 1) await jobs.enqueue(rootA, `job-${i}`, i);
    await expect(jobs.enqueue(rootA, 'overflow', 0)).rejects.toThrow();
    expect(await jobs.status(rootA, 'overflow')).toBeNull();
    await jobs.cancel(rootA, 'job-1');
    expect((await jobs.enqueue(rootA, 'overflow', 0)).state).toBe('queued');
  });

  it('evicts the oldest finished records past the retention limit and keeps pending jobs', async () => {
    const exec = executor();
    const jobs = engine(dir, exec);
    const finished = MAX_RETAINED_FINISHED + 1;
    for (let i = 0; i < finished; i += 1) {
      await jobs.enqueue(rootA, `done-${i}`, i);
      if (i % 50 === 49) await jobs.idle();
    }
    await jobs.idle();
    exec.hold('active');
    await jobs.enqueue(rootA, 'active', 'a');
    await jobs.enqueue(rootA, 'pending', 'p');
    await exec.started('active');

    const check = async (target: BackgroundJobs, activeStates: string[]) => {
      expect(await target.status(rootA, 'done-0')).toBeNull();
      expect((await target.status(rootA, `done-${finished - 1}`))!.state).toBe('succeeded');
      expect(activeStates).toContain((await target.status(rootA, 'active'))!.state);
      expect((await target.status(rootA, 'pending'))!.state).toBe('queued');
    };
    await check(jobs, ['running']);
    const restartedExec = executor();
    restartedExec.hold('pending');
    const restarted = engine(await copyDir(), restartedExec);
    await restarted.start();
    await restartedExec.started('pending');
    expect(await restarted.status(rootA, 'done-0')).toBeNull();
    expect((await restarted.status(rootA, `done-${finished - 1}`))!.state).toBe('succeeded');
    expect((await restarted.status(rootA, 'active'))!.state).toBe('blocked');
  });

  it('writes a full queue at maximum sizes that a new instance can start from', async () => {
    const input = 'x'.repeat(MAX_INPUT_BYTES - 2);
    const result = 'y'.repeat(MAX_RESULT_BYTES - 2);
    expect(Buffer.byteLength(JSON.stringify(input))).toBe(MAX_INPUT_BYTES);
    const exec = executor();
    const jobs = engine(dir, exec);
    for (let i = 0; i < MAX_RETAINED_FINISHED; i += 1) {
      exec.outcomes.set(`done-${i}`, () => result);
      await jobs.enqueue(rootA, `done-${i}`, input);
      if (i % 50 === 49) await jobs.idle();
    }
    await jobs.idle();
    exec.hold('pending-0');
    for (let i = 0; i < MAX_PENDING; i += 1) await jobs.enqueue(rootB, `pending-${i}`, input);
    await exec.started('pending-0');

    expect((await stat(join(dir, STATE_FILE))).size).toBeLessThan(MAX_FILE_BYTES);
    const restartedExec = executor();
    restartedExec.hold('pending-1');
    const restarted = engine(await copyDir(), restartedExec);
    await restarted.start();
    await restartedExec.started('pending-1');
    // Recovery terminates pending-0, evicting the oldest completed entry.
    expect(await restarted.status(rootA, 'done-0')).toBeNull();
    for (let i = 1; i < MAX_RETAINED_FINISHED; i += 1) {
      expect(await restarted.status(rootA, `done-${i}`)).toMatchObject({ state: 'succeeded', result });
    }
    expect((await restarted.status(rootB, 'pending-0'))!.state).toBe('blocked');
    expect((await restarted.status(rootB, 'pending-1'))!.state).toBe('running');
    for (let i = 2; i < MAX_PENDING; i += 1) {
      expect((await restarted.status(rootB, `pending-${i}`))!.state).toBe('queued');
    }
  }, 180_000);
});

describe('BackgroundJobs cancellation', () => {
  it('cancels a queued job so it never runs', async () => {
    const exec = executor();
    const gate = exec.hold('first');
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'first', 1);
    await jobs.enqueue(rootA, 'second', 2);
    expect(await jobs.cancel(rootA, 'second')).toMatchObject({ id: 'second', state: 'cancelled' });
    gate.resolve(undefined);
    await jobs.idle();
    expect(exec.calls).toEqual(['first']);
    expect((await jobs.status(rootA, 'second'))!.state).toBe('cancelled');
    const restarted = engine(await copyDir(), executor());
    await restarted.start();
    expect((await restarted.status(rootA, 'second'))!.state).toBe('cancelled');
  });

  it('aborts a running job and resolves with the cancelled snapshot', async () => {
    const exec = executor();
    exec.hold('running');
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'running', 1);
    await jobs.enqueue(rootA, 'next', 2);
    const signal = await exec.started('running');
    expect(signal.aborted).toBe(false);
    expect(await jobs.cancel(rootA, 'running')).toMatchObject({ id: 'running', state: 'cancelled' });
    expect(signal.aborted).toBe(true);
    await jobs.idle();
    expect(exec.calls).toEqual(['running', 'next']);
    expect((await jobs.status(rootA, 'running'))!.state).toBe('cancelled');
  });

  it('leaves a finished job unchanged', async () => {
    const exec = executor();
    exec.outcomes.set('done', () => ({ value: 7 }));
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'done', 1);
    await jobs.idle();
    expect(await jobs.cancel(rootA, 'done')).toMatchObject({ state: 'succeeded', result: { value: 7 } });
    expect((await jobs.status(rootA, 'done'))!.state).toBe('succeeded');
  });
});

describe('BackgroundJobs recovery and shutdown', () => {
  it('blocks an interrupted running job without replay and resumes queued jobs in order', async () => {
    const exec = executor();
    exec.hold('job-1');
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'job-1', 1);
    await jobs.enqueue(rootB, 'job-2', 2);
    await jobs.enqueue(rootA, 'job-3', 3);
    await exec.started('job-1');

    const restartedExec = executor();
    const restarted = engine(await copyDir(), restartedExec);
    await restarted.start();
    await restarted.idle();
    const interrupted = await restarted.status(rootA, 'job-1');
    expect(interrupted!.state).toBe('blocked');
    expect(interrupted!.summary).toBeTruthy();
    expect(restartedExec.calls).toEqual(['job-2', 'job-3']);
    expect((await restarted.status(rootB, 'job-2'))!.state).toBe('succeeded');
  });

  it('close aborts the active job, starts nothing new, rejects later enqueues and keeps queued work', async () => {
    const exec = executor();
    exec.hold('job-1');
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'job-1', 1);
    await jobs.enqueue(rootA, 'job-2', 2);
    const signal = await exec.started('job-1');
    await jobs.close();
    await jobs.close();
    expect(signal.aborted).toBe(true);
    await flush();
    expect(exec.calls).toEqual(['job-1']);
    await expect(jobs.enqueue(rootA, 'job-3', 3)).rejects.toThrow();

    const nextExec = executor();
    const next = engine(dir, nextExec);
    await next.start();
    await next.idle();
    expect((await next.status(rootA, 'job-1'))!.state).toBe('blocked');
    expect((await next.status(rootA, 'job-2'))!.state).toBe('succeeded');
    expect(nextExec.calls).toEqual(['job-2']);
  });

  it('idle resolves immediately when empty and only after queued work and writes finish', async () => {
    const exec = executor();
    const jobs = engine(dir, exec);
    await jobs.start();
    await jobs.idle();

    const gate = exec.hold('job-1');
    await jobs.enqueue(rootA, 'job-1', 1);
    await jobs.enqueue(rootA, 'job-2', 2);
    let idle = false;
    const waiting = jobs.idle().then(() => { idle = true; });
    await exec.started('job-1');
    await flush();
    expect(idle).toBe(false);
    gate.resolve(undefined);
    await waiting;
    expect(exec.calls).toEqual(['job-1', 'job-2']);
    const restarted = engine(await copyDir(), executor());
    await restarted.start();
    expect((await restarted.status(rootA, 'job-2'))!.state).toBe('succeeded');
  });

  it.skipIf(!canChmod)('never executes a job whose start could not be recorded', async () => {
    const exec = executor();
    const gate = exec.hold('first');
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'first', 1);
    await jobs.enqueue(rootA, 'second', 2);
    await exec.started('first');
    await chmod(dir, 0o500);
    gate.resolve(undefined);
    await jobs.idle();
    expect(exec.calls).toEqual(['first']);
    expect((await jobs.status(rootA, 'second'))!.state).toBe('blocked');
    await chmod(dir, 0o700);
  });

  it('rejects start on a malformed state file and leaves it unchanged', async () => {
    const path = join(dir, STATE_FILE);
    for (const content of ['{not json', JSON.stringify({ version: 2, jobs: [] }), JSON.stringify({ version: 1, jobs: [{ id: 1 }] })]) {
      await writeFile(path, content);
      const jobs = engine(dir, executor());
      await expect(jobs.start()).rejects.toThrow();
      await expect(jobs.enqueue(rootA, 'job', 1)).rejects.toThrow();
      expect(await readFile(path, 'utf8')).toBe(content);
    }
  });

  it('rejects start on an oversized state file and leaves it unchanged', async () => {
    const path = join(dir, STATE_FILE);
    const content = JSON.stringify({ version: 1, jobs: [], pad: 'z'.repeat(MAX_FILE_BYTES) });
    await writeFile(path, content);
    const jobs = engine(dir, executor());
    await expect(jobs.start()).rejects.toThrow();
    const after = await stat(path);
    expect(after.size).toBe(Buffer.byteLength(content));
  });
});

describe('machine-level pauses', () => {
  it('persists a pause on uncertain cancellation and requires an authorized pending job to resume', async () => {
    const exec = executor();
    const gate = exec.hold('first');
    const jobs = engine(dir, exec);
    await jobs.enqueue(rootA, 'first', 1);
    await jobs.enqueue(rootB, 'later', 2);
    await exec.started('first');
    gate.reject(Object.assign(Error('Check the process'), { pauseQueue: true }));
    await jobs.idle();
    expect(await jobs.status(rootA, 'first')).toMatchObject({ state: 'blocked' });
    const next = engine(await copyDir(), executor());
    await next.start();
    expect(await next.status(rootB, 'later')).toMatchObject({ paused: true, state: 'queued' });
    expect(await next.resume(rootA, 'later')).toBeNull();
    expect(await next.resume(rootB, 'later')).toMatchObject({ id: 'later' });
    await next.idle();
    expect(await next.status(rootB, 'later')).toMatchObject({ state: 'succeeded' });
  });
});

it('requires inspection of a crashed machine operation before another job can start', async () => {
  const fake = executor();
  fake.hold('active');
  const q = engine(dir, fake);
  await q.enqueue(rootA, 'active', 'first');
  await q.enqueue(rootB, 'waiting', 'second');
  await fake.started('active');
  const next = executor();
  const recovered = new BackgroundJobs(await copyDir(), next.execute, true);
  instances.push(recovered);
  await recovered.start();
  await recovered.idle();
  expect(next.calls).toEqual([]);
  expect(await recovered.status(rootA, 'active')).toMatchObject({ state: 'blocked' });
  expect(await recovered.status(rootB, 'waiting')).toMatchObject({ state: 'queued', paused: true });
  await recovered.resume(rootB, 'waiting');
  await recovered.idle();
  expect(next.calls).toEqual(['waiting']);
});
