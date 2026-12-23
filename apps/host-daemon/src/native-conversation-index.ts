import { constants } from 'node:fs';
import { mkdir, open, opendir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ConversationTranscript } from '@zana-ai/zcc-domain/product';

export interface NativeHistoryFormat {
  id: string;
  root: string;
  globalScan?: boolean;
  directories(cwd: string, originalPath: string): string[];
  descend?(name: string, depth: number): boolean;
  metadata(rows: Record<string, any>[], path: string): { id: string; cwd: string } | undefined;
  title?(rows: Record<string, any>[]): string | undefined;
  parse(text: string): ConversationTranscript;
}
interface Entry {
  source: string;
  id: string;
  cwd: string;
  path: string;
  title: string;
  lastActiveAt: number;
  size: number;
}
export const NATIVE_HISTORY_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_FILES = 10_000;
const HEAD_BYTES = 256 * 1024;
const TRANSCRIPT_BYTES = 4 * 1024 * 1024;

export function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel);
}

/** Read fixed-size windows, never a growing multi-megabyte rollout in one allocation. */
export async function windowText(path: string, bytes: number, tail = false): Promise<{ text: string; size: number }> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Not a transcript file');
    const start = tail ? Math.max(0, info.size - bytes) : 0;
    const buffer = Buffer.alloc(Math.min(info.size, bytes));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    let text = buffer.subarray(0, bytesRead).toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    if (!tail && info.size > bytes) text = text.slice(0, text.lastIndexOf('\n'));
    return { text, size: info.size };
  } finally { await file.close(); }
}

export function jsonLines(text: string): Record<string, any>[] {
  return text.split('\n').flatMap((line) => {
    try { const value = JSON.parse(line); return value && typeof value === 'object' ? [value] : []; }
    catch { return []; }
  });
}

export function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((part) => part && ['text', 'input_text', 'output_text'].includes(part.type))
    .map((part) => typeof part.text === 'string' ? part.text : '').join('\n');
}

export function boundedTranscript(messages: Iterable<{ role: 'user' | 'assistant'; text: string }>): ConversationTranscript {
  const result: ConversationTranscript = { messages: [], truncated: false };
  let total = 0;
  for (const message of messages) {
    const body = message.text.trim();
    if (!body) continue;
    if (result.messages.length >= 500 || total + body.length > 1_000_000) { result.truncated = true; break; }
    result.messages.push({ role: message.role, text: body.slice(0, 64_000) });
    total += body.length;
    result.truncated ||= body.length > 64_000;
  }
  return result;
}

/** Forced rescans (resume ownership misses) are limited to one per scan key per window. */
export const FORCED_RESCAN_MIN_INTERVAL_MS = 5_000;
const MAX_TRACKED_KEYS = 128;

/** Insert/refresh with true LRU order (delete then set) and bounded size. */
function touch<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_TRACKED_KEYS) map.delete(map.keys().next().value!);
}

