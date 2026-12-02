/**
 * The commands that bring `pnpm-lock.yaml` and `website/package-lock.json` in
 * line with the manifests. Shared by `deps-sync.mjs` (local) and
 * `dependabot-lockfile-sync.mjs` (CI), so it imports nothing outside Node:
 * the CI job runs it before any `node_modules` exist.
 */
import { join } from 'node:path';

// The image installs from the public registry (see website/Dockerfile), so new
// lockfile entries should not resolve to a corporate mirror.
export const PUBLIC_REGISTRY = 'https://registry.npmjs.org/';

/**
 * `hardened` is for untrusted checkouts: `--ignore-pnpmfile` stops a
 * `.pnpmfile.cjs` from running, and `--ignore-scripts` stops lifecycle scripts.
 */
export function lockfileSyncSteps(root, { hardened = false } = {}) {
  return [
    ['pnpm', ['install', '--lockfile-only', '--ignore-scripts', ...(hardened ? ['--ignore-pnpmfile'] : [])], root],
    ['npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], join(root, 'website')]
  ];
}
