# Live Zana verification

Exact verification commands for changes that touch launch, memory, browser, plugin, or window surfaces; root `AGENTS.md` points here.

| Change touches | Run | Details |
| --- | --- | --- |
| Job Team owner-launch surfaces (Team UI, CLI Agent owner, Modern ACP owner) | `pnpm run test:e2e:jobteam` | `docs/job-team-e2e.md` |
| Squad launch composer, Inbox plan card, plan correction (Review plan, findings), runtime escalation for steps no worker can take (`Required role`, `apps/server/src/services/launch/`, `apps/desktop/src/plan-correction/`, `team-routing-enforcement`) | In addition to `pnpm run test:e2e:jobteam`: `pnpm test:e2e -- e2e/squad-proposal-flow.spec.ts`, `pnpm test:e2e -- e2e/squad-plan-ui-copy.spec.ts`, `pnpm test:e2e -- e2e/squad-plan-must-fix.spec.ts`, `pnpm test:e2e -- e2e/squad-plan-correction-card.spec.ts`, `pnpm test:e2e -- e2e/job-team-no-route.spec.ts`, `pnpm test:e2e -- e2e/job-team-plan-correction.spec.ts`, `pnpm test:e2e -- e2e/job-team-plan-correction-goal.spec.ts`, `pnpm test:e2e -- e2e/job-team-plan-correction-schedule.spec.ts` | `docs/job-team-e2e.md` |
| Thread / CLI Agent spawn, mode, reasoning, stop, plugin catalog injection: `acpMode`, `reasoningLevel`, `permissionMode`, `/api/v1/cli-agents`, `term.create`, `harnessRouting` / `executionState` / `modelLevel` / native roles, host-daemon harness providers, `PtyManager.create()`, Control SDK launch/wait, plugin session instructions, `zcc thread` / `zcc agent` | `pnpm live:mode-reasoning` then `pnpm live:memory` | `docs/control-sdk.md` |
| Memory CLI, catalog injection (`contributeInstructions`), scope isolation, `zcc memory` | `pnpm live:memory` | `docs/control-sdk.md` |
| Plugin `sdk.cliAgents` (`apps/server/src/services/cli-agents/`, `plugin-cli-agents.ts`, `agent-status-reseed.ts`, `product-event-forwarder.ts` reset hook, `terminals:onAgentStatus` seeding) | `pnpm test:e2e -- e2e/plugin-cli-agents.spec.ts` | `docs/extensions-sdk-reference.md#cli-agents-read-api` |
| Plugin prompt writes `insertText` / `submitText` (`apps/server/src/plugins/plugin-cli-agents.ts`, `apps/desktop/src/runtime/cli-agent-prompt-ops.ts`, `apps/desktop/src/ipc/agent-submit-approval.ts`, `apps/desktop/src/window/approval-sheet.ts`, host-daemon `term.insert` / `term.submit` in `apps/host-daemon/src/pty-prompt-text.ts` and `pty.ts`) | `pnpm test:e2e -- e2e/plugin-cli-agents.spec.ts` and `pnpm test:e2e -- e2e/admission-prompt-text.spec.ts` | `docs/help/plugin-agent-prompts.md` |
| BrowserView leases, loopback CDP, capture, cookie import-source redaction, `zcc browser` / `experimental_desktopBrowsers` | `pnpm live:browser` | `docs/control-sdk.md` |
| OpenCode discovery, filtering, launcher, model catalog | see doc | `apps/host-daemon/AGENTS.md` |
| Packaged plugin runtime seams | `pnpm test:e2e -- e2e/packaged-provider-startup.spec.ts` | `apps/server/src/services/extensions/AGENTS.md` |
| Plugin worker sandbox (profile, grants, exceptions, packaged plugin paths) | `pnpm test:e2e -- e2e/plugin-sandbox-harness.spec.ts` (macOS; Linux needs `ZCC_E2E_PLUGIN_SANDBOX_LINUX=1` and bubblewrap). Release runs it against the packaged app with `ZCC_E2E_EXECUTABLE_PATH`; it fails on any plugin that is missing, not running after reload, not enforced, or reporting a denial. | `apps/server/src/services/extensions/AGENTS.md` |
| Plugin authoring loop | `pnpm test:e2e -- e2e/plugin-authoring-live.spec.ts` | `apps/server/src/services/extensions/AGENTS.md` |
| Windows title bar overlay (caption button colours, `titleBarOverlay`, title bar `--bg-base` / `--inset-chrome` / `--text-muted` / `--titlebar-h`) | On Windows: `pnpm test:e2e -- e2e/windows-titlebar-overlay-theme.spec.ts` (skips on Linux CI) | `apps/desktop/src/window/titlebar-overlay.ts` |

Live suites (`live:*`) need an attached app on `:8780`/`:8781`, an enrolled host-daemon, and a host shell (`unset ZCC_SESSION_ID`). Preflight skips with `console.warn`, so a verify that finishes in milliseconds is a false green. Keep them off `pnpm live:matrix`.

The scripts set `ZCC_LIVE_CONTROL=1` through `cross-env`, so they run the same from cmd.exe, PowerShell, Git Bash, macOS and Linux. On Windows, clear the session variable for your shell first: `set ZCC_SESSION_ID=` (cmd.exe), `Remove-Item Env:ZCC_SESSION_ID` (PowerShell) or `unset ZCC_SESSION_ID` (Git Bash). Package scripts must stay runnable under cmd.exe. `scripts/package-scripts-portable.guard.test.ts` catches the common POSIX-only patterns (a `VAR=value` prefix, `$VAR` / `$(…)`, single-quoted arguments, `rm -rf` and similar commands) in the root and every `pnpm-workspace.yaml` package. It is a static text check, not a cmd.exe run, so other constructs can still slip through.

## Remote Squad seat on Cursor (manual live run)

There is no scripted live suite for a Cursor Squad seat on a remote (ssh) Project. Unit tests cannot prove the parts below, so run them once by hand against a real remote host before calling the change verified. Use a throwaway Project and persona; do not point it at a real repository.

1. Remote host: `cursor-agent` on the PATH, logged in (`cursor-agent status`), `tar`, a writable `$HOME`, and an sshd that allows `AllowTcpForwarding` for loopback. Local ssh must connect without a password prompt (key or agent): the install call runs with `BatchMode=yes`.
2. Launch a Squad whose seat uses the `cursor-yolo` profile on that remote Project, with a persona that has instruction text and one denied command, for example `Bash(git push:*)`.
3. Check, on the remote host:
   - `~/.zcc-seats/<session id>/zcc-seat/` exists, directories `0500`, files `0400`.
   - `ps -ef | grep -i cursor` and the local `ps` show no MCP credential (the last path segment of the `mcp.json` URL) in any argv.
   - The agent can call a `zcc-inbox` tool, and a denied command is refused by the gate.
4. Failure messages: remove `cursor-agent` from the remote PATH, log it out, make `$HOME` read-only, and block remote forwarding in sshd. Each launch must be refused with a message naming which is missing. The logged-out check relies on `cursor-agent status` printing "not logged in"; confirm that wording on the installed version.
5. Reconnect: drop the ssh link and confirm the tmux session re-attaches and the gate still answers.
6. Sweep: a seat directory untouched for 24 hours is removed by the next seat install on that host; a seat that keeps making tool calls refreshes its directory timestamp and is spared.
