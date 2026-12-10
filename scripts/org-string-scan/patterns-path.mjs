/**
 * Locates and vets the external org-string pattern file. The file must live
 * outside the checkout, so the repo only carries the mechanism. Messages are
 * fixed strings; no pattern text and no file content ever leaves this module.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from 'node:path';
import { parsePatterns } from './matcher.mjs';

export const ENV_VAR = 'ZANA_ORG_SCAN_PATTERNS';
export const FILE_NAME = 'org-scan-patterns.txt';
export const MAX_FILE_BYTES = 1024 * 1024;

export function resolvePatternsPath({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  if (env[ENV_VAR]) return { path: resolve(env[ENV_VAR]), source: 'env' };
  if (env.XDG_CONFIG_HOME) return { path: resolve(env.XDG_CONFIG_HOME, 'zana', FILE_NAME), source: 'xdg' };
  if (platform === 'win32' && env.APPDATA) return { path: resolve(env.APPDATA, 'zana', FILE_NAME), source: 'appdata' };
  return { path: resolve(home, '.config', 'zana', FILE_NAME), source: 'default' };
}

export function isInside(child, parent, { caseInsensitive = false } = {}) {
  const fold = (value) => (caseInsensitive ? value.toLowerCase() : value);
  const rel = relative(fold(parent), fold(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** realpath of the file, or of its nearest existing ancestor plus the missing tail. */
export function realpathLoose(path, realpath = realpathSync) {
  try { return realpath(path); } catch { /* fall through to the parent */ }
  const parent = dirname(path);
  if (parent === path) return path;
  return join(realpathLoose(parent, realpath), basename(path));
}

/** POSIX only. Returns { refuse, warn } from a stat result. */
export function checkPermissions(stat, { platform = process.platform, uid = process.getuid?.() } = {}) {
  if (platform === 'win32') return { refuse: false, warn: false };
  if (uid !== undefined && stat.uid !== uid) return { refuse: true, warn: false };
  if ((stat.mode & 0o022) !== 0) return { refuse: true, warn: false };
  return { refuse: false, warn: (stat.mode & 0o044) !== 0 };
}

/** True when a directory lets group/others rename or replace entries (and is not sticky). */
export function isUnsafeDirectory(stat, { platform = process.platform } = {}) {
  if (platform === 'win32') return false;
  return (stat.mode & 0o022) !== 0 && (stat.mode & 0o1000) === 0;
}

/** Opens without blocking on a FIFO and returns { fd, info } from the descriptor itself. */
function openRegular(path, { open, fstat, platform }) {
  const flags = constants.O_RDONLY | (platform === 'win32' ? 0 : constants.O_NONBLOCK);
  const fd = open(path, flags);
  try {
    return { fd, info: fstat(fd) };
  } catch (cause) {
    try { closeSync(fd); } catch { /* ignore */ }
    throw cause;
  }
}

/**
 * Resolves, vets and parses the pattern file.
 * state: 'absent' | 'empty' | 'refused' | 'invalid' | 'ok'
 *   empty: the file exists but holds no content or ident patterns.
 *   invalid: `errors` lists line numbers; `reason: 'too-large'` has no lines.
 * `roots()` returns checkout/git-dir paths; `isTracked(path)` asks git. Both are
 * only called once the file exists, so an absent file costs no git work.
 * The raw file text is on a non-enumerable `text` property, for the worker
 * launcher only; it never appears in JSON, spreads or inspection output.
 * Only regular files are read: a FIFO, device or directory is refused unread,
 * and ownership, mode and size are checked on the opened descriptor.
 */
export async function loadPatternFile({
  env = process.env, platform = process.platform, home, roots = async () => [], isTracked = async () => false,
  open = openSync, fstat = fstatSync, read = (fd) => readFileSync(fd, 'utf8'), stat = lstatSync, follow = statSync, realpath = realpathSync,
} = {}) {
  const { path, source } = resolvePatternsPath({ env, platform, home });
  const base = { source, warnings: [] };
  let info;
  try {
    info = stat(path);
  } catch (cause) {
    return cause?.code === 'ENOENT' || cause?.code === 'ENOTDIR' ? { ...base, state: 'absent' } : { ...base, state: 'refused', reason: 'unreadable' };
  }
  const real = realpathLoose(path, realpath);
  // lstat on a symlink reports the link; vet the target for type, ownership and mode.
  const target = info.isSymbolicLink?.() ? (() => { try { return follow(real); } catch { return null; } })() : info;
  if (!target) return { ...base, state: 'refused', reason: 'unreadable' };
  if (!target.isFile()) return { ...base, state: 'refused', reason: 'not-regular-file' };
  const perms = checkPermissions(target, { platform });
  if (perms.refuse) return { ...base, state: 'refused', reason: 'unsafe-permissions' };
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  const checkout = [];
  for (const root of await roots()) checkout.push(root, realpathLoose(root, realpath));
  const inside = checkout.some((root) => isInside(path, root, { caseInsensitive }) || isInside(real, root, { caseInsensitive }));
  if (inside) return { ...base, state: 'refused', reason: (await isTracked(path)) ? 'tracked' : 'in-repo' };
  let text;
  let fd;
  try {
    const opened = openRegular(real, { open, fstat, platform });
    fd = opened.fd;
    // The descriptor is authoritative: re-check everything that could have changed since lstat.
    if (!opened.info.isFile()) return { ...base, state: 'refused', reason: 'not-regular-file' };
    const final = checkPermissions(opened.info, { platform });
    if (final.refuse) return { ...base, state: 'refused', reason: 'unsafe-permissions' };
    if (final.warn) base.warnings.push('group-or-other-readable');
    if (opened.info.size > MAX_FILE_BYTES) return { ...base, state: 'invalid', reason: 'too-large', errors: [] };
    text = read(fd);
  } catch {
    return { ...base, state: 'refused', reason: 'unreadable' };
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
  const parentDir = dirname(real);
  try {
    if (isUnsafeDirectory(follow(parentDir), { platform })) { base.warnings.push('parent-dir-writable'); base.parentDir = parentDir; }
  } catch { /* an unreadable parent is not worth failing for */ }
  const parsed = parsePatterns(text);
  if (!parsed.ok) return { ...base, state: 'invalid', errors: parsed.errors };
  const out = { ...base, state: parsed.patterns.length + parsed.ident.length === 0 ? 'empty' : 'ok' };
  if (out.state === 'ok') {
    out.parsed = parsed;
    Object.defineProperty(out, 'text', { value: text, enumerable: false });
  }
  return out;
}
