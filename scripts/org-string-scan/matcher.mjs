/**
 * Pure matcher for the org-string scan. No filesystem, git or process access,
 * so the CI check can import it unchanged. The pattern file format is
 * documented in docs/org-string-scan.md.
 *
 * Contract (frozen):
 *   parsePatterns(text) -> { version, patterns, ident, allowPaths, errors, ok }
 *     errors: [{ line }]  (1-based; never a message, never pattern text)
 *     ok: errors.length === 0. Consumers MUST check `ok` (or `errors`) before
 *     trusting `patterns`; a file with errors is invalid as a whole.
 *   scanText(text, patterns) -> [{ line }]  (1-based, ascending, unique)
 * A pattern never exposes its source text through this module's results: each
 * entry is { line, test(text) } and its string/JSON/inspect forms are redacted.
 */

export const FORMAT_MAJOR = 1;
export const MAX_PATTERNS = 500;
export const MAX_PATTERN_LENGTH = 512;
export const MAX_LINE_LENGTH = 4096;
export const MIN_LITERAL_LENGTH = 3;
export const MAX_GLOB_WILDCARDS = 8;
export const LINE_WINDOW_OVERLAP = 512;

const HEADER_PREFIX = '# zana-org-scan v';
const HEADER = /^# zana-org-scan v(\d+)\s*$/;
const RESERVED = ['lit:', 're:', 'allow-path:', 'ident:'];
const INSPECT = Symbol.for('nodejs.util.inspect.custom');
const REDACTED = '[redacted]';

/** Wraps a RegExp in a closure so no caller can read its source or flags. */
function hide(line, regex) {
  const entry = { line, test: (text) => regex.test(text) };
  Object.defineProperty(entry, 'toJSON', { value: () => REDACTED });
  Object.defineProperty(entry, INSPECT, { value: () => REDACTED });
  return Object.freeze(entry);
}

function escapeRegex(text) {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

/** Compiles a glob, or returns null when it has more than MAX_GLOB_WILDCARDS wildcards. */
function globToRegex(rawGlob) {
  const glob = rawGlob.replace(/\*{2,}/g, '**').replace(/(?:\*\*\/)+\*\*/g, '**');
  if ((glob.match(/\*\*|\*|\?/g) ?? []).length > MAX_GLOB_WILDCARDS) return null;
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '*' && glob[i + 1] === '*') {
      i += 1;
      if (glob[i + 1] === '/') { i += 1; out += '(?:.*/)?'; } else out += '.*';
    } else if (char === '*') out += '[^/]*';
    else if (char === '?') out += '[^/]';
    else out += escapeRegex(char);
  }
  return new RegExp(`^${out}$`, 'u');
}

function compile(source, regex) {
  if (!source || source.length > MAX_PATTERN_LENGTH) return null;
  if (!regex && [...source].length < MIN_LITERAL_LENGTH) return null;
  try {
    const compiled = new RegExp(regex ? source : escapeRegex(source), 'iu');
    if (compiled.test('')) return null;
    return compiled;
  } catch {
    return null;
  }
}

/** Parses an `ident:` / content body: `re:` makes a regex, `lit:` or bare is literal. */
function compileBody(body) {
  if (body.startsWith('re:')) return compile(body.slice(3), true);
  return compile(body.startsWith('lit:') ? body.slice(4) : body, false);
}

export function parsePatterns(input) {
  const text = typeof input === 'string' ? input.replace(/^﻿/, '') : '';
  const patterns = [];
  const ident = [];
  const allowPaths = [];
  const errors = [];
  let version = null;
  const lines = text.split('\n');
  lines.forEach((raw, index) => {
    const line = index + 1;
    const value = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (value === '') return;
    if (value.startsWith('#')) {
      if (line === 1 && value.startsWith(HEADER_PREFIX)) {
        const header = HEADER.exec(value);
        if (header && Number(header[1]) === FORMAT_MAJOR) version = FORMAT_MAJOR;
        else errors.push({ line });
      }
      return;
    }
    if (patterns.length + ident.length + allowPaths.length >= MAX_PATTERNS) { errors.push({ line }); return; }
    if (value.startsWith('allow-path:')) {
      const glob = value.slice('allow-path:'.length);
      if (!glob || glob.length > MAX_PATTERN_LENGTH) { errors.push({ line }); return; }
      const regex = globToRegex(glob);
      if (!regex) { errors.push({ line }); return; }
      allowPaths.push(hide(line, regex));
      return;
    }
    if (value.startsWith('ident:')) {
      const regex = compileBody(value.slice('ident:'.length));
      if (regex) ident.push(hide(line, regex)); else errors.push({ line });
      return;
    }
    const known = RESERVED.find((prefix) => value.startsWith(prefix));
    const regex = known === 're:' ? compile(value.slice(3), true)
      : compile(known === 'lit:' ? value.slice(4) : value, false);
    if (regex) patterns.push(hide(line, regex)); else errors.push({ line });
  });
  return Object.freeze({
    version,
    patterns: Object.freeze(patterns.map(Object.freeze)),
    ident: Object.freeze(ident.map(Object.freeze)),
    allowPaths: Object.freeze(allowPaths.map(Object.freeze)),
    errors: Object.freeze(errors.map(Object.freeze)),
    ok: errors.length === 0,
  });
}

/**
 * True when a single line matches any pattern. A trailing CR is ignored. Lines
 * over MAX_LINE_LENGTH are tested in overlapping windows, never skipped.
 */
export function lineMatches(rawLine, patterns) {
  const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
  const windows = [];
  if (line.length <= MAX_LINE_LENGTH) windows.push(line);
  else {
    const step = MAX_LINE_LENGTH - LINE_WINDOW_OVERLAP;
    for (let start = 0; start < line.length; start += step) {
      windows.push(line.slice(start, start + MAX_LINE_LENGTH));
      if (start + MAX_LINE_LENGTH >= line.length) break;
    }
  }
  for (const window of windows) for (const pattern of patterns) if (pattern.test(window)) return true;
  return false;
}

export function isAllowedPath(path, allowPaths) {
  return allowPaths.some((entry) => entry.test(path));
}

export function scanText(text, patterns) {
  const matches = [];
  if (!patterns || patterns.length === 0) return matches;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lineMatches(lines[i], patterns)) matches.push(Object.freeze({ line: i + 1 }));
  }
  return matches;
}
