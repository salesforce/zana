#!/usr/bin/env node
/**
 * Production-dependency license scan.
 *
 * Fails when a production dependency reports a license outside the permissive
 * allowlist in scripts/license-allowlist.json. SPDX expressions are evaluated: `A OR B` passes when either
 * side is allowed, `A AND B` needs both. Packages listed in
 * scripts/license-exceptions.json (tracked by the issue named there) are
 * grandfathered; an exception matches only the exact license string it records.
 *
 * Usage: node scripts/license-scan.mjs [--input <pnpm-licenses.json>]
 * Without --input it runs `pnpm licenses list --prod --json`.
 * Exit 0 = pass, 1 = violations, 2 = could not read or parse the license data.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const EXCEPTIONS_PATH = join(repoRoot, 'scripts', 'license-exceptions.json');

export const ALLOWLIST_PATH = join(repoRoot, 'scripts', 'license-allowlist.json');

/** Category A (permissive) SPDX ids from the Salesforce 3PP matrix. */
export const ALLOWED_LICENSES = new Set(JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8')).allowed);

/** Split an SPDX expression into `(`, `)`, `AND`, `OR` and license-id tokens. */
function tokenize(expression) {
  const tokens = [];
  const re = /\s*(\(|\)|[^\s()]+)/gy;
  let match;
  while ((match = re.exec(expression)) !== null) {
    const raw = match[1];
    const upper = raw.toUpperCase();
    tokens.push(upper === 'AND' || upper === 'OR' ? upper : raw);
  }
  return tokens;
}

/**
 * True when the SPDX expression is satisfied by the allowlist. AND binds
 * tighter than OR. Anything unparseable, `WITH` clauses and non-SPDX values
 * such as `Unknown` are not allowed.
 */
export function isAllowedExpression(expression, allowed = ALLOWED_LICENSES) {
  if (typeof expression !== 'string' || expression.trim() === '') return false;
  const tokens = tokenize(expression);
  let pos = 0;
  const parseOr = () => {
    let value = parseAnd();
    while (tokens[pos] === 'OR') {
      pos += 1;
      const right = parseAnd();
      value = value || right;
    }
    return value;
  };
  const parseAnd = () => {
    let value = parseAtom();
    while (tokens[pos] === 'AND') {
      pos += 1;
      const right = parseAtom();
      value = value && right;
    }
    return value;
  };
  const parseAtom = () => {
    const token = tokens[pos];
    if (token === undefined || token === ')' || token === 'AND' || token === 'OR') {
      throw new SyntaxError('unexpected token');
    }
    pos += 1;
    if (token === '(') {
      const value = parseOr();
      if (tokens[pos] !== ')') throw new SyntaxError('missing )');
      pos += 1;
      return value;
    }
    return allowed.has(token);
  };
  try {
    const result = parseOr();
    return pos === tokens.length && result;
  } catch {
    return false;
  }
}

/** Trailing `*` matches any suffix; otherwise exact match. */
export function matchesName(pattern, name) {
  return pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name;
}

/**
 * @param {Record<string, Array<{name: string, versions?: string[]}>>} byLicense pnpm licenses output
 * @param {Array<{name: string, license: string}>} exceptions
 * @returns {{total: number, violations: Array<{license: string, name: string, versions: string[]}>,
 *            grandfathered: Array<{license: string, name: string}>, unusedExceptions: string[]}}
 */
export function scan(byLicense, exceptions = []) {
  const used = new Set();
  const violations = [];
  const grandfathered = [];
  let total = 0;
  for (const [license, packages] of Object.entries(byLicense)) {
    for (const pkg of packages) {
      total += 1;
      if (isAllowedExpression(license)) continue;
      const hit = exceptions.findIndex((e) => e.license === license && matchesName(e.name, pkg.name));
      if (hit >= 0) {
        used.add(hit);
        grandfathered.push({ license, name: pkg.name });
      } else {
        violations.push({ license, name: pkg.name, versions: pkg.versions ?? [] });
      }
    }
  }
  const unusedExceptions = exceptions.filter((_, i) => !used.has(i)).map((e) => `${e.name} (${e.license})`);
  violations.sort((a, b) => a.name.localeCompare(b.name));
  return { total, violations, grandfathered, unusedExceptions };
}

export function formatReport(result) {
  const lines = [
    `License scan: ${result.total} production packages, ${result.violations.length} violation(s), ` +
      `${result.grandfathered.length} grandfathered.`,
  ];
  for (const v of result.violations) {
    lines.push(`  FAIL ${v.name}@${v.versions.join(',')}: ${v.license}`);
  }
  if (result.violations.length > 0) {
    lines.push(
      `Allowed: the ${ALLOWED_LICENSES.size} Category A SPDX ids in scripts/license-allowlist.json (SPDX OR passes when either side is allowed).`,
      'To grandfather a package, add it to scripts/license-exceptions.json with an issue reference.',
    );
  }
  if (result.unusedExceptions.length > 0) {
    lines.push(`Unused exceptions on this platform (not an error): ${result.unusedExceptions.join('; ')}`);
  }
  return lines.join('\n');
}

export function loadExceptions(path = EXCEPTIONS_PATH) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(parsed.exceptions)) throw new Error(`${path}: "exceptions" must be an array`);
  for (const e of parsed.exceptions) {
    if (typeof e?.name !== 'string' || typeof e?.license !== 'string') {
      throw new Error(`${path}: every exception needs string "name" and "license"`);
    }
  }
  return parsed.exceptions;
}

function readLicenseData(inputPath) {
  const text = inputPath
    ? readFileSync(inputPath, 'utf8')
    : execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
      });
  return JSON.parse(text);
}

export function main(argv = process.argv.slice(2), log = console.log, err = console.error) {
  const inputIndex = argv.indexOf('--input');
  const inputPath = inputIndex >= 0 ? argv[inputIndex + 1] : undefined;
  let data;
  let exceptions;
  try {
    exceptions = loadExceptions();
    data = readLicenseData(inputPath);
  } catch (error) {
    err(`license-scan: could not read license data: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const result = scan(data, exceptions);
  (result.violations.length > 0 ? err : log)(formatReport(result));
  return result.violations.length > 0 ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
