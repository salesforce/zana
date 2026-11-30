#!/usr/bin/env node
/**
 * Docs-required guard: a PR that changes user-facing paths must also change
 * documentation, or carry the `no-docs-needed` label plus a `No docs needed: <reason>`
 * line in the PR body.
 *
 * The path lists live in scripts/docs-required-paths.json (single source of truth,
 * also referenced from AGENTS.md rule 8). This script holds no paths.
 *
 * Mode (DOCS_CHECK_MODE): `advisory` (default) reports a warning annotation and exits 0;
 * `required` reports an error annotation and exits 1. The workflow reads the mode from
 * the repo variable DOCS_CHECK_MODE so flipping it needs no commit.
 *
 * Inputs: GITHUB_EVENT_PATH (pull_request payload: labels, body, author, base/head SHAs).
 * The PR body is untrusted text; it is only parsed here, never interpolated into a shell.
 *
 * Exit 0 = pass / skip / advisory; exit 1 = fail in required mode.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
export const CONFIG_PATH = join(__dirname, 'docs-required-paths.json');

/** Translate a small glob dialect (`**`, `*`, `?`, `{a,b}`) into an anchored RegExp. */
export function globToRegExp(glob) {
  let out = '';
  let braceDepth = 0;
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else if (c === '{') {
      braceDepth += 1;
      out += '(?:';
    } else if (c === '}' && braceDepth > 0) {
      braceDepth -= 1;
      out += ')';
    } else if (c === ',' && braceDepth > 0) {
      out += '|';
    } else {
      out += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
}

export function matchesAny(path, globs) {
  return globs.some((g) => globToRegExp(g).test(path));
}

/**
 * Remove HTML comments so the template's placeholder text never counts as a reason.
 * Repeats until stable so nested openers such as `<!<!-- x -->--` cannot leave a comment
 * behind, then drops an unterminated `<!--` through the end (GitHub hides that text too).
 */
export function stripComments(body) {
  let text = String(body ?? '');
  let previous;
  do {
    previous = text;
    text = text.replace(/<!--[\s\S]*?-->/g, '');
  } while (text !== previous);
  return text.replace(/<!--[\s\S]*$/, '');
}

/**
 * Find the `No docs needed: <reason>` line. Returns the reason text, or null when the
 * line is absent. A present-but-too-short reason is returned as-is so the caller can
 * report it distinctly from a missing line.
 */
export function findReason(body, prefix) {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^[ \\t]*(?:[-*][ \\t]+)?${escaped}[ \\t]*(.*)$`, 'im');
  const match = stripComments(body).match(re);
  return match ? match[1].trim() : null;
}

/**
 * Pure decision over one PR. `status` is `skip` (nothing to check), `pass`, or `fail`.
 * `reasons` explain a failure; `triggered` lists the user-facing files that required docs.
 */
export function evaluate({ files, labels = [], body = '', author = '', config }) {
  if (author && config.exemptAuthors.includes(author)) {
    return { status: 'skip', triggered: [], reasons: [], note: `author ${author} is exempt` };
  }
  const triggered = files.filter((f) => matchesAny(f, config.userFacing) && !matchesAny(f, config.exempt));
  if (triggered.length === 0) {
    return { status: 'skip', triggered, reasons: [], note: 'no user-facing files changed' };
  }
  const docsFiles = files.filter((f) => matchesAny(f, config.docsPass) && !matchesAny(f, config.docsPassExclude));
  if (docsFiles.length > 0) {
    return { status: 'pass', triggered, reasons: [], note: `docs changed (${docsFiles.length} file(s))` };
  }

  const hasLabel = labels.includes(config.label);
  const reason = findReason(body, config.reasonPrefix);
  const reasonChars = reason ? reason.replace(/\s+/g, '').length : 0;
  const reasonOk = reasonChars >= config.reasonMinChars;
  if (hasLabel && reasonOk) {
    return { status: 'pass', triggered, reasons: [], note: `skipped via ${config.label} label` };
  }

  const reasons = [];
  if (!hasLabel && !reasonOk) {
    reasons.push(
      `Change docs under ${config.docsPass.join(', ')} (these do not count: ${config.docsPassExclude.join(', ')}), ` +
        `or add the "${config.label}" label AND a line "${config.reasonPrefix} <reason>" to the PR description.`
    );
  } else if (hasLabel) {
    reasons.push(
      reason === null
        ? `The "${config.label}" label needs a line "${config.reasonPrefix} <reason>" in the PR description.`
        : `The "${config.reasonPrefix}" reason is too short (${reasonChars} chars, need at least ${config.reasonMinChars}).`
    );
  } else {
    reasons.push(`A "${config.reasonPrefix}" line is present but the "${config.label}" label is missing; add the label.`);
  }
  return { status: 'fail', triggered, reasons };
}

export function formatReport(result, mode) {
  if (result.status === 'skip') return `✓ Docs check: skipped (${result.note}).`;
  if (result.status === 'pass') return `✓ Docs check: ${result.note}.`;
  const shown = result.triggered.slice(0, 10).map((f) => `  - ${f}`);
  if (result.triggered.length > shown.length) shown.push(`  - …and ${result.triggered.length - shown.length} more`);
  const head = mode === 'required' ? '✗ Docs check failed' : '⚠ Docs check (advisory, not blocking)';
  return [head, ...result.reasons.map((r) => `  ${r}`), '  User-facing files that triggered this:', ...shown].join('\n');
}

function loadConfig(path = CONFIG_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * `-z` keeps git from quoting non-ASCII, tab or newline filenames, and NUL-splitting
 * (without trimming) preserves names exactly as git reports them.
 */
export function changedFiles(base, head, cwd) {
  const out = execFileSync('git', ['diff', '--name-only', '-z', `${base}...${head}`], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  return out.split('\0').filter(Boolean);
}

/** Read the PR facts the check needs from a `pull_request` event payload. */
export function readPullRequest(eventPath) {
  if (!eventPath) return null;
  const event = JSON.parse(readFileSync(eventPath, 'utf8'));
  const pr = event.pull_request;
  if (!pr) return null;
  return {
    base: pr.base?.sha,
    head: pr.head?.sha,
    labels: (pr.labels ?? []).map((l) => l.name),
    body: pr.body ?? '',
    author: pr.user?.login ?? ''
  };
}

export function runDocsRequiredGuard({
  root = repoRoot,
  env = process.env,
  log = console.log,
  error = console.error,
  getFiles = changedFiles,
  config
} = {}) {
  const mode = env.DOCS_CHECK_MODE === 'required' ? 'required' : 'advisory';
  let report;
  let failed = false;
  try {
    const pr = readPullRequest(env.GITHUB_EVENT_PATH);
    if (!pr || !pr.base || !pr.head) {
      log('✓ Docs check: skipped (not a pull_request event).');
      return 0;
    }
    const files = getFiles(pr.base, pr.head, root);
    const result = evaluate({ files, labels: pr.labels, body: pr.body, author: pr.author, config: config ?? loadConfig() });
    report = formatReport(result, mode);
    failed = result.status === 'fail';
    if (failed) {
      error(`::${mode === 'required' ? 'error' : 'warning'} title=Docs check::${result.reasons.join(' ').replace(/\n/g, ' ')}`);
      error(report);
    } else {
      log(report);
    }
  } catch (err) {
    // An infrastructure fault (unreachable SHA, bad event file, malformed config) is not a
    // verdict on the PR. Advisory mode must never fail the job; required mode fails closed.
    const message = `Docs check could not run: ${err instanceof Error ? err.message : String(err)}`.replace(/\r?\n/g, ' ');
    report = `✗ ${message}`;
    failed = true;
    error(`::${mode === 'required' ? 'error' : 'warning'} title=Docs check::${message}`);
  }
  if (env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `### Docs check (${mode})\n\n\`\`\`\n${report}\n\`\`\`\n`);
    } catch {
      // A summary write failure must not change the verdict.
    }
  }
  return failed && mode === 'required' ? 1 : 0;
}

/** Entry point seam stays unit-testable while preserving direct CLI behavior. */
export function runDocsRequiredCli(
  isMain = Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)),
  run = runDocsRequiredGuard
) {
  if (isMain) process.exitCode = run();
}

runDocsRequiredCli();
