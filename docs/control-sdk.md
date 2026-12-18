# Control SDK (`@zana-ai/zcc-control`)

Node client for **live-driving a running Zana Command Center** over loopback
product HTTP. Tests, one-off scripts, and the operator CLI (`zcc thread` /
`zcc agent`) use the same client.

It is **not** a Playwright replacement, **not** part of plugin-sdk, and **not**
a new `zcc control` namespace. Plugin origin stays `plugin`. This client always
stamps `origin: 'sdk'`.

Operator surface: [`docs/cli.md`](./cli.md). Coupling note: `AGENTS.md`
(“Verify threads / CLI Agents still launch” → `pnpm live:mode-reasoning`
then `pnpm live:memory`).

## What it is / is not

| Is | Is not |
|---|---|
| Attach to a running app (`:8780` / `:8781`) | Playwright / Electron E2E |
| Isolated server + host-daemon for **threads** | Isolated CLI Agent (needs Electron) |
| Shared client for live tests and `zcc thread` / `zcc agent` / `zcc browser` | Plugin SDK (`definePluginApp`) |
| Tagged live-test janitor (`[zcc-live:<runId>]`) | Operator titles (CLI uses `tagged: false`) |
| Modern threads + CLI Agents + desktop-browser product HTTP | `teams.launch`, shell PTY (`POST /api/v1/terminals`), in-app chrome (find-in-page, Take over) |

## Connect

```ts
import { Zcc } from '@zana-ai/zcc-control';

const zcc = await Zcc.connect();
const project = await zcc.projects.ensureLiveSandbox();
await zcc.harness.preflight({ surface: 'thread', providerId: 'claude-code' });
const thread = await zcc.threads.spawn({
  projectId: project.id,
  prompt: 'reply with PONG and stop',
  permissionMode: 'accept-edits'
});
await thread.wait({ until: 'idle', onInteraction: 'fail' });
await thread.send('second turn: reply PONG2 and stop');
await thread.wait({ until: 'idle' });
await zcc.cleanup();
```

`Zcc.connect()` **attaches** to a running app. It probes
`http://127.0.0.1:8780` (packaged / `pnpm start`) then `:8781`
(`pnpm dev` + `~/.zcc-dev`). If both answer, set `ZCC_SERVER_URL`.

`Zcc.launch({ isolated: true })` starts **server + enrolled host-daemon** in a
temp data dir (threads only). **CLI Agent cannot run here** until host-rpc
`harness.start` exists. Parallel CLI Agent in v1 = many sessions on **one
desktop**, not N Electron-less workers.

Do not call `Zcc.connect()` from operator CLI if that would mint a live-run
journal. `zcc thread spawn` / `zcc agent launch` construct `ProductHttpClient`
and call `spawnThread` / `launchCliAgent` with `tagged: false`.

### Host shell and credentials

Live tests and mutating CLI **must** run from a **host shell**, not a ZCC agent
terminal. `ZCC_SESSION_ID` (injected by the app) marks the caller as an agent:
mutating product HTTP returns `FORBIDDEN_AGENT` (CLI exit 5). Unset it before
live scripts (`unset ZCC_SESSION_ID`).

CLI Agent HTTP (`POST /api/v1/cli-agents`) uses a boot-injected
**product-server credential** in Electron main. That credential is **not** on
Electron `process.env`. Human `zcc` over UDS still confirms. Unattended HTTP
does not mint consent — some `executionState` values return a clean DENIED.

### Fake binaries and PATH

`provider: 'fake'` **cannot** rewrite an already-running Electron PATH.
`Zcc.connect({ provider: 'fake' })` throws. Use `Zcc.launch({ isolated: true, fake: true })`
or start the app with fake binaries already on PATH / config `*Binary` keys.
Helpers live in `@zana-ai/zcc-control/testing`.

## Surfaces

| Surface | HTTP | Backend |
|---|---|---|
| Modern thread | `POST /api/v1/threads` | host-daemon ACP |
| CLI Agent | `POST /api/v1/cli-agents` | Electron `createTerminalConfined` via product-server credential (no native confirm) |
| Desktop browser | `POST /api/v1/desktop-browsers/*` | Electron BrowserView broker (attach only; isolated stacks skip) |

