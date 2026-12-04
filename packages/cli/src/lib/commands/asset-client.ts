import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PublishedAsset } from '@zana-ai/zcc-control/project-assets';

export class AssetApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string
  ) {
    super(message);
  }
}

export function assetClient(fetchImpl = fetch) {
  const token = process.env.ZCC_ASSET_TOKEN;
  if (!token || !/^zpa_[\w-]{43}$/.test(token))
    throw new AssetApiError(401, 'Set ZCC_ASSET_TOKEN from Project access → Agent access.');
  const origin = new URL(process.env.ZCC_ASSET_ORIGIN || 'https://zana-ide.com');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (
    (origin.protocol !== 'https:' && !(loopback && origin.protocol === 'http:')) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  ) {
    throw new Error('ZCC_ASSET_ORIGIN must be a trusted HTTPS origin (HTTP is supported on loopback).');
  }
  const signal = AbortSignal.timeout(20 * 60_000);
  async function response(action: string, params: Record<string, string> = {}, body?: unknown) {
    const url = new URL('/api/connect/collaboration/' + action + '/', origin);
    url.search = new URLSearchParams(params).toString();
    const res = await fetchImpl(url, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: action === 'download' ? signal : AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      headers: {
        authorization: 'Bearer ' + token,
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    if (!res.ok) {
      const problem = (await res.json().catch(() => ({}))) as { error?: string };
      const code =
        typeof problem.error === 'string' && /^[a-z_]{1,64}$/.test(problem.error)
          ? problem.error
          : 'request_failed';
      throw new AssetApiError(res.status, code + ' (HTTP ' + res.status + ')', code);
    }
    return res;
  }
  return {
    signal,
    response,
    localDevelopment: loopback && origin.protocol === 'http:',
    async request<T>(action: string, params?: Record<string, string>, body?: unknown): Promise<T> {
      return (await response(action, params, body)).json() as Promise<T>;
    }
  };
}

export type AssetClient = ReturnType<typeof assetClient>;
export type AssetDetails = PublishedAsset & {
  latestVersion: number;
  sha256: string;
  authorId: string;
  versions: number[];
};

// Pin the version before downloading. Make the destination visible only after verifying every byte.
export async function downloadAsset(client: AssetClient, file: AssetDetails, output: string) {
  const target = resolve(output);
  const dir = await mkdtemp(join(dirname(target), '.zcc-asset-'));
  try {
    const response = await client.response('download', { fileId: file.id, version: String(file.version) });
    if (!response.body) throw new Error('Connect returned an empty download response.');
    const hash = createHash('sha256');
    let size = 0;
    const temp = join(dir, 'download');
    const reader = response.body.getReader();
    async function* chunks() {
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > file.byteCount) throw new Error('Download exceeded its recorded size.');
          hash.update(next.value);
          yield next.value;
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
    await pipeline(Readable.from(chunks()), createWriteStream(temp, { flags: 'wx', mode: 0o600 }), {
      signal: client.signal
    });
    if (size !== file.byteCount || hash.digest('hex') !== file.sha256)
      throw new Error('Download failed its size or checksum check.');
    await link(temp, target);
    return { id: file.id, version: file.version, byteCount: size, sha256: file.sha256, output: target };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
