#!/usr/bin/env node
/**
 * Keep the two lockfiles that pin `website/` dependencies in step.
 *
 * `website` is a pnpm workspace member (CI resolves it from `pnpm-lock.yaml`)
 * and a standalone npm app (the Docker/Heroku image installs from
 * `website/package-lock.json`, see `website/Dockerfile`). A change to
 * `website/package.json` must reach both. Dependabot and hand edits usually
 * update only one, and `pnpm install --frozen-lockfile` then fails with
 * ERR_PNPM_OUTDATED_LOCKFILE.
 *
 *   pnpm deps:sync    regenerate both lockfiles from the manifests, then verify
 *   pnpm deps:check   verify only (exit 1 when they disagree)
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'js-yaml';
import semver from 'semver';
import { nodeMismatchMessage } from './assert-node-major.mjs';
import { normalizeLockfileRegistry, withPublicRegistryEnv } from './lockfile-registry.mjs';
import { lockfileSyncSteps } from './lockfile-sync-steps.mjs';
import { spawnCommand } from './pre-push-verification.mjs';

const { intersects, validRange } = semver;
const DEP_FIELDS =['dependencies', 'devDependencies', 'optionalDependencies'];
const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** name -> specifier, merged across the dependency fields of a manifest. */
function manifestSpecifiers(manifest) {
  const specs = new Map();
  for (const field of DEP_FIELDS) {
    for (const [name, spec] of Object.entries(manifest[field] ?? {})) specs.set(name, spec);
  }
  return specs;
}

/** Specifiers recorded for the `website` importer in pnpm-lock.yaml. */
export function pnpmWebsiteSpecifiers(lock) {
  const importer = lock?.importers?.website ?? {};
  const specs = new Map();
  for (const field of DEP_FIELDS) {
    for (const [name, entry] of Object.entries(importer[field] ?? {})) specs.set(name, entry?.specifier);
  }
  return specs;
}

/** Specifiers recorded for the root package in website/package-lock.json. */
export function npmWebsiteSpecifiers(lock) {
  return manifestSpecifiers(lock?.packages?.[''] ?? {});
}

/**
 * pnpm records an overridden direct dependency in the lockfile with the
 * override value as its specifier, so that value is not drift. Keys look like
 * `name`, `name@range` or `@scope/name@range`; the value is what pnpm records.
 * Returns name -> [{ selector, value }], where `selector` is the range a key
 * restricts the override to, or null when it applies to every version.
 */
export function overrideValues(workspace) {
  const values = new Map();
  for (const [key, value] of Object.entries(workspace?.overrides ?? {})) {
    const match = /^(.+?)@([^@]*)$/u.exec(key);
    const name = match ? match[1] : key;
    values.set(name, [...(values.get(name) ?? []), { selector: match ? match[2] : null, value: String(value) }]);
  }
  return values;
}

/** Whether `recorded` is the override pnpm applies to a dependency requested as `specifier`. */
function recordedByOverride(overrides, name, specifier, recorded) {
  return (overrides.get(name) ?? []).some(({ selector, value }) => {
    if (value !== recorded) return false;
    if (selector === null) return true;
    // An override selector applies only when the requested range overlaps it.
    // A range that cannot be parsed (a tag, workspace: ...) never overlaps.
    const requested = validRange(specifier);
    const restriction = validRange(selector);
    return Boolean(requested && restriction && intersects(requested, restriction));
  });
}

function diff(label, expected, actual, overrides = new Map()) {
  const problems = [];
  for (const [name, spec] of expected) {
    if (!actual.has(name)) problems.push(`${label}: missing ${name}@${spec}`);
    else if (actual.get(name) !== spec && !recordedByOverride(overrides, name, spec, actual.get(name))) problems.push(`${label}: ${name} is ${actual.get(name)}, website/package.json says ${spec}`);
  }
  for (const name of actual.keys()) {
    if (!expected.has(name)) problems.push(`${label}: ${name} is no longer in website/package.json`);
  }
  return problems;
}

/** Compare website/package.json with both lockfiles. Returns a list of mismatches. */
export function checkWebsiteLockfiles(root = defaultRoot) {
  const expected = manifestSpecifiers(readJson(join(root, 'website', 'package.json')));
  const pnpmPath = join(root, 'pnpm-lock.yaml');
  const npmPath = join(root, 'website', 'package-lock.json');
  const problems = [];
  if (!existsSync(pnpmPath)) problems.push('pnpm-lock.yaml: file is missing');
  else {
    const workspacePath = join(root, 'pnpm-workspace.yaml');
    const overrides = overrideValues(existsSync(workspacePath) ? yaml.load(readFileSync(workspacePath, 'utf8')) : {});
    problems.push(...diff('pnpm-lock.yaml', expected, pnpmWebsiteSpecifiers(yaml.load(readFileSync(pnpmPath, 'utf8'))), overrides));
  }
  if (!existsSync(npmPath)) problems.push('website/package-lock.json: file is missing');
  else problems.push(...diff('website/package-lock.json', expected, npmWebsiteSpecifiers(readJson(npmPath))));
  return problems;
}

/** Regenerate both lockfiles in place. Returns the failing exit status, or 0. */
export function syncWebsiteLockfiles({ root = defaultRoot, run = spawnCommand } = {}) {
  const status = withPublicRegistryEnv(process.env, env => {
    for (const [command, args, cwd] of lockfileSyncSteps(root)) {
      const result = run(command, args, { cwd, stdio: 'inherit', env });
      if (result.status !== 0) return result.status ?? 1;
    }
    return 0;
  });
  if (status !== 0) return status;
  // npm keeps the `resolved` URLs already in the lockfile, so rewrite any that came from a private mirror.
  normalizeLockfileRegistry(join(root, 'website', 'package-lock.json'));
  return 0;
}

export function main(argv = process.argv.slice(2), { root = defaultRoot, run = spawnCommand, log = console.log, error = console.error, nodeMismatch = nodeMismatchMessage } = {}) {
  if (!argv.includes('--check')) {
    // The image installs with the pinned Node's npm. A newer npm rewrites website/package-lock.json
    // wholesale (it drops `dev`/`optional`/`peer` entries and platform packages), so regenerate
    // only under the pinned Node major.
    const mismatch = nodeMismatch();
    if (mismatch) {
      error(`${mismatch}\nRegenerating website/package-lock.json with another Node's npm rewrites it wholesale.`);
      return 1;
    }
    const status = syncWebsiteLockfiles({ root, run });
    if (status !== 0) return status;
  }
  const problems = checkWebsiteLockfiles(root);
  if (problems.length === 0) {
    log('website lockfiles agree with website/package.json');
    return 0;
  }
  error('website lockfiles are out of step with website/package.json:');
  for (const problem of problems) error(`  - ${problem}`);
  error('Run `pnpm deps:sync` and commit pnpm-lock.yaml and website/package-lock.json.');
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main();
