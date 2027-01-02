---
name: zcc-cli
description: Drive Zana from the terminal with the `zcc` CLI — status, threads, machines, projects, skills, settings, terminals. Use when you want to inspect or act on the running app from a shell instead of the desktop UI.
---

# zcc-cli — drive Zana from the terminal

`zcc` talks to the **running app** over the product HTTP API (`ZCC_SERVER_URL`,
default `http://127.0.0.1:8780`). You are invoking a binary, not writing JSON
into `.zcc` and not calling MCP.

For shared Project files, use `zcc assets` with the project manager’s key supplied through `ZCC_ASSET_TOKEN`. Run `zcc assets project --json` to check the Project and scope, then `zcc assets list --json` to find file IDs. Use `zcc guide assets` for version history, verified downloads, publication, guarded revisions and comments. These commands contact Connect directly, including from headless agents.

Start here:

```bash
zcc status --json
zcc thread list --json
```

Use `--json` whenever output will be parsed. `zcc --help` is the flag surface;
`zcc guide [chapter]` is the long-form companion (offline). This skill is the
operational playbook.

> Writing a **plugin** is `zcc-plugin-authoring`. After install, contributed
> verbs appear in the generated `plugin-commands` skill and run as `zcc <name>`
> (or `zcc plugin run <id> …`). Core names always win. Combined plugin stdout
> is capped at 1MiB. Only for a plugin that documents piped input, end the
> command with `--zcc-stdin`. Send non-sensitive input only, up to 1 MiB
> and 144 KiB compressed. A literal `--` disables flag expansion after it.
>
> Operating **schedules** from the shell is `zcc schedule ls|get|update|reload|run-now|enable|disable`.
> Do not author JSON into `~/.zcc/schedules` as the happy path (`zcc-center` is
> a file-format appendix only).
>
> Project tasks live in the **tasks** plugin skill (`zcc tasks list|show|create|update|comment|attach|dispatch`).

---

## Finding the binary

```bash
zcc status
# or, from a repo checkout:
node packages/cli/dist/bin/zcc.js status
```

If `node …/zcc.js` errors with "Cannot find module", build first:
`cd packages/cli && npm run build`.

---

## The app must be running

Live commands need the desktop app (its local server). If it is down, `zcc`
exits **1** with **APP_NOT_RUNNING**: `Error: Zana Command Center is not running …`.
Ask the user to open the app. The only fully offline command is `zcc guide`.

Override the base URL with `ZCC_SERVER_URL` when the server is not on 8780.
To drive isolated `pnpm dev` (`~/.zcc-dev` on port 8781):

```bash
ZCC_DATA_DIR="$HOME/.zcc-dev" ZCC_SERVER_URL=http://127.0.0.1:8781 zcc status --json
```

`pnpm start` launches the packaged app (`~/.zcc` on port `8780`); plain `zcc` is the right client.

---

## CRITICAL: the agent gate

When `zcc` runs **inside a Zana agent terminal**, the app has injected
`ZCC_SESSION_ID`. Mutating live ops then return **FORBIDDEN_AGENT** (exit **5**).

**Allowed:** `status`, list/show/log/wait, file reads (`inbox`, `followup`,
`schedule ls`, `personas ls`), `guide`, and plugin verbs that are themselves
read-only.

