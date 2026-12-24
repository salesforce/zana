import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { HostCommandError } from './host-command-error.js';
import { runInSerialLane } from './serial-lane.js';

export type BackgroundJobState = 'queued' | 'running' | 'succeeded' | 'blocked' | 'cancelled';
export interface BackgroundJobSnapshot { id: string; state: BackgroundJobState; position?: number; paused?: boolean; result?: unknown; summary?: string }
export type BackgroundJobExecute = (job: { id: string; root: string; input: unknown }, signal: AbortSignal) => Promise<unknown>;

// Sized so a full queue (MAX_PENDING + MAX_RETAINED_FINISHED records at maximum sizes, up to 158 KiB each)
// stays well under MAX_FILE_BYTES; the write-time size check remains the authority.
const MAX_ROOT_CHARS = 1024;
const MAX_ID_CHARS = 200;
const MAX_INPUT_BYTES = 128 * 1024;
const MAX_RESULT_BYTES = 16 * 1024;
const MAX_SUMMARY_CHARS = 1000;
const MAX_PENDING = 100;
const MAX_RETAINED_FINISHED = 100;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const STATE_FILE = 'background-jobs.json';
// One writer lane per state file, shared by every instance in this process.
const locks = new Map<string, Promise<void>>();

const recordSchema = z.object({
  runId: z.string().uuid(),
  root: z.string().min(1).max(MAX_ROOT_CHARS),
  id: z.string().min(1).max(MAX_ID_CHARS),
  input: z.unknown(),
  inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  state: z.enum(['queued', 'running', 'succeeded', 'blocked', 'cancelled']),
  result: z.unknown().optional(),
  summary: z.string().max(MAX_SUMMARY_CHARS).optional(),
  createdAt: z.string(),
  finishedAt: z.string().optional(),
}).strict();
const fileSchema = z.object({ version: z.literal(1), paused: z.boolean().optional(), jobs: z.array(recordSchema).max(MAX_PENDING + MAX_RETAINED_FINISHED) }).strict();
type StoredRecord = z.infer<typeof recordSchema>;

interface JobRecord extends StoredRecord {
  /** False until the record's first save succeeds; such records are invisible to everyone else. */
  durable: boolean;
  persisted: Promise<void>;
  controller?: AbortController;
  settled?: Promise<void>;
  cancelRequested?: boolean;
}

const keyOf = (root: string, id: string) => `${root}\0${id}`;
const isPending = (state: BackgroundJobState) => state === 'queued' || state === 'running';
const truncate = (text: string) => text.slice(0, MAX_SUMMARY_CHARS);
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const invalid = (message: string) => new HostCommandError('invalid_background_job', message);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(source).sort().map(key => [key, canonical(source[key])]));
  }
  return value;
}

/** Serializes `value` as stored on disk; undefined when it is not JSON or exceeds `limit` bytes. */
function boundedJson(value: unknown, limit: number): string | undefined {
  try {
    const text = JSON.stringify(value);
    return text !== undefined && Buffer.byteLength(text) <= limit ? text : undefined;
  } catch { return undefined; }
}

async function boundedRead(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('Background job state exceeds its size limit');
    const buffer = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > info.size) throw new Error('Background job state changed during read');
    return buffer.subarray(0, size).toString('utf8');
  } finally { await file.close(); }
}

async function atomicWrite(directory: string, path: string, text: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const handle = await open(temp, 'wx', 0o600);
    try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
    await rename(temp, path);
  } catch { throw new HostCommandError('background_jobs_unavailable', 'Background job state could not be saved.'); }
  finally { await rm(temp, { force: true }).catch(() => {}); }
}

/**
 * Durable FIFO queue that runs one job at a time across every Project root. Roots and the
 * directory come from the daemon and are trusted; lookups are always keyed by root and id.
 * Finished records past the retention cap are evicted oldest first, after which replaying an
 * evicted id starts a new job.
 */
