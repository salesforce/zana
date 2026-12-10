/**
 * Git-facing scanners for the org-string scan: the push-range scanner (added
 * lines, messages, identities, paths), the tree scanners (HEAD or tracked
 * worktree files) and a worker-thread wrapper that enforces a hard time
 * budget. Plain `spawn` with streamed output; git stderr is never read, and
 * no matched value, pattern or git output is ever returned or printed.
 * Results carry locations only: { sha?, path?, line?, kind }.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { isAllowedPath, lineMatches, parsePatterns, scanText } from './matcher.mjs';
import { loadPatternFile } from './patterns-path.mjs';

export const FAILURES = Object.freeze({
  'git-error': 'a git command failed',
  timeout: 'matching exceeded its time budget',
  internal: 'unexpected scanner error',
});

export class ScanFailure extends Error {
  constructor(code) {
    super(FAILURES[code] ?? FAILURES.internal);
    this.code = code;
  }
}

const ZERO_OID = /^0+$/;
// Framing markers carry a per-run random nonce, so blob content (scanned with --text) cannot forge them.
const newNonce = () => randomBytes(12).toString('hex');
const startMarker = (nonce) => `\0\x01C${nonce}\0`;
const endMarker = (nonce) => `\0\x01E${nonce}\0`;
const logFormat = (nonce) => `--format=%x00%x01C${nonce}%x00%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B%x00%x01E${nonce}%x00`;
// Pinned so user or repo diff configuration cannot change what is scanned.
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '-U0', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/', '--root', '--cc', '--text', '--no-show-signature'];

function intEnv(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function readCaps(env = process.env) {
  return {
    maxCommits: intEnv(env.ZANA_ORG_SCAN_MAX_COMMITS, 500),
    maxMs: intEnv(env.ZANA_ORG_SCAN_MAX_MS, 20_000),
    timeoutMs: intEnv(env.ZANA_ORG_SCAN_TIMEOUT_MS, 30_000),
    maxFileBytes: intEnv(env.ZANA_ORG_SCAN_MAX_FILE_BYTES, 1024 * 1024),
    maxFiles: intEnv(env.ZANA_ORG_SCAN_MAX_FILES, 100_000),
  };
}

/* ---------------------------------------------------------------- git ---- */

function gitEnv() {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
}

/**
 * Streams git stdout to `onChunk` (return true to stop early). Resolves with
 * { code, stopped }. stderr is discarded unread.
 */
