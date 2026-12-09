/**
 * Keep lockfile `resolved` URLs on a public package registry.
 *
 * A developer machine configured with a private package mirror makes npm write
 * that mirror's tarball URLs into `package-lock.json`, and npm then keeps those
 * URLs for every package already locked. The lockfile is published with the
 * repo, so it must only name public hosts. Imports nothing outside Node: the
 * Dependabot sync job runs it before any `node_modules` exist.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';

export const PUBLIC_REGISTRY = 'https://registry.npmjs.org/';

/** Hosts a lockfile may resolve packages from (git dependencies resolve to GitHub). */
export const ALLOWED_RESOLVED_HOSTS = ['registry.npmjs.org', 'github.com', 'codeload.github.com'];

function hostOf(resolved) {
  try {
    return new URL(resolved).hostname;
  } catch {
    return '';
  }
}

/** Whether a `resolved` value is a public registry/git URL (non-URL values such as file: links are not network sources). */
export function isAllowedResolved(resolved) {
  if (typeof resolved !== 'string' || !/^[a-z+]+:\/\//iu.test(resolved)) return true;
  const host = hostOf(resolved);
  return ALLOWED_RESOLVED_HOSTS.includes(host);
}

/**
 * Lockfile entries whose `resolved` URL is not on an allowed public host.
 * Reports the package key only, never the host, so a failing run does not
 * copy a private hostname into logs or PR comments.
 */
export function findNonPublicResolved(lock) {
  const bad = [];
  for (const [key, entry] of Object.entries(lock?.packages ?? {})) {
    if (!isAllowedResolved(entry?.resolved)) bad.push(key || '(root)');
  }
  return bad;
}

/** npm package name for a lockfile `packages` key such as `node_modules/a/node_modules/@s/b`. */
function packageNameFromKey(key) {
  const marker = 'node_modules/';
  const at = key.lastIndexOf(marker);
  return at === -1 ? '' : key.slice(at + marker.length);
}

/** Public tarball URL for a package whose `resolved` ends in `<name>/-/<file>.tgz`, or null when it cannot be derived. */
export function publicTarballUrl(key, resolved) {
  const name = packageNameFromKey(key);
  const file = typeof resolved === 'string' ? resolved.split('/').pop() : '';
  if (!name || !file || !file.endsWith('.tgz')) return null;
  return `${PUBLIC_REGISTRY}${name}/-/${file}`;
}

/** Rewrite non-public `resolved` URLs to the public registry. Returns the number rewritten; `integrity` is never touched. */
export function normalizeLockResolved(lock) {
  let rewritten = 0;
  for (const [key, entry] of Object.entries(lock?.packages ?? {})) {
    if (!entry || isAllowedResolved(entry.resolved)) continue;
    const url = publicTarballUrl(key, entry.resolved);
    if (url) {
      entry.resolved = url;
      rewritten += 1;
    }
  }
  return rewritten;
}

/** Normalize a package-lock.json on disk in place. A missing file is a no-op. */
export function normalizeLockfileRegistry(path) {
  if (!existsSync(path)) return 0;
  const raw = readFileSync(path, 'utf8');
  const lock = JSON.parse(raw);
  const rewritten = normalizeLockResolved(lock);
  if (rewritten > 0) {
    const indent = /^\{\n( +)"/u.exec(raw)?.[1].length ?? 2;
    writeFileSync(path, `${JSON.stringify(lock, null, indent)}${raw.endsWith('\n') ? '\n' : ''}`);
  }
  return rewritten;
}

/**
 * Environment for lockfile-writing commands: public registry, and no user or
 * global npmrc, so a developer's private mirror cannot leak into new entries.
 */
export function publicRegistryEnv(env = process.env) {
  return { ...env, npm_config_registry: PUBLIC_REGISTRY, npm_config_userconfig: devNull, npm_config_globalconfig: devNull };
}
