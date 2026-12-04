import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { checkAssetSize, publishAsset, withThreadAsset } from './project-asset-transfer.js';

const limits = { inlineBytes: 3, maxFileBytes: 128, directUpload: true };
const account = () => ({ signal: new AbortController().signal, request: vi.fn() });

it('publishes original binary bytes and rejects files outside configured limits', async () => {
  const a = account();
  const bytes = Uint8Array.from([0, 255, 7]);
  await publishAsset(a, 'p', 'Brief.pdf', new Blob([bytes]), limits);
  expect(a.request).toHaveBeenCalledWith(
    'publish',
    {},
    { projectId: 'p', path: 'Brief.pdf', expectedVersion: 0, contentBase64: 'AP8H' }
  );
  expect(() => checkAssetSize(4, { ...limits, directUpload: false })).toThrow('limit');
  expect(() => checkAssetSize(-1, limits)).toThrow('limit');
  expect(() => checkAssetSize(129, limits)).toThrow('limit');
});

it('streams a larger asset with its checksum and no account cookie, then commits the version', async () => {
  const a = account();
  a.request.mockResolvedValueOnce({
    uploadId: 'ticket',
    upload: {
      method: 'PUT',
      url: 'https://storage.example/file',
      headers: { 'content-type': 'application/octet-stream', cookie: 'ignored' }
    }
  });
  const put = vi.fn(async () => new Response(null, { status: 412 }));
  await publishAsset(a, 'p', 'brief', new Blob(['four']), limits, { put });
  expect(a.request).toHaveBeenNthCalledWith(
    1,
    'upload-begin',
    {},
    expect.objectContaining({ sha256: createHash('sha256').update('four').digest('hex'), byteCount: 4 })
  );
  expect(put).toHaveBeenCalledWith(
    new URL('https://storage.example/file'),
    expect.objectContaining({ credentials: 'omit', redirect: 'error' })
  );
  expect((put.mock.calls as unknown as [URL, RequestInit][])[0][1].headers).toEqual(
    new Headers({ 'content-type': 'application/octet-stream' })
  );
  expect(a.request).toHaveBeenLastCalledWith('upload-complete', {}, { projectId: 'p', uploadId: 'ticket' });
});

it('cancels failed transfers and refuses a non-HTTPS offer', async () => {
  for (const url of ['http://storage.example/file', 'https://storage.example/file']) {
    const a = account();
    a.request.mockResolvedValueOnce({ uploadId: 't', upload: { method: 'PUT', url, headers: {} } });
    await expect(
      publishAsset(
        a,
        'p',
        'file',
        new Blob(['four']),
        limits,
        { put: vi.fn(async () => new Response(null, { status: 500 })) }
      )
    ).rejects.toThrow();
    expect(a.request).toHaveBeenLastCalledWith('upload-cancel', {}, { projectId: 'p', uploadId: 't' });
  }
});

it('captures a single thread file, handles empty files and refuses incomplete or oversized streams', async () => {
  const controller = new AbortController();
  for (const text of ['northstar', '']) {
    const publish = vi.fn(async (blob: Blob) => expect(await blob.text()).toBe(text));
    await withThreadAsset(
      new Response(text, { headers: { 'content-length': String(text.length) } }),
      limits,
      controller.signal,
      publish
    );
    expect(publish).toHaveBeenCalledOnce();
  }
  for (const length of ['1', '9', '300', null]) {
    await expect(
      withThreadAsset(
        new Response('four', { headers: length ? { 'content-length': length } : undefined }),
        limits,
        controller.signal,
        vi.fn()
      )
    ).rejects.toThrow();
  }
  controller.abort();
  await expect(
    publishAsset({ ...account(), signal: controller.signal }, 'p', 'x', new Blob(), limits)
  ).rejects.toThrow();
});