Do not overload `POST /api/v1/terminals` (shell PTY). Team launch is a product
HTTP + control-plane confirm path, not an SDK verb. In-app browser chrome
(find-in-page, Take over, plugin-page Browser tab) stays Playwright
(`e2e/desktop-browser-broker.spec.ts`). This client never imports cookies in
live tests — listing import sources is enough to prove cookie values stay in
main.

## API

### `Zcc`

| Method | Notes |
|---|---|
| `Zcc.connect(opts?)` | Attach. Probes 8780 then 8781. Mints a `runId`. |
| `Zcc.launch({ isolated: true })` | Isolated stack, threads only. |
| `health()` | Product health + whether a host is connected. |
| `projects.list()` | Registered projects. |
| `projects.ensureLiveSandbox()` | Dedicated live-sandbox project. |
| `hosts.list()` | Registered machines (`GET /api/v1/hosts`). |
| `harness.preflight({ surface, providerId?, profile? })` | Fail fast if the harness is missing. |
| `threads.spawn(spec)` | Tagged live spawn (`visibility: 'hidden'` unless set). |
| `cliAgents.launch(spec)` | Tagged live launch. Throws `ISOLATED_CLI_AGENT` on isolated stacks. |
| `browsers.pickInstance({ hostId? })` | First connected desktop window, or `{ skip, reason }` (isolated / no host / no BrowserView). |
| `browsers.session(scope)` | Thread-scoped tab/lease handle. |
| `browsers.listInstances(hostId)` / `listImportSources` / `importCookies` | Same HTTP as `zcc browser`. |
| `cleanup({ runId?, stale? })` | Stop journaled ids for this run, or all stale journals. |
| `close()` | Cleanup then stop an isolated stack. |

### `ThreadHandle`

| Method | Notes |
|---|---|
| `snapshot()` / `status` | Last fetched row. |
| `refresh()` | `GET /api/v1/threads/:id` |
| `wait({ until, timeoutMs, onInteraction })` | `idle` (default) / `quiet` / `error` / `needs_you`. `onInteraction`: `fail` (default) / `deny` / `approve-safe`. |
| `waitForEvent(type)` | Long-poll thread events. |

| `send(text, { mode, model, acpMode }?)` | Follow-up turn. |
| `stop()` | Stop the thread. |
| `fork()` | Fork history into a new thread. |
| `timeline()` | Timeline snapshot. |
| `interactions()` / `resolveInteraction(id, resolution)` | Pending permission prompts. |
| `assertHealthy()` | Throws `UNHEALTHY` if `status === 'error'`. |

Raw product HTTP history (`GET /api/v1/threads/:id/events`) is paginated: the
default is the latest 500 events, with `limit` capped at 1,000 and a 16 MiB
payload budget. Events are ordered oldest to newest within each page. When
`hasOlder` is true, pass the returned `nextBeforeSeq` as `beforeSeq` to read the
preceding page. A single event exceeding the budget returns HTTP 413
(`history-read-too-large`); the stored conversation is preserved. Event waits
filter by type and sequence inside SQLite, and timeout diagnostics request only
the latest 20 events.

### `CliAgentHandle`

| Method | Notes |
|---|---|
| `snapshot()` / `status` | Last fetched row. |
| `refresh()` | `GET /api/v1/cli-agents/:id` |
| `wait({ until, timeoutMs })` | `idle` (default) / `working` / `done` / `exited`. `idle` also accepts `done`/`exited`. |
| `reply(text)` | Inject a follow-up at the live prompt. |
| `stop()` | Stop the PTY session. |

### `DesktopBrowserHandle`

Thread-scoped native tabs on an attached Electron window. Isolated
`Zcc.launch({ isolated: true })` cannot run this — there is no BrowserView.

```ts
const picked = await zcc.browsers.pickInstance();
if ('skip' in picked) return;
const thread = await zcc.threads.spawn({ projectId: project.id, prompt: 'stop immediately' });
const browser = zcc.browsers.session({ ...picked.instance, threadId: thread.id });
const cycle = await runDesktopBrowserLeaseCycle(browser, { probeCdp: true });
```

