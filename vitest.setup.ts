// Global test setup — runs once per test worker (vitest forks pool, isolate),
// before any test file.
//
// SCRUB INHERITED GIT_* REPO-CONTEXT VARS. When `npm test` runs under this
// repo's pre-push hook, git exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE /
// GIT_COMMON_DIR / GIT_PREFIX into the environment of the hook (and therefore
// into these workers). Those vars OVERRIDE an explicit `cwd`, so any test — or
// any production code under test (src/main/git.ts spawns git inheriting
// process.env) — that runs `git init` / `git commit` against a temp repo would
// instead operate on the OUTER repo, landing a stray tree-deleting "init"
// commit on whatever branch is being pushed. This actually happened (see the
// git-env-leak regression). Scrubbing here is the ONE defense that covers every
// current AND future git-spawning test, so no individual test file has to
// remember the guard. Individual suites still pin a deterministic identity via
// their own cleanGitEnv(); this only removes the dangerous repo-context vars.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('GIT_')) delete process.env[key];
}

// Never reach the real Claude CLI from a test: bare `claude` resolves to a refusing stub.
// (globalSetup does the same for the main process; this covers per-package vitest configs.)
import { installClaudeGuard } from './vitest.claude-guard';
installClaudeGuard();

// Unit tests opt into fixture catalogs; production seeds all three defaults.
process.env.ZCC_OFFICIAL_MARKETPLACE_URL = 'off';
process.env.ZCC_INTERNAL_MARKETPLACE_SOURCE = 'off';
process.env.ZCC_COMMUNITY_MARKETPLACE_SOURCE = 'off';
// #1214 PR 8: plugin workers are sandboxed by default; unit tests run real workers and must not depend on the host's sandbox backend.
// Tests that exercise enforcement stub this to '' (see plugin-service.spawn-gate.test.ts).
process.env.ZCC_PLUGIN_SANDBOX = 'off';

// Existing plugin fixtures install from arbitrary folders/catalogs; open the install policy
// (issue 1053). Suites that test the policy reset this flag to false.
(globalThis as Record<symbol, unknown>)[Symbol.for('zcc.test.openInstallPolicy')] = true;

// Polyfill localStorage for jsdom and happy-dom test environments that don't provide it
if (!globalThis.localStorage) {
  const storage = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
    key: (index: number) => Array.from(storage.keys())[index] ?? null,
    get length() { return storage.size; },
  } as Storage;
}
