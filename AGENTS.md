# AGENTS.md

Zana Command Center — an Electron + React + TS multi-project terminal hub.

CLAUDE.md files are `@AGENTS.md` stubs; edit AGENTS.md only.

## Worktrees

Do not create git worktrees by default; work in the existing checkout.
If one is explicitly requested, put it under `.worktrees/<branch-name>` so repo instructions and tooling stay in the ancestor.

### Dirty checks and local cruft

Untracked files do not make a checkout dirty. Developer tools leave untracked directories in the main checkout (for example `.opencode/`) that are not meant to be tracked. Judge dirtiness from tracked changes only: `git status --porcelain --untracked-files=no`. Do not skip a `git pull --ff-only` on main, and do not stop a post-merge cleanup, because of untracked files; git refuses on its own when an incoming file would overwrite one.

Test runs can leave tracked plugin files modified. Before restoring them, look at `git diff --stat` and `git diff` for each path. Restore only files you did not intentionally edit (`git restore -- <path>`); never `git checkout .`, `git clean`, or `git stash` to clear the tree, and never discard changes you did not inspect. If a test run keeps modifying a tracked file, treat that as a bug in the test and report it instead of working around it.

## Coding and contracts

- Inspect the existing flow before editing. Make the smallest change that solves the problem, test likely failure modes and report any verification gaps.
- When renaming a concept, search for the old name in files, query keys, constants, tests and documentation as well as type references.
- Validate external data at the boundary. Narrow unknown values there, apply defaults once and pass explicit typed values internally. Keep one-off types local and share types for cross-package contracts.
- Give missing or nullable fields a defined meaning. Implement accepted fields end to end or remove them with an appropriate compatibility plan.
- Keep product policy on the server and host-local execution and provider translation in the daemon. Preserve main-process authorization for desktop actions.
- For each user-facing capability, decide whether CLI and SDK access apply. Route supported controls, shortcuts and API calls through the same authorized action. Update the CLI guide or plugin skill and explain any deliberate gaps in the PR.

## Engineering Rules

1. **The renderer is untrusted — main authorizes.** Validate any path / projectId / cwd in main before granting access; renderer-side checks are advisory.
2. **Confine paths before trusting them.** A renderer- or agent-supplied path is a trust anchor only after `realpath`-matching a registered project (or a HOME/cloneRoot base).
3. **Subscribe long-lived emitters once, at app init** — never inside `createWindow()` (it re-runs). Release every subscription, timer, and per-session resource on its shutdown path.
4. **Shared-file writes are atomic and serialized** — tmp + uniquely-suffixed rename, plus one in-process mutex for read-modify-write (or be strictly append-only).
5. **Keep heavy, unbounded work off the main event loop** — bound/`LIMIT`/paginate growing reads; an accumulating store needs a retention cap.
6. **Core never names a specific extension in logic.** Concrete ids appear only in the `MAIN_MODULES` (empty) / `APP_MODULES` (`docs`) registration. The `'zana'` module-id literal must not appear anywhere in `apps/app/src/**` code; `apps/app/src/__tests__/rule6-zana-literal.guard.test.ts` fails on any bare `'zana'`/`"zana"` token in comment-stripped renderer code. The registration site is guarded by `apps/server/src/services/extensions/__tests__/core-extension-separation.guard.test.ts`.
7. **Promotion to a built-in is deliberate and bounded** — only when the broker can't grant the capability even scoped, and the trusted version (`builtinExec`/`builtinFetch`) is no weaker than its broker-gated twin (redirects, body cap, timeout).
8. **New or modified code needs at least 80% test coverage**, covering meaningful branches and failure paths. For Electron main/renderer seams, also add or update the built-Electron E2E test. Before completion, run the focused tests plus any matching command in the Verification triggers section (`docs/live-zana-verification.md`).
   Docs: a change a user can see needs a doc update in `docs/**`, `website/**` or `content/videos/**` (not `docs/releases/**`, `docs/plans/**`, `docs/research/**`, `docs/third-party/**` or dated notes), or the `no-docs-needed` label plus a `No docs needed: <reason>` line in the PR body. The CI "Docs check" enforces the paths in `scripts/docs-required-paths.json`; read that file before deciding. It is a floor, not the definition of user-facing: do not park user-visible behavior in a path the check does not trigger on (for example `apps/desktop/src`) to avoid it.
   Zana Helper indexes existing published guides. Put new standalone user guides in `docs/help/` for automatic inclusion.
