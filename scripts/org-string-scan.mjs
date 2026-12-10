#!/usr/bin/env node
/**
 * Org-string scan CLI. Patterns come from a file outside the checkout (see
 * docs/org-string-scan.md); this tool never prints a matched value, a pattern
 * or git output, only locations.
 *
 *   --hook [remote [url]]   scan what a push adds; tuples on stdin (pre-push)
 *   --range <A..B>          scan commits in a range
 *   --tree                  scan every file in HEAD
 *   --worktree              scan tracked files as on disk (uncommitted content)
 *
 * Exit: 0 clean (or hook skipped), 1 matches, fail-closed error, or --tree /
 * --worktree outside a git repository, 2 nothing scanned (no or empty pattern
 * file), 3 files skipped in a tree scan (and no matches).
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FAILURES, gitText, loadForCwd, readCaps, runInWorker } from './org-string-scan/scanner.mjs';

const ZERO_OID = /^0+$/;
const DOC = 'docs/org-string-scan.md';
const WARNINGS = {
  'commit-cap': 'commit cap reached; older commits in the range were not scanned',
  'time-cap': 'time cap reached; the scan stopped early',
  shallow: 'shallow history; boundary commits were not scanned',
  'non-commit-ref': 'a pushed non-commit object was not scanned',
  'reads-uncommitted': 'this mode reads uncommitted content from disk',
};
const REFUSALS = {
  'in-repo': 'pattern file is inside the checkout',
  tracked: 'pattern file is tracked by git',
  'unsafe-permissions': 'pattern file is writable by others or not owned by you',
  unreadable: 'pattern file is not readable',
  'not-regular-file': 'pattern file is not a regular file',
};
const MAX_LISTED_LINES = 20;
const MAX_LISTED_SKIPS = 50;
const INTERNAL_FAILURE = 'org-string-scan: scan failed (internal); failing closed';

// C0/C1 controls, bidi controls and line/paragraph separators can hide or spoof output.
const clean = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '?');

// Position in the git listing, derived from entry order only; see the day-0 runbook.
const ordinalTag = ({ pathOrdinal }) => (Number.isInteger(pathOrdinal) && pathOrdinal > 0 ? ` #${pathOrdinal}` : '');

export function formatMatch(match, withSha) {
  const sha = withSha && match.sha ? `${match.sha} ` : '';
  // A matching path IS the matched value, so it is never echoed.
  if (match.kind === 'content') return `${sha}${match.pathMatched ? `(path matched${ordinalTag(match)})` : clean(match.path)}:${match.line}`;
  if (match.kind === 'path') return `${sha}(path${ordinalTag(match)})`;
  return `${sha}(${match.kind === 'tag-message' ? 'tag message' : match.kind})`;
}

function parseTuples(input) {
  const tuples = [];
  for (const line of String(input).split('\n')) {
    if (!line.trim()) continue;
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4) return null;
    tuples.push({ localRef: fields[0], localOid: fields[1], remoteRef: fields[2], remoteOid: fields[3] });
  }
  return tuples;
}

/** Loads and vets the pattern file. Returns { exit } to stop, or { loaded }. */
async function prepare({ cwd, env, hook, io, loader }) {
  const loaded = await loader(cwd, env);
  if (loaded.state === 'absent') {
    if (hook) {
      io.err(`org-string-scan: no pattern file; scan not performed (${DOC})`);
      return { exit: 0 };
    }
    io.err(`org-string-scan: NOTHING SCANNED: no pattern file (resolved via ${loaded.source}; see ${DOC})`);
    return { exit: 2 };
  }
  if (loaded.state === 'refused') {
    io.err(`org-string-scan: ${REFUSALS[loaded.reason] ?? 'pattern file refused'}; failing closed (${DOC})`);
    return { exit: 1 };
  }
  if (loaded.state === 'invalid') {
    if (loaded.reason === 'too-large') io.err(`org-string-scan: pattern file is too large; failing closed (${DOC})`);
    else {
      const lines = loaded.errors.map((e) => e.line);
      const more = lines.length > MAX_LISTED_LINES ? ` and ${lines.length - MAX_LISTED_LINES} more` : '';
      io.err(`org-string-scan: pattern file invalid at line ${lines.slice(0, MAX_LISTED_LINES).join(', ')}${more}; failing closed (${DOC})`);
    }
    return { exit: 1 };
  }
  if (loaded.state === 'empty') {
    if (hook) {
      io.err(`org-string-scan: pattern file has no patterns; scan not performed (${DOC})`);
      return { exit: 0 };
    }
    io.err(`org-string-scan: NOTHING SCANNED: pattern file has no patterns (see ${DOC})`);
    return { exit: 2 };
  }
  if (loaded.warnings.includes('group-or-other-readable')) io.err('org-string-scan: pattern file is readable by others; run chmod 600 on it');
  if (loaded.warnings.includes('parent-dir-writable')) io.err(`org-string-scan: directory ${clean(loaded.parentDir)} is writable by others; others can replace the pattern file`);
  return { loaded };
}

async function execute(options) {
  try {
    return await executeUnguarded(options);
  } catch {
    // Never surface a message or stack: either could carry a matched value.
    options.io.err(INTERNAL_FAILURE);
    return 1;
  }
}

