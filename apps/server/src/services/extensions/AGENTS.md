# Extensions service coupling notes

## Local plugins are ordinary installs + pointer

Invariants:
- "create your own plugin" (`CreateExtensionDialog` → `extensions:createLocal`) mints unique id, scaffolds into `~/zcc-workspace/extensions/<id>`.
- Scratch working dir is never HOME, a project, or `~/.zcc`.
- Reload/Continue re-derive the working dir from main's `local.json`, never renderer/agent free-text; renderer passes only an id (Rule 1).
- Registers dedicated project `Ext: <title>` (`category: 'Extensions'`, `EXTENSION_PROJECT_CATEGORY`), idempotent by path + self-healing.
- Opens Creator agent (`builtin:ext-creator`, `baseProfile: claude`, `permissionMode: acceptEdits`) bounded to working dir.
- Agent output INERT until main path-installs via `PluginService`.
- No "trust local" fast-path; same install/enable confirm as any plugin.
- Path installs (incl. this one and `zcc plugin install .`) are refused unless the user enabled Settings → Experimental → Install plugins from a local folder; git/npm/archive/custom-catalog are always refused.

Why: Scaffold includes `AGENTS.md`/`CLAUDE.md` for orient + trust boundary + `zcc plugin dev` loop. Local stored beside install in `local.json` (`discovery.markLocal`/`getLocalRecord`/`clearLocal`, keyed id → `{ workingDir }`), never inside plugin dir.

Where: `local-extension.ts mintLocalId`, `workingDirFor(scratchWorkspaceRoot(), id)`. `local.json` read by `reinstallLocal(id)` which sanity-checks plugin id matches registry key (ID_MISMATCH). `localInfo`/`createLocal` return working dir + dedicated Extensions-category project id (re-derived via `ensureExtensionProject`, Rule 1). Hub reads `entry.source === 'local'` for badge + local actions.

Guard: `apps/server/src/services/extensions/__tests__/local-extension-install-seam.guard.test.ts` scans `local-extension.ts` source for `~/.zcc`; naive backtick-pairing desyncs on lone backtick in code.