9. **PR monitoring means diagnose and repair.** Watch checks until complete. On failure, use `gh run view <run-id> --job <job-id> --log-failed`; for external checks, `gh api repos/<owner>/<repo>/commits/<sha>/check-runs` then `gh api repos/<owner>/<repo>/check-runs/<id>/annotations` for file, line, rule, and remediation. Fix, verify locally, push, repeat until every required check passes.

## Native runtime and test isolation

- Never flip the installed SQLite addon between Node and Electron. `pnpm rebuild:electron` prepares the Electron ABI cache without replacing Node's binary. Product DB connections use `createSqliteDatabase` (or `sqliteNativeBinding`) from `@zana-ai/zcc-db`.
- `pnpm build` for production output; `pnpm test:e2e -- <spec>` for a private build; `pnpm test:e2e:only -- <spec>` snapshots an existing build. Direct Playwright uses the same isolation. Do not run `electron-vite build` directly or hand-copy native binaries into the installed package.
- Dev output is `out-dev/`, production `out/`. The shared build lock covers preparation and snapshots, not test runs. Each Playwright invocation owns `e2e/.artifacts/runs/<id>`; never clear another run's files.
- E2E homes are isolated by bootstrap; never write or restore the real user's config from a fixture. Regression checks: `docs/native-runtime-isolation.md`.

## Local verification

- Run tests under the pinned Node major (`volta.node` in `package.json`, `.nvmrc`; currently 22). Vitest and `pnpm verify:fast` fail fast on another major, because jsdom storage mocks and zlib output differ by Node version. `ZANA_ALLOW_NODE_MISMATCH=1` overrides on purpose.
- Day-to-day changed-code verification: `pnpm verify:fast`. It runs typecheck, `vitest run --changed origin/main`, and source-text guard tests. Full CI remains merge authority.
- Run E2E and full verification (`pnpm test:e2e*`, `pnpm verify:full`) in a delegated subagent or background worker when the harness supports one, not in the main thread. Use the harness's smallest model tier (for example Claude Haiku) when the worker only runs and reports, and a mid tier (for example Claude Sonnet) when it must also triage or fix failures; never the top tier. The worker returns only pass/fail counts, failing spec names, the first error line per failure, and the `e2e/.artifacts/runs/<id>` path; the main thread opens artifacts only for failures it is fixing. Start long runs at the end of a phase rather than idling on them in a large context. A worker's green summary does not replace live verification (`docs/live-zana-verification.md`).
- `website/` is both a pnpm workspace member and a standalone npm app: CI installs it from `pnpm-lock.yaml`, the Docker/Heroku image from `website/package-lock.json`. After any change to a `package.json`, run `pnpm deps:sync` and commit both lockfiles. Dependabot PRs get this from `.github/workflows/dependabot-lockfile-sync.yml`, which runs hourly and on demand from the Actions tab (not `pull_request_target`, which public repositories restrict by default; it runs `scripts/dependabot-lockfile-sync.mjs`, refuses any PR that changes more than dependency fields and lockfiles, and dispatches CI and Dependency review on its commit); if it has not run yet or failed, check out the PR branch, run `pnpm deps:sync`, and push. Do not delete `website/package-lock.json`. `pnpm deps:check` verifies only; the `website-lockfiles` guard runs it in `verify:fast`.
- Pre-push first runs the org-string scan (`docs/org-string-scan.md`): patterns come from a file outside the checkout, absent file means skip with a notice, `pnpm scan:org` scans HEAD and `pnpm scan:org:push` the pushed range. Reports show file and line only; never print or commit matched values.
- Pre-push verifies feature branches in an isolated snapshot with typecheck, changed tests, and source-text guards. Protected refs and unsafe push shapes run `pnpm verify:full`, except on Windows, where `verify:full` cannot pass and those pushes get the change-aware fast path against `origin/main` instead (CI remains the merge authority); deletion-only pushes skip. Policy: `docs/native-runtime-isolation.md`.

### Optional TinyNod review and skips

Guide: `docs/tinynod-local-review.md`. Opt-in is `git config zana.tinynod.enabled true` or `ZANA_TINYNOD_REVIEW=1`; the pre-push adapter (`scripts/tinynod-pre-push-review.mjs`) runs an advisory review when enabled. Setup, opt-in/out, reading results, and troubleshooting are in the guide.

