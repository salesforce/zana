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
- `mcpServers` is ZCC-only (Claude CLI / PTY via `~/.zcc/mcp/<projectId>.json`). Host namespaces keys as `plugin:<id>:<name>`. Conversation threads do not read this map — use `zcc.agents.registerTool` (`parameters`: Zod or JSON Schema). A plugin that must work on both surfaces declares both. There is no runtime `registerMcpServer`.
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
`zcc.services.use(id)` (live proxy; calls reject with `service_unavailable`
until that plugin has `provide`d). Each plugin runs in its own process, so
service calls are asynchronous: `await` them. Probe with
`await zcc.services.has(id)` before calling.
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
  full conformance matrix. Other providers (Cursor, OpenCode) have no native
  hook; `zcc.sdk.capabilities.forThread` reports that honestly rather than a
  plugin assuming parity.
- A `projectTab` that can be unavailable for some projects should register
  `ui.registerProjectTabAvailability` instead of hiding the tab outright —
  users should see a disabled tab with a reason, not a tab that vanishes.

## Marketplace

Marketplace JSON is **provenance pointers** (`npm:` / `git:` + range), not
file-bundle archives. Refresh never executes code. Install records the exact
npm version or git commit and asks for confirmation.

## Layout

Plugin panels mount in `.module-panel-slot`. Do not set `grid-column` on the
root; fill 100% and put `max-width` only on an inner reading-width wrapper.

### View cockpits

Use `CockpitCanvas` and a stable storage key per View. The **Cards** toolbar
control saves visibility across wide and narrow panes. Hidden cards retain
their position and size, and **Fit** frames the visible cards.

Use `zcc-cockpit-panel` on each card root and `zcc-cockpit-scroll` on a named,
focusable list inside a flex-column card. The shared styles hide the scrollbar
and keep the heading, filters, and actions in view while the rows scroll. The
`create-cockpit` starter demonstrates this with its work queue.

### Calendar agendas

Use `CalendarAgenda` from `@zana-ai/zcc-ui/calendar-agenda` for calendar agendas
in Views and plugins. View cockpits share this component.
For a second meeting source, pass a `supplement` reader and source label to
show both sets of meetings with one set of date controls.

- Open on the current local day. Provide a selectable seven-day strip,
  previous and next week controls, and a **Today** button.
- Place all-day events above a scrollable hourly timeline. Draw timed events at
  their start time with a block that shows their duration. Place overlapping
  meetings in side-by-side lanes and mark the current time on today’s timeline.
- Let users select an event to read its full title and time. Keep date
  navigation and event details keyboard-accessible, and check the layout at
  narrow pane widths.
- Use local day boundaries for calendar reads so daylight-saving changes retain
  the correct hours. Keep loading, empty, connection, and retry states visible
  within the agenda card.