async function executeUnguarded({ kind, extra, cwd, env, hook, io, loader, runner }) {
  const prepared = await prepare({ cwd, env, hook, io, loader });
  if (prepared.exit !== undefined) return prepared.exit;
  let top = cwd;
  if (!hook) {
    const found = await gitText(cwd, ['rev-parse', '--show-toplevel']).catch(() => ({ code: 1, out: '' }));
    if (found.code !== 0 || !found.out.trim()) { io.err('org-string-scan: not inside a git repository'); return 1; }
    top = found.out.trim();
  }
  const caps = readCaps(env);
  const outcome = await runner({ kind, cwd: top, patternsText: prepared.loaded.text, caps, ...extra }, { timeoutMs: caps.timeoutMs });
  if (outcome.failure) {
    io.err(`org-string-scan: scan failed (${FAILURES[outcome.failure] ?? FAILURES.internal}); failing closed`);
    return 1;
  }
  return report({ result: outcome.result, kind, hook, io, strict: !hook && env.ZANA_ORG_SCAN_STRICT === '1' });
}

function report({ result, kind, hook, io, strict = false }) {
  const withSha = kind === 'push' || kind === 'range';
  const write = hook ? io.err : io.out;
  for (const match of result.matches) write(formatMatch(match, withSha));
  for (const warning of result.warnings ?? []) {
    io.err(`org-string-scan: ${warning === 'reads-uncommitted' ? 'NOTICE' : 'SCAN INCOMPLETE'}: ${WARNINGS[warning] ?? warning}`);
  }
  const skippedFiles = result.skippedFiles ?? [];
  for (const { path, reason, pathMatched, pathOrdinal } of skippedFiles.slice(0, MAX_LISTED_SKIPS)) io.err(`org-string-scan: skipped ${pathMatched ? `(path matched${ordinalTag({ pathOrdinal })})` : clean(path)} (${reason})`);
  if (skippedFiles.length > MAX_LISTED_SKIPS) io.err(`org-string-scan: ... and ${skippedFiles.length - MAX_LISTED_SKIPS} more skipped`);
  if (result.skipped && Object.keys(result.skipped).length) {
    io.err(`org-string-scan: skipped counts ${Object.entries(result.skipped).map(([reason, count]) => `${reason}=${count}`).join(' ')}`);
  }
  const scope = withSha ? `${result.commits ?? 0} commits` : `${result.files ?? 0} files`;
  io.err(`org-string-scan: ${result.matches.length} matches in ${scope}`);
  if (result.matches.length) {
    if (hook) io.err(`org-string-scan: push blocked. Fix the listed locations, add an allow-path rule, or bypass ALL pre-push gates with --no-verify (see ${DOC})`);
    return 1;
  }
  // Strict (CI): a scan that stopped early proved nothing, so it must not pass.
  if (strict && (result.warnings ?? []).some((w) => w !== 'reads-uncommitted')) {
    io.err('org-string-scan: strict mode: incomplete scan treated as failure');
    return 1;
  }
  return skippedFiles.length ? 3 : 0;
}

const defaultIo = () => ({ out: (line) => process.stdout.write(`${line}\n`), err: (line) => process.stderr.write(`${line}\n`) });

/** Pre-push entry used by scripts/pre-push-verification.mjs. Returns an exit code. */
export async function runHook({ tuples, remote, remoteUrl, cwd = process.cwd(), env = process.env, io = defaultIo(), loader = loadForCwd, runner = runInWorker } = {}) {
  if (!tuples || tuples.every((tuple) => ZERO_OID.test(tuple.localOid))) return 0;
  return execute({ kind: 'push', extra: { tuples, remote, remoteUrl }, cwd, env, hook: true, io, loader, runner });
}

export async function runCli(argv, options = {}) {
  try {
    return await runCliUnguarded(argv, options);
  } catch {
    (options.io ?? defaultIo()).err(INTERNAL_FAILURE);
    return 1;
  }
}

async function runCliUnguarded(argv, { cwd = process.cwd(), env = process.env, input, io = defaultIo(), loader = loadForCwd, runner = runInWorker } = {}) {
  const [mode, ...rest] = argv;
  const common = { cwd, env, io, loader, runner };
  if (mode === '--hook') {
    const tuples = parseTuples(input ?? '');
    if (tuples === null) { io.err('org-string-scan: unreadable push input; failing closed'); return 1; }
    return runHook({ tuples, remote: rest[0], remoteUrl: rest[1], ...common });
  }
  if (mode === '--range' && rest[0]) return execute({ kind: 'range', extra: { range: rest[0] }, hook: false, ...common });
  if (mode === '--tree') return execute({ kind: 'tree', extra: {}, hook: false, ...common });
  if (mode === '--worktree') return execute({ kind: 'worktree', extra: {}, hook: false, ...common });
  io.err('usage: org-string-scan.mjs --hook [remote [url]] | --range <A..B> | --tree | --worktree');
  return 1;
}

// Compare realpaths: import.meta.url is already resolved, so a symlinked
// invocation path (e.g. macOS /var -> /private/var) must not make the main
// block silently skip, which would fail open.
const invokedDirectly = () => {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href; } catch { return false; }
};

if (invokedDirectly()) {
  try {
    const hook = process.argv[2] === '--hook';
    let input;
    if (hook) { const { readFileSync } = await import('node:fs'); input = readFileSync(0, 'utf8'); }
    process.exitCode = await runCli(process.argv.slice(2), { input });
  } catch {
    process.stderr.write(`${INTERNAL_FAILURE}\n`);
    process.exitCode = 1;
  }
}
