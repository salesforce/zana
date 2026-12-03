# Plugin authoring

Scaffold with `zcc plugin new <name> [--app]`, then install in place:

```
cd zcc-plugin-<id>
zcc plugin install .
zcc plugin dev
```

Path installs load `./server.ts` from source. Published git/npm/builtin packages
declare their JS entry (often under `dist`).

## Verify in running ZCC

New scaffolds include `AGENTS.md`, `CLAUDE.md`, and `LIVE_TEST.md` so each agent
has the same build and verification instructions. For a single agent-driven
iteration, use `zcc plugin dev --once` from the installed source directory.
It rebuilds the UI, reloads the plugin, and returns nonzero if compilation or
the resulting backend health fails. `plugin reload <id>` checks backend health
too, including a rejected replacement that left the previous generation running.

The CLI resolves `plugin install .` from your current directory and compiles
the frontend before installing it. Its packaged build includes the build engine
and SDK app facade. Third-party plugin dependencies and unit-test dependencies
still need `npm install --include=dev`.

Open the plugin in ZCC and exercise its primary action. For the todo starter,
add and toggle an item, then confirm it with `zcc plugin run <id> list`. Edit
the panel, reload, and verify the open panel updates while saved data survives.
Agents can use their available computer-use tool to do this directly. A successful
command does not prove the UI rendered; report any UI checks that could not run.

If a UI bundle fails to load, previously registered pages stay reachable and
show the error with a **Reload plugin** action. Reload rebuilds local TypeScript
UI entries and retries the browser import without reinstalling. For a first-load
failure, open the plugin's details under **Plugins** to see the same recovery
action. Plugins that only contribute commands or settings do not gain sidebar
pages when they fail.

Keep `ZCC_SERVER_URL` and `ZCC_DATA_DIR` on the same running instance: normally
port 8780 and `~/.zcc`; dev uses port 8781 and `~/.zcc-dev`. Diagnose backend
failures with `zcc plugin logs <id> -n 50`.

## Provider discovery

Provider plugins appear automatically in **Settings → AI Harness → Your AI
harnesses** when they register providers. The list uses the live registry,
links each harness to its owning plugin, and shows model and installation
evidence for the connected machine. A plugin may register several providers;
plugins without provider registrations do not gain harness rows.

The plugin's **Adds to Zana** section also links its registered harnesses back
to Settings, alongside its other contributions. Use the provider registration
API and plugin-owned branding rather than adding a separate UI catalogue.
Installing or updating a plugin preserves the chosen default. A registration
alone does not establish that its executable, credentials, or models are ready.

### Model catalog refresh

A provider's `models` declaration controls how the host caches `model/list`
answers. `scope` (`"host"` or `"workspace"`) sets how far one answer travels.
`refresh` sets how often the host probes:

- `"default"` (omitted): the catalog stays fresh for 5 minutes and a failed
  probe is cached for 30 seconds. Use it when a probe is cheap, such as a CLI
  list command.
- `"infrequent"`: declare it when one probe is expensive, for example it
  creates a provider-side session that shows up in the user's session list.
  The catalog stays fresh for 60 minutes, a failed probe is cached for 5
  minutes (so a client's retries cannot spawn more than one probe per 5
  minutes), and a missing-model validation re-probes at most every 10
  minutes. The last good catalog survives an app restart inside the window.