| Method | Notes |
|---|---|
| `listTabs()` / `create({ url, presentation })` | Hidden `about:blank` automation profile by default. |
| `acquire({ tabIds, controllerLabel, ttlMs?, allowPersonal? })` | Exclusive lease. Personal tabs need `allowPersonal`. |
| `connection(leaseId)` | Loopback `ws://127.0.0.1` only; non-loopback throws. |
| `capture(tabId)` | Bounded JPEG (no focus required). |
| `reveal(tabId)` / `close(tabId)` / `release(leaseId)` | Reveal waits until that thread is focused; it never switches threads. |

`runDesktopBrowserLeaseCycle` (create → acquire → CDP `Browser.getVersion` →
capture → release → close) is the live-test helper.
`runDesktopBrowserImportProbe` then POSTs `importCookies` into the tagged
thread's **automation** partition (never personal). The default probe uses a
missing source profile so it does not copy signed-in cookies; set
`ZCC_LIVE_BROWSER_IMPORT=1` to import a listed profile when one is available.

### Launch context (tagged vs operator)

```ts
ctx: { runId: string; dataDir: string; tagged?: boolean }
// tagged defaults true
```

| | Tagged (`Zcc.threads.spawn`, live tests) | Untagged (`zcc thread spawn` / `zcc agent launch`) |
|---|---|---|
| Title | `[zcc-live:<runId>] …` | User title as given |
| Thread visibility | `hidden` unless set | `visible` unless set |
| Journal | `{dataDir}/live-runs/` | none |
| `origin` | `'sdk'` | `'sdk'` |
| Role XOR model | `assertRoleXorModel` | same |

## Launch specs

### Thread `providerId` vs CLI `profile`

| Harness | Thread `providerId` | CLI Agent `profile` |
|---|---|---|
| Claude Code | `claude-code` | `claude` |
| Cursor | `acp-cursor` | `cursor` |
| Codex | `codex` | `codex` |
| OpenCode | `acp-opencode` | `opencode` |

### Modes (threads)

| Harness | How to set mode |
|---|---|
| Claude Code | Leading `/plan` in the prompt (slash Plan). Default agent has no `acpMode`. |
| Codex | Same `/plan` prompt convention. |
| Cursor | `acpMode: 'agent' \| 'plan'` |
| OpenCode | `acpMode: 'build' \| 'plan'` |

Thread reasoning is `reasoningLevel`: `low` / `medium` / `high`.
Thread permission: `permissionMode` `accept-edits` / `auto` / `full`.

### Modes (CLI Agents)

Trusted `harnessRouting.byAdapter[profile]`:

| Field | Values | Notes |
|---|---|---|
| `executionState` | `plan` / `interactive` / `accept-edits` / `autonomous` | Write-allow uses **trusted** `autonomous` (Claude bypassPermissions, Cursor `--force`, Codex sandbox+never, OpenCode `--auto`). |
| `modelLevel` | `low` / `medium` / `high` / `extra-high` | Cursor has no `low` / `extra-high` mapping. |
| `roleTargetId` | OpenCode `build` / `plan` | **XOR** catalog model (`modelTargetId` / `modelLevel` / `compatibility.model`). A native role pins its own model. |

`assertRoleXorModel` rejects `roleTargetId` together with any catalog model.
OpenCode `roleTargetId` + `executionState` is also denied at the product server.

Unattended product-server HTTP **cannot mint consent**. `accept-edits` sets
`unattendedAllowed: false` on every harness target, so those launches return a
clean **DENIED**. Some `interactive` mappings do the same. That is policy, not
a crash.

### extraArgs sanitization

Do not pass `--extra-args` from the operator CLI. Denied flags would be
stripped (`sanitizeExtraArgs`) and look like they worked.

Stripped tokens include `--force`, `--permission-mode`, `-s`, `--auto`,
`--dangerously-skip-permissions`, `--mcp-config`, `--agent`, and the rest of
`DENIED_LAUNCH_FLAGS` in `@zana-ai/zcc-domain`. Write-allow belongs on
trusted `harnessRouting.executionState: 'autonomous'`.

## Cleanup, tagging, live scripts

Tagged launches are hidden, titled `[zcc-live:<runId>] …`, and journaled under
`{dataDir}/live-runs/`. `zcc live cleanup --stale` (or `zcc.cleanup({ stale: true })`)
stops leftover tagged threads/agents and project processes after a killed Vitest.

Operator CLI launches are **not** tagged and are **not** journaled — `live cleanup`
will not reap them.