export function streamGit(args, { cwd, input, onChunk, encoding = 'utf8' } = {}) {
  return new Promise((resolvePromise, reject) => {
    let settled = false;
    let stopped = false;
    const child = spawn('git', ['--no-replace-objects', ...args], { cwd, env: gitEnv(), stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'] });
    const done = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    // In a worker, tell the parent which children exist so a timeout can kill them.
    if (!isMainThread && parentPort && child.pid) parentPort.postMessage({ zanaChild: child.pid, up: true });
    if (encoding) child.stdout.setEncoding(encoding);
    child.stdout.on('data', (chunk) => {
      if (stopped) return;
      try {
        if (onChunk?.(chunk)) { stopped = true; child.kill('SIGTERM'); }
      } catch (cause) {
        stopped = true;
        child.kill('SIGTERM');
        done(reject, cause);
      }
    });
    child.on('error', () => done(reject, new ScanFailure('git-error')));
    child.on('close', (code) => {
      if (!isMainThread && parentPort && child.pid) parentPort.postMessage({ zanaChild: child.pid, up: false });
      done(resolvePromise, { code, stopped });
    });
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

export async function gitText(cwd, args, input) {
  let out = '';
  const { code } = await streamGit(args, { cwd, input, onChunk: (chunk) => { out += chunk; } });
  return { code, out };
}

async function gitOkText(cwd, args, input) {
  const { code, out } = await gitText(cwd, args, input);
  if (code !== 0) throw new ScanFailure('git-error');
  return out;
}

export async function repoRoots(cwd) {
  const { code, out } = await gitText(cwd, ['rev-parse', '--show-toplevel', '--git-common-dir']).catch(() => ({ code: 1, out: '' }));
  if (code !== 0) return [];
  const [top, common] = out.split('\n');
  const roots = [];
  if (top) roots.push(resolve(cwd, top));
  if (common) {
    const commonDir = resolve(cwd, common);
    roots.push(commonDir);
    if (basename(commonDir) === '.git') roots.push(dirname(commonDir));
  }
  return roots;
}

export async function isTrackedByGit(cwd, path) {
  const { code } = await gitText(cwd, ['ls-files', '--error-unmatch', '--', path]);
  return code === 0;
}

export function loadForCwd(cwd, env = process.env, overrides = {}) {
  return loadPatternFile({ env, roots: () => repoRoots(cwd), isTracked: (path) => isTrackedByGit(cwd, path), ...overrides });
}

/* ------------------------------------------------------- patch parsing --- */

const C_ESCAPES = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, '"': 34 };

/** Index just past the closing quote of a C-quoted token starting at `start`, or -1. */
function quotedEnd(text, start) {
  for (let i = start + 1; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === '"') return i + 1;
  }
  return -1;
}

/** Decodes a git C-quoted string (escapes and octal bytes) to UTF-8 text. */
export function cUnquote(token) {
  const body = token.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (char !== '\\') {
      // Encode the whole unescaped run so surrogate pairs (non-BMP characters) stay intact.
      const stop = body.indexOf('\\', i);
      const run = body.slice(i, stop < 0 ? body.length : stop);
      bytes.push(...Buffer.from(run, 'utf8'));
      i += run.length - 1;
      continue;
    }
    const next = body[i + 1];
    if (next !== undefined && /[0-7]/.test(next)) {
      const octal = /^[0-7]{1,3}/.exec(body.slice(i + 1))[0];
      bytes.push(Number.parseInt(octal, 8) & 0xff);
      i += octal.length;
    } else if (next !== undefined && next in C_ESCAPES) { bytes.push(C_ESCAPES[next]); i += 1; } else bytes.push(92);
  }
  return Buffer.from(bytes).toString('utf8');
}

/** A header path: C-quoted, or plain with git's trailing-tab disambiguator removed. */
function unquote(raw) {
  if (raw.startsWith('"')) {
    const end = quotedEnd(raw, 0);
    if (end > 0) return cUnquote(raw.slice(0, end));
  }
  return raw.replace(/\t.*$/, '');
}

/** Pulls the b-side path out of `diff --git a/X b/X`; null when it cannot be read safely. */
function diffGitPath(rest) {
  const quotedB = rest.indexOf(' "b/');
  if (quotedB >= 0 || rest.startsWith('"')) {
    const tail = quotedB >= 0 ? rest.slice(quotedB + 1) : rest.slice(quotedEnd(rest, 0) + 1);
    const path = unquote(tail);
    return path.startsWith('b/') ? path.slice(2) : null;
  }
  const half = (rest.length - 5) / 2;
  if (Number.isInteger(half) && half > 0 && rest === `a/${rest.slice(2, 2 + half)} b/${rest.slice(2, 2 + half)}`) return rest.slice(2, 2 + half);
  return null;
}

/** Line-oriented parser for `git log -p -U0 --cc` output belonging to one commit at a time. */
export function createPatchScanner(parsed, onMatch) {
  let pending = '';
  let path = null;
  let skipFile = false;
  let gitlink = false;
  let pathHit = false;
  let inHunk = false;
  let width = 1;
  let newLine = 0;
  let seen = new Set();
  // 1-based index of the file diff within the commit, in the order git emits them (same as diff-tree).
  let fileOrdinal = 0;
  let pathOrdinal = 0;

  // A path match is held until the file is known not to be a deletion (removing a bad name is the fix).
  let pendingPath = null;
  let deleted = false;
  const emitPending = () => {
    const held = pendingPath;
    pendingPath = null;
    if (!held || deleted || seen.has(held.path)) return;
    seen.add(held.path);
    onMatch({ path: held.path, line: 0, kind: 'path', pathOrdinal: held.ordinal }, held.sha);
  };
  const startFile = () => { emitPending(); deleted = false; path = null; skipFile = false; gitlink = false; pathHit = false; inHunk = false; };
  // `stripB` is true only for `+++ b/...` lines; other headers carry no prefix.
  const setPath = (cleaned, sha) => {
    if (!cleaned || cleaned === path) return;
    path = cleaned;
    pathOrdinal = fileOrdinal;
    skipFile = isAllowedPath(path, parsed.allowPaths);
    pathHit = !skipFile && lineMatches(path, parsed.patterns);
    pendingPath = pathHit ? { path, ordinal: pathOrdinal, sha } : null;
  };
  const stripB = (value) => (value.startsWith('b/') ? value.slice(2) : value);

  let sha = '';
  function feedLine(line) {
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
      startFile();
      fileOrdinal += 1;
      if (line.startsWith('diff --git ')) {
        const parsedPath = diffGitPath(line.slice(11));
        if (parsedPath) setPath(parsedPath, sha);
      } else setPath(unquote(line.slice(line.indexOf(' ', 7) + 1)), sha);
      return;
    }
    if (line.startsWith('@@')) {
      const header = /^(@{2,}) .* \+(\d+)(?:,\d+)? @@/.exec(line);
      if (!header) { inHunk = false; return; }
      emitPending();
      inHunk = true;
      width = header[1].length - 1;
      newLine = Number(header[2]);
      return;
    }
    if (!inHunk) {
      if (line.startsWith('+++ ')) { if (line === '+++ /dev/null') deleted = true; else setPath(stripB(unquote(line.slice(4))), sha); }
      else if (line.startsWith('deleted file mode ')) deleted = true;
      else if (line.startsWith('rename to ')) setPath(unquote(line.slice(10)), sha);
      else if (/^(?:index \S+ 160000|(?:new|old|deleted|new file) mode 160000)$/.test(line)) gitlink = true;
      return;
    }
    if (line.startsWith('\\')) return;
    const prefix = line.slice(0, width);
    if (prefix.includes('-')) return;
    const content = line.slice(width);
    const added = /^\++$/.test(prefix);
    if (added && !skipFile && !gitlink && path !== null) {
      if (lineMatches(content, parsed.patterns)) onMatch({ path, line: newLine, kind: 'content', ...(pathHit ? { pathMatched: true, pathOrdinal } : {}) }, sha);
    }
    newLine += 1;
  }

  const consume = (text) => {
    pending += text;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) feedLine(line);
  };
  return {
    begin(next) { flush(); emitPending(); sha = next; seen = new Set(); fileOrdinal = 0; pathOrdinal = 0; startFile(); },
    feed: consume,
    flush,
  };
  function flush() {
    if (pending) { const line = pending; pending = ''; feedLine(line); }
    emitPending();
  }
}

