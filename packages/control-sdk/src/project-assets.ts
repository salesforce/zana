import { createHash, randomUUID } from 'node:crypto';

export type AssetUploadLimits = { inlineBytes: number; maxFileBytes: number; directUpload: boolean };
export type PublishedAsset = {
  id: string;
  path: string;
  version: number;
  byteCount: number;
  updatedAt: number;
};

export interface AssetAccount {
  signal: AbortSignal;
  /** A local development Connect deployment may sign PUTs to its loopback object store. */
  localDevelopment?: boolean;
  request<T>(action: string, params?: Record<string, string>, body?: unknown): Promise<T>;
}

export function checkAssetSize(size: number, limits: AssetUploadLimits) {
  const max = Math.min(limits.directUpload ? limits.maxFileBytes : limits.inlineBytes, 2047 * 1024 * 1024);
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(max) || size > max) {
    throw new Error('The file exceeds the project upload limit.');
  }
}

export async function publishAsset(
  account: AssetAccount,
  projectId: string,
  path: string,
  blob: Blob,
  limits: AssetUploadLimits,
  options: { put?: typeof fetch; fileId?: string; expectedVersion?: number; requestId?: string } = {}
) {
  account.signal.throwIfAborted();
  checkAssetSize(blob.size, limits);
  const publication = {
    projectId,
    path,
    expectedVersion: options.expectedVersion ?? 0,
    ...(options.fileId && { fileId: options.fileId })
  };
  if (blob.size <= Math.min(limits.inlineBytes, 4 * 1024 * 1024)) {
    const contentBase64 = Buffer.from(await blob.arrayBuffer()).toString('base64');
    return account.request<PublishedAsset>('publish', {}, { ...publication, contentBase64 });
  }
  const hash = createHash('sha256');
  for (let i = 0; i < blob.size; i += 1024 * 1024) {
    account.signal.throwIfAborted();
    hash.update(Buffer.from(await blob.slice(i, i + 1024 * 1024).arrayBuffer()));
  }
  const offer = await account.request<
    {
      uploadId: string;
    } & (
      | { published: PublishedAsset }
      | { upload: { method: string; url: string; headers: Record<string, string> } }
    )
  >(
    'upload-begin',
    {},
    {
      ...publication,
      requestId: options.requestId ?? randomUUID(),
      byteCount: blob.size,
      sha256: hash.digest('hex')
    }
  );
  if ('published' in offer) return offer.published;
  const { upload, uploadId } = offer;
  try {
    const url = new URL(upload.url);
    const localStore =
      account.localDevelopment &&
      url.protocol === 'http:' &&
      ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    if (upload.method !== 'PUT' || (url.protocol !== 'https:' && !localStore) || url.username || url.password)
      throw new Error('Invalid storage upload offer.');
    const headers = new Headers();
    for (const key of [
      'content-type',
      'content-length',
      'x-amz-tagging',
      'x-amz-checksum-sha256',
      'if-none-match'
    ]) {
      if (upload.headers[key]) headers.set(key, upload.headers[key]);
    }
    const result = await (options.put ?? fetch)(url, {
      method: 'PUT',
      headers,
      body: blob,
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([account.signal, AbortSignal.timeout(15 * 60_000)])
    });
    await result.body?.cancel();
    if (!result.ok && result.status !== 412) throw new Error('Storage could not accept the file. Try again.');
    return await account.request<PublishedAsset>('upload-complete', {}, { projectId, uploadId });
  } catch (error) {
    // A caller with a stable request ID can resume the reservation after a lost response.
    if (!options.requestId)
      await account.request('upload-cancel', {}, { projectId, uploadId }).catch(() => {});
    throw error;
  }
}
