import { post } from './collaboration';

export type UploadLimits = { inlineBytes: number; maxFileBytes: number; maxProjectBytes: number; directUpload: boolean };
export const inlineLimit = 4 * 1024 * 1024;

export type UploadProgress =
  | { phase: 'checking' | 'uploading'; percent: number }
  | { phase: 'authorizing' | 'publishing' };

export type UploadAttempt = {
  requestId: string;
  sha256?: string;
  uploadId?: string;
  uploaded?: boolean;
};

export type FilePublication = {
  projectId: string;
  path: string;
  expectedVersion: number;
  fileId?: string;
  previewUrl?: string;
};
type SignedUpload = { url: string; method: 'PUT'; headers: Record<string, string> };
type UploadOffer<T> = { uploadId: string; upload: SignedUpload } | { uploadId: string; published: T };

async function fileChecksum(file: File, signal: AbortSignal, progress: (value: UploadProgress) => void) {
  const { Sha256 } = await import('@aws-crypto/sha256-js');
  const hash = new Sha256();
  const chunkBytes = 1024 * 1024;
  let lastPercent = -1;
  for (let offset = 0; offset < file.size; offset += chunkBytes) {
    signal.throwIfAborted();
    const part = await file.slice(offset, offset + chunkBytes).arrayBuffer();
    signal.throwIfAborted();
    hash.update(new Uint8Array(part));
    const percent = Math.floor(100 * (offset + part.byteLength) / file.size);
    if (percent !== lastPercent) progress({ phase: 'checking', percent });
    lastPercent = percent;
  }
  return Array.from(hash.digestSync(), byte => byte.toString(16).padStart(2, '0')).join('');
}

function transfer(file: File, offer: SignedUpload, signal: AbortSignal, progress: (value: UploadProgress) => void) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open(offer.method, offer.url);
    xhr.withCredentials = false;
    for (const [name, value] of Object.entries(offer.headers)) {
      // The browser derives Content-Length from the original File.
      if (name.toLowerCase() !== 'content-length') xhr.setRequestHeader(name, value);
    }
    xhr.upload.onprogress = event => {
      const percent = Math.min(100, Math.floor(100 * event.loaded / file.size));
      progress({ phase: 'uploading', percent });
    };
    xhr.onload = () => {
      // A retry of an immutable upload can find the first PUT already succeeded.
      // Connect verifies the stored checksum and length before publishing either way.
      if ((xhr.status >= 200 && xhr.status < 300) || xhr.status === 412) resolve();
      else reject(new Error('File storage rejected the transfer. Retry the upload.'));
    };
    xhr.onerror = () => reject(new Error('The transfer was interrupted. Check your connection and retry.'));
    xhr.onabort = () => reject(new DOMException('Upload canceled.', 'AbortError'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    try {
      xhr.send(file);
    } catch (error) {
      signal.removeEventListener('abort', abort);
      reject(error);
    }
  });
}

export async function publishLargeFile<T>(
  file: File,
  publication: FilePublication,
  attempt: UploadAttempt,
  signal: AbortSignal,
  progress: (value: UploadProgress) => void
): Promise<T> {
  if (!attempt.sha256) {
    progress({ phase: 'checking', percent: 0 });
    attempt.sha256 = await fileChecksum(file, signal, progress);
  }
  signal.throwIfAborted();
  progress({ phase: 'authorizing' });
  const result = await new Promise<UploadOffer<T>>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    const begin = post<UploadOffer<T>>('upload-begin', {
      ...publication, requestId: attempt.requestId, byteCount: file.size, sha256: attempt.sha256
    });
    begin.then(offer => {
      // A cancel can arrive before Connect returns a reservation to release.
      if (signal.aborted && !('published' in offer)) cancelReservation(publication.projectId, offer);
      else resolve(offer);
    }, reject).finally(() => signal.removeEventListener('abort', abort));
  });
  if (attempt.uploadId !== result.uploadId) attempt.uploaded = false;
  attempt.uploadId = result.uploadId;
  if ('published' in result) return result.published;
  signal.throwIfAborted();
  if (!attempt.uploaded) {
    progress({ phase: 'uploading', percent: 0 });
    await transfer(file, result.upload, signal, progress);
    attempt.uploaded = true;
  }
  signal.throwIfAborted();
  progress({ phase: 'publishing' });
  return post<T>('upload-complete', { projectId: publication.projectId, uploadId: result.uploadId });
}

export function cancelReservation(projectId: string, attempt?: { uploadId?: string } | null) {
  if (attempt?.uploadId) {
    // Connect also expires abandoned reservations when the browser cannot reach it.
    void post('upload-cancel', { projectId, uploadId: attempt.uploadId }).catch(() => {});
  }
}