/** Each caller waits on its own signal; a shared promise is never tied to one caller's abort. */
function raceSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error('Cancelled'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('Cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function sameEntries(a: readonly Entry[], b: readonly Entry[]): boolean {
  return a.length === b.length && a.every((x, i) => {
    const y = b[i];
    return x.id === y.id && x.path === y.path && x.cwd === y.cwd && x.title === y.title && x.size === y.size && x.lastActiveAt === y.lastActiveAt;
  });
}

/** Metadata-only index. Native transcripts remain the source of truth after app restarts. */
export class NativeConversationIndex {
  private entries: Entry[] = [];
  private loaded?: Promise<void>;
  private scans = new Map<string, { promise: Promise<void>; startedAt: number }>();
  private scannedAt = new Map<string, number>();
  private forcedAt = new Map<string, number>();
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly format: NativeHistoryFormat,
    private readonly indexPath: string,
    private readonly now: () => number = Date.now
  ) {}

  private load(): Promise<void> {
    return this.loaded ??= (async () => {
      try {
        if ((await stat(this.indexPath)).size > 12 * 1024 * 1024) return;
        const data: unknown = JSON.parse(await readFile(this.indexPath, 'utf8'));
        if (Array.isArray(data)) this.entries = data.slice(0, MAX_FILES).filter((e): e is Entry =>
          e && e.source === this.format.id && typeof e.id === 'string' && NATIVE_HISTORY_ID.test(e.id)
          && typeof e.cwd === 'string' && typeof e.path === 'string' && typeof e.title === 'string'
          && Number.isFinite(e.lastActiveAt) && Number.isFinite(e.size));
      } catch { /* Missing/corrupt metadata is rebuilt from native stores. */ }
    })();
  }

  private persist(): Promise<void> {
    this.writes = this.writes.catch(() => {}).then(async () => {
      const tmp = `${this.indexPath}.${randomUUID()}.tmp`;
      try {
        await mkdir(dirname(this.indexPath), { recursive: true });
        await writeFile(tmp, JSON.stringify(this.entries), { mode: 0o600 });
        await rename(tmp, this.indexPath);
      } finally { await rm(tmp, { force: true }); }
    });
    return this.writes;
  }

  private scanKey(cwd: string): string { return this.format.globalScan ? this.format.id : cwd; }

  /** Join the in-flight scan for a key or start one. Scans are index-owned: no caller's signal can cut them short. */
  private startScan(key: string, cwd: string, projectPath: string): { promise: Promise<void>; startedAt: number } {
    const running = this.scans.get(key);
    if (running) return running;
    const startedAt = this.now();
    const promise: Promise<void> = this.scan(cwd, projectPath)
      .then(() => { touch(this.scannedAt, key, this.now()); })
      .finally(() => { if (this.scans.get(key)?.promise === promise) this.scans.delete(key); });
    const scan = { promise, startedAt };
    this.scans.set(key, scan);
    return scan;
  }

  /** Rescan unless this scope was scanned less than `maxAgeMs` ago; concurrent callers share one scan. */
  private async ensureScanned(cwd: string, projectPath: string, maxAgeMs: number, signal?: AbortSignal): Promise<void> {
    const key = this.scanKey(cwd);
    if (this.now() - (this.scannedAt.get(key) ?? -Infinity) < maxAgeMs) return;
    await raceSignal(this.startScan(key, cwd, projectPath).promise, signal);
  }

  /**
   * Resume-ownership miss: look for a conversation newer than the last scan. A scan already running that began
   * before the miss may predate the transcript, so a follow-up scan follows it. Both are subject to the throttle
   * (one forced scan start per key per window), so a scan that began less than the window ago and predates the
   * miss is not repeated: the miss is answered from current entries (fails closed), never by an unbounded rescan.
   */
  private async forceRescan(cwd: string, projectPath: string, found: () => boolean, signal?: AbortSignal): Promise<void> {
    const key = this.scanKey(cwd);
    const missAt = this.now();
    const running = this.scans.get(key);
    if (running) {
      await raceSignal(running.promise, signal);
      if (running.startedAt >= missAt || found()) return;
    }
    const last = this.forcedAt.get(key);
    if (last !== undefined && this.now() - last < FORCED_RESCAN_MIN_INTERVAL_MS) return;
    touch(this.forcedAt, key, this.now());
    await raceSignal(this.startScan(key, cwd, projectPath).promise, signal);
  }

  async list(projectPath: string, limit: number, signal?: AbortSignal): Promise<Entry[]> {
    await this.load();
    const cwd = await realpath(projectPath);
    await this.ensureScanned(cwd, projectPath, 30_000, signal);
    return this.entries.filter((e) => e.cwd === cwd).slice(0, Math.max(0, Math.min(limit, MAX_FILES)));
  }

  private async scan(cwd: string, projectPath: string): Promise<void> {
    const root = this.format.root;
    const files: string[] = [];
    let visited = 0;
    const walk = async (dir: string, depth: number): Promise<void> => {
      let directory;
      try {
        // A symlinked native root is allowed, but no nested escape is.
        if (!within(await realpath(root), await realpath(dir))) return;
        directory = await opendir(dir);
      } catch { return; }
      for await (const item of directory) {
        if (++visited > MAX_FILES * 2 || files.length >= MAX_FILES) break;
        if (item.isFile() && item.name.endsWith('.jsonl')) files.push(join(dir, item.name));
        else if (item.isDirectory() && this.format.descend?.(item.name, depth)) await walk(join(dir, item.name), depth + 1);
      }
    };
    for (const base of new Set(this.format.directories(cwd, projectPath))) await walk(base, 0);
    const previous = new Map(this.entries.map((e) => [e.path, e]));
    const discovered: Entry[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < files.length) {
        const path = files[next++];
        try {
          const info = await stat(path);
          const cached = previous.get(path);
          if (cached && cached.lastActiveAt === info.mtimeMs && cached.size === info.size) { discovered.push(cached); continue; }
          const head = await windowText(path, HEAD_BYTES);
          const rows = jsonLines(head.text);
          const meta = this.format.metadata(rows, path);
          if (!meta || !NATIVE_HISTORY_ID.test(meta.id)) continue;
          const { id } = meta;
          const canonicalCwd = await realpath(meta.cwd);
          if (!this.format.globalScan && canonicalCwd !== cwd) continue;
          const tail = info.size > HEAD_BYTES ? jsonLines((await windowText(path, HEAD_BYTES, true)).text) : rows;
          const namedTitle = this.format.title?.(tail);
          const first = this.format.parse(head.text).messages.find((m) => m.role === 'user')?.text;
          const title = (namedTitle || first || 'Untitled conversation').replace(/\s+/g, ' ').slice(0, 200);
          discovered.push({ source: this.format.id, id, cwd: canonicalCwd, path, title, lastActiveAt: info.mtimeMs, size: info.size });
        } catch { /* One unreadable transcript must not hide other conversations. */ }
      }
    }));
    const merged = [...this.entries.filter((e) => !this.format.globalScan && e.cwd !== cwd), ...discovered]
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt || a.id.localeCompare(b.id)).slice(0, MAX_FILES);
    if (sameEntries(this.entries, merged)) return;
    this.entries = merged;
    await this.persist();
  }

  /** `force` is for resume ownership only; previews use the normal freshness window. */
  private async validatedPath(projectPath: string, id: string, force: boolean, signal?: AbortSignal): Promise<string> {
    if (!NATIVE_HISTORY_ID.test(id)) throw new Error('Invalid native id');
    signal?.throwIfAborted();
    await this.load();
    const cwd = await realpath(projectPath);
    const find = () => this.entries.find((e) => e.cwd === cwd && e.id === id);
    let entry = find();
    if (!entry) {
      // Validation can arrive without a prior list (HTTP resume), or for a conversation newer than the last scan.
      if (force) await this.forceRescan(cwd, projectPath, () => Boolean(find()), signal);
      else await this.ensureScanned(cwd, projectPath, 30_000, signal);
      entry = find();
    }
    if (!entry) throw new Error('Missing transcript');
    const root = await realpath(this.format.root);
    const path = await realpath(entry.path);
    if (!within(root, path)) throw new Error('Transcript escaped its native store');
    const head = await windowText(path, HEAD_BYTES);
    const meta = this.format.metadata(jsonLines(head.text), path);
    if (!meta || meta.id !== id || await realpath(meta.cwd) !== cwd) throw new Error('Transcript identity changed');
    // Cache- and freshness-hit paths never await a scan, so cancellation is checked here too.
    signal?.throwIfAborted();
    return path;
  }

  async validate(projectPath: string, id: string, signal?: AbortSignal): Promise<boolean> {
    try { await this.validatedPath(projectPath, id, true, signal); return true; } catch { return false; }
  }

  async transcript(projectPath: string, id: string, signal?: AbortSignal): Promise<ConversationTranscript> {
    try {
      const path = await this.validatedPath(projectPath, id, false, signal);
      const body = await windowText(path, TRANSCRIPT_BYTES);
      const result = this.format.parse(body.text);
      return { ...result, truncated: result.truncated || body.size > TRANSCRIPT_BYTES };
    } catch {
      return { messages: [], truncated: false, unavailableReason: 'The saved transcript is missing or no longer belongs to this project.' };
    }
  }
}