/** Length of the longest suffix of `text` that is a proper prefix of `marker`. */
function partialMarker(text, marker) {
  for (let k = Math.min(text.length, marker.length - 1); k > 0; k -= 1) if (text.endsWith(marker.slice(0, k))) return k;
  return 0;
}

/**
 * Splits the framed commit headers from patch text in one `git log` stream.
 * Only the full start marker ends patch text, so NULs inside diffed text
 * (for example under --text) are plain content. A marker split across chunks
 * is held back until it completes.
 */
export function createLogParser({ onCommit, onPatchText, onPatchEnd, nonce = '' }) {
  const HEADER_START = startMarker(nonce);
  const HEADER_END = endMarker(nonce);
  let buf = '';
  let state = 'patch';
  return {
    feed(chunk) {
      buf += chunk;
      for (;;) {
        if (state === 'patch') {
          const idx = buf.indexOf(HEADER_START);
          if (idx < 0) {
            const keep = partialMarker(buf, HEADER_START);
            if (buf.length > keep) onPatchText(buf.slice(0, buf.length - keep));
            buf = buf.slice(buf.length - keep);
            return;
          }
          onPatchText(buf.slice(0, idx));
          onPatchEnd();
          buf = buf.slice(idx);
          state = 'header';
        }
        const end = buf.indexOf(HEADER_END);
        if (end < 0) return;
        const head = buf.slice(0, end);
        buf = buf.slice(end + HEADER_END.length);
        state = 'patch';
        const [sha, an, ae, cn, ce, ...body] = head.slice(HEADER_START.length).split('\0');
        onCommit({ sha, an, ae, cn, ce, body: body.join('\0') });
      }
    },
    /** `truncated` is true when the stream was stopped early on purpose; otherwise an unfinished header fails closed. */
    end(truncated = false) {
      if (state === 'header' && !truncated) throw new ScanFailure('git-error');
      if (state === 'patch' && buf) { onPatchText(buf); buf = ''; }
      onPatchEnd();
    },
  };
}

