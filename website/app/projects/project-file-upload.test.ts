import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { cancelReservation, publishLargeFile, type UploadAttempt } from './project-file-upload';

const publication = { projectId: 'project', path: 'releases/build.zip', fileId: 'build', expectedVersion: 1 };
const revision = { id: 'build', path: publication.path, version: 2 };
const upload = {
  method: 'PUT',
  url: 'https://files.example.test/upload',
  headers: { 'content-length': '6', 'x-amz-checksum-sha256': 'signed' }
};
afterEach(() => vi.unstubAllGlobals());

class TestTransfer {
  upload: { onprogress?: (e: { loaded: number }) => void } = {};
  withCredentials = true;
  status = 200;
  open = vi.fn();
  send = vi.fn();
  setRequestHeader = vi.fn();
  onload?: () => void;
  onabort?: () => void;
  onerror?: () => void;
  onloadend?: () => void;
  abort = () => { this.onabort?.(); this.onloadend?.(); };
  finish(status = 200) { this.status = status; this.onload?.(); this.onloadend?.(); }
}

function setup(options: { failFirstComplete?: boolean; alreadyPublished?: boolean } = {}) {
  const transfers: TestTransfer[] = [];
  vi.stubGlobal('XMLHttpRequest', class extends TestTransfer {
    constructor() { super(); transfers.push(this); }
  });
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    if (url.endsWith('upload-begin/')) return Response.json({
      uploadId: 'intent', ...(options.alreadyPublished ? { published: revision } : { upload })
    });
    if (url.endsWith('upload-complete/')) {
      if (options.failFirstComplete) {
        options.failFirstComplete = false;
        throw new TypeError('network unavailable');
      }
      return Response.json(revision);
    }
    if (url.endsWith('upload-cancel/') && body.uploadId === 'intent') return Response.json({ removed: true });
    throw new Error('unexpected request ' + url);
  });
  vi.stubGlobal('fetch', fetcher);
  const file = new File(['abcdef'], 'build.zip');
  const request: UploadAttempt = { requestId: 'stable' };
  const controller = new AbortController();
  const progress = vi.fn();
  const run = () => publishLargeFile(file, publication, request, controller.signal, progress);
  return { file, request, transfers, controller, progress, fetcher, run };
}

it('hashes bounded slices and sends the original binary to storage, then completes the same revision', async () => {
  const { file, transfers, fetcher, progress, run } = setup();
  const result = run();
  await vi.waitFor(() => expect(transfers[0]?.send).toHaveBeenCalledWith(file));
  const xhr = transfers[0];
  expect(xhr.open).toHaveBeenCalledWith('PUT', upload.url);
  expect(xhr.withCredentials).toBe(false);
  expect(xhr.setRequestHeader.mock.calls).toEqual([['x-amz-checksum-sha256', 'signed']]);
  const payload = JSON.parse(fetcher.mock.calls[0][1].body as string);
  expect(payload).toEqual({ ...publication, byteCount: 6, sha256: createHash('sha256').update('abcdef').digest('hex'), requestId: 'stable' });
  xhr.upload.onprogress?.({ loaded: 3 });
  expect(progress).toHaveBeenCalledWith({ phase: 'uploading', percent: 50 });
  xhr.finish();
  expect(await result).toEqual(revision);
  expect(JSON.parse(fetcher.mock.calls[1][1].body as string)).toEqual({ projectId: 'project', uploadId: 'intent' });
});

it('can finish an immutable PUT replay and retry an ambiguous completion without sending the file again', async () => {
  const { transfers, fetcher, run } = setup({ failFirstComplete: true });
  const first = run();
  await vi.waitFor(() => expect(transfers).toHaveLength(1));
  transfers[0].finish(412);
  await expect(first).rejects.toThrow('network unavailable');
  expect(await run()).toEqual(revision);
  expect(transfers).toHaveLength(1);
  expect(fetcher.mock.calls[0][1].body).toEqual(fetcher.mock.calls[2][1].body);
});

it('reopens a previous publication and skips storage on an idempotent begin response', async () => {
  const { transfers, run } = setup({ alreadyPublished: true });
  expect(await run()).toEqual(revision);
  expect(transfers).toEqual([]);
});

it('cancels an in-flight transfer and can release its reservation', async () => {
  const { transfers, controller, request, fetcher, run } = setup();
  const result = run();
  await vi.waitFor(() => expect(transfers).toHaveLength(1));
  controller.abort();
  await expect(result).rejects.toHaveProperty('name', 'AbortError');
  cancelReservation('project', request);
  expect(fetcher.mock.calls.map(([url]) => url.split('/').at(-2))).toEqual(['upload-begin', 'upload-cancel']);
});

it('releases a late authorization without keeping a canceled form busy or sending file bytes', async () => {
  const { transfers, controller, fetcher, run } = setup();
  let acknowledge!: (value: Response) => void;
  fetcher.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve; }));
  const result = run();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  controller.abort();
  await expect(result).rejects.toHaveProperty('name', 'AbortError');
  acknowledge(Response.json({ uploadId: 'intent', upload }));
  await vi.waitFor(() => expect(fetcher.mock.calls[1]?.[0]).toMatch(/upload-cancel/));
  expect(transfers).toHaveLength(0);
});

it('checks multi-chunk file content without allocating an ArrayBuffer for the entire file', async () => {
  const { request, fetcher, progress, controller } = setup({ alreadyPublished: true });
  const data = new Uint8Array(1024 * 1024 + 17).fill(37);
  const file = new File([data], 'build.zip');
  const wholeFileRead = vi.spyOn(file, 'arrayBuffer');
  const slice = vi.spyOn(file, 'slice');
  await publishLargeFile(file, publication, request, controller.signal, progress);
  expect(wholeFileRead).not.toHaveBeenCalled();
  expect(slice.mock.calls).toEqual([[0, 1024 * 1024], [1024 * 1024, 2 * 1024 * 1024]]);
  expect(JSON.parse(fetcher.mock.calls[0][1].body as string).sha256).toBe(createHash('sha256').update(data).digest('hex'));
});

it('allows retry after a rejected or interrupted transfer without publishing partial bytes', async () => {
  const { transfers, fetcher, run } = setup();
  const first = run();
  await vi.waitFor(() => expect(transfers).toHaveLength(1));
  transfers[0].finish(403);
  await expect(first).rejects.toThrow('rejected');
  const retry = run();
  await vi.waitFor(() => expect(transfers).toHaveLength(2));
  transfers[1].onerror?.();
  transfers[1].onloadend?.();
  await expect(retry).rejects.toThrow('interrupted');
  expect(fetcher.mock.calls.every(([url]) => url.endsWith('upload-begin/'))).toBe(true);
});
