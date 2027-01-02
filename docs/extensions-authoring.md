# Plugin authoring

Scaffold with `zcc plugin new <name> [--app]`, then install in place:

```
cd zcc-plugin-<id>
zcc plugin install .
zcc plugin dev
```

Installing from a folder is refused unless **Settings → Experimental → Install plugins from a local folder** is on.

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

### Explaining a missing model

A provider can hide models from its catalogue through its own settings (Pi's
scoped models, for example). Set `models.unavailableHint` to a one-line string
(1-300 characters, no control characters). When someone requests a model the
catalogue does not contain, the `invalid-model` error appends it, so the
message points at the setting instead of only saying the model is unavailable.
Pi uses it to mention `/scoped-models`.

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

### Permissions in `package.json`

Server-side capabilities that write to the user's session declare a token in the `zcc` block. Reads stay ungated; writes are gated.

| Manifest key | Tokens | Grants |
|---|---|---|
| `zcc.cliAgents` | `"insert"`, `"submit"` (a subset, at most 2) | `sdk.cliAgents.insertText` (add text to an agent's prompt; the user presses Enter) and `sdk.cliAgents.submitText` (send one line after the user approves that exact text in a sheet, every call). `list`, `get` and `subscribe` need no token. |

```json
{ "zcc": { "server": "./server.ts", "cliAgents": ["insert", "submit"] } }
```

- A missing key means both write methods reject with `PERMISSION_DENIED`. There is no exemption for bundled plugins, and the check does not depend on the plugin sandbox or the platform.
- The tokens are shown on the plugin's page and are consented to at install or enable. A plugin that only inserts should declare only `"insert"`.
- Hosts that predate this key reject the manifest (the `zcc` block is strict). Set `engines.zcc` to the first Zana release that includes `zcc.cliAgents` when your plugin depends on it.
- Rollback: set `pluginCliAgentWrites` to `"off"` in the config file, or start Zana with `ZCC_PLUGIN_CLI_AGENT_WRITES=off`, to make every plugin's write methods fail with `PERMISSION_DENIED`. These are not settable over HTTP.

API, limits and errors: [CLI Agents write API](./extensions-sdk-reference.md#cli-agents-write-api).

## Server factory

```js
/** @typedef {import('@zana-ai/zcc-plugin-sdk/server').ZccPluginApi} ZccPluginApi */
export default function plugin(zcc) {
  zcc.rpc.method('ping', () => ({ ok: true }));
  zcc.onDispose(() => {});
}
```

To consume another plugin's SDK, declare `zcc.requires` and call
`zcc.services.use(id)` (live proxy; calls reject with `service_unavailable`
until that plugin has `provide`d). Each plugin runs in its own process, so
service calls are asynchronous: `await` them. Probe with
`await zcc.services.has(id)` before calling.
Import **types** from that plugin's published SDK, not its internals. Example:
`import type { SalesforceSdk } from '@zcc-ext/salesforce/sdk'`.

The factory is time-boxed. A hang or throw marks the plugin `degraded` without
wedging the server. Plugins are not meant to receive host-daemon credentials: the worker environment is an allowlist and review before merge is the main control.

## Add a bot hosting provider

A **bot host** is an enrolled Zana execution machine with a registered Project checkout. Pair the machine using the normal Zana enrollment flow, then let the user add its Project. Bots automatically lists every such pair, including offline machines. This works for SSH and native transports. An inventory entry, a forward-only peer or an endpoint that only runs detached jobs cannot run a bot by itself.

To appear in **Add a bot host** before any machine is connected, register a titled settings section in the plugin app. Zana opens the section in a dialog and supplies the provider’s own RPC context. Use the same sign-in, connection and recovery controls you expose in your plugin. Keep any effects behind an explicit user action.

```tsx
app.slots.settingsSection({
  id: 'machine-setup',
  title: 'Acme Cloud',
  experimental_machineSetup: true,
  component: ConnectionPanel
})
```

Use `true` for **Connect / Reconnect**, or `'configure'` for **Configure**. The panel gets `machineSetup` only in the connection dialog. It can call `machineSetup.lookup(hostId)` with an enrolled machine ID. For a connected remote machine, offer a button that invokes the returned `addProject()` callback. The host opens the standard Project form. The callback grants no checkout access. Keep the normal settings rendering for other contexts. Users choose and save the new location separately. SSH and Project setup reuse the desktop actions. There is no headless command for provider sign-in dialogs.

To make a hosting plugin searchable by name, expose the following optional service from its server. Merge `botHostProvider` into the object you already publish if your plugin provides other methods. `readEnrolledIds` below stands for your plugin’s local, read-only lookup of previously verified Zana machine IDs. Avoid network sign-in, provisioning, shell commands and secrets in this lookup.

```ts
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';

export function advertiseHosts(zcc: ZccPluginApi, readEnrolledIds: () => Promise<string[]>) {
  zcc.services.provide({
    async botHostProvider() {
      return { version: 1, label: 'Acme Cloud', hostIds: await readEnrolledIds() };
    }
  });
  const bots = zcc.services.use<{ registerBotHostProvider(id: string): void }>('bots');
  let stopped = false;
  let busy = false;
  async function announce() {
    if (stopped || busy) return;
    busy = true;
    try {
      if (await zcc.services.has('bots') && !stopped) await bots.registerBotHostProvider(zcc.pluginId);
    } catch {
      // Bots may be restarting. The next announcement can reconnect.
    } finally {
      busy = false;
    }
  }
  void announce();
  const timer = setInterval(announce, 30_000);
  zcc.onDispose(() => { stopped = true; clearInterval(timer); });
}
```

Bots looks up the registered plugin’s own service. Registrations expire after 90 seconds without renewal. Up to 32 plugins may advertise at once. Return a plain-text label of 1–64 characters and up to 1,024 unique host IDs. Bots waits up to 750 ms for optional metadata. Missing, invalid, conflicting or late labels leave the native machine selectable. Plugins cannot supply checkout paths, override machine names, assert connection or scheduling readiness, or redirect a launch.

Check **New bot → Bot host** and `zcc bots hosts --json`. Other plugins can read the same path-free list with `await zcc.services.use<{ listBotHosts(): unknown[] }>('bots').listBotHosts()`. Verify that a disconnected machine stays offline and a fabricated ID never appears. Hosting providers that support unattended work can also [install the standard bot owner](help/bot-owner-installation.md). Each user enables scheduling separately for each bot.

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

### Conversation starters

`zcc.ui.registerStarter` adds a suggestion under the composer of an empty
conversation: Home, **New chat** (including a project's New Chat) and the
Zana assistant's welcome screen, in every view. Picking it fills the composer with `prompt`; it never sends.
A `signal` turns the suggestion into a live card with a short `value` and
`label`; set `attention: true` when something is waiting on the user.

```js
zcc.ui.registerStarter({
  id: 'reviews',
  title: 'Catch up on my reviews',
  prompt: 'Find the pull requests that request my review and summarize them.',
  icon: 'GitPullRequest',          // lucide icon name
  sources: ['GitHub'],
  logo: 'data:image/svg+xml;base64,…', // optional mark beside the sources
  order: 10,                       // lower first; default 100
  async available({ signal }) { return isConnected(signal); },
  async signal({ projectId, signal }) {
    const count = await countReviews(signal);
    return { value: String(count), label: 'reviews waiting on you', attention: count > 0 };
  }
});
```

`logo` must be an inline `data:image/svg+xml`, `png` or `webp` URI of up to
8 KB; remote URLs are dropped so a starter never makes the app fetch an image.

The host evaluates `available` and `signal` with a shared deadline of about
three seconds and aborts `signal` when it stops waiting; pass it to your fetch
or child process. A failed or late `available` hides the starter. A failed or
late `signal` shows it as a plain chip. Results are cached for a minute per
project, and the user can refresh them. At most three live cards and twelve
starters are shown. Registering the same `id` again replaces the starter.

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

To react to CLI Agent activity on the server, use `sdk.cliAgents.subscribe`
(a snapshot followed by best-effort deltas; see
[CLI Agents read API](./extensions-sdk-reference.md#cli-agents-read-api)).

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

Plugin settings share a centered column with Personas, Squads and Usage. It fills the available pane up to 1,200 CSS pixels, including gutters. Standard preferences use a 1,000-pixel limit. Size custom settings relative to their container so they also fit when a side panel opens.

Plugin panels mount in `.module-panel-slot`. Do not set `grid-column` on the
root; fill 100% and put `max-width` only on an inner reading-width wrapper.

Use `useZccNavigate().openPanelBrowser?.(url)` from an ordinary link click to
open an HTTP(S) page in the browser beside the plugin. When the call returns
true, prevent the link’s default navigation. Keep the link destination for
Cmd/Ctrl-click and hosts without a native browser panel.

### Cockpits

Set `experimental_workMode.basicHome` to the destination ID for a cockpit
that should open by default in Basic. Users can choose a different Basic home
for their View.

Use the bundled `create-cockpit` skill for a View with movable, resizable cards.
Its runnable starter has a summary, work queue, milestones, and sample Calendar
Agenda. Scaffold it into a new directory and use `npm install` and `npm run dev`
to preview it. The same component is mounted by the Zana plugin entry.

Use `CockpitCanvas` from `@zana-ai/zcc-ui/cockpit-canvas`. Give each card a stable
ID, title, minimum size, and render function. Use `createCockpitLayout` for a
summary and two responsive card columns, or supply your own wide and narrow
rectangles. Use a namespaced `storageKey` for the View. Keep the
geometry and ID for cards that are temporarily hidden. The canvas saves layouts,
shows move and resize grips in Hand mode, and owns keyboard arrangement, panning, zoom,
Fit, Undo, and Reset.

Set `fillWidth` to stretch the saved arrangement across a wider pane. The
canvas scales card positions and widths horizontally when it draws them,
never below their saved size, and saves moves and resizes in the original
coordinates. Heights stay as the user left them.

**Select** and **Hand** float over the canvas beside the **Canvas controls** gear.
If you supply a `header`, the controls occupy a separate row above the canvas. Manual zoom shows the zoom controls and **Fit** until the user clicks **Fit**. Opening the gear keeps them visible alongside **Cards** and the remaining layout tools.
Use `toolbarActions` for cockpit-wide shortcuts that belong alongside those
tools. **Cards** lets users hide or restore individual cards. Visibility is saved on
this device for the View and applies to both pane widths. Hidden cards keep
their size and position, and **Fit** frames the visible cards. **Show all
cards** restores every available card. Use a card's `hidden` property when the
plugin needs to exclude it from both the canvas and the **Cards** list.
Use `defaultHiddenCardIds` for optional cards that should start hidden. Saved
choices take precedence. The `header` spans the visible cards and shares their zoom and pan.
Fit includes its measured height. Omit the summary rectangle when the header supplies it.

Use `CockpitStencil` from `@zana-ai/zcc-ui/cockpit-canvas` for first-load rows,
tiles, and metrics. Keep the heading and controls visible, preserve same-scope
results while refreshing, and give the stencil a short accessible status label.
The shared Calendar Agenda uses a timeline or list stencil as appropriate.
Stencils respect reduced motion. Empty, disconnected, and error states use
text and their usual actions.

Keep headings, filters, actions, and pagination visible when results overflow.
Use `zcc-cockpit-panel` on the card root. Make list cards constrained flex
columns and give their result lists `zcc-cockpit-scroll`, an accessible name,
and `tabIndex={0}`. The shared styles let the list take the remaining height,
hide its scrollbar, and show a keyboard focus outline. Verify wheel, touch,
and keyboard scrolling with enough results to overflow a narrow or resized
card. Calendar Agenda already uses an inner scroll region.

In a cockpit with a calendar, render `CalendarAgenda` and set its presentation
with `calendarAgendaPresentation(size)` using the dimensions passed to the
card's render function. This keeps the agenda interactive and readable at each
size. Refresh a standalone plugin's snapshot with
`node scripts/sync-cockpit-ui.mjs <plugin>/vendor/zcc-ui`. Add `--check` to verify it.

### Calendar agendas

Use `CalendarAgenda` from `@zana-ai/zcc-ui/calendar-agenda` for calendars in
Views and plugins. Engineering and Sales both use this component.

```tsx
import { CalendarAgenda, type CalendarAgendaClient } from '@zana-ai/zcc-ui/calendar-agenda';

const client: CalendarAgendaClient = {
  listSources: () => [{ id: 'team', label: 'Team calendar' }],
  readAgenda: (_sourceId, { start, end }) => readTeamCalendar(start, end)
};

export function TeamCalendar() {
  return <CalendarAgenda client={client} serviceName="Team calendar" defaultSourceId="team" />;
}
```

Return a `CalendarAgendaResult` from the reader. The range uses Unix milliseconds
with an exclusive end. Opening an event shows its date, time, and source in a
dialog. Pass `href` for the original event, `meetingHref` for the join action,
and `location` or plain-text `description` when the provider supplies them.
Keep the client stable across renders. Set `preferenceKey` when Views should share
a selected source. Pass an `icon` for provider branding. Use `presentation="list"`
in a narrow or short widget to keep meeting titles and times readable while sharing
the same date controls and event details.

Use the optional `supplement` for a second meeting source on the same timeline.
Pass a stable reader for the selected day, a source label, and an optional
`eventHref` to open the original event. The agenda reads the sources independently
so meetings from one remain available when the other connection needs attention.

Set `cacheKey` to open the agenda from its last result. The component stores the
discovered sources and recent connected agendas under that `localStorage` key,
paints them at once on the next open, and replaces them when the refresh returns.
Entries older than a week are ignored, and a disconnected or expired source forgets
its entry. Cockpits pass `cacheKey="zcc:calendar-cache:v1"` so they share one
agenda cache. To cache a supplement too, give it a `cacheId` that identifies its
data, such as the org it reads, so two orgs never share an entry.

For installed Calendar connector plugins, use the same export’s
`createPluginCalendarClient(callPluginRpc, builtInSource)` adapter. It discovers
the provider's `desktop.calendarSource` declaration and uses its
`desktop.calendarAgenda` and `desktop.connect` RPCs. Independently built plugins
can refresh their local `@zana-ai/zcc-ui` snapshot by running
`node scripts/sync-calendar-ui.mjs <plugin>/vendor/zcc-ui` from the Zana checkout.
Add `--check` to verify that the snapshot matches the shared source.

The component follows the agenda pattern below.

- Open on the current local day. Provide a selectable seven-day strip,
  previous and next week controls, and a **Today** button. Put the source picker
  beside the agenda heading. Use **Now** to jump to the current time.
- Place all-day events above a scrollable timeline with 48 pixels per hour.
  Draw timed events at their start time. Short events show the title and time
  on one line so the agenda can show more of the day. Keep enough height for
  labels near midnight, put overlapping meetings in side-by-side lanes, and
  mark the current time on today’s timeline.
- Let users select an event to read its full title and time. Keep date
  navigation and event details keyboard-accessible, and check the layout at
  narrow pane widths.
- Use local day boundaries for calendar reads so daylight-saving changes retain
  the correct hours. Keep loading, empty, connection, and retry states visible
  within the agenda card.

### Executable helpers in the user’s home

A plugin can name a specific installed helper in `zcc.sandbox.exec` using a path such as `~/.local/share/example/runtime/helper-1.0`. Resolve and launch the same absolute path in the worker. Zana checks that the file is executable, that it stays inside the user's home after resolving links and that it avoids protected folders. No shell expansion runs. File access remains a separate grant. Home-relative entries apply only inside the worker sandbox and cannot authorize host-side `process.spawn`. Reload after installing or replacing a helper. On 2.8.1, use a fixed absolute path or a command on Zana's PATH instead.

### First-run storage

With enforcement enabled on macOS and Linux, the host prepares the private directories `~/.config/zana/<plugin-id>` and `~/.local/share/zana-<plugin-id>/runtime` before worker launch only when the plugin explicitly declares the matching directory in `zcc.sandbox.fs.write`. New directories use owner-only permissions. Parent directories stay outside the worker's write grant. Other file and folder grants do not trigger automatic creation.

## Exposing a read to Code Mode

A plugin can set `programNamespace` when registering a read-only tool with
`zcc.agents.registerTool`. Choose a stable lowercase group such as `reports`.
A compatible provider can then offer that read to a program. The host checks
the active registration, thread, Project and tool policy again for each call.
Use `alwaysListed: true` for a tool that must remain directly visible when
the provider supports deferred discovery.

Leave `programNamespace` unset for writes, approval requests and interactive
tools. Keep credentials in the plugin and return bounded data. These fields
affect the agent tool catalog. They add no CLI command or permission grant.
