import { createHash } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Main-owned audit trail for text written into a CLI Agent prompt (#861).
 *
 * One writer shared by plugin and operator callers: a single in-process mutex (a promise
 * chain), one path, append-only JSONL at mode 0600. Records carry ids, a length and a
 * sha256 and NEVER the text. The queue is bounded (a stuck disk cannot grow memory), the
 * file rotates by rename at {@link AUDIT_MAX_FILE_BYTES}, and age is enforced by deleting
 * whole rotated files (also once at startup via `purge`), so there are no timers to
 * release. Not tamper-evident against a same-uid plugin: diagnostic only.
 */

export const AUDIT_FILE = 'audit.jsonl';
export const AUDIT_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const AUDIT_KEEP_FILES = 5;
export const AUDIT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const AUDIT_MAX_QUEUE = 256;

export type PromptAuditMode = 'insert' | 'submit';
export type PromptAuditOrigin = 'plugin' | 'user';

/** One write attempt. `outcome` is a short code (`INTENT`, `OK`, `DENIED`, `TIMEOUT`, `PARTIAL`, or a refusal code). */
export interface PromptAuditRecord {
  ts?: number;
  /** Advisory: main cannot authenticate which plugin called. */
  pluginId?: string;
  sessionId: string;
  projectId: string;
  mode: PromptAuditMode;
  origin: PromptAuditOrigin;
  textLength: number;
  textSha256: string;
  outcome: string;
}

export interface PromptAudit {
  /** Resolves true once the record is on disk; false when it was dropped or could not be written. */
  append(record: PromptAuditRecord): Promise<boolean>;
  /** Delete rotated files past the age cap. Safe to call at startup. */
  purge(): Promise<void>;
}

type AuditFs = Pick<typeof fsPromises, 'mkdir' | 'open' | 'rename' | 'rm' | 'readdir' | 'stat'>;

export interface PromptAuditDeps {
  /** Directory that holds `audit.jsonl`. */
  dir: string;
  now?(): number;
  fs?: AuditFs;
  maxFileBytes?: number;
  keepFiles?: number;
  maxAgeMs?: number;
  maxQueue?: number;
  log?(message: string): void;
}

/** Length in Unicode code points, matching the host op's cap. */
export function codePointLength(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

export function promptTextSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const clip = (value: string, max: number): string => (value.length > max ? value.slice(0, max) : value);
const FILE_NAME = /^audit(?:\.(\d+))?\.jsonl$/;

/** Bound every field so a line is always small, and keep only known keys (never any text). */
export function serializeAuditRecord(record: PromptAuditRecord, ts: number): string {
  const row = {
    ts: record.ts ?? ts,
    ...(record.pluginId ? { pluginId: clip(record.pluginId, 128) } : {}),
    sessionId: clip(record.sessionId, 128),
    projectId: clip(record.projectId, 256),
    mode: record.mode,
    origin: record.origin,
    textLength: Number.isFinite(record.textLength) ? Math.max(0, Math.floor(record.textLength)) : 0,
    textSha256: clip(record.textSha256, 64),
    outcome: clip(record.outcome, 64)
  };
  return `${JSON.stringify(row)}\n`;
}

export function createPromptAudit(deps: PromptAuditDeps): PromptAudit {
  const fs = deps.fs ?? fsPromises;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => undefined);
  const maxFileBytes = deps.maxFileBytes ?? AUDIT_MAX_FILE_BYTES;
  const keep = Math.max(1, deps.keepFiles ?? AUDIT_KEEP_FILES);
  const maxAgeMs = deps.maxAgeMs ?? AUDIT_MAX_AGE_MS;
  const maxQueue = deps.maxQueue ?? AUDIT_MAX_QUEUE;
  const file = join(deps.dir, AUDIT_FILE);
  const rotated = (index: number) => join(deps.dir, `audit.${index}.jsonl`);

  let tail: Promise<unknown> = Promise.resolve();
  let pending = 0;
  let dirReady = false;
  /** True once the current file's last byte is known to be a newline (a crash can leave a partial line). */
  let tailChecked = false;

  const enqueue = <T>(job: () => Promise<T>, fallback: T): Promise<T> => {
    if (pending >= maxQueue) {
      log('prompt audit queue full; record dropped');
      return Promise.resolve(fallback);
    }
    pending++;
    const run = tail.then(job).catch((error: unknown) => {
      log(`prompt audit failed: ${error instanceof Error ? error.name : 'error'}`);
      tailChecked = false;
      return fallback;
    });
    tail = run;
    return run.finally(() => { pending--; });
  };

  const ensureDir = async (): Promise<void> => {
    if (dirReady) return;
    await fs.mkdir(deps.dir, { recursive: true, mode: 0o700 });
    dirReady = true;
  };

  const ignoreMissing = (error: unknown): void => {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  };

  const purgeOld = async (): Promise<void> => {
    let names: string[];
    try { names = await fs.readdir(deps.dir); } catch (error) { ignoreMissing(error); return; }
    for (const name of names) {
      if (!FILE_NAME.test(name)) continue;
      const path = join(deps.dir, name);
      try {
        const info = await fs.stat(path);
        if (now() - info.mtimeMs > maxAgeMs) await fs.rm(path, { force: true });
      } catch (error) { ignoreMissing(error); }
    }
  };

  const rotate = async (): Promise<void> => {
    await fs.rm(rotated(keep), { force: true });
    for (let index = keep - 1; index >= 1; index--) {
      try { await fs.rename(rotated(index), rotated(index + 1)); } catch (error) { ignoreMissing(error); }
    }
    await fs.rename(file, rotated(1));
    tailChecked = false;
    await purgeOld();
  };

  const write = async (record: PromptAuditRecord): Promise<boolean> => {
    await ensureDir();
    const line = serializeAuditRecord(record, now());
    let size = 0;
    try { size = (await fs.stat(file)).size; } catch (error) { ignoreMissing(error); }
    if (size > 0 && size + Buffer.byteLength(line) > maxFileBytes) {
      await rotate();
      size = 0;
    }
    const handle = await fs.open(file, 'a+', 0o600);
    try {
      await handle.chmod(0o600).catch(() => undefined);
      let prefix = '';
      if (!tailChecked && size > 0) {
        const last = Buffer.alloc(1);
        const { bytesRead } = await handle.read(last, 0, 1, size - 1);
        // A torn final line (crash mid-write) must not swallow the next record.
        if (bytesRead === 1 && last[0] !== 0x0a) prefix = '\n';
      }
      const data = Buffer.from(prefix + line, 'utf8');
      // write() may legally stop short; a truncated record is not an audit record.
      const { bytesWritten } = await handle.write(data, 0, data.length);
      if (bytesWritten !== data.length) {
        log('prompt audit short write; record not persisted');
        tailChecked = false;
        return false;
      }
      tailChecked = true;
    } finally {
      await handle.close().catch(() => undefined);
    }
    return true;
  };

  return {
    append: (record) => enqueue(() => write(record), false),
    purge: () => enqueue(async () => { await purgeOld(); }, undefined)
  };
}
