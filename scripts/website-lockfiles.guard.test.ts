/**
 * Source-text guard: `website/package.json`, `pnpm-lock.yaml` and
 * `website/package-lock.json` must agree.
 *
 * CI installs `website` through the pnpm workspace; the Docker/Heroku image
 * installs it with npm from `website/package-lock.json`. Dependabot updates
 * only the npm side, so its PRs otherwise fail `pnpm install --frozen-lockfile`.
 * Fix a failure by running `pnpm deps:sync` and committing both lockfiles.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without type declarations
import { checkWebsiteLockfiles } from './deps-sync.mjs';

describe('website lockfiles', () => {
  it('agree with website/package.json (run `pnpm deps:sync` to fix)', () => {
    expect(checkWebsiteLockfiles()).toEqual([]);
  });
});