- Do not install TinyNod from public npm. Verify the installed executable's provenance against a distribution confirmed by the CodeNod maintainers before any TinyNod command (including `--version`), hook exercise, credential setup, or opt-in. If provenance is unknown, leave review off and follow the guide's installation-source instructions.
- When reporting a push or handoff, state the skip/review reason, base, head, and which checks ran (Zana verification, TinyNod). Include no secrets, config bodies, or prompt contents.
- Never claim a change was reviewed by TinyNod when review was skipped, failed, timed out, or returned non-JSON; that is a warning, not a clean review.
- Never use `TINYNOD_SKIP_HOOK` to hide findings. It skips TinyNod only; Zana verification still runs.
- The full pre-hook skip is a separate permission. If used, list every skipped gate (Zana verification and TinyNod).
- Never run `tinynod hooks install` or change global `core.hooksPath`; Zana owns `.githooks`.
- To exercise the pre-push hook or the TinyNod adapter without pushing, follow "Test the hook without pushing" in the guide. Do not read, print, or curl with the TinyNod key; the hook reads its own config.

## Product Design Rules

- **Call the switchable app configuration a View.** Engineering, FDE, Sales and personal copies are views. Use “view template” for a shareable marketplace layout. Keep account, bot and harness profiles in their own terminology.