export class BackgroundJobs {
  private readonly path: string;
  private readonly records = new Map<string, JobRecord>();
  private starting?: Promise<void>;
  private ready = false;
  private closed = false;
  private closing?: Promise<void>;
  private draining?: Promise<void>;
  private active?: JobRecord;
  private paused = false;

  constructor(private readonly directory: string, private readonly execute: BackgroundJobExecute, private readonly pauseOnInterruption = false) {
    this.path = join(directory, STATE_FILE);
  }

  /** Loads saved work; a job that was running when the last process stopped is blocked, never replayed. */
  start(): Promise<void> {
    if (!this.starting) {
      this.starting = this.load();
      this.starting.catch(() => {});
    }
    return this.starting;
  }

  async enqueue(root: string, id: string, input: unknown): Promise<BackgroundJobSnapshot> {
    await this.start();
    if (this.closed) throw new HostCommandError('background_jobs_closed', 'Background jobs are shutting down.');
    if (typeof root !== 'string' || root.includes('\0') || !isAbsolute(root) || root.length > MAX_ROOT_CHARS) throw invalid('Project root must be an absolute path.');
    if (typeof id !== 'string' || !id || id.includes('\0') || id.length > MAX_ID_CHARS) throw invalid(`Job id must be 1-${MAX_ID_CHARS} characters.`);
    const text = boundedJson(input, MAX_INPUT_BYTES);
    if (text === undefined) throw invalid(`Job input must be JSON of at most ${MAX_INPUT_BYTES} bytes.`);
    const normalized: unknown = JSON.parse(text);
    const inputHash = createHash('sha256').update(JSON.stringify(canonical(normalized))).digest('hex');

    const key = keyOf(root, id);
    const existing = this.records.get(key);
    if (existing) {
      if (existing.inputHash !== inputHash) throw new HostCommandError('background_job_conflict', 'A job with this id already exists with different input.');
      await existing.persisted;
      return this.snapshot(existing);
    }
    if ([...this.records.values()].filter(record => isPending(record.state)).length >= MAX_PENDING) {
      throw new HostCommandError('background_queue_full', 'The background job queue is full.');
    }
    const record: JobRecord = {
      runId: randomUUID(), root, id, input: normalized, inputHash, state: 'queued',
      createdAt: new Date().toISOString(), durable: false, persisted: Promise.resolve(),
    };
    this.records.set(key, record);
    record.persisted = this.persist(record);
    record.persisted.catch(() => {});
    try { await record.persisted; }
    catch (error) {
      if (this.records.get(key) === record) this.records.delete(key);
      throw error;
    }
    this.pump();
    // Let the running marker reach disk before acknowledging a newly started job.
    await locks.get(this.path);
    return this.snapshot(record);
  }

  async status(root: string, id: string): Promise<BackgroundJobSnapshot | null> {
    const record = await this.lookup(root, id);
    return record ? this.snapshot(record) : null;
  }

  /** Queued jobs never run; a running job is aborted and the call resolves once it settles. */
  async cancel(root: string, id: string): Promise<BackgroundJobSnapshot | null> {
    const record = await this.lookup(root, id);
    if (!record) return null;
    if (record.state === 'queued') {
      record.state = 'cancelled';
      record.finishedAt = new Date().toISOString();
      try { await this.persist(); }
      catch (error) {
        record.state = 'queued';
        delete record.finishedAt;
        this.pump();
        throw error;
      }
    } else if (record.state === 'running') {
      record.cancelRequested = true;
      record.controller?.abort();
      await record.settled;
    }
    return this.snapshot(record);
  }

  /** Only a caller with a matching pending Project receipt can release a pause. */
  async resume(root: string, id: string): Promise<BackgroundJobSnapshot | null> {
    const record = await this.lookup(root, id);
    if (!record || record.state !== 'queued' || !this.paused || this.closed) return null;
    this.paused = false;
    try { await this.persist(); }
    catch (error) { this.paused = true; throw error; }
    this.pump();
    return this.snapshot(record);
  }