For `"infrequent"` providers the host also avoids the expensive probe on
background refreshes. `model/list` carries an optional `lazy: true`; the
bridge should then avoid starting a provider session. It may list ids from a
cheap CLI and answer with `detail: "basic"` (the ACP provider does this through
the launch spec's `discoveryListCommand`), or fail so the host keeps its last
catalog. A bridge without a cheap list command may ignore `lazy` and return a
full result; the host then stops requesting `lazy` for that provider (until
the host restarts). The host sends `lazy` only when a previous good catalog exists for
the same launch; it merges a basic answer into that catalog, keeping the
richer rows (reasoning levels, modes) for ids that still exist, adding new
ids as basic rows and dropping ids that disappeared. First loads, forced
refreshes and launch changes use the full probe. A failed lazy refresh keeps
the last catalog and the next retry (after the 5 minute failure window) is
lazy again, so a broken cheap listing never escalates to a session probe
(for providers that honor `lazy`);
retries after a failed full probe stay full.

**Reload models** in Settings always runs the full probe, whatever `refresh` says. An
invalid value fails provider registration with
`models.refresh must be one of default, infrequent`.

## package.json

```json
{
  "name": "zcc-plugin-tasks",
  "version": "0.1.0",
  "engines": { "zcc": ">=1.0.0", "zccPluginSdk": ">=0.1.0" },
  "zcc": {
    "name": "Tasks",
    "description": "Task board",
    "branding": { "icon": "ListTodo" },
    "server": "./server.ts",
    "app": "./app.tsx"
  }
}
```

The plugin id is derived from the package name (`zcc-plugin-tasks` → `tasks`).

Skills, MCP, and extra notes live in the same `zcc` block (BB’s `bb.skills` shape):

```json
{
  "zcc": {
    "name": "Docs",
    "description": "Project library",
    "branding": { "icon": "Library" },
    "server": "./server.ts",
    "app": "./app.tsx",
    "skills": ["skills"],
    "mcpServers": {
      "library": {
        "type": "stdio",
        "command": "node",
        "args": ["./dist/mcp-server.mjs"],
        "alwaysOn": true
      }
    },
    "extra": {
      "notes": "Forward-compat keys go here. Do not put tokens in extra."
    },
    "requires": ["salesforce"]
  }
}
```

- `skills` omitted → default `["skills"]`. `[]` opts out.
- A skill is `skills/<name>/SKILL.md` (directory name is the skill name).
- `mcpServers` is ZCC-only. Claude PTY reads it via `~/.zcc/mcp/<projectId>.json`; Codex and OpenCode PTY receive the same selection (`alwaysOn`, or named by a persona) through `-c mcp_servers.*` and their inline/file config, with keys rewritten to `plugin_<id>_<name>`. Modern Claude, Modern Codex and OpenCode ACP receive them through the bridge session (`alwaysOn` only; no persona selection). Cursor PTY, Cursor ACP and Pi do not receive them (Cursor requires its own user approval for MCP servers; Pi has no MCP). The parity matrix is in the SDK reference. Host namespaces keys as `plugin:<id>:<name>`. Use `zcc.agents.registerTool` for tools (which also reaches local PTY sessions through zcc-inbox, under the same tool policy and `configure()` selection) (`parameters`: Zod or JSON Schema). A plugin that must work on both surfaces declares both. There is no runtime `registerMcpServer`.
- `extra` is an opaque bag. The host does not execute it. Keep `zcc` strict — unknown keys outside `extra` fail install.
- `requires` lists other plugin ids this plugin consumes via `zcc.services.use`. The host loads those plugins first. A cycle marks both `degraded`. A required plugin that is not running marks the consumer `needs-configuration` (`needs plugin: <id>`).

## Server factory

```js
/** @typedef {import('@zana-ai/zcc-plugin-sdk/server').ZccPluginApi} ZccPluginApi */
export default function plugin(zcc) {
  zcc.rpc.method('ping', () => ({ ok: true }));
  zcc.onDispose(() => {});
}
```

To consume another plugin's SDK, declare `zcc.requires` and call
`zcc.services.use(id)` (live proxy; throws `service_unavailable` until that
plugin has `provide`d). Probe with `zcc.services.has(id)` before calling.
Import **types** from that plugin's published SDK, not its internals. Example:
`import type { SalesforceSdk } from '@zcc-ext/salesforce/sdk'`.

The factory is time-boxed. A hang or throw marks the plugin `degraded` without
wedging the server. Plugins never receive host-daemon credentials.

## App slots

```js
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: 'main',
    title: 'Tasks',
    icon: 'ListTodo',
    component: TasksPanel
  });
  app.slots.settingsSection({ id: 'settings', component: TasksSettings });
  app.slots.homepageSection({ id: 'open', title: 'Open tasks', component: OpenTasks });
  app.slots.projectTab({
    id: 'tab',
    label: 'Tasks',
    global: false,
    component: ProjectTasks
  });
  app.slots.sidebarFooterAction({
    id: 'new',
    title: 'New task',
    icon: 'Plus',
    run: ({ toPluginPanel }) => {
      toPluginPanel('main');
    }
  });
  app.slots.projectStatusbarItem({
    id: 'orgs',
    align: 'right',
    icon: 'Cloud',
    label: 'orgs',
    run: (ctx) => {
      ctx.openMenu([
        { id: 'prod', label: 'Production', run: () => ctx.openDialog({ title: 'Switch org' }) },
        { id: 'soql', label: 'Open SOQL', run: () => ctx.toProject(ctx.projectId, { tabId: 'soql' }) }
      ]);
    }
  });
  app.slots.experimental_createProjectAction({
    id: 'notes-project',
    title: 'Notes project',
    icon: 'Notebook',
    run: (ctx) => {
      ctx.openDialog();
    }
  });
});
```

Fill the host `.module-panel-slot` (height 100%, own overflow). Shared `gus-*` /
`zana-*` CSS classes live in core `global.css` and cascade into plugin panels.

## Save a previewed file

Register a `fileOpener` for each supported extension. To keep the host preview
visible, render `experimental_Original` inside your opener and add your save
action beside it. Send `path` and `source` to the plugin server. Read the file
with `zcc.sdk.files.readProject`, which enforces the Project and thread boundary
for both workspace and thread-storage sources. Store a copy of the text if the
saved item should outlive the original file or thread. The Artifacts plugin in
`plugins/artifacts/` uses this pattern.

## Custom notification sounds

Users can choose their own MP3, WAV, or OGG directly in **Settings → Notifications**
under **Chimes & custom audio**, independently for completed turns, input requests,
and optional idle alerts. No plugin or sound-pack creation is required. Settings
include previews, volume, and fleet-wide quiet spacing.

Plugins are optional: use Sound Studio for imported collections or OpenPeon packs,
or create themed voices and custom playback rules with a
`app.slots.notificationSoundProvider({ id, title, component, mount })` registration. The optional
`context.experimental_observeAgents` API supplies generic agent display states
while the page is closed; `experimental_onSignal` receives the plugin's own
preference-change events. Feature-detect both APIs on older hosts.

See [Background activity and sound plugins](./extensions-sdk-reference.md#background-activity-and-sound-plugins)
for a working observation example, readiness and cleanup rules, and the
forkable `plugins/agent-sounds/` implementation. Users select one provider in Settings → Notifications → Sounds. The host master
gates its runtime and suppresses built-in chimes while a plugin is selected.
Switching providers leaves playback off. Keep provider controls inside this
Settings surface; use Installed plugins for lifecycle management. Legacy audio
content scripts must migrate to this registration to participate in selection.

## Plugin migration: generic platform hooks

Existing plugins keep working unchanged — the surfaces below are additive.
Migrate to them when a plugin currently works around a missing generic hook:

- Replace any ad hoc host call with `zcc.host.projectCall({ projectId, method, input })`
  instead of inventing a project-root-sensitive RPC of your own; main resolves
  the project's root/host, so the plugin never handles a raw path or token.
- Replace a plugin-owned "pending action" table with `zcc.ui.interactions`
  (`upsert`/`acknowledge`/`cancel`) to get free restart-safe resumption,
  quota enforcement, and tombstone cleanup instead of reimplementing them.
- If a plugin currently blocks/vetoes dispatch by racing a thread event
  handler, switch to `zcc.hooks.on(...)` — it is the one supported admission
  checkpoint, and only it can set `overrideable: false` to make a wait
  non-bypassable even by a human Send-now click.
- A plugin that intercepts a Claude or Codex tool call outside the native
  `before`/`after` hook is not actually synchronous with the provider turn.
  Move to the registered agent tool (`agents.registerTool`) for Modern
  threads and `zcc.mcpServers` for PTY/CLI Agent sessions — see
  [Platform hooks](./extensions-sdk-reference.md#platform-hooks) for the
  full conformance matrix. Claude, Codex, OpenCode and Cursor PTYs and the
  Modern Claude and Codex threads carry a native veto; the other surfaces do
  not, and `zcc.sdk.capabilities.forThread` reports that honestly rather than a
  plugin assuming parity.
- A `projectTab` that can be unavailable for some projects should register
  `ui.registerProjectTabAvailability` instead of hiding the tab outright —
  users should see a disabled tab with a reason, not a tab that vanishes.
- On Codex PTY sessions the host injects its lifecycle and native-policy hooks
  into Codex's session-flags config layer and, for a local Codex binary it has
  verified, trusts only those generated hooks through a `hooks.state` override.
  The degraded fallback (probe pending, failed or mismatched, and every remote
  launch) passes the global `--dangerously-bypass-hook-trust`, which also trusts
  a user's or project's enabled Codex hooks for the session — see
  [Native tool policy](./extensions-sdk-reference.md#native-tool-policy-claude--codex-only).
  Do not rely on the fallback as a security boundary.
- A tool policy can answer `ask` to have the user decide a single call. The
  host draws the card, the call waits (10-120 s, 60 s by default) and anything
  but an explicit human allow denies, so use it sparingly. A PTY has no thread
  unless main bound one: its `threadId` is the session id, so branch on
  `surface` and `sessionId` before looking up a thread.
- `zcc.events.on('tool.settled', ...)` reports how a native tool call ended
  (`succeeded`, `failed`, `cancelled`, duration, exit code, output size), keyed
  by the same `invocationId` as `onToolPolicy`. It is observational and best
  effort. Declare `"toolResults": "preview"` next to `zcc.server` to also receive
  a redacted 4 KiB `outputPreview`; see
  [Tool settled events](./extensions-sdk-reference.md#tool-settled-events).
- `zcc.ui.requestInput` can target a PTY session id shown in the Agents monitor.
  `zcc.host.projectCall` runs on the project's own machine; a project that
  exists only on another machine is confined on that machine.

## Marketplace

Marketplace JSON is **provenance pointers** (`npm:` / `git:` + range), not
file-bundle archives. Refresh never executes code. Install records the exact
npm version or git commit and asks for confirmation.

## Layout

Plugin panels mount in `.module-panel-slot`. Do not set `grid-column` on the
root; fill 100% and put `max-width` only on an inner reading-width wrapper.