- **Use the shared picklist for single-choice fields and filters.** In the renderer, use `components/ui/PopoverPicklist`. Plugins use `@zana-ai/zcc-ui/popover-picklist` or their wrapper around it. Give the trigger an accessible name, enable search for long lists, and keep short lists directly selectable. Test by opening the listbox and choosing an option. A native HTML `<select>` opens an operating-system menu outside the app theme.
- **Explore meaningful UI changes interactively.** When building or substantially changing a user-facing Zana feature or plugin, proactively show a realistic, clickable mock early, with meaningful alternatives or a Current / Proposed comparison where useful; do not wait for an explicit mockup request. Make the interactions under review work. In Zana desktop, show the preview in the thread's in-app browser; in remote chat, return an accessible preview or artifact through that conversation. Use the `zana-ui-proposals` skill when available. Keep trivial fixes lightweight, honor explicit requests to implement directly, and continue within existing authorization without adding an automatic approval gate.
- **A project has a fixed local or remote target.** Local projects browse their local checkout, remote projects their registered remote checkout. Explorer must not expose a Machine selector or a separate machine/path header, even when backend source mappings exist; thread explorers keep their recorded environment scope internally.
- **Choose a layout per feature; never expose it as a preference.** A panel is either a centered reading/configuration surface or a full-width workbench, encoded in its layout classes. No global "Centered / Full width" Settings control.
- **Reuse the shared Calendar Agenda for calendar surfaces.** Use `CalendarAgenda` from `@zana-ai/zcc-ui/calendar-agenda` and supply the data source. See [Calendar agendas](docs/extensions-authoring.md#calendar-agendas).
- **Keep catalogues distinct by ownership.** ZCC-installed extensions are **Plugins** in the ZCC Plugins hub. Claude Code's `~/.claude/plugins` catalogue is a compatibility surface and must not appear as a competing Settings destination unless a user explicitly asks.
- **Sidebar folders are Projects, not Workspaces.** User-facing copy (website, docs, Plugin Guide, in-app guides) says **Project**. Keep API tokens (`placement: "workspace"`, `--source workspace`, `personal-workspaces/` on disk) unchanged.

## Cross-cutting invariants

- **Help videos publish independently of app releases.** Add/revise the public catalogue and immutable media under `content/videos/`; read `content/videos/AGENTS.md` and `content/videos/README.md`. Merge content into `main` and run `pnpm exec tsx scripts/check-help-videos.ts`. Preserve stable IDs and compatibility bounds; do not add future videos only to the bundled renderer list or tag an app release just to publish a video.
- **Every Zana video opens with the Zana intro.** Use `docs/media/zana-intro/` (light or dark to match the video). Frame 0 must show the Zana logo in the middle, never an empty background. Read `docs/media/AGENTS.md` before making or revising a video.

- **Core is portable; integrations are extensions.** No environment- or vendor-specific behavior in core. Integration points are the generic SSH parser (`apps/server/src/services/projects/ssh-config.ts`) and the extension SSH-host-provider seam; environment-specific integrations ship as separately distributed extensions, never in this tree.
- **Plugins are full-trust in-process after install and are not meant to receive host-daemon tokens.** Known gap (H1): same-user plugin code can still read `host-enroll.token`, which holds only a per-start peer-control secret (it authorizes peer-channel registration, not host enrollment; the enroll token travels by private IPC and env). The desktop-owned daemon mints its host key on every launch and keeps it in memory only (no `auth.json`); standalone, remote and E2E hosts still persist `auth.json`. Review before merge is the main control until a sandbox exists (H7). The plugin worker gets an allowlisted environment and `ZCC_HOST_ENROLL_TOKEN` is removed from the server environment after startup (`apps/server/src/plugins/plugin-env.ts`); that reduces exposure, it is not a boundary.
- **Verify child-process integrations at the real Electron production boundary**, not only via mocks, shell, or Node/Vitest — Electron main once truncated piped child stdout at exactly 8192 bytes while shell and Vitest saw the full payload. For every main-process CLI integration, test realistic output size, env/HOME, cwd, executable resolution, timeout, and exit/error behavior through the full IPC-to-UI flow in the built app. When pipes can't be proven complete, capture to uniquely named `0600` temp files with a size cap, timeout, concurrency bound, and cleanup on every path. Never swap a proven capture mechanism for `execFile` or piped `spawn` on unit-test or shell evidence. Example (OpenCode discovery): `apps/host-daemon/AGENTS.md`.

## Verification triggers

Triggers: Job Team launch surfaces; thread/CLI Agent lifecycle and configuration (spawn, stop, mode, reasoning, permissions, plugin catalog injection: `PtyManager.create()`, `term.create`, `/api/v1/cli-agents`, `acpMode` / `reasoningLevel` / `permissionMode`, `harnessRouting`, `zcc thread` / `zcc agent`); memory CLI (`contributeInstructions`, `zcc memory`); BrowserView / `zcc browser`; OpenCode discovery; packaged plugin runtime and plugin authoring; Windows title bar overlay (`titleBarOverlay`, title bar `--bg-base` / `--inset-chrome` / `--titlebar-h`). Touching any of these requires reading [docs/live-zana-verification.md](docs/live-zana-verification.md) for the exact command before claiming verification.

## Coupling index

Before comparing Squads with Claude Unleashed or proposing external-workflow parity, read [Squad comparison authoring](docs/squad-comparison-authoring.md). Preserve deliberate capability-versus-workflow distinctions and pin external evidence.

Detail lives next to the code and loads when you work there. Read the file before changing that area.

- Host callback routes (`/internal/hosts/*`), SSH pairing forwarder + relay allowlists, host protocol bumps → `apps/server/src/http/AGENTS.md`
- Spawn argv/env assembly (`PtyManager.create`, `@zana-ai/zcc-spawn-plan`, golden-argv), launch identity registry, OpenCode role/model + discovery → `apps/host-daemon/AGENTS.md`
- Permission broker `"*"` wildcard, `PersonaTeamRegistry`, lifecycle hooks `onInstall`/`onUninstall`, uninstall storage purge, `projectTab.global` → `apps/desktop/src/extensions/AGENTS.md`
- Local plugins, plugin starter templates, packaged plugins, plugin authoring outside the checkout → `apps/server/src/services/extensions/AGENTS.md`
- Plugin-contributed skills + MCP servers, bundled skills + per-project MCP config → `apps/server/src/services/skills/AGENTS.md`
- Feed category registry (SIGNAL vs NOISE) → `packages/domain/AGENTS.md`
- Feed-noise classifier, Activity Feed → `apps/server/src/services/feed/AGENTS.md`
- Inbox `inbox_push`/`inbox_search` split, Inbox AI Summary → `apps/server/src/services/inbox/AGENTS.md`
- Auto-close-idle → `apps/server/src/services/followups/AGENTS.md`
- Shared `gus-*`/`zana-*` CSS, `.module-panel-slot` placement, sidebar automation toggles → `apps/app/AGENTS.md`
- Plugin Guide surfaces roster → `plugins/plugin-guide/AGENTS.md`
- Release feed + release notes rules → `docs/releases/AGENTS.md`