```bash
pnpm live:smoke            # attach: threads + CLI Agent
pnpm live:matrix
pnpm live:cli-scenarios    # second turn, file edit, stop mid-run
pnpm live:mode-reasoning   # required after spawn / mode / reasoning changes
pnpm live:browser          # desktop-browser product HTTP (attach Electron)
pnpm live:memory           # required with mode-reasoning; Memory catalog injection
zcc live cleanup --stale
```

Run live scripts from a host shell: `unset ZCC_SESSION_ID && pnpm live:mode-reasoning && pnpm live:memory`.
On Windows they also run from cmd.exe (`set ZCC_SESSION_ID=` first) and PowerShell (`Remove-Item Env:ZCC_SESSION_ID`); see `docs/live-zana-verification.md`.

### CLI Agent scenarios (`pnpm live:cli-scenarios`)

Against Claude Code, Cursor, Codex, and OpenCode:

1. **Second turn** — launch → idle → `reply()` → idle.
2. **File edit** — write `zcc-live-<runId>-<profile>.txt` under live-sandbox with trusted `executionState: 'autonomous'`.
3. **Stop mid-run** — `stop()` once working; session leaves the live list and its pid is dead.

OpenCode launches with native role `build` and no catalog `--model`.

### Mode and reasoning (`pnpm live:mode-reasoning`)

Launches Claude Code, Cursor, Codex, and OpenCode on both surfaces (Modern
threads and CLI Agents) under each distinct mode and reasoning value.
Additive (each mode once, each reasoning once), not cartesian. Asserts the spawn
stays alive then `stop()` — no PONG, file write, or wait-until-idle. Missing
harnesses `console.warn` and skip — an empty verify that finishes in
milliseconds is a false green. Unattended DENIED for `accept-edits` / some
`interactive` mappings is expected, not a crash. Keep this suite off
`pnpm live:matrix`.

Prerequisites: attached app on `:8780` (or `:8781`), Electron + matching
product-server credential, enrolled host-daemon, host shell
(`unset ZCC_SESSION_ID`).

Required after spawn / mode / reasoning / stop / plugin catalog injection
changes on threads or CLI Agents (see `AGENTS.md`): thread
create/send/wait/execution options (`acpMode`, `reasoningLevel`,
`permissionMode`), CLI Agent HTTP (`/api/v1/cli-agents`, `term.create`,
`harnessRouting` / `executionState` / `modelLevel` / native roles), host-daemon
harness providers, `PtyManager.create()`, Control SDK launch/wait, plugin
session instructions, and `zcc thread` / `zcc agent` commands. Follow with
`pnpm live:memory` on the same attach.

### Desktop browser (`pnpm live:browser`)