  /** Resolves once nothing is queued or running and no state write is in flight. */
  async idle(): Promise<void> {
    if (this.starting) await this.starting.catch(() => {});
    for (;;) {
      const lane = locks.get(this.path);
      if (lane) { await lane; continue; }
      if (this.draining) { await this.draining; continue; }
      return;
    }
  }

  /** Starts no new jobs, aborts the active one and waits for it; queued work stays for the next start. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      this.closed = true;
      if (this.starting) await this.starting.catch(() => {});
      this.active?.controller?.abort();
      await this.idle();
    })();
    return this.closing;
  }

  private async lookup(root: string, id: string): Promise<JobRecord | undefined> {
    if (typeof root !== 'string' || root.includes('\0') || typeof id !== 'string' || id.includes('\0')) return undefined;
    if (this.starting) await this.starting;
    const record = this.records.get(keyOf(root, id));
    if (!record) return undefined;
    if (!record.durable) await record.persisted;
    if (record === this.active && !isPending(record.state)) await record.settled;
    return this.records.get(keyOf(root, id)) === record ? record : undefined;
  }

  private snapshot(record: JobRecord): BackgroundJobSnapshot {
    const snapshot: BackgroundJobSnapshot = { id: record.id, state: record.state };
    if (record.state === 'queued') {
      let ahead = 0;
      for (const other of this.records.values()) {
        if (other === record) break;
        if (other.durable && isPending(other.state)) ahead += 1;
      }
      snapshot.position = ahead + 1;
      if (this.paused) snapshot.paused = true;
    }
    if (record.result !== undefined) snapshot.result = record.result;
    if (record.summary !== undefined) snapshot.summary = record.summary;
    return snapshot;
  }

  private async load(): Promise<void> {
    let jobs: StoredRecord[] = [];
    try {
      const saved = fileSchema.parse(JSON.parse(await boundedRead(this.path)));
      jobs = saved.jobs;
      this.paused = saved.paused === true;
    }
    catch (error) {
      if (!missing(error)) throw new HostCommandError('background_jobs_unavailable', 'Background job state is unreadable.');
    }
    let changed = false;
    for (const job of jobs) {
      const key = keyOf(job.root, job.id);
      if (!isAbsolute(job.root) || job.root.includes('\0') || !job.id || job.id.includes('\0') ||
          boundedJson(job.input, MAX_INPUT_BYTES) === undefined ||
          createHash('sha256').update(JSON.stringify(canonical(job.input))).digest('hex') !== job.inputHash ||
          this.records.has(key)) throw new HostCommandError('background_jobs_unavailable', 'Background job state is unreadable.');
      const record: JobRecord = { ...job, durable: true, persisted: Promise.resolve() };
      if (record.state === 'running') {
        if (this.pauseOnInterruption) this.paused = true;
        this.finish(record, 'blocked', undefined, 'Interrupted before completion; not replayed.');
        changed = true;
      }
      this.records.set(key, record);
    }
    if (changed) await this.persist();
    this.ready = true;
    this.pump();
  }

  /**
   * Writes every durable record plus `pending` (a record whose first save this is). Oldest finished
   * records are dropped past the retention cap, or when the file would
   * exceed its size cap; evictions apply to memory only after the write succeeds.
   */
  private persist(pending?: JobRecord): Promise<void> {
    return runInSerialLane(locks, this.path, async () => {
      const list = [...this.records.values()].filter(record => record.durable || record === pending);
      const finished = list.filter(record => !isPending(record.state));
      const evicted = new Set<JobRecord>();
      while (finished.length - evicted.size > MAX_RETAINED_FINISHED) evicted.add(finished[evicted.size]!);
      const serialize = () => JSON.stringify({ version: 1, paused: this.paused || undefined, jobs: list.filter(record => !evicted.has(record)).map(record => this.stored(record)) });
      let text = serialize();
      while (Buffer.byteLength(text) > MAX_FILE_BYTES) {
        const oldest = finished[evicted.size];
        if (!oldest) throw new HostCommandError('background_queue_full', 'Background job state is full.');
        evicted.add(oldest);
        text = serialize();
      }
      await atomicWrite(this.directory, this.path, text);
      if (pending) pending.durable = true;
      for (const record of evicted) {
        if (this.records.get(keyOf(record.root, record.id)) === record) this.records.delete(keyOf(record.root, record.id));
      }
    });
  }