/* ----------------------------------------------------------- commits ----- */

const short = (sha) => sha.slice(0, 12);
const MAX_TAG_DEPTH = 10;
const FALLBACK_REF = 'refs/remotes/origin/main';

async function streamLog(cwd, oids, { patch, parsed, caps, startedAt, result }) {
  if (!oids.length) return;
  const scanner = createPatchScanner(parsed, (match, sha) => result.matches.push({ sha: short(sha), ...match }));
  const nonce = newNonce();
  const parser = createLogParser({
    nonce,
    onCommit({ sha, an, ae, cn, ce, body }) {
      scanner.begin(sha);
      result.commits += 1;
      if (scanText(body, parsed.patterns).length) result.matches.push({ sha: short(sha), kind: 'message' });
      if (lineMatches(`${an} <${ae}>`, parsed.ident)) result.matches.push({ sha: short(sha), kind: 'author' });
      if (lineMatches(`${cn} <${ce}>`, parsed.ident)) result.matches.push({ sha: short(sha), kind: 'committer' });
    },
    onPatchText: scanner.feed,
    onPatchEnd: scanner.flush,
  });
  const args = ['-c', 'core.quotepath=off', '-c', 'diff.renames=true', 'log', '--stdin', '--no-walk=unsorted', logFormat(nonce), ...(patch ? DIFF_FLAGS.concat(['-p']) : ['-s'])];
  const { code, stopped } = await streamGit(args, {
    cwd, input: `${oids.join('\n')}\n`,
    onChunk: (chunk) => { parser.feed(chunk); return Date.now() - startedAt > caps.maxMs; },
  });
  if (stopped) result.warnings.add('time-cap');
  else if (code !== 0) throw new ScanFailure('git-error');
  parser.end(stopped);
}

/** Shallow boundary commits. Fails closed on any read error other than a missing file. */
async function shallowSet(cwd) {
  if ((await gitOkText(cwd, ['rev-parse', '--is-shallow-repository'])).trim() !== 'true') return new Set();
  const path = (await gitOkText(cwd, ['rev-parse', '--git-path', 'shallow'])).trim();
  try {
    return new Set(readFileSync(resolve(cwd, path), 'utf8').split('\n').filter(Boolean));
  } catch (cause) {
    if (cause?.code === 'ENOENT') return new Set();
    throw new ScanFailure('git-error');
  }
}

function newResult() {
  return { matches: [], warnings: new Set(), commits: 0 };
}

