export interface PluginSurface {
  id: string;
  title: string;
  summary: string;
  bullets: string[];
  tagline?: string;
  apiSymbols: string[];
  firstParty?: string[];
  experimental?: boolean;
}

export interface SurfaceGroup {
  id: string;
  title: string;
  blurb: string;
  fixtureKind: 'spatial' | 'capability-grid';
  surfaces: PluginSurface[];
  sections?: readonly { title: string; surfaceIds: readonly string[] }[];
}

export const SURFACE_GROUPS: SurfaceGroup[] = [
  {
    id: 'app-shell',
    title: 'App shell',
    fixtureKind: 'spatial',
    blurb: 'Global sidebar, Projects header, and rail footer.',
    surfaces: [
      {
        id: 'navPanel',
        title: 'Sidebar panel',
        summary: 'A full-height page in the global sidebar, or a page listed under Plugins.',
        bullets: [
          'Default `placement: "sidebar"` registers a rail row at `/plugins/<id>/<path>`.',
          '`placement: "extensions"` lists the page under Plugins instead of the rail.',
          '`placement: "unlisted"` is a full `/plugins/<id>/<path>` page with no rail row and no hub listing — open it from a footer or palette action via `toPluginPanel`.',
          'Optional header and sidebar accessory.'
        ],
        apiSymbols: ['PluginAppSlots.navPanel', 'PluginNavPanelRegistration'],
        firstParty: ['Tasks', 'Automations', 'PR Monitor', 'Salesforce']
      },
      {
        id: 'experimental_projectMenuAction',
        title: 'Project menu',
        summary: 'An item on the Projects Organize menu or a project-row overflow.',
        bullets: ['`placement: "project"` gets that `projectId`.', '`placement: "workspace"` is the Projects header (no project selected; `projectId: null`).'],
        apiSymbols: ['PluginAppSlots.experimental_projectMenuAction', 'PluginProjectMenuActionRegistration'],
        experimental: true
      },
      {
        id: 'experimental_createProjectAction',
        title: 'Create project',
        summary: 'An item on the Projects Add project (+) menu for scaffolding or registering a new project.',
        bullets: [
          'Registration: `id`, `title`, `icon`, optional `component`, and `run`.',
          '`run` receives `pickDirectory`, `addProject`, `cloneRoot`, `toProject`, and `openDialog`.',
          'Call `openDialog()` to mount `component` in a host modal. Dialog props also include `close`.'
        ],
        apiSymbols: ['PluginAppSlots.experimental_createProjectAction', 'PluginCreateProjectActionRegistration'],
        experimental: true,
        firstParty: ['Salesforce']
      },
      {
        id: 'sidebarFooterAction',
        title: 'Sidebar footer',
        summary: 'An action in the rail utility dock.',
        bullets: [
          '`run` receives `openSettings()` and `toPluginPanel(path)`.',
          '`openSettings()` opens this plugin’s page under Settings → Plugins.',
          '`toPluginPanel` opens a `navPanel`, including `placement: "unlisted"` pages.'
        ],
        apiSymbols: ['PluginAppSlots.sidebarFooterAction', 'PluginSidebarFooterActionRegistration'],
        firstParty: ['Connect']
      }
    ]
  },
  {
    id: 'project-shell',
    title: 'Project shell',
    fixtureKind: 'spatial',
    blurb: 'Project rail, project topbar, Agents board, and statusbar.',
    surfaces: [
      {
        id: 'projectTab',
        title: 'Project tab',
        summary: 'A tab on the project rail, beside Agents and Explorer.',
        bullets: [
          'Receives `pluginId` and `projectId`.',
          'The project topbar labels the tab; fill the slot, not the list pane.',
          '`header: "custom"` removes that title row; render the supplied `headerActions` in your toolbar to retain split-pane controls.',
          '`global: false` hides the global sidebar entry.',
          '`detachable: true` adds Open in new window (desktop). One window per project owns the tab; other windows show `detachedPlaceholder` (`focusWindow()`, `bringBack()`) or a host card. In that window `useZccContext().surface` is `"plugin-view"`.',
          '`useWindowTitle({ title, detail, badge, tone })` titles that window while mounted, e.g. a `danger` "Production" badge; elsewhere it does nothing.',
          'Shares the host rail and tabbed side panel with nav pages, also on web and in its own window (`useZccContext().sidePanel`). `openPanelAgent` shows a conversation or prefills a composer there; `openPanelTool` opens one of your `"plugin-page"` thread-panel tabs. Both return false outside a page host, so keep a navigation fallback.'
        ],
        apiSymbols: ['PluginAppSlots.projectTab', 'PluginProjectTabRegistration', 'PluginDetachedTabProps', 'useWindowTitle', 'ZccWindowTitle'],
        firstParty: ['Library', 'Salesforce']
      },
      {
        id: 'experimental_cliAgentTerminal',
        title: 'CLI Agent terminal',
        summary: 'Display an interactive local CLI Agent in its project tab or inspector.',
        apiSymbols: ['PluginAppSlots.experimental_cliAgentTerminal', 'PluginCliAgentTerminalProps', 'PluginCliAgentTerminalRegistration'],
        bullets: [
          'Register a component with an id. The host supplies the CLI profile, title, projectId, sessionId and a scoped attachmentId.',
          'The component stays mounted when the user moves between docks. Use active to manage focus and drawing, and release your client on unmount.',
          'Call onUnavailable() if the client cannot attach. The host restores the standard terminal for the same running session.'
        ],
        experimental: true
      },
      {
        id: 'experimental_agentsView',
        title: 'Agents view',
        summary: 'Add a layout after Board, List and Flow in the global and project Agents view selectors.',
        apiSymbols: ['PluginAppSlots.experimental_agentsView', 'PluginAgentsViewRegistration', 'PluginAgentsViewProps', 'PluginFleetMember', 'PluginFleetSchedule', 'PluginFleetExecution'],
        bullets: [
          'Register `{ id, title, icon?, component }`. Example: `app.slots.experimental_agentsView({ id: "world", title: "World", icon: "Building2", component: WorldView })`.',
          'The host passes `projects`, `members`, `schedules` and `executions`, filtered by its project scope, search and calendar toggle. `projectId` is `null` in the global view.',
          'Optional `population` contains the full scoped fleet before search, for stable maps and live counts. It respects the calendar toggle. Use the filtered records for search results; older hosts omit `population`.',
          'Call `onInspect(item.key)` to open the existing agent, schedule or execution inspector. Keep these opaque keys unchanged; no extra polling is needed.',
          'Members include live and exited sessions. Use `live` for population counts; `done` means a session ended, not that its task succeeded. Schedules and executions are separate records.',
          'Desktop selection survives reload. If the plugin is disabled or removed, the host shows Board. Plugin reload remounts the view; release animation frames and subscriptions on unmount.',
          'Phones choose views independently. The slot requires a host with this API; optional registration with `experimental_agentsView?.(...)` keeps older hosts working.',
          'This slot adds an Agents layout without a sidebar page. Manage the plugin in Installed plugins; a separate page uses [Sidebar panel](navPanel).'
        ],
        firstParty: ['Agent City'],
        experimental: true
      },
      {
        id: 'experimental_agentsBoardAction',
        title: 'Agents board action',
        summary: 'A toolbar control on the Agents board.',
        apiSymbols: ['PluginAppSlots.experimental_agentsBoardAction'],
        bullets: ['`projectId` is `null` on the cross-project Agents nav.'],
        experimental: true
      },
      {
        id: 'experimental_agentCardAction',
        title: 'Agent card action',
        summary: 'A right-click item on an Agents board card.',
        apiSymbols: ['PluginAppSlots.experimental_agentCardAction'],
        bullets: ['Optional `isAvailable` gate receives `sessionId` and `projectId`.'],
        experimental: true
      },
      {
        id: 'experimental_threadCardAction',
        title: 'Modern agent card action',
        summary: 'A right-click item on a Modern conversation card.',
        apiSymbols: ['PluginAppSlots.experimental_threadCardAction'],
        bullets: ['Optional `isAvailable` gate receives host-derived `threadId` and `projectId`.'],
        experimental: true
      },
      {
        id: 'projectStatusbarItem',
        title: 'Project statusbar',
        summary: 'A compact chip on the project statusbar, beside path and git.',
        bullets: [
          '`align` is `"left"` (after git) or `"right"` (default, before terminal meta). Optional `order` sorts within an alignment.',
          'Static chips use `label` plus optional `icon` / `tooltip` / `run`. Live chips use `item`.',
          '`run` receives `projectId`, `toProject`, `toPluginPanel`, `openDialog`, and `openMenu`. Call `openDialog()` to mount `component` in a host modal; `openMenu([{ id, label, run }])` opens a popup.'
        ],
        apiSymbols: ['PluginAppSlots.projectStatusbarItem', 'PluginProjectStatusbarItemRegistration']
      }
    ]
  },
  {
    id: 'home',
    title: 'Home',
    fixtureKind: 'spatial',
    blurb: 'New Chat compose — plugin CTAs and sections sit under the prompt.',
    surfaces: [
      {
        id: 'homepageSection',
        title: 'Home section',
        summary: 'A card on the Home compose surface.',
        bullets: ['Props include `pluginId` and optional `projectId`.'],
        apiSymbols: ['PluginAppSlots.homepageSection', 'PluginHomepageSectionRegistration']
      },
      {
        id: 'experimental_newThreadPanelAction',
        title: 'New-thread action',
        summary: 'A CTA under New Chat compose.',
        bullets: ['Can open a compose-time side panel.'],
        apiSymbols: ['PluginAppSlots.experimental_newThreadPanelAction', 'PluginNewThreadPanelActionRegistration'],
        experimental: true
      }
    ]
  },
  {
    id: 'composer',
    title: 'Composer',
    fixtureKind: 'spatial',
    blurb: 'The prompt box every thread uses.',
    surfaces: [
      {
        id: 'composer',
        title: 'Composer chrome',
        summary: 'Actions, banners, plus-menu items, meta chips, advanced fields, and rich-text effects.',
        bullets: [
          'Scope to `thread`, `new-thread`, `cli-agent`, `queued-message`, or `side-chat`.',
          '`meta` lands in the composer chip row; `advanced` lands in Customize launch.',
          '`useComposer().experimental_setLaunchPatch` overlays spawn extraArgs / profile / routing.'
        ],
        apiSymbols: ['PluginAppComposer.customize', 'ComposerCustomization'],
        firstParty: ['Workflows', 'Salesforce']
      }
    ]
  },
  {
    id: 'thread',
    title: 'Thread',
    fixtureKind: 'spatial',
    blurb: 'The conversation, its side panel, and message chrome.',
    surfaces: [
      {
        id: 'threadPanelAction',
        title: 'Thread side-panel tabs',
        summary: 'Adds a tab to the side panel that opens to the right of a thread.',
        apiSymbols: ['PluginAppSlots.threadPanelAction', 'PluginThreadPanelActionRegistration'],
        bullets: [
          'Render the tab and receive the thread id (or CLI-agent session id when scoped).',
          'Open from a message action, the + / New Tab list, or `openPanel`.',
          'Omit `run` to open immediately. `layout` is `padded` or `flush`.',
          '`scopes` default to `["thread"]`. Include `"agent-session"` for the CLI-agent inspector.',
          'Include `"plugin-page"` to list the tab beside your own pages; `pages` narrows it to some `navPanel` / `projectTab` ids. Open it from the page with `useZccNavigate().openPanelTool`.',
          'The `surface` prop says which side panel shows the tab; `threadId` is empty beside a plugin page.',
          '`tabId` is stable across tab switches and new when a closed tab reopens, so state can reset there.',
          'The host keeps opened tabs mounted while hidden (the 4 most recent, plus the active one), so in-memory state survives a switch. `active` is false while hidden: pause polling then. An older hidden tab is unmounted and remounts later.',
          'To survive a reload or that remount, save small JSON (8 KiB at most) with `onTabStateChange(state)`. It returns as `tabState` and resets when the tab reopens with different `params`. Both props are absent on older hosts.'
        ],
        firstParty: ['Tasks', 'Side chat', 'Workflows']
      },
      {
        id: 'pendingInteraction',
        title: 'Pending interaction',
        summary: 'Custom in-thread prompt UI.',
        bullets: ['`id` must match `zcc.ui.requestInput` `rendererId`.'],
        apiSymbols: ['PluginAppSlots.pendingInteraction', 'PluginUi.requestInput'],
        firstParty: ['Ask user question', 'Secrets']
      },
      {
        id: 'experimental_threadHeaderAction',
        title: 'Thread header',
        summary: 'An action in the thread detail header.',
        apiSymbols: ['PluginAppSlots.experimental_threadHeaderAction'],
        bullets: ['Receives `threadId` and `projectId`.'],
        experimental: true
      },
      {
        id: 'experimental_threadList',
        title: 'Agents list',
        summary: 'Replace the thread list in the global and project sidebars.',
        apiSymbols: ['PluginAppSlots.experimental_threadList'],
        bullets: ['Exclusive replacement; projects and CLI Agents remain host-owned.', 'To add a layout to the Agents selector, use [Agents view](experimental_agentsView).'],
        experimental: true
      },
      {
        id: 'experimental_timelineRenderer',
        title: 'Timeline renderer',
        summary: 'Custom body for a timeline row kind.',
        apiSymbols: ['PluginAppSlots.experimental_timelineRenderer'],
        bullets: ['Key is `kind`, not a free-form slot id.'],
        experimental: true
      },
      {
        id: 'messageDirective',
        title: 'Message directive',
        summary: 'Render `::name{attr}` leaves in markdown.',
        apiSymbols: ['PluginAppSlots.messageDirective'],
        bullets: ['Id must be a kebab-case directive name.'],
        firstParty: ['Library', 'Tasks', 'Workflows']
      },
      {
        id: 'messageAction',
        title: 'Message action',
        summary: 'A per-message menu item on the timeline.',
        apiSymbols: ['PluginAppSlots.messageAction'],
        bullets: ['Gets selected text and `openPanel`.'],
        firstParty: ['Side chat']
      },
      {
        id: 'fileOpener',
        title: 'File opener',
        summary: 'Open a previewed file by extension.',
        apiSymbols: ['PluginAppSlots.fileOpener'],
        bullets: ['Listed in thread file preview “Open with”.'],
        firstParty: ['Library', 'Salesforce']
      },
      {
        id: 'experimental_browserToolbarAction',
        title: 'Browser toolbar action',
        summary: 'A control in the toolbar of each thread browser tab.',
        apiSymbols: [
          'PluginAppSlots.experimental_browserToolbarAction',
          'PluginBrowserToolbarActionProps',
          'PluginBrowserPage',
          'PluginBrowserComposer'
        ],
        bullets: [
          'Register `{ id, title, component }`. Props carry `threadId`, `tabId`, `url`, `page` and a `composer` scoped to the same thread.',
          '`page` is `null` off desktop. `page.evaluate(expression, { world })` runs a bounded expression, isolated by default; `"main"` is best-effort framework inspection.',
          'Inside an expression, `bridge.postMessage(data)` sends untrusted page data to `page.onMessage`, filtered by tab and thread.',
          '`composer.insert(reference)` adds a context badge; `update`, `onSubmitted` and `focus` keep it current.'
        ],
        experimental: true
      }
    ]
  },
  {
    id: 'command-palette',
    title: 'Command palette',
    fixtureKind: 'spatial',
    blurb: '⌘P Extensions section.',
    surfaces: [
      {
        id: 'commandPaletteAction',
        title: 'Palette action',
        summary: 'A row in the command palette.',
        apiSymbols: ['PluginAppSlots.commandPaletteAction'],
        bullets: ['Optional `isAvailable` gate.'],
        firstParty: ['PR Monitor', 'Salesforce']
      }
    ]
  },
  {
    id: 'settings',
    title: 'Configure',
    fixtureKind: 'spatial',
    blurb: 'Plugin configuration, with sound providers in app Settings.',
    surfaces: [
      {
        id: 'notificationSoundProvider',
        title: 'Notification sound provider',
        summary: 'Plugin-owned controls in Settings → Notifications.',
        apiSymbols: ['PluginAppSlots.notificationSoundProvider'],
        bullets: [
          'Register id, title, optional description, component and mount together.',
          'Only the selected provider mounts while the host master is on. Switching providers leaves playback off.',
          'Configure links inspect settings without enabling audio. Return a disposer; honor signal abort and elect one player across main windows.'
        ],
        firstParty: ['Sound Studio', 'Warcraft Voices']
      },
      {
        id: 'settingsSection',
        title: 'Settings section',
        summary: 'A React settings UI on the plugin’s Settings page.',
        apiSymbols: ['PluginAppSlots.settingsSection', 'ZccPluginApi.settings'],
        bullets: [
          'Renders `title` and `description` under Settings → Plugins → [plugin name].',
          'Host `zcc.settings.define` form mounts on the same page.'
        ],
        firstParty: ['Custom instructions', 'Connect', 'Keep-awake']
      }
    ]
  },
  {
    id: 'headless',
    title: 'Platform',
    fixtureKind: 'capability-grid',
    blurb: 'APIs with no pixels — skills, CLI, MCP, workers.',
    sections: [
      { title: 'Agent capabilities', surfaceIds: ['skills', 'cli', 'mcp'] },
      { title: 'Agent runtime', surfaceIds: ['providers', 'hooks'] },
      { title: 'Server plumbing', surfaceIds: ['server-io', 'services'] },
      { title: 'Host services', surfaceIds: ['settings-define', 'background', 'desktop-browsers', 'approvals', 'remote-hosts'] },
      { title: 'Runtime', surfaceIds: ['contentScripts', 'experimental_providerIcon'] }
    ],
    surfaces: [
      {
        id: 'skills',
        title: 'Skills',
        tagline: 'SKILL.md roots the agent can load.',
        summary: 'Durable and runtime skill directories injected into every provider.',
        bullets: [
          '`package.json` `zcc.skills` (default `["skills"]`).',
          '`zcc.agents.contributeSkills` at runtime.',
          'CLI verbs rewrite the generated `plugin-commands` skill.'
        ],
        apiSymbols: ['ZccPluginApi.agents.contributeSkills'],
        firstParty: ['Browser Automation']
      },
      {
        id: 'cli',
        title: 'CLI command',
        tagline: 'A `zcc <name>` verb.',
        summary: 'Register a command the core CLI dispatches in-process.',
        bullets: ['Core `zcc` names always win.'],
        apiSymbols: ['ZccPluginApi.cli.register'],
        firstParty: ['Tasks', 'Workflows', 'Browser Automation']
      },
      {
        id: 'mcp',
        title: 'MCP servers',
        tagline: 'Servers merged into project `.mcp.json`.',
        summary: 'Declare MCP servers on the manifest.',
        bullets: ['`command` is basename-only.'],
        apiSymbols: ['PluginManifest.mcpServers'],
        firstParty: ['Library']
      },
      {
        id: 'providers',
        title: 'Agent providers',
        tagline: 'Bring a coding agent harness.',
        summary: 'Register a thread provider: its bridge, models, launch options and optional usage readings.',
        bullets: [
          '`zcc.agents.experimental_registerProvider(declaration)` adds a harness to the thread and New Chat pickers.',
          'Pair with [Provider icon](experimental_providerIcon) for the picker glyph.',
          '`sdk.providers.list()` reports `available: false` when the bridge failed or the harness is not installed on that host.'
        ],
        apiSymbols: ['PluginAgents.experimental_registerProvider', 'PluginProviderDeclaration'],
        firstParty: ['Claude Code', 'Codex', 'Pi', 'ACP'],
        experimental: true
      },
      {
        id: 'hooks',
        title: 'Platform hooks',
        tagline: 'Admit dispatches and police native tools.',
        summary: 'Server-owned checkpoints before a prompt is sent and before a native tool runs.',
        bullets: [
          '`hooks.on(handler)` decides dispatch admission; only an explicit human Send now bypasses a wait.',
          '`hooks.onToolPolicy(handler)` allows, denies or asks for Claude / Codex tool calls. Declare `zcc.toolPolicy: true` and register during activation.',
          'One handler of each kind per plugin. Tool input is redacted before it reaches the plugin.'
        ],
        apiSymbols: ['ZccPluginApi.hooks', 'PluginHooks', 'PluginToolPolicyRequest']
      },
      {
        id: 'server-io',
        title: 'Server I/O',
        tagline: 'RPC, HTTP, realtime, storage, processes.',
        summary: 'The plumbing between your plugin server, its UI and the host.',
        bullets: [
          '`rpc.method` for renderer calls; `http.route` for authenticated routes (bodies up to 25 MiB).',
          '`realtime.publish` pushes events your UI receives; `storage.kv` persists per-plugin state.',
          '`process.spawn` starts host-tracked children (no shell, at most 8 live) that are reaped on stop. With the plugin sandbox enforced it only starts programs in your `zcc.sandbox` `exec` list, and they run outside the sandbox.',
          '`status.needsConfiguration` marks the plugin until it is set up; `onDispose` runs LIFO teardown.'
        ],
        apiSymbols: ['ZccPluginApi.rpc', 'ZccPluginApi.http', 'ZccPluginApi.realtime', 'ZccPluginApi.storage', 'ZccPluginApi.process']
      },
      {
        id: 'services',
        title: 'Plugin services',
        tagline: 'Call another plugin’s SDK.',
        summary: 'Publish a typed SDK other plugins consume through a live proxy.',
        bullets: [
          '`services.provide(impl)` is keyed by your plugin id; nobody else can impersonate it.',
          '`services.use(id)` survives provider reloads and rejects with `service_unavailable` until provided; every call is asynchronous (each plugin is its own process), so `await` it and `await has(id)` first.',
          'Share a types-only contract; never hand consumers credentials.'
        ],
        apiSymbols: ['ZccPluginApi.services', 'PluginServices'],
        firstParty: ['Salesforce'],
        experimental: true
      },
      {
        id: 'settings-define',
        title: 'Defined settings',
        tagline: 'Host-rendered schema.',
        summary: '`zcc.settings.define` descriptors the host settings form can persist.',
        bullets: ['`status.needsConfiguration` deep-links here.'],
        apiSymbols: ['ZccPluginApi.settings.define', 'ZccPluginApi.status.needsConfiguration']
      },
      {
        id: 'background',
        title: 'Background',
        tagline: 'Services and cron.',
        summary: 'Long-running work and minute-aligned schedules.',
        bullets: [
          'Named schedules persist last-fired minute.',
          'Product SDK: spawn threads with host, environment and service tier; discover provider models on the selected host.',
          'Use sdk.system.defaultHost, confined sdk.files.read/write, and sdk.environments.pullRequest for delegated work.',
          'Read CLI Agents with sdk.cliAgents.list/get/subscribe: ungated, global-read, snapshot then best-effort deltas, 32 subscriptions per plugin.',
          'Write to a CLI Agent prompt with sdk.cliAgents.insertText (append, user presses Enter) and submitText (user approves the exact text each call); declare zcc.cliAgents "insert" and/or "submit"; check canSubmit() first.',
          'HTTP routes preserve request headers and rawBody up to 25 MiB; binary responses use Uint8Array.'
        ],
        apiSymbols: ['ZccPluginApi.background.service', 'ZccPluginApi.background.schedule']
      },
      {
        id: 'desktop-browsers',
        title: 'Desktop browser control',
        tagline: 'Use your automation tool on ZCC-owned tabs',
        summary:
          'Controls a selected desktop window through zcc.sdk.experimental_desktopBrowsers. With this, a plugin can:',
        bullets: [
          'Discover instances on an explicit host and create thread-owned tabs that share desktop sign-ins',
          'Acquire expiring control; reveal the first tab when its thread is focused, never switching threads. Personal tabs require an explicit handoff',
          'Give a worker on that host a private, scoped CDP WebSocket connection',
          'Capture or reveal a tab and release control while preserving the tab and its login',
          'Observe changed tab and control state with a disposable two-second polling subscription',
          "List browsers installed on the desktop host and copy a profile's signed-in cookies into the shared desktop browser"
        ],
        apiSymbols: [
          'PluginSdkDesktopBrowsers',
          'PluginSdkDesktopBrowserScope'
        ],
        firstParty: ['Browser Automation'],
        experimental: true
      },
      {
        id: 'approvals',
        title: 'Host-signed approvals',
        tagline: 'A confirmation your own code cannot click.',
        summary: 'Desktop main draws the sheet for a risky button and signs exactly what it showed.',
        bullets: [
          '`experimental_requestApproval` in the app; `zcc.ui.experimental_consumeApproval` on the server before acting.',
          'A token covers one plugin, action, target, subject and revision, once, for five minutes.',
          '`confirmText` makes the person type it first. Web, mobile and headless return `unavailable`: fail closed.'
        ],
        apiSymbols: ['PluginUi.experimental_consumeApproval', 'PluginApprovalBinding', 'PluginApprovalRequest'],
        firstParty: ['Salesforce'],
        experimental: true
      },
      {
        id: 'remote-hosts',
        title: 'Remote machines',
        tagline: 'SSH preparation and remote env.',
        summary: 'Prepare managed SSH aliases and supply environment variables to sessions on other machines.',
        bullets: [
          '`sshConnections.register({ owns, prepare })` prepares explicit bootstrap and repair only; background recovery never calls it.',
          '`remoteEnvironment.provide(resolve)` sets only names allowlisted in `zcc.extra.remoteEnvironment`; values stay in daemon memory.',
          '`host.projectCall` routes project-bound RPC to the project’s machine.'
        ],
        apiSymbols: ['ZccPluginApi.sshConnections', 'ZccPluginApi.remoteEnvironment', 'PluginSshConnections', 'PluginRemoteEnvironment']
      },
      {
        id: 'contentScripts',
        title: 'Content scripts',
        tagline: 'Per-window mount/dispose.',
        summary: 'Run renderer subscriptions and effects while the plugin page is closed.',
        bullets: [
          'Register `app.contentScripts.register({ id, mount })`. Return a disposer; the context `signal` aborts on disable, reload or shutdown.',
          'Feature-detect `context.experimental_observeAgents`: an initial snapshot and changes for up to 1,000 visible agents, with ID, thread/CLI kind and working/idle/needs-you/unknown state. No prompts or output; idle does not mean success.',
          'Treat `ready: false` as unavailable and reset transition baselines. Scoped windows remain unready; the first ready snapshot is a silent baseline. The API is absent on older hosts.',
          '`context.experimental_onSignal(channel, listener)` receives only this plugin\'s realtime channel. Both observers return unsubscribe functions and are released on abort.',
          '`context.experimental_setThreadRowStatus(threadId, { icon, label, tone? })` shows a status on that thread\'s sidebar row; pass `null` to clear it.',
          'For one effect across main windows, elect an owner with Chromium Web Locks after readiness; release locks, timers and audio on disposal. No extra activity polling is needed.',
          'Users select their own audio directly in Settings → Notifications, with no plugin required. Sound Studio is an optional forkable example for audio collections and custom playback rules. Register sound players with notificationSoundProvider: Settings → Notifications selects one provider. The provider still owns input priority and its playback rules.'
        ],
        apiSymbols: ['PluginAppContentScripts.register', 'PluginContentScriptContext', 'PluginAgentActivitySnapshot'],
        firstParty: ['Sound Studio']
      },
      {
        id: 'experimental_providerIcon',
        title: 'Provider icon',
        tagline: 'Picker glyph for a provider id.',
        summary: 'Replace the default icon for a thread provider.',
        bullets: ['`providerId` must match a registered provider.'],
        apiSymbols: ['PluginAppSlots.experimental_providerIcon'],
        experimental: true,
        firstParty: ['Claude Code', 'Codex', 'Pi']
      }
    ]
  }
];

export const SURFACES: PluginSurface[] = SURFACE_GROUPS.flatMap((group) => group.surfaces);

export const SURFACES_BY_ID = new Map(SURFACES.map((surface) => [surface.id, surface]));

export const GROUP_BY_SURFACE_ID = new Map(
  SURFACE_GROUPS.flatMap((group) => group.surfaces.map((surface) => [surface.id, group] as const))
);

export function copyPluginSurfaceAgentReference(surface: PluginSurface): string {
  return [
    `ZCC plugin surface: ${surface.title} (\`${surface.id}\`)`,
    surface.summary,
    ...surface.bullets.map((line) => `- ${line}`),
    `SDK: ${surface.apiSymbols.join(', ')}`,
    'After editing, `zcc plugin reload <id>` for a backend path install; optional `zcc plugin dev` watches UI. Open this surface in the running app.'
  ].join('\n');
}