  private stored(record: JobRecord): StoredRecord {
    const { runId, root, id, input, inputHash, state, result, summary, createdAt, finishedAt } = record;
    return { runId, root, id, input, inputHash, state, result, summary, createdAt, finishedAt };
  }

  private finish(record: JobRecord, state: BackgroundJobState, result?: unknown, summary?: string): void {
    record.state = state;
    record.finishedAt = new Date().toISOString();
    if (result !== undefined) record.result = result;
    if (summary !== undefined) record.summary = truncate(summary) || 'Job failed.';
  }

  private next(): JobRecord | undefined {
    if (this.paused) return undefined;
    for (const record of this.records.values()) if (record.state === 'queued' && record.durable) return record;
    return undefined;
  }

  private pump(): void {
    if (this.draining || this.closed || !this.ready || !this.next()) return;
    this.draining = this.drain().finally(() => {
      this.draining = undefined;
      this.pump();
    });
  }

  private async drain(): Promise<void> {
    for (let record = this.next(); record && !this.closed; record = this.next()) {
      try { await this.run(record); }
      catch { /* run records its own outcome; nothing is retried */ }
    }
  }

  private async run(record: JobRecord): Promise<void> {
    const controller = new AbortController();
    let settle!: () => void;
    record.settled = new Promise(resolve => { settle = resolve; });
    record.controller = controller;
    record.state = 'running';
    this.active = record;
    try {
      try { await this.persist(); }
      catch {
        this.finish(record, 'blocked', undefined, 'Could not record job start; not executed.');
        await this.persist().catch(() => {});
        return;
      }
      if (record.cancelRequested) {
        this.finish(record, 'cancelled');
      } else if (this.closed) {
        // Never executed, so it is safe to run after the next start.
        record.state = 'queued';
      } else {
        let resolved = false;
        let value: unknown;
        let failure: unknown;
        try {
          value = await this.execute({ id: record.id, root: record.root, input: record.input }, controller.signal);
          resolved = true;
        } catch (error) { failure = error; }
        if (failure instanceof Error && 'pauseQueue' in failure && failure.pauseQueue === true) {
          this.paused = true;
          this.finish(record, 'blocked', undefined, failure.message);
        } else if (resolved) {
          const text = value === undefined ? undefined : boundedJson(value, MAX_RESULT_BYTES);
          if (value !== undefined && text === undefined) this.finish(record, 'blocked', undefined, 'Job result exceeded size limit or was not JSON.');
          else this.finish(record, 'succeeded', text === undefined ? undefined : JSON.parse(text));
        } else if (record.cancelRequested) {
          this.finish(record, 'cancelled');
        } else if (this.closed) {
          if (this.pauseOnInterruption) this.paused = true;
          this.finish(record, 'blocked', undefined, 'Interrupted by shutdown; not replayed.');
        } else {
          this.finish(record, 'blocked', undefined, failure instanceof Error ? failure.message : String(failure));
        }
      }
      try { await this.persist(); }
      catch {
        // Disk may still say running. Do not claim a recoverable result or
        // start more mutations on a worker that cannot save its receipts.
        delete record.result;
        this.finish(record, 'blocked', undefined, 'Result could not be saved. Inspect the remote job before retrying.');
        if (this.pauseOnInterruption) this.paused = true;
      }
    } finally {
      record.controller = undefined;
      this.active = undefined;
      settle();
    }
  }
}
