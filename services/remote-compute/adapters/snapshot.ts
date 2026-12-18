import { createHash } from 'node:crypto';
import { z } from 'zod';
import { source } from './source.js';

const limit = 16 * 1024 * 1024;

export function githubSnapshot(repository: string, ref: string, token: string, transport = fetch) {
  source.repository.parse(repository);
  z.string().regex(/^[a-f0-9]{40}$/).parse(ref);
  if (!token) throw new Error('Missing private source account');
  const locate = async (signal: AbortSignal) => {
    const response = await transport(`https://api.github.com/repos/${repository}/tarball/${ref}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' }, redirect: 'manual', signal
    });
    await response.body?.cancel();
    if (response.status !== 302) throw new Error('Repository snapshot unavailable');
    const url = new URL(response.headers.get('location') ?? '');
    if (url.origin !== 'https://codeload.github.com' || url.username || url.password || url.hash ||
        !['legacy.tar.gz', 'tar.gz'].some(format => url.pathname.toLowerCase() === `/${repository.toLowerCase()}/${format}/${ref}`)) {
      throw new Error('Unexpected archive destination');
    }
    return url;
  };
  return {
    async check(signal: AbortSignal) {
      const response = await transport(await locate(signal), { method: 'HEAD', redirect: 'error', signal });
      await response.body?.cancel();
      if (response.status !== 200 || Number(response.headers.get('content-length')) > limit) throw new Error('Snapshot not accessible');
    },
    async download(signal: AbortSignal) {
      const response = await transport(await locate(signal), { redirect: 'error', signal });
      if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel();
        throw new Error('Source archive unavailable or oversized');
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = response.body.getReader();
      try {
        for (;;) {
          const item = await reader.read();
          if (item.done) break;
          size += item.value.length;
          if (size > limit) throw new Error('Source archive too large');
          chunks.push(item.value);
        }
      } finally { await reader.cancel(); }
      const bytes = Buffer.concat(chunks);
      if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new Error('Expected compressed snapshot');
      return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
  };
}