Against an attached Electron app (not an isolated stack): pick a connected
desktop window, spawn a tagged hidden thread, then
`runDesktopBrowserLeaseCycle` — create a hidden automation tab, acquire
control, probe loopback CDP `Browser.getVersion`, capture a JPEG, release,
close. Then `runDesktopBrowserImportProbe` POSTs `importCookies` into that
thread's automation partition (never personal) and asserts cookie **values**
never leave main. The default probe does not copy signed-in cookies; set
`ZCC_LIVE_BROWSER_IMPORT=1` to import a listed profile when one is available.
Missing host / no registered desktop window / harness `console.warn` and skip.
A connected host that answers `desktop_browser_unavailable` is a **failure**
(product HTTP cannot see Electron's BrowserView broker). Keep this off
`pnpm live:matrix`. Native chrome (find-in-page, Take over)
stays `e2e/desktop-browser-broker.spec.ts`.

Playwright clients attach to the private endpoint returned by `connection` with
`await chromium.connectOverCDP(wsEndpoint, { noDefaults: true })` (Playwright
1.60+). This preserves Electron's existing download and presentation policy;
the scoped bridge does not expose browser-wide settings or create additional
browser contexts. Use `browser.contexts()[0]` for the leased pages and
`context.newPage()` to create pages inside the same lease. The endpoint is
loopback-only and must remain private on the desktop host. The built-Electron
broker spec verifies input, evaluation, screenshots, new pages, and Take over.

Required after desktop-browser product HTTP, broker lease/CDP, capture,
cookie import-source redaction, or `zcc browser` / `experimental_desktopBrowsers`
changes (see `AGENTS.md`).

### Memory plugin (`pnpm live:memory`)

Against an attached app with the Memory plugin installed and `running`
(`Zcc.launch({ isolated: true })` is not enough — the plugin must already be
installed): product-HTTP CLI via `POST /api/v1/plugins/memory/cli` (add /
catalog / search / get / isolate / forget), then a
tagged hidden Claude Code thread that must quote a seeded catalog summary
from `contributeInstructions` (no tools). Missing plugin or harness
`console.warn` and skip — an empty verify that finishes in milliseconds is a
false green. Keep this off `pnpm live:matrix`.

Required after Memory plugin CLI, catalog injection, or `zcc memory` changes,
and after thread / CLI Agent spawn changes (see `AGENTS.md`).

## CLI mapping

Each SDK verb has a `zcc` counterpart. Operator commands pass `tagged: false`.

| SDK | CLI |
|---|---|
| `spawnThread` | `zcc thread spawn` |
| `ThreadHandle.wait` (`idle` / `quiet`) | `zcc thread wait` / `spawn --wait` (`--until turn` → idle, `quiet` → quiet) |
| `ThreadHandle.send` | `zcc thread tell` |
| `ThreadHandle.stop` | `zcc thread stop` |
| `ThreadHandle.fork` | `zcc thread fork` |
| `ThreadHandle.timeline` | `zcc thread log` |
| `ThreadHandle.interactions` | `zcc thread interactions` |
| `launchCliAgent` | `zcc agent launch` |
| `CliAgentHandle.wait` | `zcc agent wait` / `launch --wait` |
| `CliAgentHandle.reply` | `zcc agent reply` |
| `CliAgentHandle.stop` | `zcc agent stop` |
| `browsers.listInstances` | `zcc browser instances` |
| `browsers.session().listTabs` | `zcc browser tabs` |
| `browsers.session().create` | `zcc browser create` |
| `browsers.session().acquire` | `zcc browser acquire` |
| `browsers.session().connection` | `zcc browser connection` |
| `browsers.session().release` | `zcc browser release` |
| `browsers.session().reveal` / `close` / `capture` | `zcc browser reveal` / `close` / `capture` |
| `browsers.listImportSources` / `importCookies` | `zcc browser import-sources` / `import-cookies` |
| `cleanupRun` / `cleanupStale` | `zcc live cleanup --tag` / `--stale` |

```bash
zcc thread spawn --project <id> --prompt "…" [--provider claude-code] [--model <id>] \
  [--host <id>] [--environment <uuid>] [--remote] \
  [--acp-mode <mode>] [--reasoning-level low|medium|high] [--permission-mode accept-edits|auto|full] [--wait]

zcc agent launch --project <id> --prompt "…" [--profile claude] [--persona <id>] [--title] \
  [--execution-state plan|interactive|accept-edits|autonomous] \
  [--model-level low|medium|high|extra-high] [--role <id>] [--wait] [--timeout]
zcc agent wait <id> [--until idle|working|done] [--timeout]
zcc agent reply <id> "…"
zcc agent stop <id>
```

`--role` XOR `--model-level`. `zcc agent ls` and `zcc term reply` stay on the
control plane.

### Register an existing checkout

For named teammates, see [Shared checkout CLI](help/shared-checkout-cli.md).
The owner registers each folder before granting access.

Use the same Project ID on two enrolled machines. First make sure the other
machine has a checkout of the intended repository. Use explicit IDs, not names.

```bash
zcc project list
zcc machine list
zcc project source add "$project" --machine "$host" --path /srv/git/storefront --json
zcc project source list "$project" --json
zcc thread spawn --project "$project" --host "$host" --remote --prompt "Report the current branch"
```

Keep both machines online with Git installed when registering a checkout.
Zana resolves the folder on each machine and compares the repositories' local
`remote.origin.url` values. For example, HTTPS and SSH addresses for
`example.org/team/storefront` can match. User information, query strings and
fragments are excluded. Matching origins do not establish branch or commit identity.

When the origins differ or either is unavailable, the command stops.
Use **Project settings → Checkouts on your machines** to review a fork or a
folder without an origin. The CLI never confirms a mismatch. Older servers
that omit the registration receipt produce an unconfirmed result. Check the
list before retrying.

The list returns `sources` with `id`, `hostId`, canonical `path` and `createdAt`.
Each folder has its own files and Git state. The CLI passes the selected
registration ID to Thread creation. If you receive `checkout-changed` or
`checkout-unavailable`, confirm the directory, enrollment and Git origin on
the machine and list the locations again. For `checkout-unverified` or a
deliberate replacement, remove and register the secondary checkout again.
Start a new Thread after re-registering. Older Threads keep their history.

To unregister a secondary checkout, stop its Threads and terminals. Pass the
**source ID** to `zcc project source remove "$project" "$source_id"`. This
leaves files intact.
The original source owns Project metadata and cannot be removed. SSH Projects
stay bound to their original host. If a mutation gives an uncertain result,
check the list before retrying.

### Set the default checkout for new work

Use the source ID from the list, including the full `original:…` ID to return
to the original checkout. The desktop picker and the owner CLI use the same
preference in this Zana profile.

```sh
zcc project source list "$project" --json
zcc project source default "$project" "$source_id" --json
zcc thread spawn --project "$project" --prompt "Report the working directory"
zcc project source default "$project" "original:$project" --json
```

The list returns `defaultSourceId` and `defaultMissing`. A missing registration
requires a new selection. Check `zcc machine list` for connectivity. A registered
checkout can still be offline. Older servers may omit both preference fields.
When a save is unconfirmed, read the list before retrying.

New Threads, new environments and product API shell terminals use the preference
when no machine is specified. A specific `--host` takes precedence. Reuse targets
the environment's recorded host, and a conflicting host is rejected. A missing,
offline or changed checkout blocks implicit launches. Existing Threads and
Project file or Git lookups keep their previous scope. CLI Agent profiles still
need the primary coordinator. With a secondary default, use
`zcc agent launch --project "$project" --host "$primary_id" --prompt "Review tests"`
to explicitly choose the primary, or use a Thread on the secondary.

### Use two working folders on one machine

Suppose a Project has checkouts on two machines, and the second checkout
contains `packages/api` and `packages/web`. Each folder has its own `VERSION`.
In an operator shell with Bash and `jq`, set `project` to the Project ID and
`host` to the second machine's ID from `zcc project source list "$project" --json`.
See [multiple devices](multiple-devices.md) for pairing and connectivity.

```bash
api=$(zcc environment attach --project "$project" --host "$host" --folder packages/api --json | jq -er .id)
web=$(zcc environment attach --project "$project" --host "$host" --folder packages/web --json | jq -er .id)

for env_id in "$api" "$web"; do
  zcc project files "$project" --environment "$env_id" --query VERSION --json
  zcc project content "$project" VERSION --environment "$env_id" --json
  zcc project branches "$project" --environment "$env_id" --json
  zcc terminal run --environment "$env_id" --remote --timeout 30s -- pwd
done

zcc thread spawn --project "$project" --environment "$api" --remote --prompt "Review the API tests"
```

`--host` selects a machine's registered checkout. `--environment` selects a
specific working folder and implies its host. If you supply both, they must agree.
For file and branch commands, check the returned `location` for `projectId`,
`hostId`, `sourceId`, `root` and, when selected, `environmentId`. Omitting both
selectors reads the original checkout. The Project Explorer stays there too.
In a Thread, file suggestions follow its recorded environment. Two folders
in one Git repository normally show the same branches.

To replace the entire contents of the API version file, use the checkout ID
and revision from a fresh read of that same file. The example writes a final newline.

```bash
read_result=$(zcc project content "$project" VERSION --environment "$api" --json) &&
zcc project write "$project" VERSION --environment "$api" \
  --source "$(jq -er .location.sourceId <<<"$read_result")" \
  --sha256 "$(jq -er .sha256 <<<"$read_result")" --text $'1.2.3\n' --json
```

If the revision changed, read again and reconcile the changes before saving.
If the machine is offline, reconnect it. Removing the checkout invalidates its
attached folder IDs. After registering it again, attach the folders again and use
the new IDs. Zana does not synchronize files between machines.

Use an existing directory under a named Project checkout. Absolute paths,
parent traversal, symlink aliases and Git metadata are refused. Each machine
can have up to 64 additional folder attachments per Project. Attaching the
same unchanged folder again returns its existing ID. For an independent Git
working tree, use `environment create` below. SSH-bound Projects and scratch
Projects do not support `--folder`. Use a Thread for environment-specific agent
work. Standalone CLI Agent profiles require the primary coordinator.

### Reuse a native environment

Choose an enrolled host with a registered Project checkout. These commands use
the product server directly; they do not reserve a machine or start a thread
until `thread spawn`.

```bash
zcc environment create --project "$project" --host "$host" --remote --branch-slug review --base-branch main --json
zcc environment list --project "$project" --host "$host" --json
# Set env_id to the returned environment's id.
zcc environment show "$env_id" --project "$project"
zcc environment reuse "$env_id" --project "$project" --remote
zcc thread spawn --project "$project" --environment "$env_id" --remote --prompt "Review the changes" --wait
```

`create` defaults to a managed worktree. `--kind personal` creates scratch
space. `attach` without an ID or folder (or `create --kind unmanaged`) uses the Project’s
existing checkout. `attach <uuid>` and `reuse <uuid>` verify a ready registration
and ask the server to reuse it. Neither sets a default for future launches.
Pass `--environment` on each spawn; a separate `reuse` call is optional.

`--remote` checks for a connected, non-primary execution host before submitting.
Supply `--host` or an environment UUID whose registration determines the host.
If both are given they must agree. The CLI does not retry on another machine.
These checks are not a reservation. SSH Projects support only their bound
checkout, not explicit environment reuse. `show` without `--project` retains
the live Git `status` behavior.

### Use a terminal in a registered environment

Run these commands in an operator shell. With `--remote`, the selected environment
must belong to a connected non-primary execution host. The CLI sends its registered
Project, host and workspace ID to `POST /api/v1/terminals`, not a local path. It
does not create a replacement checkout or retry a rejected launch elsewhere.

```bash
zcc terminal run --environment "$env_id" --remote --timeout 5m -- npm test
zcc terminal create --environment "$env_id" --remote --command 'npm run dev' --json
# Use value.id from create as terminal_id.
zcc terminal list --environment "$env_id" --remote
zcc terminal inspect "$terminal_id" --environment "$env_id" --remote
zcc terminal wait "$terminal_id" --remote --contains 'Local:' --timeout 30s
zcc terminal output "$terminal_id" --remote --tail-bytes 4096
zcc terminal close "$terminal_id" --environment "$env_id" --remote
```

- Add `--project <id>` to avoid searching Project registrations. It is required
  for environment lookup above 32 Projects. An explicit `--host <id>` must match.
- `create` returns immediately. Omit `--command` for an interactive shell;
  `send <id> --text <text>` writes the supplied text without adding a newline.
  Closing can schedule the server's normal idle environment retirement.
- `run` waits for exit (default two minutes), prints the retained PTY output,
  and returns the command status. `--json` includes `session`, `text` and
  truncation metadata. Timeout returns 124 with the terminal ID and does not
  stop the process. Use `--command 'shell text'` for shell syntax or pass
  individual arguments after `--` for POSIX shell quoting.
- Session commands accept `--project`, `--host`, `--environment` and `--remote`
  as filters or identity checks. Disconnected hosts can still have retained
  output. A terminal ID refers to a session, not the environment UUID.

### Share a private dev server

While the server is running, enable Remote access and configure a Connect
browser address. Only expose a port you intend to share. Starting a terminal
does not share it automatically.

```bash
zcc terminal preview expose 5173 --environment "$env_id" --remote
zcc terminal preview shares --environment "$env_id" --remote --json
zcc terminal preview unexpose 5173 --environment "$env_id" --remote
```

The environment selects the machine. Connect shares **a host port**, not a
terminal or checkout: the API cannot verify which process owns it. `shares`
lists that host's previews. Check for `ready` and a returned URL; a lease alone
does not mean the server is reachable. `unexpose` removes all leases for that
host and port. Closing the terminal does not revoke the share. If the environment
has retired or its host is offline, use `zcc connect unexpose 5173 --host <id>`.
Agent threads must use `share_preview`, not the operator CLI.

## Not wired

- **`teams.launch`** — types exist (`TeamLaunchSpec`); the SDK has no
  `zcc.teams.launch`. Use `zcc team launch` (product HTTP).
- **Shell PTY** — `zcc terminal create` / `POST /api/v1/terminals`. Not a
  harness launch.
- **Isolated CLI Agent** — rejected until host-rpc `harness.start` exists.
