/**
 * Keep lockfile `resolved` URLs on a public package registry.
 *
 * A developer machine configured with a private package mirror makes npm write
 * that mirror's tarball URLs into `package-lock.json`, and npm then keeps those
 * URLs for every package already locked. The lockfile is published with the
 * repo, so it must only name public hosts. Imports nothing outside Node: the
 * Dependabot sync job runs it before any `node_modules` exist.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';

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

/**
 * Registry package name encoded in a tarball URL: the one or two (scoped)
 * path segments before `/-/`. Read from the URL, not the lockfile key, because
 * an npm alias key (`node_modules/string-width-cjs`) differs from the package.
 */
function packageNameFromTarball(resolved) {
  let pathname;
  try {
    pathname = new URL(resolved).pathname;
  } catch {
    return '';
  }
  const at = pathname.lastIndexOf('/-/');
  if (at === -1 || !pathname.endsWith('.tgz')) return '';
  const segments = pathname.slice(0, at).split('/').filter(Boolean);
  const last = segments.pop();
  if (!last) return '';
  return segments.at(-1)?.startsWith('@') ? `${segments.pop()}/${last}` : last;
}

/** Public tarball URL for a package whose `resolved` ends in `<name>/-/<file>.tgz`, or null when it cannot be derived. */
export function publicTarballUrl(entry) {
  const resolved = entry?.resolved;
  const name = packageNameFromTarball(resolved);
  const file = typeof resolved === 'string' ? resolved.split('/').pop() : '';
  if (!name || !file) return null;
  return `${PUBLIC_REGISTRY}${name}/-/${file}`;
}

/**
 * Package keys in a parsed pnpm-lock.yaml whose `resolution.tarball` is off the
 * public allowlist. Takes decoded YAML, so quoted scalars are checked as the
 * URLs they are. Reports keys only, never the host.
 */
export function findNonPublicPnpmTarballs(lock) {
  return Object.entries(lock?.packages ?? {})
    .filter(([, entry]) => typeof entry?.resolution?.tarball === 'string' && !isAllowedResolved(entry.resolution.tarball))
    .map(([key]) => key);
}

/** Rewrite non-public `resolved` URLs to the public registry. Returns the number rewritten; `integrity` is never touched. */
export function normalizeLockResolved(lock) {
  let rewritten = 0;
  for (const entry of Object.values(lock?.packages ?? {})) {
    if (!entry || isAllowedResolved(entry.resolved)) continue;
    const url = publicTarballUrl(entry);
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
 * `configDir` must be a directory this process owns (see `withPublicRegistryEnv`).
 */
export function publicRegistryEnv(env = process.env, configDir = tmpdir()) {
  // npm refuses to load the same file as both the user and the global config, so the two paths differ.
  // A path that does not exist is read as an empty config.
  const noGlobalConfig = join(configDir, 'no-global-npmrc');
  return { ...env, npm_config_registry: PUBLIC_REGISTRY, npm_config_userconfig: devNull, npm_config_globalconfig: noGlobalConfig };
}

/**
 * Run `fn` with a `publicRegistryEnv` whose missing global config lives in a private
 * (0o700) temp directory, so no other process can plant settings at that path. The
 * directory is removed afterwards.
 */
export function withPublicRegistryEnv(env, fn) {
  const configDir = mkdtempSync(join(tmpdir(), 'zana-npm-'));
  try {
    return fn(publicRegistryEnv(env, configDir));
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}
