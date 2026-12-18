import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { runGit } from '@zana-ai/zcc-host-workspace';

/** Never send raw remotes, userinfo, query parameters or local paths to the server. */
export function checkoutOrigin(raw: string): string | null {
  if (!raw || raw.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(raw)) return null;
  const scp = raw.match(/^(?:[^/@:]+@)?([a-z0-9.-]+):([^/].*)$/i);
  try {
    const url = new URL(scp ? 'ssh://' + scp[1] + '/' + scp[2] : raw);
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol) || !/^[a-z0-9.-]+$/.test(url.hostname.toLowerCase())) return null;
    const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
    if (!/^\/[\w.~-]+(?:\/[\w.~-]+)*$/.test(path)) return null;
    const port = url.protocol === 'ssh:' && url.port === '22' ? '' : url.port;
    const value = url.hostname.toLowerCase() + (port ? ':' + port : '') + path;
    return value.length <= 1024 ? value : null;
  } catch { return null; }
}

export async function checkoutIdentity(path: string, stat: BigIntStats) {
  // Only inspect the checkout's own config. A parent repository's origin cannot vouch for a subfolder.
  const options = { allowFail: true, timeoutMs: 3000, maxBuffer: 8192 };
  const top = await runGit(path, ['rev-parse', '--show-toplevel'], options);
  let remote = '';
  if (top.code === 0 && top.stdout.trimEnd() === path) {
    const config = await runGit(path, ['config', '--local', '--no-includes', '--get-all', 'remote.origin.url'], options);
    if (config.code !== 0 && config.code !== 1) throw new Error('Cannot inspect Git config');
    remote = config.stdout.replace(/\r?\n$/, '');
  } else if (top.code !== 0 && top.code !== 128) {
    throw new Error('Cannot inspect Git repository');
  }
  const origin = checkoutOrigin(remote);
  const fingerprint = createHash('sha256').update(JSON.stringify([
    String(stat.dev), String(stat.ino), String(stat.birthtimeNs), origin ?? remote
  ])).digest('hex');
  return { origin, fingerprint };
}
