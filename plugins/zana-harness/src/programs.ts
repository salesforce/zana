import { SavedOutputs, boundary, page } from './saved-output.js';
import { DatabaseSync } from 'node:sqlite';
import { lstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { runProgram, type CodeModeTool } from '@zana-ai/zcc-plugin-sdk/code-mode';

type Reader = (
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  id: string,
  job?: string,
  attached?: boolean,
) => Promise<unknown>;
export interface JobEvent {
  id: string;
  description: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  summary?: string;
}
interface Job extends JobEvent {
  attached: number;
  source: string;
  state: string;
  revision: number;
  deadline: number;
}
const MAX_ACTIVE = 4;
const RETAIN = 20;
const YIELD_AFTER_MS = 30_000;
const fail = (text: string) => ({ success: false, contentItems: [{ type: 'inputText', text }] });

export class Programs {
  private readonly db: DatabaseSync;
  readonly outputs: SavedOutputs;
  private readonly active = new Map<string, { abort: AbortController; done: Promise<unknown>; job: Job }>();
  private readonly inline = new Set<AbortController>();
  private handoffs = new Map<string, () => void>();
  private openWork: boolean | undefined;
  private closed = false;
  private started = false;
  constructor(
    directory: string,
    private readonly tools: CodeModeTool[],
    private readonly read: Reader,
    private readonly onWork?: (open: boolean) => void,
    private readonly onJob?: (event: JobEvent) => void,
    private readonly capacity?: (id: string, deadline: number) => Promise<boolean>,
    private readonly maxSeconds = 60,
  ) {
    const path = join(directory, 'programs.sqlite');
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Unsafe program database');
    }
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL);
      INSERT OR IGNORE INTO state VALUES (1,0,'{}');
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL, source TEXT NOT NULL, state TEXT NOT NULL,
        revision INTEGER NOT NULL, deadline INTEGER NOT NULL, status TEXT NOT NULL, result TEXT);
      CREATE TABLE IF NOT EXISTS reads (
        job TEXT REFERENCES jobs(id) ON DELETE CASCADE, ordinal INTEGER, signature TEXT NOT NULL,
        reply TEXT, PRIMARY KEY(job,ordinal));
      CREATE TABLE IF NOT EXISTS notices (
       id TEXT REFERENCES jobs(id) ON DELETE CASCADE, ordinal INTEGER, at INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(id,ordinal));
      CREATE TABLE IF NOT EXISTS job_meta (
        id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
        description TEXT NOT NULL, attached INTEGER NOT NULL, pending INTEGER NOT NULL);
    `);
    this.outputs = new SavedOutputs(this.db);
  }
  private transaction<T>(work: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = work();
      this.db.exec('COMMIT');
      return r;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private state() {
    return this.db.prepare('SELECT revision,data FROM state WHERE id=1').get() as {
      revision: number;
      data: string;
    };
  }
  private commit(revision: number, initial: string, next: Record<string, unknown>) {
    if (JSON.stringify(next) === initial) return;
    const current = this.state();
    const base = JSON.parse(initial) as Record<string, unknown>;
    const merged = Object.assign(Object.create(null), JSON.parse(current.data)) as Record<string, unknown>;
    for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
      const old = Object.hasOwn(base, key) ? JSON.stringify(base[key]) : undefined;
      const requested = Object.hasOwn(next, key) ? JSON.stringify(next[key]) : undefined;
      if (old === requested) continue;
      if (
        current.revision !== revision &&
        old !== JSON.stringify(merged[key]) &&
        requested !== JSON.stringify(merged[key])
      )
        throw Error('State conflict on ' + key.slice(0, 64));
      if (requested === undefined) delete merged[key];
      else merged[key] = next[key];
    }
    const data = JSON.stringify(merged);
    if (Buffer.byteLength(data) > 65536) throw Error('Merged state exceeds 64 KiB');
    this.db.prepare('UPDATE state SET data=?,revision=revision+1 WHERE id=1').run(data);
  }
  private publish(job: JobEvent) {
    if (this.closed) return;
    const { id, description, status } = job;
    try {
      this.onJob?.({
        id,
        description,
        status,
        ...(status === 'running'
          ? {}
          : { summary: 'Use jobs_output with this job ID to inspect the result.' }),
      });
    } catch {
      /* Unacknowledged terminal events remain in the outbox for recovery. */
    }
  }

  private updateWork() {
    if (this.closed) return;
    const open =
      this.active.size > 0 ||
      (!!this.onJob && !!this.db.prepare('SELECT 1 FROM job_meta WHERE pending=1 LIMIT 1').get());
    if (this.openWork === open || (this.openWork === undefined && !open && !this.onJob)) return;
    this.openWork = open;
    this.onWork?.(open);
  }

  ackJob(id: string) {
    if (this.closed) return;
    this.db.prepare('UPDATE job_meta SET pending=0 WHERE id=?').run(id);
    this.updateWork();
  }

  private async execute(
    code: string,
    initial: string,
    signal: AbortSignal,
    callId: string,
    job?: Job,
    inlineMs = 15000,
  ) {
    let index = 0,
      partial = false,
      failed = false;
    const observePage = (value: unknown) => {
      if (
        value &&
        typeof value === 'object' &&
        (Reflect.get(value, 'truncated') === true || Reflect.get(value, 'hasMore') === true)
      )
        partial = true;
      return value;
    };
    const result = await runProgram({
      jobControls: !!job,
      durable: !!job && !!this.capacity,
      code,
      tools: this.tools,
      signal,
      store: JSON.parse(initial),
      limits: {
        // This bridge runs in its own provider process. Large JSON projections
        // can parse and filter in the same VM burst. Keep the overall deadline.
        cpuBurstMs: 400,
        timeoutMs: job
          ? Math.min(this.maxSeconds * 1000, Math.max(1, job.deadline - Date.now()))
          : inlineMs,
        maxOutputBytes: 256 * 1024,
        maxConcurrent: 4,
        maxCalls: job ? 32 : 12,
      },
      call: async (name, input, inner) => {
        const ordinal = index++;
        const signature = JSON.stringify([name, input]);
        try {
          if (job) {
            const old = this.db
              .prepare('SELECT signature,reply FROM reads WHERE job=? AND ordinal=?')
              .get(job.id, ordinal);
            if (old) {
              if (old.signature !== signature || typeof old.reply !== 'string')
                throw new Error('Unresolved or divergent read');
              return observePage(JSON.parse(old.reply));
            }
            this.db.prepare('INSERT INTO reads VALUES (?,?,?,NULL)').run(job.id, ordinal, signature);
          }
          const value =
            job && (name === '@yield' || name === '@notify')
              ? this.control(job, ordinal, name, input)
              : await this.read(name, input, inner, `${callId}:${ordinal}`, job?.id, job?.attached === 1);
          inner.throwIfAborted();
          observePage(value);
          if (job) {
            const json = JSON.stringify(value);
            if (Buffer.byteLength(json) > 2 * 1024 * 1024) throw new Error('Read too large');
            this.db
              .prepare('UPDATE reads SET reply=? WHERE job=? AND ordinal=?')
              .run(json, job.id, ordinal);
          }
          return value;
        } catch (error) {
          failed = true;
          throw error;
        }
      },
    });
    signal.throwIfAborted();
    if (failed)
      throw new Error('Read failed or could not be reconciled. Inspect the source before retrying.');
    return { result, partial };
  }
  private control(job: Job, ordinal: number, name: string, input: Record<string, unknown>) {
    if (this.closed || job.status !== 'running') throw Error('Inactive job');
    const text = name === '@notify' ? JSON.stringify(input.value) : '';
    if (text && Buffer.byteLength(text) > 1024) throw Error('Progress too large');
    this.handoffs.get(job.id)?.();
    if (job.attached) throw Error('Cannot yield');
    if (name === '@yield') return { id: job.id };
    const previous = this.db
      .prepare('SELECT MAX(at) AS last,count(*) AS count FROM notices WHERE id=?')
      .get(job.id) as { last: number | null; count: number };
    if (previous.count >= 16 || (previous.last !== null && Date.now() - previous.last < 60000))
      return { sent: false };
    this.db.prepare('INSERT INTO notices VALUES(?,?,?,?)').run(job.id, ordinal, Date.now(), text);
    try {
      this.onJob?.({
        ...{ id: job.id, description: job.description, status: 'running' as const },
        summary: 'Update ' + ordinal + ' ' + text.slice(0, 240),
      });
    } catch {
      /* durable progress remains readable */
    }
    return { sent: true };
  }

  async output(
    id: string,
    offset: number | undefined,
    maxBytes: number | undefined,
    waitMs: number | undefined,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const running = this.active.get(id);
    if (waitMs && running) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancel = () => {};
      try {
        await Promise.race([
          running.done,
          new Promise<void>((resolve) => {
            cancel = resolve;
            timer = setTimeout(resolve, waitMs);
            signal.addEventListener('abort', cancel, { once: true });
          }),
        ]);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
      signal.throwIfAborted();
    }
    if (this.closed) return fail('Session closed');
    const info = this.inspect(id);
    if (!('status' in info)) return info;
    const rows = this.db.prepare('SELECT text FROM notices WHERE id=? ORDER BY ordinal').all(id) as {
      text: string;
    }[];
    if (!rows.length && offset === undefined && maxBytes === undefined) return info;
    const data =
      rows.map((row) => row.text + '\n').join('') +
      (info.result === null ? '' : JSON.stringify(info.result));
    const from = boundary(data, Math.min(data.length, offset ?? 0));
    const text = page(data, from, maxBytes);
    const next = from + text.length;
    return {
      id,
      status: info.status,
      text,
      offset: from,
      nextOffset: next < data.length || info.status === 'running' ? next : null,
    };
  }

  private explain(error: unknown) {
    const message = error instanceof Error ? error.message.slice(0, 320) : 'Program failed';
    const hint = /is not defined|unknown tool/i.test(message)
      ? 'Each script starts fresh. Discover names with api() then api(group). Use await tools.exact_name({}) and load(key) for saved state.'
      : 'Check api(group) for accepted arguments. Failed reads do not update state.';
    return fail(message + '. ' + hint);
  }

  async run(
    code: string,
    signal: AbortSignal,
    callId: string,
    background = false,
    yieldAfter: number | null = YIELD_AFTER_MS,
    description = 'Running program',
    timeoutMs = 60000,
  ) {
    if (!this.started || this.closed) return fail('Session closed');
    signal.throwIfAborted();
    if (
      timeoutMs > (this.capacity ? this.maxSeconds * 1000 : 60000) ||
      timeoutMs < 1 ||
      !Number.isInteger(timeoutMs)
    )
      return fail('Requested duration exceeds the server job limit.');
    const { data, revision } = this.state();
    if (!background && yieldAfter === null) {
      if (this.inline.size + this.active.size >= MAX_ACTIVE) return fail('Four programs already running');
      const id = randomUUID();
      const controller = new AbortController();
      this.inline.add(controller);
      const combined = AbortSignal.any([signal, controller.signal]);
      const deadline = Date.now() + Math.min(15000, timeoutMs);
      try {
        if (this.capacity && !(await this.capacity(id, deadline)))
          return fail('Server program capacity reached. Try again later.');
        combined.throwIfAborted();
        const remaining = deadline - Date.now();
        if (remaining <= 0) return fail('Expired program');
        const { result, partial } = await this.execute(code, data, combined, callId, undefined, remaining);
        combined.throwIfAborted();
        return this.transaction(() => {
          if (!partial) this.commit(revision, data, result.store);
          return this.outputs.program(partial ? { partial: true, value: result.value } : result.value);
        });
      } catch (error) {
        return this.explain(error);
      } finally {
        this.inline.delete(controller);
        if (this.capacity) await this.capacity(id, 0).catch(() => {});
      }
    }
    const existing = this.db.prepare('SELECT id,status FROM jobs WHERE request=?').get(callId);
    if (existing) return existing;
    if (this.active.size + this.inline.size >= MAX_ACTIVE) return fail('Four programs already running');
    const waiting = this.db.prepare('SELECT count(*) AS count FROM job_meta WHERE pending=1').get();
    if (Number(waiting?.count) + this.active.size >= RETAIN)
      return fail(
        'Job delivery is pending. Wait for the server or use yield_after_ms: null to run inline.',
      );
    const detached = background || yieldAfter === 0;
    const job: Job = {
      id: randomUUID(),
      source: code,
      state: data,
      revision,
      deadline: Date.now() + timeoutMs,
      status: 'running',
      description,
      attached: detached ? 0 : 1,
    };
    this.transaction(() => {
      this.db
        .prepare('INSERT INTO jobs VALUES (?,?,?,?,?,?,?,NULL)')
        .run(job.id, callId, code, data, revision, job.deadline, job.status);
      this.db.prepare('INSERT INTO job_meta VALUES (?,?,?,0)').run(job.id, description, job.attached);
    });
    const work = this.launch(job);
    if (detached) return { id: job.id, status: job.status };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => work.abort.abort();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      // Detach the existing execution rather than starting it again. The same
      // job key has scoped its reads from the beginning, even ones in flight.
      return await Promise.race([
        work.done,
        new Promise((resolve) => {
          const handoff = () => {
            if (this.closed || work.abort.signal.aborted) return;
            try {
              const update = this.db
                .prepare('UPDATE job_meta SET attached=0 WHERE id=? AND attached=1')
                .run(job.id);
              if (!update.changes) return;
            } catch {
              // If a handoff cannot be committed, keep waiting on the same call.
              return;
            }
            job.attached = 0;
            this.publish(job);
            resolve({ id: job.id, status: 'running', description: job.description });
          };
          this.handoffs.set(job.id, handoff);
          timer = setTimeout(handoff, yieldAfter ?? YIELD_AFTER_MS);
        }),
      ]);
    } finally {
      this.handoffs.delete(job.id);
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  private end(job: Job, status: Exclude<JobEvent['status'], 'running'>, value: unknown) {
    if (job.attached) {
      this.db.prepare('DELETE FROM jobs WHERE id=?').run(job.id);
      return;
    }
    const changed = this.db
      .prepare("UPDATE jobs SET status=?,result=?,source='',state='{}' WHERE id=? AND status='running'")
      .run(status, JSON.stringify(value), job.id);
    if (!changed.changes) return;
    job.status = status;
    if (this.onJob) this.db.prepare('UPDATE job_meta SET pending=1 WHERE id=?').run(job.id);
    this.db.exec(`DELETE FROM jobs WHERE status!='running' AND id NOT IN (
      SELECT jobs.id FROM jobs LEFT JOIN job_meta USING(id) WHERE status!='running'
      ORDER BY COALESCE(pending,0) DESC, jobs.rowid DESC LIMIT ${RETAIN})`);
  }

  private launch(job: Job) {
    const abort = new AbortController();
    const done = Promise.resolve()
      .then(async () => {
        if (job.deadline <= Date.now()) throw new Error('Expired program');
        if (this.capacity && !(await this.capacity(job.id, job.deadline)))
          throw Error('Server program capacity reached. Try again later.');
        abort.signal.throwIfAborted();
        if (job.deadline <= Date.now()) throw Error('Expired program');
        if (this.db.prepare('SELECT 1 FROM reads WHERE job=? AND reply IS NULL LIMIT 1').get(job.id))
          throw new Error('Unresolved call');
        const { result, partial } = await this.execute(job.source, job.state, abort.signal, job.id, job);
        if (this.closed || abort.signal.aborted) return fail('Program stopped');
        return this.transaction(() => {
          if (!partial) this.commit(job.revision, job.state, result.store);
          const value = this.outputs.program(
            partial ? { partial: true, value: result.value } : result.value,
          );
          this.end(job, 'done', value);
          return value;
        });
      })
      .catch((error: unknown) => {
        const failure = this.explain(error);
        if (!this.closed)
          this.transaction(() => this.end(job, abort.signal.aborted ? 'stopped' : 'failed', failure));
        return failure;
      })
      .finally(() => {
        if (this.capacity) void this.capacity(job.id, 0).catch(() => {});
        this.active.delete(job.id);
        if (!job.attached && job.status !== 'running') this.publish(job);
        this.updateWork();
      });
    const work = { abort, done, job };
    this.active.set(job.id, work);
    this.updateWork();
    if (!job.attached) this.publish(job);
    return work;
  }

  start(abortBackground = false) {
    if (this.started || this.closed) return;
    this.started = true;
    // Existing databases predate job metadata. Only detached jobs can be
    // resumed independently of the durable model tool that started them.
    this.db.exec(`
      DELETE FROM jobs WHERE id IN (SELECT id FROM job_meta WHERE attached=1);
      INSERT OR IGNORE INTO job_meta SELECT id, 'Running program', 0, 0 FROM jobs WHERE status='running';
    `);
    if (abortBackground) {
      this.transaction(() => {
        for (const job of this.db
          .prepare(
            `
          SELECT jobs.id, attached FROM jobs JOIN job_meta USING(id) WHERE status='running' LIMIT 4
        `,
          )
          .all())
          this.end(job as unknown as Job, 'stopped', null);
      });
    }
    const pendingRows = this.db
      .prepare(
        `
      SELECT jobs.id, description, status FROM jobs JOIN job_meta USING(id)
      WHERE pending=1 ORDER BY jobs.rowid LIMIT 20`,
      )
      .all();
    if (pendingRows.length) this.updateWork();
    for (const row of pendingRows) this.publish(row as unknown as JobEvent);
    if (abortBackground) {
      this.updateWork();
      return;
    }
    for (const row of this.db
      .prepare(
        `
      SELECT jobs.*,description,attached FROM jobs JOIN job_meta USING(id)
      WHERE status='running' ORDER BY jobs.rowid LIMIT 4`,
      )
      .all())
      this.launch(row as unknown as Job);
    this.updateWork();
  }
  list() {
    return this.db
      .prepare(
        `SELECT jobs.id,status,deadline,description FROM jobs LEFT JOIN job_meta USING(id)
      WHERE COALESCE(attached,0)=0 ORDER BY jobs.rowid DESC LIMIT 24`,
      )
      .all();
  }
  inspect(id: string) {
    const row = this.db.prepare('SELECT id,status,result FROM jobs WHERE id=?').get(id);
    return row
      ? { id, status: row.status, result: typeof row.result === 'string' ? JSON.parse(row.result) : null }
      : fail('Unknown or expired job');
  }
  async stopAllJobs(): Promise<void> {
    if (this.closed) return;
    const running = [...this.active.values()].filter((work) => work.job.status === 'running');
    this.transaction(() => {
      for (const { job } of running) this.end(job, 'stopped', null);
    });
    for (const { abort } of running) abort.abort();
    await Promise.allSettled(running.map((work) => work.done));
  }
  async stopJob(id: string): Promise<boolean> {
    const work = this.active.get(id);
    if (!work || work.job.attached || work.job.status !== 'running') return false;
    this.transaction(() => this.end(work.job, 'stopped', null));
    work.abort.abort();
    await work.done;
    return true;
  }
  async stop(id: string) {
    await this.stopJob(id);
    return this.inspect(id);
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const controller of this.inline) controller.abort();
    for (const { abort } of this.active.values()) abort.abort();
    await Promise.allSettled([...this.active.values()].map((item) => item.done));
    this.db.close();
  }
}
