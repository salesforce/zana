import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileSearchQueue } from './file-search.js';
import type { FileSearchReply, FileSearchRequest } from './file-search.worker.js';

class TestWorker {
  static latest: TestWorker;
  constructor() { TestWorker.latest = this; }
  postMessage = vi.fn<(request: FileSearchRequest) => void>();
  terminate = vi.fn();
  onmessage?: (event: { data: FileSearchReply }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  reply(id: number, item = 0) {
    this.onmessage?.({ data: { id, hits: [{ item, positions: [1, 3] }] } });
  }
}

const files = ['src/a.ts', 'src/b.ts'].map(rel => ({ path: '/project/' + rel, rel }));
let queue: FileSearchQueue;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', TestWorker);
  queue = new FileSearchQueue();
});
afterEach(() => {
  queue.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('file search queue', () => {
  it('keeps only the latest live query from a consumer, ignores stale replies and reuses the listing', () => {
    const receive = vi.fn();
    const stop = queue.search(files, 's', receive);
    const worker = TestWorker.latest;
    expect(worker.postMessage).toHaveBeenCalledWith({ id: 1, paths: ['src/a.ts', 'src/b.ts'], query: 's', limit: 80 });
    stop();
    queue.search(files, 'sr', receive)();
    queue.search(files, 'src/b', receive);
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    worker.reply(1);
    expect(worker.postMessage).toHaveBeenLastCalledWith({ id: 2, query: 'src/b', limit: 80 });
    worker.reply(1);
    expect(receive).not.toHaveBeenCalled();
    worker.reply(2, 1);
    expect(receive).toHaveBeenCalledWith([{ file: files[1], matchIdx: [1, 3] }]);
    expect(receive).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    expect(worker.terminate).toHaveBeenCalledOnce();
    queue.search(files, 'a', receive);
    expect(TestWorker.latest).not.toBe(worker);
    expect(TestWorker.latest.postMessage.mock.calls[0][0].paths).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('serializes two active consumers and replaces the index when a listing changes', () => {
    const a = vi.fn(), b = vi.fn();
    queue.search(files, 'a', a);
    const replacement = [{ rel: 'new.md', path: '/elsewhere/new.md' }];
    queue.search(replacement, 'new', b);
    const worker = TestWorker.latest;
    worker.reply(1);
    expect(a.mock.calls[0][0][0].file).toBe(files[0]);
    expect(worker.postMessage.mock.calls[1][0].paths).toEqual(['new.md']);
    worker.reply(2);
    expect(b.mock.calls[0][0][0].file).toBe(replacement[0]);
    worker.onerror?.();
    queue.search(replacement, 'new', b);
    expect(TestWorker.latest.postMessage.mock.calls[0][0].paths).toEqual(['new.md']);
  });

  it.each(['error', 'messageerror', 'timeout'] as const)('uses the local index after a worker %s', failure => {
    const receive = vi.fn();
    queue.search(files, 'b', receive);
    const worker = TestWorker.latest;
    if (failure === 'timeout') vi.advanceTimersByTime(5_000);
    else if (failure === 'messageerror') worker.onmessageerror?.();
    else worker.onerror?.();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(receive.mock.calls[0][0][0].file).toBe(files[1]);
    worker.reply(1);
    worker.onerror?.();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(receive).toHaveBeenCalledOnce();
    queue.search(files, 'a', receive);
    expect(receive.mock.calls[1][0][0].file).toBe(files[0]);
    queue.search([], 'x', receive);
    expect(receive).toHaveBeenLastCalledWith([]);
  });

  it('falls back on construction failure and skips obsolete requests on timeout', () => {
    const receive = vi.fn();
    queue.search(files, 's', receive)();
    vi.advanceTimersByTime(5_000);
    expect(receive).not.toHaveBeenCalled();
    queue.close();
    vi.stubGlobal('Worker', undefined);
    queue.search(files, 'a', receive);
    expect(receive.mock.calls[0][0][0].file).toBe(files[0]);
  });

  it('builds the worker index on first use, reuses it and replaces it on the next snapshot', async () => {
    const scope = { postMessage: vi.fn(), onmessage: null as ((event: { data: FileSearchRequest }) => void) | null };
    vi.stubGlobal('self', scope);
    await import('./file-search.worker.js');
    const ask = (id: number, query: string, paths?: string[]) =>
      scope.onmessage!({ data: { id, query, paths, limit: 1 } });
    ask(1, 'b', files.map(file => file.rel));
    expect(scope.postMessage.mock.calls[0][0]).toMatchObject({ id: 1, hits: [{ item: 1, positions: [4] }] });
    ask(2, 'a');
    expect(scope.postMessage.mock.calls[1][0]).toMatchObject({ id: 2, hits: [{ item: 0, positions: [4] }] });
    ask(3, 'a', ['other.md']);
    expect(scope.postMessage.mock.calls[2][0]).toEqual({ id: 3, hits: [] });
  });
});
