import { defineConfig, configDefaults } from 'vitest/config';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { serialTestFiles } from './vitest.serial';
import DurationSequencer from './scripts/ci-unit-sequencer';
import { parseTestRetry, scaleTimeout } from './scripts/test-timeout-scale.mjs';

const DEFAULT_TIMEOUT_MS = scaleTimeout(20_000, process.env.ZANA_TEST_TIMEOUT_SCALE);

const tippyDir = readdirSync(resolve(__dirname, 'node_modules/.pnpm')).find((name) => name.startsWith('tippy.js@'));
const tippyEsm = tippyDir
  ? resolve(__dirname, 'node_modules/.pnpm', tippyDir, 'node_modules/tippy.js/dist/tippy.esm.js')
  : 'tippy.js';

const rootExclude = [
  ...configDefaults.exclude,
  'artifacts/**',
  // Next's standalone output can copy website tests alongside app sources.
  'website/.next/**',
  'e2e/**',
  'e2e-web/**',
  // Documentation media includes archived Playwright recording scripts.
  'docs/media/**',
  '.claude/worktrees/**',
  '.worktrees/**',
  // pnpm may cache complete checkouts, including tests from other branches.
  '**/.pnpm-store/**',
  '.zcc/**',
  '.builtin-host-test-*/**',
  'salesforce-only/**',
  'marketplace/**',
  'packages/agent-runtime/src/integration*.test.ts',
  // Runs in CI through vitest.release-coverage.config.ts.
  'packages/host-daemon-contract/test/**',
  // bundled-bin asserts against packages/cli/dist (the built zcc bin) and
  // does not build it — the root `pnpm test` deliberately never runs a
  // build. It runs via packages/cli's own `test` script (`build && vitest`),
  // so collecting it here fails on a stale/absent dist.
  'packages/cli/src/__tests__/bundled-bin.test.ts',
  // Root vitest does not compose per-package configs. Honor each package's
  // own include/exclude so CI `pnpm test` matches `pnpm --filter … test`.
  'packages/agent-runtime/src/permission-matrix.test.ts',
  'packages/agent-runtime/src/runtime.acp-topology.test.ts',
  'packages/agent-runtime/src/runtime.codex-topology.test.ts',
  'packages/agent-runtime/src/runtime.fake-approvals.test.ts',
  'packages/agent-runtime/src/runtime.recovery.test.ts',
  'packages/agent-runtime/src/runtime.skill-roots-capability.test.ts',
  'packages/host-workspace/test/**',
  'packages/plugin-build/src/build-plugin-app.test.ts',
  'packages/plugin-build/src/runtime-export-manifest.test.ts',
  'packages/plugin-build/src/builtin-server-artifacts.test.ts',
  'packages/plugin-build/src/svg-asset.test.ts',
  'packages/plugin-build/src/build-plugin-server.test.ts',
  'packages/provider-bridge-acp/src/bridge/bridge.recorded-conformance.test.ts',
  'packages/provider-bridge-protocol/src/testing/parity.test.ts',
  'packages/provider-bridge-protocol/test/provider-recordings-redact.test.ts',
  'packages/thread-view/test/v3-item-projection.test.ts',
  'packages/thread-view/test/delegation-item-projection.test.ts',
  'plugins/provider-acp/server.test.ts',
  'plugins/provider-acp/public-sdk-only.test.ts',
  'plugins/provider-claude-code/src/server.test.ts',
  'plugins/provider-claude-code/src/bridge/bridge.recorded-conformance.test.ts',
  'plugins/provider-claude-code/src/bridge/bridge.conformance.test.ts',
  'plugins/provider-claude-code/src/bridge/__tests__/bridge.calibration.test.ts',
  'plugins/provider-codex/src/ai/chatgpt-client.test.ts',
  'plugins/provider-codex/src/bridge/bridge.recorded-conformance.test.ts',
  'plugins/provider-codex/src/bridge/bridge.conformance.test.ts',
  // Pi bridge tests need `@earendil-works/pi-coding-agent` at runtime.
  // The leftover BB `server.test.ts` is covered by src/plugin-contract.test.ts.
  'plugins/provider-pi/server.test.ts',
  'plugins/provider-pi/src/bridge/**',
  'plugins/provider-pi/src/delta-translation.test.ts',
  // Tasks tests need plugins/tasks/vitest.config.ts (tippy alias, setup,
  // worker limits). The pre-push hook runs that package script separately.
  'plugins/tasks/**/*.test.ts',
  'plugins/tasks/**/*.test.tsx'
  ];