**Refused:** `thread spawn` / `run`, `thread tell` / `agent send`, `thread stop`,
`thread background stop`, `terminal create|send|close`, `machine rename|remove`,
`settings` writes,
`schedule update|reload|run-now|enable|disable|retry|dismiss`, unless you are the **host-stamped orchestrator**
(the app's own spawn/close set). Do not set `ZCC_SESSION_ID` by hand.
Schedule mutations remain operator-only even for orchestrators. In-session, use
MCP `schedule_update`, `schedule_reload`, `schedule_run_now` or
`schedule_set_enabled` on `zcc-inbox`; `schedule_runs` / `schedule_retry` / `schedule_dismiss` cover
run history. `schedule get` and `schedule runs` are live reads available to agent shells too.

See `references/agent-gate.md`.

---

## Threads

The agent surface. Prefer these over the deprecated `zcc run` / `zcc agent send`
aliases (aliases print a one-line warning on stderr).

```bash
zcc thread list [--project <id>] [--json]
zcc thread spawn --project <id> --prompt "…" [--provider <id>] [--acp-mode <mode>] [--reasoning-level <level>] [--permission-mode <mode>] [--wait] [--timeout 5m]
zcc thread show <id>
zcc thread log <id>
zcc thread tell <id> "…"
zcc thread wait <id> [--timeout 20m] [--until turn|quiet]
zcc thread background list|stop <id> [--force]
zcc thread stop <id>
zcc thread fork|archive|unarchive <id>
zcc thread open <id> [--file PATH] [--source workspace|thread-storage] [--line N]
zcc thread interactions <id>
```

`zcc run <project> <prompt>` → `thread spawn`. `zcc agent send <id> <msg>` → `thread tell`.

`thread wait` defaults to `--until turn` (idle/error) so `spawn --wait` does not
hang on leftover Vite. Use `--until quiet` to wait until
`activity.activeBackgroundCommandCount` is 0. Inspect with
`zcc thread show --json` or `zcc thread background list`. Soft stop tells the
agent to KillShell; `--force` is `thread stop` (detached processes can leak). List leftover
servers with `zcc project processes <id>` and stop selected pids with
`zcc project processes kill <id> --pid <pid>`.

Give spawned threads a clear objective, constraints, deliverable, and what to
report back. Use `--` before a prompt that contains flag-like tokens:

```bash
zcc thread spawn --project my-proj -- --wait is literal prompt text
```

---

## Machines, projects, skills, settings, terminals

```bash
zcc machine list
zcc machine show <id>
zcc machine join-code
zcc machine rename <id> <name>
zcc machine remove <id>
zcc machine provider-cli status|install <id> [provider]

zcc project list
zcc project show <id>
zcc project create --path <absolute-path> [--host <id>]
zcc project files <id> [--query <text>]
zcc project content <id> <relative-path>
zcc project skills <id>
zcc project processes list <id>
zcc project processes kill <id> --pid <pid>
zcc projects ls                 # alias of project list

zcc skill list
zcc skill show <id>
zcc skill files <id>
zcc skill cli-skills-status [--machine <id>]
zcc skill install-cli-skills [--machine <id>]

zcc settings show
zcc settings general|experiment|appearance <key> <value>

Guidance and bundled-skill opt-outs (subsequent launches only; defaults on):

```bash
zcc settings general injectProductGuidance false
zcc settings general injectRemoteInstructions false
zcc settings general injectBundledSkills false
zcc settings general disabledBundledSkills '["zcc-cli","zcc-inbox"]'
```

zcc terminal list [--project <id>]
zcc terminal create --project <id> [--title …] [--command …]
zcc terminal show|output|wait <id>
zcc terminal send <id> --text "…"
zcc terminal close <id>
zcc term                        # deprecated alias of terminal
```

`project files` and `project content` use the registered checkout on the Project's machine. For SSH Projects, use a relative text file path under the configured remote folder. Check `machine provider-cli status` for executable paths and provider keys. If an installation response is interrupted, check status before retrying.

Prefer `zcc terminal create --command` for long-lived servers the user may
inspect or stop. A thread that "starts the app" usually creates background Bash
instead; that is not a PTY (`terminal close` will not stop it).

`install-cli-skills` copies this playbook onto each machine's `~/.claude/skills`
and `~/.agents/skills` so agents *outside* ZCC can drive the CLI.

---

## Environment, inbox, follow-ups, schedules

```bash
zcc environment status|diff|diff-files|pull-request <id>
zcc environment processes list|kill <id> [--pid <pid>]
zcc browser instances --host <id> [--json]
zcc browser tabs|create|acquire|connection|release|reveal|capture|close|watch --host --instance --generation --thread
zcc browser import-sources|import-cookies --host --instance --generation
zcc file read <path> --host <id> [--root <path>] [--json]

zcc inbox ls [--project ID] [--json]
zcc inbox show <id>
zcc followup ls [--project ID] [--status open|resolved|dismissed] [--all]
zcc schedule ls
zcc schedule get <id> --json
zcc schedule update <id> --patch '{"prompt":"New prompt","extraArgs":["--effort","high"]}'
zcc schedule update <id> --patch-file /path/to/patch.json
zcc schedule reload <id> --json
zcc schedule run-now <id>
zcc schedule enable|disable <id>
zcc schedule runs [--open|--problems|--all] [--outcome a,b] [--reason a,b] [--since 24h|7d|ISO] [--project <id>] [--schedule <id>] [--limit N] [--json]
zcc schedule retry <scheduleId:runId>... | --open [--dry-run]
zcc schedule dismiss <scheduleId:runId>...
zcc personas ls
zcc agent ls
zcc team ls
zcc team launch --team <id> --project <id> --goal "..." [--mode structured|freeform] [--wait]
zcc team status|wait|answer|stop <id>
```

Both modes create durable execution IDs. `freeform` infers a plan from the goal;
`structured` treats the goal as a provided plan.

Team launch, answer, and stop are operator-only (control-socket token). Agent-class
callers can inspect status but cannot mutate team execution.

Inbox mutations for agents are MCP (`inbox_push` / `inbox_search`) via the
`zcc-inbox` skill, not this CLI. Schedule edits, reloads, fire and toggles for agents are also MCP
(`schedule_list` / `schedule_get` / `schedule_update` / `schedule_reload` / `schedule_run_now` / `schedule_set_enabled`) — the CLI
mutation verbs stay operator-only.

---

## Plugins and marketplace

```bash
zcc plugin new <name> [--app]
zcc plugin install <source>
zcc plugin list|dev|reload|logs|run …
zcc marketplace ls|add|refresh|remove|install
```

`plugin reload` and `plugin dev` use product HTTP (`ZCC_SERVER_URL`,
`POST /api/v1/plugin-apps/:id/reload`) and do not need the control socket.
They check the plugin's resulting health before reporting success.
`zcc plugin dev --once` rebuilds and reloads once, exiting nonzero on failure.
The authenticated plugin install/reload/dev authoring loop is available inside
agent threads; do not remove session credentials. Keep `ZCC_SERVER_URL` and
`ZCC_DATA_DIR` pointed at the same instance. Follow the scaffold's `LIVE_TEST.md`
to exercise the plugin UI directly in ZCC before claiming live verification.

Core command names always win over a plugin verb. `zcc <name>` and
`zcc plugin run <id>` are equivalent for a contributed command.

---

## Guide chapters

`zcc guide` (and `zcc guide threads`, `projects`, `machines`, `terminals`,
`plugins`, `automations`, `agent-configuration`, `environments`, `browser`) works with no
app. Keep this skill, the matching chapter, and the command implementation in
sync — see `docs/cli-guide-and-skill.md`.

---

## Live control

Attach to the running app without Playwright. The same `@zana-ai/zcc-control`
client powers live tests and these operator verbs. Operator launches are
**untagged** (your title, visible threads, no live-run journal). Live tests tag
titles `[zcc-live:<runId>]` and janitor them:

```bash
zcc thread spawn --project <id> --prompt "…" [--provider <id>] [--model <id>] [--acp-mode <mode>] [--reasoning-level <level>] [--wait]
zcc agent launch --project <id> --prompt "…" [--profile claude] [--persona <id>] [--title]
                 [--execution-state plan|interactive|accept-edits|autonomous]
                 [--model-level low|medium|high|extra-high] [--role <id>] [--wait] [--timeout]
zcc agent wait <id> [--until idle|working|done] [--timeout]
zcc agent reply <id> "…"
zcc agent stop <id>
zcc live cleanup --stale
zcc live cleanup --tag <runId>
zcc browser instances --host <id> --json
```

`--role` XOR `--model-level`. `zcc agent launch` uses product HTTP
(`POST /api/v1/cli-agents`) and does **not** pop the native Allow dialog.
Deprecated `zcc run` still goes through UDS and confirms. `zcc agent ls` and
`zcc term reply` stay on the control plane. Desktop-browser product HTTP is
`zcc browser` / `zcc.browsers` (`pnpm live:browser` against an attached
Electron app). Do not run live control from a ZCC
agent terminal (`FORBIDDEN_AGENT`). Details: `docs/control-sdk.md`.

---

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | success |
| 1 | error / app not running |
| 2 | bad usage |
| 3 | not found / ambiguous |
| 4 | resource limit |
| 5 | FORBIDDEN_AGENT |
| 124 | `--wait` timeout |

---

## Don't

- Don't parse human tables — pass `--json`.
- Don't write schedules/personas as JSON to "make the CLI work"; use `zcc schedule` / the UI.
- Don't set `ZCC_SESSION_ID` yourself.
- Don't treat `zcc run` / `zcc agent send` / `zcc term` as the documented names.
- Don't invent verbs. If the user needs a new capability, use `zcc-plugin-authoring`.
- Don't use `extension-creator` unless you are already inside an in-app local plugin working dir.

## Shared previews

From a host shell: `zcc connect expose 5173`, `zcc connect shares --json`,
and `zcc connect unexpose 5173`. Use `--host <name-or-id>` to select an enrolled
execution machine. In Modern threads use `share_preview`, which derives the
machine from the authenticated thread. Read `zcc guide connect`.
