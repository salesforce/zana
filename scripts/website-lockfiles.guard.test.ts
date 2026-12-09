/**
 * Source-text guard: `website/package.json`, `pnpm-lock.yaml` and
 * `website/package-lock.json` must agree.
 *
 * CI installs `website` through the pnpm workspace; the Docker/Heroku image
 * installs it with npm from `website/package-lock.json`. Dependabot updates
 * only the npm side, so its PRs otherwise fail `pnpm install --frozen-lockfile`.
 * Fix a failure by running `pnpm deps:sync` and committing both lockfiles.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without type declarations
import { checkWebsiteLockfiles } from './deps-sync.mjs';
// @ts-expect-error plain .mjs script without type declarations
import { findNonPublicResolved, isAllowedResolved } from './lockfile-registry.mjs';

describe('website lockfiles', () => {
  it('agree with website/package.json (run `pnpm deps:sync` to fix)', () => {
    expect(checkWebsiteLockfiles()).toEqual([]);
  });
});

describe('lockfile registries', () => {
  it('resolve packages only from public registries (run `pnpm deps:sync` to rewrite)', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const lockfiles = execFileSync('git', ['ls-files', '-z', '--', '*package-lock.json'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
    expect(lockfiles).toContain('website/package-lock.json');
    const offenders = lockfiles.flatMap(file =>
      findNonPublicResolved(JSON.parse(readFileSync(join(root, file), 'utf8'))).map(key => `${file}: ${key}`)
    );
    expect(offenders).toEqual([]);
  });

  it('pnpm-lock.yaml names no tarball outside the public registry', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const text = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
    const hosts = [...text.matchAll(/tarball:\s*(\S+)/gu)].map(m => m[1]);
    expect(hosts.filter(url => !isAllowedResolved(url))).toEqual([]);
  });
});