const serialFiles = serialTestFiles(__dirname);

// Vitest doesn't read electron.vite.config.ts, so the extension-SDK alias is
// declared here too. Keeps `@zana-ai/zcc-extension-sdk[/subpath]` resolving in tests
// (e.g. the markdown helper, now re-exported through the SDK).
export default defineConfig({
  define: {
    __ZCC_DEV_WS_PORT__: 'undefined',
    __ZCC_BUNDLED_APP_URL__: JSON.stringify('')
  },
  test: {
    sequence: { sequencer: DurationSequencer },
    // Real CLI bridges, shells and PTYs starve their bounded version probes when
    // they share CPU with other files. Those files (vitest.serial.ts) run one at
    // a time after everything else; pure unit files run in parallel first.
    projects: [
      {
        extends: true,
        test: {
          name: 'parallel',
          exclude: [...rootExclude, ...serialFiles],
          maxWorkers: Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2))),
          sequence: { groupOrder: 0 }
        }
      },
      {
        extends: true,
        test: {
          name: 'serial',
          include: serialFiles,
          exclude: rootExclude,
          fileParallelism: false,
          sequence: { groupOrder: 1 }
        }
      }
    ],
    // The default 5s per-test timeout is too tight for the full parallel run:
    // several suites `vi.resetModules()` per test, and resetModules clears the
    // module-instantiation cache but NOT Vite's transform cache, so the first
    // test in such a file pays a one-time cold transform of a large module
    // (e.g. store.ts, ~3600 lines) that, under full-suite CPU contention, can
    // spike past 5s and fail as a timeout — not a logic failure. A wider ceiling
    // absorbs that transform cost without masking real failures: an assertion
    // failure still fails immediately, only genuine slow-timeouts get headroom.
    // (Individual suites may still set a higher per-test timeout, e.g. the
    // esbuild-bound plugin-service hot-reload test.)
    // ZANA_TEST_TIMEOUT_SCALE (1 to 5) multiplies both on a busy machine; unset keeps today's values.
    testTimeout: DEFAULT_TIMEOUT_MS,
    hookTimeout: DEFAULT_TIMEOUT_MS,
    // ZANA_TEST_RETRY (0 to 2) re-runs a failed test; pre-push sets 1, CI leaves it unset (0).
    retry: parseTestRetry(process.env.ZANA_TEST_RETRY),
    // Root runs plugins/tasks tests without that package's vitest config.
    // Inline the bubble menu so its tippy.js import uses the ESM alias above.
    server: {
      deps: {
        inline: ['@tiptap/extension-bubble-menu']
      }
    },
    // Runs once per worker before any test file — scrubs inherited GIT_* vars
    // so a git-spawning test can never operate on the OUTER repo under the
    // pre-push hook (see vitest.setup.ts for the full rationale).
    setupFiles: [resolve(__dirname, './vitest.setup.ts')],
    // Fails the run if a test spawns the real `claude --print` (PATH stub, see vitest.claude-guard.ts).
    globalSetup: [resolve(__dirname, './vitest.global-setup.ts')],
    environmentOptions: {
      jsdom: {
        localStorage: true,
      },
    },
    // e2e/ holds Playwright `*.spec.ts` that launch a real Electron app — they
    // are NOT vitest unit tests and must not be collected by `npm test`.
    // .worktrees/** and .claude/worktrees/** are git worktrees for other
    // in-progress branches (git-ignored): their tests belong to THAT checkout
    // and may import symbols that don't exist on this branch — collect them and
    // `pnpm test` fails on unrelated code and masks real failures.
    // .builtin-host-test-* are temporary directories created by builtin-host-artifacts.test.ts
    // during host artifact builds. They copy plugin src/ directories (including test files)
    // but those test files' relative imports break when run from the temp location.
    exclude: rootExclude
  },
  resolve: {
    alias: [
      // The cockpit starter resolves its icons from the generated plugin at runtime.
      // Source-level tests use the same pinned workspace dependency instead.
      {
        find: /^lucide-react$/,
        replacement: resolve(__dirname, 'packages/ui/node_modules/lucide-react')
      },
      // Root `pnpm test` does not load plugins/tasks/vitest.config.ts, where
      // this alias lives. Bubble-menu calls tippy() and the CJS entry is not a function.
      {
        find: /^tippy\.js$/,
        replacement: tippyEsm
      },
      {
        find: /^@zana-ai\/zcc-llm$/,
        replacement: resolve(__dirname, 'packages/llm/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-path-confine$/,
        replacement: resolve(__dirname, 'packages/path-confine/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-spawn-plan$/,
        replacement: resolve(__dirname, 'packages/spawn-plan/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-process-utils$/,
        replacement: resolve(__dirname, 'packages/process-utils/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-agent-process-utils$/,
        replacement: resolve(__dirname, 'packages/agent-process-utils/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-agent-runtime\/test$/,
        replacement: resolve(__dirname, 'packages/agent-runtime/src/test/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-agent-runtime$/,
        replacement: resolve(__dirname, 'packages/agent-runtime/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-thread-view$/,
        replacement: resolve(__dirname, 'packages/thread-view/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-provider-bridge-protocol\/assembler$/,
        replacement: resolve(__dirname, 'packages/provider-bridge-protocol/src/assembler/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-provider-bridge-protocol\/bridge-kit$/,
        replacement: resolve(__dirname, 'packages/provider-bridge-protocol/src/bridge-kit/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-provider-bridge-protocol\/conformance$/,
        replacement: resolve(__dirname, 'packages/provider-bridge-protocol/src/conformance/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-provider-bridge-protocol\/testing$/,
        replacement: resolve(__dirname, 'packages/provider-bridge-protocol/src/testing/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-provider-bridge-protocol$/,
        replacement: resolve(__dirname, 'packages/provider-bridge-protocol/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-host-daemon-contract\/(.*)$/,
        replacement: resolve(__dirname, 'packages/host-daemon-contract/src/$1.ts')
      },
      {
        find: /^@zana-ai\/zcc-host-daemon-contract$/,
        replacement: resolve(__dirname, 'packages/host-daemon-contract/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-server-contract$/,
        replacement: resolve(__dirname, 'packages/server-contract/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-hono-typed-routes$/,
        replacement: resolve(__dirname, 'packages/hono-typed-routes/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-ui\/(.*)$/,
        replacement: resolve(__dirname, 'packages/ui/src') + '/$1'
      },
      {
        find: /^@zana-ai\/zcc-desktop-contract$/,
        replacement: resolve(__dirname, 'packages/desktop-contract/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-domain\/(.*)$/,
        replacement: resolve(__dirname, 'packages/domain/src/$1.ts')
      },
      {
        find: /^@zana-ai\/zcc-contracts\/host-rpc$/,
        replacement: resolve(__dirname, 'packages/contracts/src/host-rpc.ts')
      },
      {
        find: /^@zana-ai\/zcc-db$/,
        replacement: resolve(__dirname, 'packages/db/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-host-workspace$/,
        replacement: resolve(__dirname, 'packages/host-workspace/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-contracts\/terminal-execution$/,
        replacement: resolve(__dirname, 'packages/contracts/src/terminal-execution.ts')
      },
      {
        find: /^@zana-ai\/zcc-contracts\/project-settings$/,
        replacement: resolve(__dirname, 'packages/contracts/src/project-settings.ts')
      },
      {
        find: /^@zana-ai\/zcc-contracts\/runtime$/,
        replacement: resolve(__dirname, 'packages/contracts/src/runtime.ts')
      },
      {
        find: /^@zana-ai\/zcc-server$/,
        replacement: resolve(__dirname, 'apps/server/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-server\/(.*)$/,
        replacement: resolve(__dirname, 'apps/server/src/$1.ts')
      },
      {
        find: /^@zana-ai\/zcc-host-daemon$/,
        replacement: resolve(__dirname, 'apps/host-daemon/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-host-daemon\/(.*)$/,
        replacement: resolve(__dirname, 'apps/host-daemon/src/$1.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-sdk$/,
        replacement: resolve(__dirname, 'packages/plugin-sdk/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-sdk\/testing\/app$/,
        replacement: resolve(__dirname, 'packages/plugin-sdk/src/testing/app-entry.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-sdk\/testing$/,
        replacement: resolve(__dirname, 'packages/plugin-sdk/src/testing/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-sdk\/provider-bridge\/testing$/,
        replacement: resolve(
          __dirname,
          'packages/plugin-sdk/src/provider-bridge-testing.ts',
        )
      },
      {
        find: /^@zana-ai\/zcc-plugin-sdk\/testing\/host$/,
        replacement: resolve(__dirname, 'packages/plugin-sdk/src/testing/host.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-sdk\/provider-bridge\/acp$/,
        replacement: resolve(__dirname, 'packages/plugin-sdk/src/provider-bridge-acp.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-sdk\/provider-bridge$/,
        replacement: resolve(__dirname, 'packages/plugin-sdk/src/provider-bridge.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-sdk\/(.*)$/,
        replacement: resolve(__dirname, 'packages/plugin-sdk/src/$1.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-interaction-contracts$/,
        replacement: resolve(__dirname, 'packages/plugin-interaction-contracts/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-fuzzy-match$/,
        replacement: resolve(__dirname, 'packages/fuzzy-match/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-secret-storage$/,
        replacement: resolve(__dirname, 'packages/secret-storage/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-host-watcher$/,
        replacement: resolve(__dirname, 'packages/host-watcher/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-provider-bridge-acp$/,
        replacement: resolve(__dirname, 'packages/provider-bridge-acp/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-templates$/,
        replacement: resolve(__dirname, 'packages/plugin-templates/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-plugin-build$/,
        replacement: resolve(__dirname, 'packages/plugin-build/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-domain$/,
        replacement: resolve(__dirname, 'packages/domain/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-extension-sdk$/,
        replacement: resolve(__dirname, 'packages/extension-sdk/src/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-extension-sdk\/(.*)$/,
        replacement: resolve(__dirname, 'packages/extension-sdk/src/$1.ts')
      },
      {
        find: /^@zcc\/harness-sdk$/,
        replacement: resolve(__dirname, 'packages/harness-sdk/src/index.ts')
      },
      {
        find: /^@zcc\/harness-sdk\/(.*)$/,
        replacement: resolve(__dirname, 'packages/harness-sdk/src/$1.ts')
      },
      {
        find: /^@zana-ai\/zcc-control\/testing$/,
        replacement: resolve(__dirname, 'packages/control-sdk/src/testing/index.ts')
      },
      {
        find: /^@zana-ai\/zcc-control$/,
        replacement: resolve(__dirname, 'packages/control-sdk/src/index.ts')
      },
      { find: /^@\//, replacement: resolve(__dirname, 'apps/app/src') + '/' }
    ]
  }
});
