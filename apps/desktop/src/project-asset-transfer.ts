import { openAsBlob, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AssetDirectory } from '@zana-ai/zcc-desktop-contract';

import { checkAssetSize } from '@zana-ai/zcc-control/project-assets';
export { checkAssetSize, publishAsset } from '@zana-ai/zcc-control/project-assets';

/** Take one bounded snapshot of the same bytes that the thread preview can download. */
export async function withThreadAsset(
  response: Response,
  limits: AssetDirectory['uploadLimits'],
  signal: AbortSignal,
  publish: (blob: Blob) => Promise<unknown>
) {
  const size = Number(response.headers.get('content-length'));
  try {
    if (!response.ok || !response.body || !response.headers.has('content-length'))
      throw new Error('Could not read the selected thread file.');
    checkAssetSize(size, limits);
  } catch (error) {
    await response.body?.cancel();
    throw error;
  }
  const dir = await mkdtemp(join(tmpdir(), 'zcc-project-asset-'));
  try {
    const file = join(dir, 'file');
    const reader = response.body!.getReader();
    async function* chunks() {
      let total = 0;
      try {
        while (true) {
          signal.throwIfAborted();
          const chunk = await reader.read();
          if (chunk.done) break;
          total += chunk.value.byteLength;
          if (total > size) throw new Error('File size changed during publication.');
          yield chunk.value;
        }
        if (total !== size) throw new Error('The transfer was interrupted.');
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
    await pipeline(Readable.from(chunks()), createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
    await publish(await openAsBlob(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
