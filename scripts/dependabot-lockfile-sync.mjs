#!/usr/bin/env node
/**
 * CI half of `pnpm deps:sync`, for Dependabot pull requests.
 *
 * Dependabot edits `package.json` (and `website/package-lock.json`) but never
 * `pnpm-lock.yaml`, so its PRs fail `pnpm install --frozen-lockfile`. The
 * `dependabot-lockfile-sync` workflow runs this script on the PR head to
 * regenerate the lockfiles.
 *
 * That workflow runs on a schedule, with a write token, against content a
 * third party produced. So this script refuses to touch anything
 * unless the whole PR is manifests and lockfiles, and a manifest only changed
 * its dependency fields. That makes `scripts/`, the pnpm/npm config and the
 * workflows identical to the merge base, which is code this repo already
 * trusts. It also installs with `--ignore-scripts --ignore-pnpmfile`.
 *
 * Imports only Node built-ins: it runs before any `node_modules` exist.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeLockfileRegistry, withPublicRegistryEnv } from './lockfile-registry.mjs';
import { lockfileSyncSteps } from './lockfile-sync-steps.mjs';

/** Lockfiles that may change. Anything else that is not a package.json is refused. */
export const LOCKFILES = new Set(['pnpm-lock.yaml', 'website/package-lock.json']);
// Fields Dependabot edits. A change to `scripts`, `packageManager`, `pnpm`,
// `overrides`, `engines` and so on is not a dependency bump.
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const MANIFEST = /(?:^|\/)package\.json$/u;
// The lockfiles the script may commit.
export const COMMIT_PATHS = [...LOCKFILES];

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function withoutDependencyFields(text) {
  const manifest = JSON.parse(text);
  for (const field of DEPENDENCY_FIELDS) delete manifest[field];
  return JSON.stringify(canonical(manifest));
}

/**
 * Reasons this PR must not get the privileged sync. `readBase` / `readHead`
 * return a file's text at the merge base / PR head, or null when it is absent.
 */
export function findViolations({ changedFiles, readBase, readHead }) {
  const violations = [];
  for (const file of changedFiles) {
    if (LOCKFILES.has(file)) continue;
    if (!MANIFEST.test(file)) {
      violations.push(`${file}: not a package.json or a known lockfile`);
      continue;
    }
    const base = readBase(file);
    const head = readHead(file);
    if (base === null || head === null) {
      violations.push(`${file}: a package.json was ${base === null ? 'added' : 'deleted'}`);
      continue;
    }
    try {
      if (withoutDependencyFields(base) !== withoutDependencyFields(head)) {
        violations.push(`${file}: changes fields other than ${DEPENDENCY_FIELDS.join(', ')}`);
      }
    } catch {
      violations.push(`${file}: is not valid JSON`);
    }
  }
  return violations;
}

const defaultRun = (command, args, options) => spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });

function argument(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

function git(run, repo, args) {
  const result = run('git', args, { cwd: repo });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${String(result.stderr ?? '').trim()}`);
  return String(result.stdout);
}

function show(run, repo, sha, path) {
  const result = run('git', ['show', `${sha}:${path}`], { cwd: repo });
  return result.status === 0 ? String(result.stdout) : null;
}

/** The files the PR changes and the reasons, if any, it must not get the privileged sync. Throws when git fails. */
function inspectPullRequest(run, repo, base, head) {
  const mergeBase = git(run, repo, ['merge-base', base, head]).trim();
  const changedFiles = git(run, repo, ['diff', '--name-only', '-z', `${mergeBase}..${head}`]).split('\0').filter(Boolean);
  const violations = findViolations({
    changedFiles,
    readBase: file => show(run, repo, mergeBase, file),
    readHead: file => show(run, repo, head, file)
  });
  return { changedFiles, violations };
}

/** Run the hardened lockfile commands. Returns 0, or the exit status of the first one that failed. */
function regenerateLockfiles(run, repo, env, error) {
  const status = withPublicRegistryEnv(env, stepEnv => {
    for (const [command, args, cwd] of lockfileSyncSteps(repo, { hardened: true })) {
      const result = run(command, args, { cwd, stdio: 'inherit', env: stepEnv });
      if (result.status !== 0) {
        error(`${command} ${args.join(' ')} failed with status ${result.status ?? 'unknown'}`);
        return result.status || 1;
      }
    }
    return 0;
  });
  if (status !== 0) return status;
  normalizeLockfileRegistry(join(repo, 'website', 'package-lock.json'));
  return 0;
}

export function main(argv = process.argv.slice(2), {
  run = defaultRun,
  env = process.env,
  log = console.log,
  error = console.error,
  appendOutput = (path, text) => appendFileSync(path, text)
} = {}) {
  const repo = resolve(argument(argv, '--repo') ?? '.');
  const base = argument(argv, '--base');
  const head = argument(argv, '--head');
  if (!base || !head) {
    error('usage: dependabot-lockfile-sync.mjs --repo <dir> --base <sha> --head <sha>');
    return 2;
  }
  const report = changed => {
    if (env.GITHUB_OUTPUT) appendOutput(env.GITHUB_OUTPUT, `changed=${changed}\n`);
  };

  try {
    const { changedFiles, violations } = inspectPullRequest(run, repo, base, head);
    if (changedFiles.length === 0) {
      log('no changed files; nothing to sync');
      report(false);
      return 0;
    }
    if (violations.length > 0) {
      error('refusing to sync: this PR changes more than dependency manifests and lockfiles:');
      for (const violation of violations) error(`  - ${violation}`);
      return 1;
    }
    const failure = regenerateLockfiles(run, repo, env, error);
    if (failure !== 0) return failure;
    const status = git(run, repo, ['status', '--porcelain', '--', ...COMMIT_PATHS]);
    const changed = status.trim().length > 0;
    log(changed ? 'lockfiles regenerated:\n' + status : 'lockfiles already match the manifests');
    report(changed);
    return 0;
  } catch (cause) {
    error(cause.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main();