function finish(result) {
  const seen = new Set();
  const matches = result.matches.filter((m) => {
    const key = `${m.sha}|${m.kind}|${m.path}|${m.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { matches, warnings: [...result.warnings].sort(), commits: result.commits };
}

/** Scans commits reachable from `includes` and not from `excludes`. */
export async function scanCommits({ cwd, parsed, includes, excludes = [], caps = readCaps(), result = newResult() }) {
  const startedAt = Date.now();
  if (includes.length) {
    const args = ['rev-list', `--max-count=${caps.maxCommits + 1}`, ...includes, ...(excludes.length ? ['--not', ...excludes] : [])];
    let oids = (await gitOkText(cwd, args)).split('\n').filter(Boolean);
    if (oids.length > caps.maxCommits) { oids = oids.slice(0, caps.maxCommits); result.warnings.add('commit-cap'); }
    const shallow = await shallowSet(cwd);
    const boundary = oids.filter((oid) => shallow.has(oid));
    if (boundary.length) result.warnings.add('shallow');
    await streamLog(cwd, oids.filter((oid) => !shallow.has(oid)), { patch: true, parsed, caps, startedAt, result });
    await streamLog(cwd, boundary, { patch: false, parsed, caps, startedAt, result });
  }
  return finish(result);
}

async function remoteName(cwd, remote, remoteUrl) {
  const names = (await gitOkText(cwd, ['remote'])).split('\n').filter(Boolean);
  if (remote && names.includes(remote)) return remote;
  const wanted = [remote, remoteUrl].filter((value) => value && !names.includes(value));
  if (!wanted.length) return null;
  for (const line of (await gitOkText(cwd, ['remote', '-v'])).split('\n')) {
    const [name, rest] = line.split('\t');
    const url = rest?.replace(/ \((?:fetch|push)\)$/, '');
    if (name && url && wanted.includes(url)) return name;
  }
  return null;
}

/** Scans exactly what a push would add, from the pre-push tuple list. */
export async function scanPush({ cwd, parsed, tuples, remote, remoteUrl, caps = readCaps() }) {
  const live = tuples.filter((tuple) => !ZERO_OID.test(tuple.localOid));
  const result = newResult();
  if (!live.length) return { ...finish(result), scanned: false };
  const includes = new Set();
  for (const { localOid } of live) {
    // Walk every layer of a (possibly nested) annotated tag; scan each message.
    let oid = localOid;
    for (let depth = 0; ; depth += 1) {
      const type = (await gitOkText(cwd, ['cat-file', '-t', oid])).trim();
      if (type === 'commit') { includes.add(oid); break; }
      if (type !== 'tag' || depth >= MAX_TAG_DEPTH) { result.warnings.add('non-commit-ref'); break; }
      const tag = await gitOkText(cwd, ['cat-file', 'tag', oid]);
      const split = tag.indexOf('\n\n');
      if (split >= 0 && scanText(tag.slice(split + 2), parsed.patterns).length) result.matches.push({ sha: short(oid), kind: 'tag-message' });
      const target = /^object ([0-9a-f]+)$/m.exec(tag.slice(0, split >= 0 ? split : undefined));
      if (!target) throw new ScanFailure('git-error');
      oid = target[1];
    }
  }
  const excludes = [];
  let name = await remoteName(cwd, remote, remoteUrl);
  // A named remote with no tracking refs excludes nothing; treat it as unknown.
  if (name && !(await gitOkText(cwd, ['for-each-ref', '--count=1', '--format=%(refname)', `refs/remotes/${name}`])).trim()) name = null;
  if (name) excludes.push(`--remotes=${name}`);
  let fallback = !name;
  for (const { remoteOid } of live) {
    if (ZERO_OID.test(remoteOid)) continue;
    const { code } = await gitText(cwd, ['cat-file', '-e', `${remoteOid}^{commit}`]);
    if (code === 0) excludes.push(remoteOid); else fallback = true;
  }
  if (fallback && (await gitText(cwd, ['rev-parse', '--verify', '-q', `${FALLBACK_REF}^{commit}`])).code === 0) excludes.push(FALLBACK_REF);
  return { ...(await scanCommits({ cwd, parsed, includes: [...includes], excludes, caps, result })), scanned: true };
}

/** Scans an explicit `A..B` range (exclude A, include B). */
export async function scanRange({ cwd, parsed, range, caps = readCaps() }) {
  const [from, to] = range.includes('..') ? range.split('..') : ['', range];
  if (!to || range.includes('...') || from.startsWith('-') || to.startsWith('-')) throw new ScanFailure('git-error');
  return scanCommits({ cwd, parsed, includes: [to], excludes: from ? [from] : [], caps });
}

/* -------------------------------------------------------------- trees ---- */

const EXPECTED_SKIPS = new Set(['binary', 'lfs', 'symlink', 'submodule', 'missing']);

// Paths that matched a pattern, kept off the summary so they never cross the worker boundary twice.
const sensitivePaths = new WeakMap();
// Maps each matched path to its 1-based position in the listing (entry order only, never a hash).
const sensitiveFor = (summary) => {
  if (!sensitivePaths.has(summary)) sensitivePaths.set(summary, new Map());
  return sensitivePaths.get(summary);
};

/**
 * Path check shared by every tree scanner. Runs before any skip so a sensitive
 * name is found even when the file is too large, unreadable or a symlink.
 * Returns false for an allow-listed path (nothing else is checked for it).
 */
function checkPath(path, parsed, summary, ordinal) {
  if (isAllowedPath(path, parsed.allowPaths)) return false;
  if (lineMatches(path, parsed.patterns)) {
    sensitiveFor(summary).set(path, ordinal);
    summary.matches.push({ path, line: 0, kind: 'path', pathOrdinal: ordinal });
  }
  return true;
}

function scanContent(path, buffer, parsed, summary) {
  if (buffer.subarray(0, 8192).includes(0)) return skip(summary, path, 'binary');
  const text = buffer.toString('utf8');
  if (text.startsWith('version https://git-lfs.github.com/spec')) return skip(summary, path, 'lfs');
  const pathMatched = sensitiveFor(summary).has(path);
  const pathOrdinal = sensitiveFor(summary).get(path);
  for (const { line } of scanText(text, parsed.patterns)) summary.matches.push({ path, line, kind: 'content', ...(pathMatched ? { pathMatched, pathOrdinal } : {}) });
  summary.files += 1;
}

export function scanBlob(path, buffer, parsed, summary) {
  if (checkPath(path, parsed, summary)) scanContent(path, buffer, parsed, summary);
}

function skip(summary, path, reason) {
  summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1;
  if (!EXPECTED_SKIPS.has(reason)) summary.skippedFiles.push({ path, reason, ...(sensitiveFor(summary).has(path) ? { pathMatched: true, pathOrdinal: sensitiveFor(summary).get(path) } : {}) });
}

function newSummary() {
  return { matches: [], files: 0, skipped: {}, skippedFiles: [], warnings: [] };
}

function parseTreeEntries(text) {
  const entries = [];
  for (const record of text.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, oid] = record.slice(0, tab).split(' ');
    entries.push({ mode, type, oid, path: record.slice(tab + 1) });
  }
  return entries;
}

/** Incremental reader for `git cat-file --batch` output; skips oversized objects without buffering. */
export function createBatchReader(maxBytes, onObject) {
  let head = Buffer.alloc(0);
  let body = null;
  return {
    feed(chunk) {
      let data = chunk;
      while (data.length) {
        if (!body) {
          head = Buffer.concat([head, data]);
          const nl = head.indexOf(10);
          if (nl < 0) return;
          const fields = head.subarray(0, nl).toString('utf8').split(' ');
          data = head.subarray(nl + 1);
          head = Buffer.alloc(0);
          if (fields[1] === 'missing') { onObject(null, 'missing'); continue; }
          const size = Number(fields[2]);
          if (!Number.isInteger(size)) throw new ScanFailure('internal');
          body = { size, got: 0, chunks: [], keep: size <= maxBytes };
        }
        const need = body.size + 1 - body.got;
        const take = data.subarray(0, need);
        data = data.subarray(take.length);
        if (body.keep) body.chunks.push(take);
        body.got += take.length;
        if (body.got === body.size + 1) {
          if (body.keep) onObject(Buffer.concat(body.chunks).subarray(0, body.size));
          else onObject(null, 'too-large');
          body = null;
        }
      }
    },
  };
}

async function scanBlobsFromGit(cwd, entries, parsed, caps, summary) {
  for (let start = 0; start < entries.length; start += 200) {
    const chunk = entries.slice(start, start + 200);
    let index = 0;
    const reader = createBatchReader(caps.maxFileBytes, (buffer, reason) => {
      const entry = chunk[index];
      index += 1;
      if (!buffer) { skip(summary, entry.path, reason); return; }
      scanContent(entry.path, buffer, parsed, summary);
    });
    const { code } = await streamGit(['cat-file', '--batch'], { cwd, input: `${chunk.map((entry) => entry.oid).join('\n')}\n`, encoding: null, onChunk: (data) => { reader.feed(data); } });
    if (code !== 0 || index !== chunk.length) throw new ScanFailure('git-error');
    await new Promise((done) => setImmediate(done));
  }
}

function classifyEntries(entries, parsed, caps, summary) {
  const blobs = [];
  for (const [index, entry] of entries.entries()) {
    if (!checkPath(entry.path, parsed, summary, index + 1)) continue;
    if (entry.mode === '160000' || entry.mode === '120000') {
      skip(summary, entry.path, entry.mode === '160000' ? 'submodule' : 'symlink');
    } else if (blobs.length >= caps.maxFiles) skip(summary, entry.path, 'file-cap');
    else blobs.push(entry);
  }
  return blobs;
}

/** Scans every file in the HEAD commit's tree. */
export async function scanTree({ cwd, parsed, caps = readCaps() }) {
  const summary = newSummary();
  const head = await gitText(cwd, ['rev-parse', '--verify', '-q', 'HEAD']);
  if (head.code === 1) return summary;
  if (head.code !== 0) throw new ScanFailure('git-error');
  const listing = await gitOkText(cwd, ['ls-tree', '-r', '-z', 'HEAD']);
  const blobs = classifyEntries(parseTreeEntries(listing), parsed, caps, summary);
  await scanBlobsFromGit(cwd, blobs, parsed, caps, summary);
  return summary;
}

/** Scans tracked files as they are on disk, including uncommitted edits. */
export async function scanWorktree({ cwd, parsed, caps = readCaps() }) {
  const summary = newSummary();
  summary.warnings.push('reads-uncommitted');
  const listing = await gitOkText(cwd, ['ls-files', '-z']);
  const paths = listing.split('\0').filter(Boolean);
  let count = 0;
  for (const [index, path] of paths.entries()) {
    if (!checkPath(path, parsed, summary, index + 1)) continue;
    if (count >= caps.maxFiles) { skip(summary, path, 'file-cap'); continue; }
    count += 1;
    let info;
    try { info = lstatSync(resolve(cwd, path)); } catch { skip(summary, path, 'missing'); continue; }
    if (info.isSymbolicLink()) { skip(summary, path, 'symlink'); continue; }
    if (!info.isFile()) { skip(summary, path, 'submodule'); continue; }
    if (info.size > caps.maxFileBytes) { skip(summary, path, 'too-large'); continue; }
    let buffer;
    try { buffer = readFileSync(resolve(cwd, path)); } catch { skip(summary, path, 'unreadable'); continue; }
    scanContent(path, buffer, parsed, summary);
    if (count % 50 === 0) await new Promise((done) => setImmediate(done));
  }
  return summary;
}

/* ------------------------------------------------------------- worker ---- */

async function runTask(task) {
  const parsed = parsePatterns(task.patternsText);
  const base = { cwd: task.cwd, parsed, caps: task.caps };
  if (task.kind === 'push') return scanPush({ ...base, tuples: task.tuples, remote: task.remote, remoteUrl: task.remoteUrl });
  if (task.kind === 'range') return scanRange({ ...base, range: task.range });
  if (task.kind === 'tree') return scanTree(base);
  if (task.kind === 'worktree') return scanWorktree(base);
  throw new ScanFailure('internal');
}

const failureCode = (cause) => (cause instanceof ScanFailure ? cause.code : 'internal');

/**
 * Runs a scan task in a worker thread and terminates it when the budget
 * elapses, so a pathological regex cannot hang a push. Resolves to
 * { result } or { failure } where failure is a FAILURES key.
 */
export function runInWorker(task, { timeoutMs = readCaps().timeoutMs, workerUrl = new URL(import.meta.url) } = {}) {
  return new Promise((resolvePromise) => {
    let settled = false;
    const children = new Set();
    const worker = new Worker(fileURLToPath(workerUrl), { workerData: { zanaOrgScan: task } });
    // Terminating a worker does not stop the git processes it started; kill them.
    const killChildren = () => {
      for (const pid of children) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
      children.clear();
    };
    const end = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      killChildren();
      resolvePromise(value);
    };
    const timer = setTimeout(() => end({ failure: 'timeout' }), timeoutMs);
    worker.on('message', (message) => {
      if (message && typeof message.zanaChild === 'number') {
        if (message.up) children.add(message.zanaChild); else children.delete(message.zanaChild);
        return;
      }
      end(message);
    });
    worker.once('error', () => end({ failure: 'internal' }));
    worker.once('exit', () => end({ failure: 'internal' }));
  });
}

/** In-process equivalent of runInWorker, for tests and callers that need no timeout. */
export async function runInline(task) {
  try { return { result: await runTask(task) }; } catch (cause) { return { failure: failureCode(cause) }; }
}

if (!isMainThread && workerData?.zanaOrgScan) {
  parentPort.postMessage(await runInline(workerData.zanaOrgScan));
}