When changing: `'Extensions'` category string shared with ListPane `projects:extensions` group — change both. Uninstall calls `clearLocal(id)` but LEAVES working dir on disk (user's in-progress work); a re-create mints a fresh id, never reclaims the orphaned dir. Leftover `extension.json` working dirs still pack through `installFromDir`.

## Starter generated from @zana-ai/zcc-plugin-templates

Invariants:
- `scaffoldLocalExtension` calls `scaffoldPlugin()` which writes from `pluginScaffoldFileMap` in `packages/plugin-templates/src/files.ts`.
- Generates `package.json` `zcc` plugin (panel / main-panel / mcp-consumer / agent-preset).
- Tokens are scaffold args (`id`, `name`, `description`), not `__EXT_ID__` substitution.
- Generates identical `AGENTS.md` and `CLAUDE.md` (both from `claudeMd()`) plus `LIVE_TEST.md`; `packages/plugin-templates/src/index.test.ts` asserts they match.

Why: No `extension.json` disk template; enhance starter by editing file map.

Where: File map defines kinds, `definePluginApp` panel, server factory, skills, MCP. Creator auto-loads `AGENTS.md`/`CLAUDE.md` as project instructions; `extension-creator` / `zcc-plugin-authoring` skills are deeper reference.

Guard: Install-seam guard backtick gotcha documented in test; avoid stray backticks in `local-extension.ts` non-template-literal code.

When changing: Update file map for starter enhancements; generated `AGENTS.md`/`CLAUDE.md` references stay in sync with skills; starter teaches `.module-panel-slot` fill pattern (`height: '100%'`).

## Packaged plugins ship compiled runtimes

Invariants:
- `scripts/before-pack-plugins.mjs` runs for every electron-builder packaging; produces `out/packaged-plugins`.
- Bundles server/app/pty entries, prebuilt `dist/host.js` + checksum, skills, branding, declared `zcc.extra.runtimeAssets`.
- Never copy plugin sources or node_modules into app.
- `loadPluginHostArtifactSnapshot` validates shipped bridges without rebuilding.
- Failed bridge retains unavailable provider declarations for existing threads; clears usable model choices; directs users to Plugins.

Why: Runtime assets referenced by URL must be declared (e.g., Salesforce `playground/dist`). Path installs rebuild; builtin rebuilding requires `watchBuiltinPluginSources` (managed development). Failed replacements preserve last running generation.

Guard: `e2e/packaged-provider-startup.spec.ts` covers retained source, compiled runtimes, corruption, recovery. Mac and Windows release gates also run it against actual packaged executable.

When changing: Run E2E on these seams; verify packaging includes declared runtime assets; ensure failed bridge preserves last-good generation.

## Core plugin recovery

Settings > Development owns host-daemon relaunch and Restore plugins; neither action depends on a plugin RPC or launching an agent. Recovery copies bundled runtimes from the installed app into a fresh managed generation, without network access or compilation. Release packaging does not generate or publish separate plugin recovery assets. Missing or damaged app resources require reinstalling Zana; never fall back to an installed override as the recovery source.

Bundled recovery generations retain their reserved identities and survive restart until the app version changes. Source watchers must not rebuild them. Ordinary marketplace installs still cannot replace reserved ids. Recovery honors independent installs' recorded sources and version pins; local-only plugins are skipped. Every replacement uses the durable activation/data rollback path; local source folders, plugin settings, secrets, data and enablement are preserved. Keep rollback roots inside managed storage, and keep journal-referenced generations until recovery finishes.

Guard: `e2e/development-recovery.spec.ts` proves corrupt-provider recovery through core Settings, data/secrets/enablement preservation, daemon relaunch, restart, offline restoration and damaged-app failures at the built-Electron boundary. It also exercises real Git/npm children, large Git ref output, pinned npm integrity and a fresh npm archive download. Recovery must not reuse npm's ordinary cache.

## Plugin environment

Invariants:
- The plugin worker (a forked child process, not a thread; async IPC through `plugin-process-port.ts`, so `services.use` calls are async) gets `pluginWorkerEnv()` (`apps/server/src/plugins/plugin-env.ts`): an explicit allowlist, matched case-insensitively (Windows), never the server env.
- `api.process.spawn` children get `pluginChildEnv()`: the worker allowlist plus tool variables and tool-family prefixes (`GIT_*`, `NPM_CONFIG_*`, ...) with credential-looking names removed; the Zana credential denylist wins. `GIT_CONFIG_KEY_*`/`VALUE_*`/`PARAMETERS`/`COUNT` and proxy `user:pass@` are held back from plugin-chosen children (`gitCredentials` / `registry` options lift that for Zana's own commands). `plugin-source-command.ts` (git and pnpm, two callers incl. `plugin-process.ts`) takes `credentials: 'git' | 'registry' | 'none'`, default `git` for the `git` command else `none`. `git` passes only `GH_TOKEN`/`GITHUB_TOKEN`/`GITLAB_TOKEN`; `registry` (pnpm) passes only `NPM_TOKEN`/`NODE_AUTH_TOKEN` and credential-looking `NPM_CONFIG_*`/`PNPM_*`. Plugin code never chooses that command. Residual: `packages/plugin-build/src/toolchain.ts` spawns a toolchain install with full `process.env`.
- A new credential variable needs no list entry for plugin children (unlisted names are dropped), but add Zana-owned secrets to `PLUGIN_ENV_DENYLIST` so a prefix can never admit them.
- `callService` forwards only services that plugins `provide`; core registers none, so check this again before adding a core-provided service.
- `createProductHttpContext` and `http/listen.ts` delete `ZCC_HOST_ENROLL_TOKEN` from `process.env` once the token is held in memory. Anything that reads it from env must run before that. The token is never written to disk; the desktop supervisor fetches it over private IPC (`host-enroll-token`).
- `host-enroll.token` (0600) holds `ctx.peerControlSecret`, a random per-start value distinct from the enroll token. It keys only `/api/v1/peer-channel-register`, read by the host daemon's `peer-control.ts`. Same-user code that reads it can register a peer channel for this app instance but cannot enroll hosts or call `/internal/hosts/*`. Harnesses (`isolated.ts`, `e2e-thread-stack.mjs`, `dev-local.mjs`) must not write that file.
- Opt-in `AppConfig.pluginLegacyEnv` (Settings > Experimental) gives non-bundled workers, and their `process.spawn` children (`createPluginApi` `legacyEnv`), `legacyServerEnv` (server env minus denylist) instead of the allowlist (`pluginWorkerEnv(source, { legacy })`, `legacyEnvFor` in `plugin-service.ts`). `refreshLegacyEnv()` restarts them on change; both the HTTP config route and the utility-entry config event call it. The denylist still wins. Temporary: remove when the declared-env manifest field lands.
- A bundled plugin (`isTrustedBundledRow`: a `builtin` row whose source names the bundled definition for that id, or its externalized `builtin:` migration source; a failed bundled recovery keeps the occupant's real source kind, #1256; rows already relabelled by the old behavior are not repaired at startup, because they cannot be told apart from genuine bundled rollbacks, so they keep bundled-only worker input until reinstalled) may declare exact worker variable names in `zcc.extra.serverEnv` (`parseDeclaredEnvNames`, `pluginWorkerEnv(source, { declared })`, passed as `declaredEnv` by `plugin-service.ts`). Names are validated, capped at 32, and the Zana denylist still wins. User-added plugins cannot declare; they use `pluginLegacyEnv`. Stopgap until the declared-env manifest field (#1157) adds install-time consent. The GitHub plugin declares `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GH_HOST`, `GH_CONFIG_DIR` so `gh auth token` keeps working for token-only and GHES users.
- The allowlist stays generic; never name a plugin's variables in it (Rule 6). A plugin that needs a secret reads it through settings or secrets.

Why: reduced exposure only. Same-user plugin code can still read the peer-control secret in `host-enroll.token`, and `auth.json` on standalone, remote and E2E hosts, until plugins are sandboxed. The desktop-owned daemon mints a fresh host key every launch, keeps it in memory, and deletes a superseded `auth.json` (`keepsHostKeyInMemory`, `removeSupersededHostAuth` in `apps/host-daemon/src/enroll-runtime.ts` and `machine-auth.ts`); `ZCC_E2E_HOME` keeps the file so specs can act as the local host.

Guard: `plugin-env.test.ts`, plus the worker, spawn, source-command and product-context tests that assert the token is absent.

## Independent plugin migration and moved source recovery

- `EXTERNALIZED_PLUGINS` is the host-owned successor registry. Startup migrates existing builtin rows only; fresh profiles and removed plugins stay optional.
- Packaging fetches compiled compatibility runtimes from those independent repositories into `plugins/migration-runtimes/<name>`. These are absent from the auto-install catalogue. Missing or invalid fallback artifacts must fail packaging.
- Before network migration, retain a managed runtime generation. When an upgrade already removed the previous app resources, seed that cache from the packaged compatibility runtime. Offline restarts keep using the cache; registration roots it against generation pruning.
- A missing local source offers Locate / official-switch choices derived by the server. Electron main owns the folder picker and canonical containment check; the service checks the same plugin id, lifecycle and registration before activation. Never replace a healthy developer folder automatically.
- Location recovery stages a runtime copy but retains the selected source pointer for Reload. Both journal roots remain managed; settings, secrets, KV and database state use the existing durable activation rollback. Original source folders are never deleted.

Verification: `plugin-service.externalized.test.ts`, `plugin-source-repair.test.ts`, `scripts/package-migration-runtimes.test.ts`, and `pnpm test:e2e -- e2e/plugin-source-recovery.spec.ts e2e/packaged-provider-startup.spec.ts`.

## Plugin authoring must work outside checkout

Invariants:
- CLI `scripts/postbuild.mjs` includes esbuild's platform binaries and SDK app facade/types in `dist/`; `extraResources` copies complete tree.
- Scaffolds teach in `AGENTS.md`, `CLAUDE.md`, and `LIVE_TEST.md`; skills `zcc-plugin-authoring` / `extension-creator` aligned.
- Path install is gated by the folder-install opt-in; live verification (`e2e/plugin-authoring-live.spec.ts`, manual) must enable it first.
- `plugin dev --once` must return nonzero on failure; reload HTTP ack insufficient (PluginService preserves last-good generation).

Why: Repo-local CLI test can hide missing packaged dependencies.

Guard: `packages/cli/src/__tests__/bundled-bin.test.ts` and `e2e/plugin-authoring-live.spec.ts` copies CLI outside repo, verifies create/install, UI↔CLI, reload/persistence, broken builds, failed backend replacements in Electron.

When changing: Run both bundled-bin unit test and live E2E for authoring-loop changes; verify `--once` returns nonzero on failure.

## Plugin modals and full-window overlays

Rule: Portal any full-window overlay (modal backdrop, dialog, popover) to `document.body`. An overlay rendered in place must carry `aria-modal="true"` (or the `.modal-backdrop` / `.palette-backdrop` class) so the shell lifts its panel above the chrome.

Why: Plugin panels mount inside `.split-workspace` (`z-index: 0`, a stacking context). An unmarked in-place backdrop is trapped in it, so the sidebar and titlebar paint above it and stay undimmed regardless of its `z-index`. The `.shell-main > :has(...)` rule in `apps/app/src/styles/global.css` raises the panel only while it holds one of those markers. The host doesn't expose ReactDOM to disk bundles; see `plugins/design-docs/src/app/portal.ts`. Body-portaled content loses panel-scoped CSS variables, so add the overlay root to that plugin's token selector.

Guard: `apps/app/src/__tests__/plugin-fullscreen-overlay-portal.guard.test.ts` scans every plugin folder, per file, for CSS rules, style objects and Tailwind `fixed inset-0` overlays that neither portal nor carry a marker. It also pins the marker list to the `global.css` rule.

When changing: Keep the guard's markers and the `global.css` lift rule in sync; verify the dim covers the sidebar and titlebar in the built app. Rebuild a plugin's committed bundle (`app.js`) after editing its source.

## Plugin worker OS sandbox (H7, macOS Seatbelt and Linux bubblewrap)

Rule: `apps/server/src/plugins/plugin-sandbox.ts` builds a Seatbelt profile or a bubblewrap argv and `planPluginWorkerLaunch` decides how the plugin worker starts. `pluginSandboxEnforced()` decides: unset or `'enforce'` enforces (default since #1214 PR 8), `AppConfig.pluginSandbox: 'off'` or `ZCC_PLUGIN_SANDBOX=off` (env wins) disables; config file or env only, no UI; read when a worker next starts. The e2e config fixture pins `'off'` (`scripts/e2e-plugin-sandbox-default.guard.test.ts`); sandbox specs opt in. A refused sandbox posts one Inbox notice per process via `onSandboxUnavailable` (`describeSandboxUnavailable`). `scripts/plugin-not-sandboxed-label.guard.test.ts` pins which plugins declare an `exception` (the hub shows "Not sandboxed: runs programs you choose"). Enforced on macOS means the worker is spawned through `/usr/bin/sandbox-exec` instead of `fork`; a missing `sandbox-exec` refuses the plugin (no unsandboxed fallback). On Linux the worker is spawned through `/usr/bin/bwrap` (fixed paths, never a PATH lookup) with `--unshare-user --unshare-pid`, a fresh `/proc`, a read-only root, an empty tmpfs over HOME and the deny roots, and only the data dir writable. Linux first runs a real `bwrap` probe once per process; if it fails (no binary, user namespaces blocked, default Docker seccomp or masked `/proc`) `planPluginWorkerLaunch` throws `Plugin sandbox unavailable: <probe's first stderr line>` and the plugin is refused, exactly as on macOS (no unsandboxed fallback; #1214 PR 1). `pluginSandbox` is read-only over `PATCH /api/v1/config` (D6: set in the config file only; the worker's deny roots come from `resolveSandboxDenyRoots`, which resolves the data dir like the config store does, so `config.json` is covered even with `ZCC_DATA_DIR` and `ZCC_CENTER_DIR` unset). bubblewrap cannot filter exec by path, so unlike Seatbelt a Linux worker with an `exec` grant can still start binaries visible in the read-only root (filesystem and network confined only; per-path filtering needs Landlock, tracked in the design doc). A worker with no `exec` grant gets the Seatbelt `deny process-fork` equivalent: `planPluginWorkerLaunch` returns a seccomp program (`plugin-sandbox-seccomp.ts`, x86_64 and aarch64 only, otherwise the plugin is refused) that the runtime writes to stdio fd `SECCOMP_FD` for `bwrap --seccomp`; `fork`, `vfork` and a non-thread `clone` fail with EPERM, `clone3` with ENOSYS (glibc falls back to `clone`; EPERM would break thread creation), and every other architecture and the x32 range are denied. `probeBwrap` loads the same filter, so a bubblewrap or kernel that rejects it refuses with the probe's reason. Other OSes (Windows, until S5) report `unavailable` with a reason and run unsandboxed. State reaches the UI as `PluginAppEntry.sandbox`.

Why: Seatbelt has no log-only mode, so gaps are found by running an enforcing profile in `e2e/plugin-sandbox-harness.spec.ts` and checking that every shipped plugin is installed, running and enforced after reload, with no denial reported by the in-worker shim; blocked stderr (EPERM-style) stays report-only because the pattern is broad. Do not rely on the unified log: denials from `sandbox-exec -p` profiles are not logged on managed Macs. The harness covers startup and reload only, and since #1214 PR 7 it is a gate (the release workflow runs it against the packaged Mac app, and `plugin-sandbox-linux` runs it in CI); a plugin that swallows EPERM is seen by the denial shim (below). User builds enforce by default (#1214 PR 8); the harness stays the coverage gate for every shipped plugin. Profiles match canonical paths, so every path is `realpath`-ed first (`/var` is `/private/var`).

Grants (S4, #1149): a plugin may declare `zcc.sandbox` (`fs.read`, `fs.write`, `net`, `netHosts`, `exec`, `env`, `envFrom`; strict schema in `packages/domain/src/plugin-manifest.ts`). `resolveSandboxGrants` turns it into canonical roots and refuses HOME, a parent of HOME, relative or `..` paths and anything overlapping the server data or token roots; each refusal is kept in `dropped`. Without the block the worker profile is unchanged. With it, `net` defaults to false and is enforced as a switch (Seatbelt denies outbound and inbound IP; bubblewrap `--unshare-net`); `netHosts` is documentation for the consent screen and is not enforced, since neither backend can scope by host. `exec` entries are resolved to real paths and allowed on Seatbelt (a child inherits the worker profile); on Linux `exec` is declared, not enforced (see the Rule above), but no `exec` entry means no child process. `env` names reach the worker only for bundled plugins, through the same denylist as `zcc.extra.serverEnv`. `envFrom` (bundled plugins only, `plugin-env-from.ts`) has the host run one fixed command outside the sandbox (`execFile`, no shell, 5 s, 4 KB) and hand the answer to the worker as that variable, so a plugin can hold a credential (github and pr-monitor: `GH_TOKEN` from `gh auth token`) without the keychain or the program that reads it; a set server variable wins, a failure skips it. `hostFiles` (bundled plugins only, `plugin-host-files.ts`, gate `isTrustedBundledRow` shared with `envFrom`) lets the host read one declared JSON file from `<dataDir>/plugin-host-files/` for the worker via `zcc.sandbox.hostFile(name)`: frozen entry list bound at spawn, `O_NOFOLLOW`, fstat and read on the same descriptor, 4 KB, declared primitive keys only, `null` for missing and a throw for unusable. The desktop writes the file there and deletes it on stop. Grants and `dropped` reach the Plugins hub as `PluginAppEntry.sandboxAccess` (`describeSandboxAccess`, rendered by `PluginSandboxAccess.tsx`). github and pr-monitor declare a small grant (`gh`, `~/.config/gh`, net, `envFrom`); bots, google-analytics and slack-bridge declare `net`. Plugins whose worker cannot be confined by a fixed profile (herdr-preview runs user-located binaries under HOME) and plugins whose spawning runs in a host or pty entry the scan does not read (browser-automation, agent-CLI providers, storage-retention) carry an exception-only block (`{ "exception": "<reason>" }`) that keeps the legacy profile and shows the reason. Undeclared access (S6, #1150): `plugin-source-scan.ts` statically scans the server entry and its relative imports for exec, fs, net, dynamic code and addons, and `pnpm lint:plugin-sandbox` (`scripts/plugin-sandbox-lint.ts`) runs it over `plugins/`; a local-folder install is refused with `file:line` findings when the code exceeds its `zcc.sandbox` block (an exception-only block covers everything). The lint fails a plugin with no block only for `addon` and `dynamic-code` and prints exec, fs and net use as a table; reviewed false positives live in `ACCEPTED` in the script. The scan is a tripwire, not a boundary (misses are listed in the file header). Not yet done: failing the lint on exec, fs and net for plugins with no block, and Linux per-path exec filtering (needs Landlock, decision D10; the seccomp fork deny for plugins with no exec grant is in). zana-google-connector now runs under a real grant (`net`, `hostFiles`) with no exception. herdr-preview stays a reviewed exception (#1214 PR 6): its socket `layout.apply` takes a pane `command` and its PTY relay is a shell, so a confined worker could still run commands as the user; its exception text says so. Findings, rejected options and the host-socket-proxy route for a future plugin: `docs/research/herdr-preview-sandbox.md`.

Denial visibility (#1214 PR 4): under `enforced`, the worker installs `plugin-denial-shim.ts` before it imports the plugin. It wraps `fs`, `fs/promises` (and the FileHandle methods of a handle `open` returns), `child_process` sync calls and the `error` event of streams, sockets and child processes (one error object is reported once, since Node's own code re-enters the wrapped functions), notes EPERM, EACCES and EROFS, posts `{ kind: 'denial' }` to the host, and rethrows the original error, so it sees a denial even when the plugin catches it. The host folds messages into `PluginSandboxState.denials` (`recordDenial`: validated, `total` is a floor because the worker stops after 1000 reports, at most 50 distinct samples), which reaches `PluginAppEntry.sandbox.denials` and the harness report. EACCES can be an ordinary file mode, so entries are possible denials. Gaps: native addons and spawned children are not seen, and bubblewrap withholds a path by not mounting it (ENOENT, not counted). Under `off` the shim is not installed. Keep a new fs or process entry point in the shim when Node adds one.

Runtime paths (#1214 PR 2): `api.process.spawn` children run in the host, outside the worker profile, so under enforcement `gateSpawnCommand` (plugin-sandbox.ts, wired through `createPluginApi` `authorizeSpawn` from plugin-service.ts) lets a plugin spawn only a binary its `exec` grant resolved to, and spawns the canonical path it checked. No block or an exception-only block means no spawn; `off` and Windows are ungated. A permitted child is still unsandboxed (residual gap, pinned in `plugin-sandbox.runtime-paths.test.ts`). The profile and bubblewrap argv always make `pluginRoot` read-only, even from scratch (`/tmp`) or under an overlapping `fs.write` grant, because the host re-reads the manifest, `SKILL.md` and MCP definitions from it. Skills and MCP launch run host-side by design.

When changing: Run `plugin-sandbox.test.ts` and `plugin-sandbox.runtime-paths.test.ts` (they exercise real `sandbox-exec` on macOS and real `bwrap` on Linux) and the packaged plugin runtime trigger in `docs/live-zana-verification.md`. `ACCEPTED_DENIALS` in the harness spec is empty by policy: add a plugin id only with a written reason, and never loosen the checks to get green. The Linux harness runs in the `plugin-sandbox-linux` CI job on the bare runner, not in the Playwright container (default seccomp and masked `/proc` make bubblewrap fail there). Locally on a Mac: `ZCC_E2E_DOCKER_USERNS=1 pnpm test:e2e:docker -- e2e/plugin-sandbox-harness.spec.ts` (adds `seccomp=unconfined` and `systempaths=unconfined`; AppImage launches are unverified).
