import type { WalkedFile } from '@zana-ai/zcc-domain/product';
import { createFuzzyPathIndex } from '@zana-ai/zcc-fuzzy-match';
import type { FileSearchReply, FileSearchRequest } from './file-search.worker.js';

export interface FileRow {
  file: WalkedFile;
  matchIdx: number[];
}

export const FILE_MAX_RESULTS = 80;
export const WORKER_MIN_FILES = 512;

interface Request {
  files: WalkedFile[];
  query: string;
  receive?: (rows: FileRow[]) => void;
}

/**
 * One worker per renderer. At most one running request plus one live request
 * per mounted consumer. A newer keystroke drops its predecessor from the queue.
 * Only send the listing again when the snapshot changes.
 */
export class FileSearchQueue {
  private worker?: Worker;
  private indexed?: WalkedFile[];
  private running?: Request;
  private waiting = new Set<Request>();
  private id = 0;
  private timeout?: ReturnType<typeof setTimeout>;
  private fallback?: ReturnType<typeof createFuzzyPathIndex<WalkedFile>>;

  search(files: WalkedFile[], query: string, receive: (rows: FileRow[]) => void) {
    const request: Request = { files, query, receive };
    this.waiting.add(request);
    this.runNext();
    return () => {
      request.receive = undefined;
      this.waiting.delete(request);
    };
  }

  private runNext() {
    if (this.running) return;
    clearTimeout(this.timeout);
    const request = this.waiting.values().next().value;
    if (!request) {
      // Reopening either palette can reuse this index. Release its memory
      // after the same idle period as the directory cache's freshness window.
      this.timeout = setTimeout(() => this.close(), 30_000);
      return;
    }
    this.waiting.delete(request);
    this.running = request;
    const { files, query } = request;
    if (this.fallback) {
      this.runLocally();
      return;
    }
    try {
      if (!this.worker) {
        const worker = new Worker(new URL('./file-search.worker.ts', import.meta.url), { type: 'module' });
        this.worker = worker;
        worker.onmessage = ({ data }: MessageEvent<FileSearchReply>) => {
          if (worker !== this.worker || data.id !== this.id || !this.running) return;
          const { files } = this.running;
          this.finish(data.hits.map(hit => ({ file: files[hit.item], matchIdx: hit.positions })));
        };
        worker.onerror = worker.onmessageerror = () => {
          if (worker === this.worker) this.runLocally();
        };
      }
      const message: FileSearchRequest = { id: ++this.id, query, limit: FILE_MAX_RESULTS };
      if (files !== this.indexed) message.paths = files.map(file => file.rel);
      this.indexed = files;
      this.timeout = setTimeout(() => this.runLocally(), 5_000);
      this.worker.postMessage(message);
    } catch {
      this.runLocally();
    }
  }

  private runLocally() {
    this.worker?.terminate();
    this.worker = undefined;
    if (!this.running) {
      this.indexed = undefined;
      return;
    }
    const { files, query, receive } = this.running;
    if (this.indexed !== files || !this.fallback) {
      this.indexed = files;
      this.fallback = createFuzzyPathIndex(files, file => file.rel);
    }
    const matches = receive ? this.fallback.find(query, FILE_MAX_RESULTS) : [];
    this.finish(matches.map(match => ({ file: match.item, matchIdx: match.positions })));
  }

  private finish(rows: FileRow[]) {
    const request = this.running;
    this.running = undefined;
    request?.receive?.(rows);
    this.runNext();
  }

  close() {
    clearTimeout(this.timeout);
    this.worker?.terminate();
    this.worker = undefined;
    this.fallback = undefined;
    this.indexed = undefined;
    this.running = undefined;
    this.waiting.clear();
  }
}
