# Plugin SDK reference

Package: `@zana-ai/zcc-plugin-sdk` (`PLUGIN_SDK_VERSION` / `engines.zccPluginSdk`).

## Server — `ZccPluginApi`

Handed to `export default function plugin(zcc)`.

| Surface | Purpose |
| --- | --- |
| `pluginId` | Derived id |
| `log` | debug/info/warn/error |
| `settings.define` | Declarative settings the host/CLI can render (`string` / `boolean` / `number` / `select` / `project`) |
| `storage.kv` | Per-plugin KV |
| `rpc.method` | Renderer/host RPC |
| `sdk.assistant.complete({ instructions, prompt, model?, signal? })` | Text only, no worker, tools or Project access. `haiku` (default) uses Claude Code; `gpt-5.4-mini` uses Codex on the primary machine. Check `sdk.assistant.models` for supported IDs, not login status. Older versions only support an omitted model (Haiku). Requests never switch providers on failure. |
| `realtime.publish` | Events |
| `background.service` / `schedule` | Long-running work |
| `process.spawn` | Host-tracked child: `spawn(command, args, { cwd?, env? })` resolves `{ pid, exited }` (`exited` is the exit code, or `null` when signalled or the plugin stopped). No shell, own process group, output discarded, at most 8 live per plugin. Dispose, deactivate and worker crash send SIGTERM to each recorded group, wait up to 1.5 s, then SIGKILL it; a server exit kills recorded groups too. Only recorded groups are signalled: no process-tree sweeps, no kill by name. Windows has no process groups, so only the direct child is stopped. Raw `node:child_process` stays supported but is **not** tracked or reaped. When the plugin sandbox is enforced (the default on macOS and Linux), `process.spawn` refuses any program the plugin's `zcc.sandbox` `exec` list does not name: a plugin with no block, or only an `exception`, cannot spawn anything, and the error reads `process.spawn denied: '<command>' ...`. A permitted program runs in the Zana server process, **not** under the worker sandbox, so list only programs you trust |
| `remoteEnvironment.provide` / `refresh` | Environment variables for sessions on non-primary machines (manifest allowlist `zcc.extra.remoteEnvironment`; held in memory, never stored) |
| `sshConnections.register` | One provider per generation; server-selected ownership and foreground authentication before explicit SSH bootstrap/repair. Automatic recovery stays noninteractive. |
| `agents.contributeInstructions` / `contributeSkills` / `registerTool` / `configure` | Agent capabilities. `registerTool` takes Zod or JSON Schema `parameters` (parsed on invoke). `configure` sees thread / project / environment / host / provider / `origin` / frozen `pluginMetadata`. For a PTY launch (Claude, Codex, OpenCode) it runs once per session with `surface: 'pty'`, the real `sessionId`, `threadId`, `projectId` and `provider.id`; `instructions` (and `contributeInstructions`) are delivered as Claude `--append-system-prompt`, folded into Codex `developer_instructions`, or listed as a private per-session file in OpenCode's config `instructions`. Each contribution is capped at 4096 characters and the total at 16000; a throwing `configure` is written to the plugin log and other plugins still contribute. Cursor PTYs receive no instructions (see the Cursor notes below the parity matrix). Remote PTYs are not covered. Local Claude, Codex and OpenCode PTYs also receive the plugin's `registerTool` tools (see below) |
| `ui.requestInput` | Host prompt. `threadId` may be a PTY session id for a session shown in the Agents monitor (see Actor-attributed request input) |
| `ui.registerMentionProvider` | `@` / `#` / `$` / `!` / `~` typeahead source; `search` and `resolve` run in the plugin server, so never trust renderer-supplied context |
| `ui.registerStarter` | Conversation starter under an empty conversation's composer; picking it fills the composer with `prompt`. Optional `available` hides it and `signal` adds a live count or time (3 s deadline, cached 60 s) |
| `hooks.on` / `hooks.onToolPolicy` | Dispatch admission and native tool policy handlers, one each per plugin (see Platform hooks) |
| `host.projectCall` | Project-bound host RPC routed to the project's machine (see Platform hooks) |
| `ui.requestToolApproval` / `ui.consumeApproval` | Await main's approval sheet in an active server tool; verify and burn its scoped proof (see `approvals`) |
| `status.needsConfiguration` / `configured` | Mark the plugin "Needs configuration" in the Plugins hub (e.g. until the user signs in), and clear it once set up; both apply live without a reload |
| `sdk.threads` / `sdk.files` / `sdk.environments` / `sdk.providers` | Product SDK: attributed spawn with host, environment and service tier; thread metadata; scoped `threads.interactions.list/resolve` for externally relayed human approval decisions; confined host file read/write; environment PR lookup; provider models discovered on the selected host |
| `sdk.inbox.push({ projectId, comments, offerAgentFix?, notify?, requestId? })` | Adds a Project Inbox entry. Reserve `notify: 'loud'` for priority items. Desktop settings still apply. Reuse a request ID on retries to return the original live entry without alerting again. IDs are scoped to the plugin and Project and accept 1–128 letters, digits, dots, underscores, colons or hyphens. |
| `sdk.system.defaultHost()` | Primary enrolled host ID, or `null` when none is configured |
| `sandbox.hostFile(name)` | Bundled plugins only. Resolves the declared keys of a small JSON file the host read for you (see `hostFiles` under Sandbox grants), `null` when the file does not exist, and rejects when it exists but is unusable. The worker never opens the data directory. |
| `sandbox.hostService(service, action, params?)` | Bundled plugins only. Zana refuses it unless the plugin's `engines.zccPluginSdk` range admits nothing below `0.2.0` (for example `>=0.2.0`); a missing or wider range leaves it unavailable. Asks Zana to make one fixed loopback call declared under `hostServices` (see Sandbox grants) and resolves `{ ok: true, status, body }` with the parsed JSON, or `{ ok: false, reason }` where `reason` is `unavailable` (the call failed, timed out, was over 1 MiB or the service is busy) or `disconnected` (its host file is missing or the service refused the token). Rejects when the service, action or an integer param is not declared. The worker holds no token and needs no `net` grant. |
| `http.route` / `http.localUrl` | Loopback plugin routes and discovery of registered route URLs. Request `headers` and bounded `rawBody` preserve uploaded bytes. Plugins verify any credentials their route requires. |
| `sdk.hosts.list({ signal? })` | Read enrolled machine IDs and names; credentials and connection metadata are excluded. Use an exact ID when machine names are ambiguous. |
| `sdk.cliAgents.list` / `get` / `subscribe` | Read-only view of CLI Agents (global read, ungated, like `sdk.threads` and `sdk.hosts`): a snapshot followed by best-effort live deltas. See [CLI Agents read API](#cli-agents-read-api). |
| `services.provide` / `services.use` / `services.has` | Experimental plugin-to-plugin SDK (live proxy; every call is async, so `await` it; `has` after `provide`; `service_unavailable` until provided) |
| `onDispose` | LIFO teardown |

Plugins do not get `ctx.exec` permission tokens. They are full-trust in the
server process and are not meant to receive host-daemon tokens. Review before
merge is the main control until plugin code is sandboxed; same-user plugin code
can still read files the user can read.

Plugin server code runs in its own worker process (a separate forked child, not a thread in the server) whose `process.env` is an allowlist,
not the server environment: identity and location variables (`HOME`, `PATH`,
`TMPDIR`, `LANG`, `LC_*`, `XDG_*`, the Windows system variables), proxy and
TLS variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`,
`SSL_CERT_FILE`) and a few non-secret Zana locations (`ZCC_DATA_DIR`,
`ZCC_SERVER_URL`). Names match case-insensitively on every platform. Cloud
credentials, API keys and other variables are not passed, so configure a plugin
through its settings, not the environment. If an installed plugin stopped working
after an update because it reads one of those variables, turn on **Settings >
Experimental > Give plugins the full environment**. Installed (non-bundled)
plugins restart with the server environment minus Zana's own credentials, which
stay withheld. It is a temporary escape hatch: turn it off once the plugin no
longer needs it. Child processes started with
`process.spawn` get the same allowlist plus tool variables (`SSH_AUTH_SOCK`,
`GIT_*`, `GCM_*`, `NPM_CONFIG_*`, `PNPM_*`, `NODE_OPTIONS`, `NODE_PATH`, proxy and
locale settings). Names under those prefixes that look like credentials (for
example `npm_config_//registry/:_authToken`) are dropped, as are `GIT_CONFIG_KEY_*`,
`GIT_CONFIG_VALUE_*` and `GIT_CONFIG_PARAMETERS` (their values can carry auth
headers) and the `user:password@` part of `HTTP_PROXY`, `HTTPS_PROXY` and
`ALL_PROXY`. Registry or git
tokens (`NPM_TOKEN`, `NODE_AUTH_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`) are never
passed: read them through settings or secrets and hand them in
`spawnOptions.env`. The commands Zana itself runs to install a plugin are
scoped: git commands receive only git tokens (`GH_TOKEN`, `GITHUB_TOKEN`,
`GITLAB_TOKEN`), and Zana's pnpm commands receive only registry credentials
(`NPM_TOKEN`, `NODE_AUTH_TOKEN`, credential `NPM_CONFIG_*` and `PNPM_*`), so
private registries and repositories keep working. Zana credentials
(`ZCC_HOST_ENROLL_TOKEN`, `ZCC_SESSION_*`, `ZCC_PRODUCT_SERVER_CREDENTIAL`,
`ZCC_ASSET_TOKEN` and the peer storage key) are removed from every child.

`sshConnections.register({ owns, prepare })` lets an integration prepare its
managed SSH aliases without adding vendor logic to core. `owns(remote, signal)`
receives a server-validated `{ host, user?, proxyJump? }` and must use local,
read-only state within five seconds. It must never authenticate. The server
rejects overlapping owners before calling `prepare(remote, signal)` on explicit
bootstrap or Machines repair. Return `{ status: 'ready' }` or
`{ status: 'blocked', message: 'Public recovery advice' }`; thrown error text is
hidden. Preparation is serialized per plugin, bounded to six minutes, and
aborted when the request closes or the plugin generation ends. Honor the signal
and cancel child processes. Do not enroll or recursively call bootstrap/repair
from preparation. Background host recovery never invokes it; an already-connected
bootstrap reuses its connection. Feature-detect `zcc.sshConnections` when supporting
older hosts and retain the plugin's explicit Connect preparation as a fallback.

`remoteEnvironment.provide(resolve)` lets a plugin contribute environment
variables to sessions that run on other enrolled machines (never the primary
machine). The plugin declares the exact names, or `PREFIX_*` patterns, it may
set in `package.json` under `zcc.extra.remoteEnvironment`; names outside that
list are dropped, and names that redirect how processes are found or loaded (`PATH`, `HOME`,
`LD_*`, `NODE_*`, `ZCC_*`, `GIT_SSH*` and similar) are refused for every plugin. `resolve` must answer quickly
(serve a cached value and refresh in the background); call `refresh()` when the
values change. Entries may share a `group` (applied all or none) and list
`requires` (only applied when those variables exist on the machine). Values live
in the memory of the machine's daemon only: they are never written to disk, the
database, logs or spawn-plan dumps, they are cleared when the daemon disconnects
or the plugin is disposed, and a variable the user already set on the machine is
never overridden.

Message attribution: `sdk.threads.send` and `sdk.threads.spawn` accept
`source: { kind: "bot" | "thread" | "user" | "routine" | "job", label, color?, threadId?, detail? }`
and `agentContext` (hidden model-only header, at most 500 characters). The host
stamps `pluginId`, validates every field, and records the source on the
`client/turn/requested` event, so the timeline shows an attributed header instead of a
user prompt. Attribution cannot be combined with `deferFirstTurn`. Feature-detect
with `sdk.threads.messageSources === true`.

Thread approval relay: `sdk.threads.interactions.list({ threadId })` lists safe
pending/resolving projections for a conversation whose stored `originPluginId`
matches this plugin. `resolve({ threadId, interactionId, resolution, actor })`
returns the authoritative projection, using the lifecycle's exact permission
validation and idempotent resolution. Pass an explicitly authenticated external
human as `actor: { kind: 'plugin-relayed-human', pluginId: zcc.pluginId, externalUser }`;
the accepted actor and decision are durably audited on the thread. The plugin
owns external signature verification, account authorization and click binding.
This actor conveys no native human proof. Human-required/native-sheet plugin
forms are refused with `native_confirmation_required`; questions and custom
forms are unsupported. Metadata does not grant control of a user-created or
another plugin's thread. Detect per-thread support with
`sdk.capabilities.forThread({ threadId })`: descriptor `thread-interactions`
must be available, and `sdk.threads.interactions` must exist on older hosts.
This descriptor is separate from the plugin UI `interactions` descriptor.
Expected errors carry `name: 'PluginThreadInteractionError'`, `code` and `status`.
Match those fields across workers. See the `zcc-plugin-authoring` server SDK
reference for the response fields, grant construction and error codes.

Pass `deferFirstTurn: true` and omit `prompt` to create an empty thread. The first message starts its provider session.

`sdk.threads.spawn` accepts `hostId`, `serviceTier: "default" | "fast"` and
`environment: { kind: "unmanaged" | "personal" | "worktree" | "reuse", ... }`.
The server validates environment choices and authorizes host/project access.
Omit the environment to use the project's default. Provider model discovery
accepts `hostId` and returns `modelLoadError` when discovery fails.

Harness choice: pass `providerId` for an exact thread provider (an unknown id
rejects), or `harness: "project-default"` to run the project's effective AI
harness, resolved like a new agent launch (Settings → AI Harness global
default, then the project's override). A yolo default also implies
`permissionMode: "full"` unless you pass one. When no usable harness resolves
(disabled, not installed, host offline, provider plugin not loaded) the spawn
rejects with an actionable message; it never falls back. `providerId` wins when
both are set. With neither, the host still uses its first registered provider —
legacy behaviour kept for older plugins; new plugins should opt into
`harness`. `sdk.providers.list()` reports `available: false` for a provider
whose bridge failed or whose harness is not installed and enabled on the host.

`sdk.providers.usage({ providerId, hostId })` reads a provider's optional
`usage(hostId)` declaration on the selected enrolled host. It returns
`{ supported: false }` when absent, or a supported reading with subscription
windows, reset times, and authentication/error status. Credentials stay on the
execution host.

AI-harness overrides: a `harness: "project-default"` spawn also applies the
resolved harness's overrides the way a new agent launch does — Settings → AI
Harness, then the project's AI harness overrides — mapped onto the thread's
model, permission mode, ACP session mode or `/plan`. Explicit `model` and
`permissionMode` still win. An override the thread cannot apply rejects with an
actionable message naming it; it is never dropped. Examples: a Codex
sandbox/approval policy other than exactly `workspace-write` + `on-request` or
`danger-full-access` + `never` (a half-set pair included), plan on a provider
with neither a plan mode nor `/plan`, a project Claude Code permission mode, or
PI provider/model/thinking defaults. A `providerId` spawn applies no harness
overrides.

Provider bridges can opt in to changing a running thread's permission mode with the optional `threadSettings` capability (default `false`); see [Permissions on a running thread](help/permissions-on-a-running-thread.md).

`sdk.files.read` and `sdk.files.write` resolve an omitted `hostId` to the
primary host and retain the host file service's path confinement.
`sdk.environments.pullRequest({ environmentId })` returns `pullRequest` or
`unavailableReason`. Thread summaries include titles and update timestamps,
plus `pinnedAt` (epoch ms, or null when the thread is not pinned).
A host entry's `experimental_paths.threadStorageRoot` is the absolute
thread-storage directory of the daemon it runs on (null when the daemon did not
provide one); the directory may not exist yet, so confine anything beneath it.
Plugin HTTP bodies are capped at 25 MiB; JSON routes also receive parsed
`body`, while attachment routes can consume the exact `rawBody` bytes.

### Plugin services (experimental)

`zcc.services.provide(impl)` is keyed by **this** plugin's id (another plugin
cannot impersonate it). `zcc.services.use(id)` returns a **live proxy** that
always dispatches to the current impl, so a provider reload does not drop
consumers. Each plugin runs in its own process, so **every call through the
proxy is asynchronous**: `await zcc.services.use(id).method(...)`, even when the
provider's method is synchronous, and `await zcc.services.has(id)`. A
non-function member is read by awaiting a call with no arguments. `zcc.services.has(id)` is true after that plugin has called
`provide`. Missing / disposed providers throw `PluginServiceUnavailableError`
(`code: 'service_unavailable'`). Stay experimental until a second in-tree
consumer exists — see `packages/plugin-sdk/docs/api_to_audit.md`.

The Salesforce plugin publishes `@zcc-ext/salesforce/sdk` (`SalesforceSdk`) as
a **types-only** contract. Consumers `import type` and `use('salesforce')`;
they must not import `ConnectionManager` / `createSalesforceSdk` or receive
org credentials. Reuse + extraction map: [Salesforce SDK contract](https://github.com/grebmann1/zcc-plugin-salesforce/blob/main/SDK.md).

## App — `definePluginApp`

Slots are grouped the same way as the in-app **Plugin Guide** (Plugins hub).
When you add or rename a surface, update `plugins/plugin-guide/src/surfaces.ts`,
this page, and run `node website/scripts/sync-plugin-guide.mjs` (copies the map
into `website/lib/plugin-guide/`; do not hand-edit that folder).

### App shell

- `Markdown` displays a Markdown string from its `content` prop. For an editable form field, pass `editor={{ label, onChange, disabled, placeholder }}`. The Library formatting toolbar edits the draft and `onChange` returns Markdown. The caller owns saving and cancellation. Only `label` and `onChange` are required inside `editor`.

- `navPanel` — sidebar entry + full view. `placement: "extensions"` lists under Plugins; `placement: "unlisted"` is a full `/plugins/<id>/<path>` page with no rail row (open via `toPluginPanel`)
- `experimental_projectMenuAction` — project-row overflow, or the Projects Organize menu (`placement: "workspace"` means no project is selected; `projectId` is `null`). `toProject` opens a `projectTab`
- `experimental_createProjectAction` — Add project (+) menu (`openDialog` mounts an optional create wizard; `addProject` registers the folder)
- `sidebarFooterAction` — host-rendered footer icon (`openSettings` / `toPluginPanel`)

### Project shell

- `projectTab` — per-project rail tab (`global: false` hides the sidebar entry). Use `statusbar: 'hidden'` to omit the host project-path/Git footer for this tab; other project views keep their footer. Use `header: 'custom'` when the component supplies its own toolbar; render its `headerActions` prop there to retain the host split-pane controls without an extra title row. Set `detachable: true` to offer **Open in new window** (desktop only): the tab then runs in its own OS window, one per project, and other windows show `detachedPlaceholder` (`PluginDetachedTabProps`: `focusWindow()`, `bringBack()`) or a host card instead of mounting it. Inside that window `useZccContext().surface` is `'plugin-view'` and no thread sits beside it, but the page keeps its side panel (below); `useZccNavigate().openInWindow?(projectId, { tabId, resourceId? })` opens or focuses it. With `resourceId`, each opaque resource has its own window and saved geometry; the main project tab remains usable. `useZccContext().resourceId` identifies the detached resource, or requests its selection after **Show in main window**. Keep the detached resource fixed, while treating main-window resource selection as navigation. Watch `resourceRequestId` alongside `resourceId` so repeated requests select the same resource again. The host bounds resource ids and checks the project/plugin; an id grants no file access, so plugins must still authorize resource reads and writes. `useWindowTitle({ title, detail?, badge?, tone? })` titles that window while the calling component is mounted: `title` replaces the tab label, `detail` follows the project name, and `badge` (tone `neutral`, `warning` or `danger`) shows as a pill and leads the OS title, e.g. `Production · Agentforce · Help — Acme · prod`. It does nothing in the main or a project window, and the host trims and caps each part. `useZccNavigate().toProject(projectId, { tabId, inMainWindow: true })` explicitly opens the main tab instead of focusing its detached window. Persist edits the window must not lose (drafts) and publish cross-window state over `zcc.realtime`.
- **Window close handoff.** `useWindowCloseHandler(handlerOrNull)` registers an async preflight for this plugin’s detached window. The handler receives an `AbortSignal`; on a timeout, restore an editable workspace and stop the handoff when it is aborted. Flush unsaved document updates, release edit ownership and remove live view leases before resolving. Native close, Close Tab and return-to-main all await this handler. Throw or reject to keep the window open with an error. Main bounds the wait and accepts completion only from that window; a crash clears the guard. Handlers are removed on unmount.
- **Resource side-panel scope.** Call `useZccNavigate().setPanelScope?.({ id, view?, projectId? })` as the active resource changes, or pass `null` to restore the page scope. The host keeps each resource's tools, selected conversation and panel layout independently without remounting the plugin page. `view` supplies the resource's initial view identity; use a stable, registered value. Publish current page context separately with `setPageContext` below: changing context does not select a different conversation. A page with no project of its own (a global nav page with a project picker) passes `projectId` so the panel's new conversations and tools run in the selected project; project tabs ignore it, and main still authorizes the project on create. Resource panels reuse their saved state when moved between the main and detached window; plugins should arrange one active owner per resource and persist running work independently of renderer lifetime.
- **Pinned tabs.** `useZccNavigate().pinTab?.({ itemKey, title, icon?, projectId? })` pins one item of the page as a tab in the top bar, beside conversation tabs, in the order the user opened them. Call it only from a click or key handler: the host requires transient user activation (`navigator.userActivation.isActive`) and returns `false` otherwise. It also returns `false` for invalid input, an unregistered project, a plugin view window, or over the caps (20 plugin tabs in total, 10 per plugin; the host shows an error toast). The host binds your plugin id and the calling page, and takes the project from `projectId` when it is a registered project (or the project the window is locked to), else from the current selection, else the first registered project. `itemKey` is at most 256 characters and `title` at most 120, neither with control characters; `icon` is a short token (letters, digits, `_`, `-`; at most 32), never a URL. Pinning the same item again keeps one tab. `unpinTab?(itemKey)` removes your own tab for the item (closing the tab never deletes the item); `isPinned?(itemKey)` reads the state; `onPinnedChange?(cb)` returns an unsubscribe, so call it from an effect and release it on unmount. `updatePinnedItem?(itemKey, { title?, available? })` tells the host a title changed or, with `available: false`, that the item is gone; only your own tabs change, and the state is in memory only. Pinned tabs survive a reload, not an app quit, and every restored row is re-validated. `itemKey` names the item and never grants access: your page and server must authorize the item when the tab opens it.
  - **Opening a tab.** The host navigates to your page at `subPath = encodeURIComponent(itemKey)`. A page that wants one agent and tool layout per item calls `setPanelScope({ id: itemKey, projectId })` in an effect keyed on that `subPath`, so `itemKey` doubles as the `setPanelScope` id and switching tabs swaps the side panel without remounting. A page that never calls `setPanelScope` gets a plain deep-link tab.
  - **`resolvePin` server RPC.** While your page is unmounted the host cannot ask it anything, so it refreshes a tab by calling your plugin server's RPC method `resolvePin` with `{ itemKey: string, projectId: string }` and expecting `{ available: boolean, title?: string }`. Calls happen on restore, on tab activation and on tab hover, with a 3 s timeout, at most 4 in flight and at most one per tab per 30 s. The reply title is validated like a pinned title (an invalid one is dropped). A timeout, error, or a plugin without `resolvePin` leaves the tab's previous state: it never marks a tab unavailable. The RPC path does not authorize `projectId`: check it against the registered projects and check `itemKey` against your own store, and return only what the user could already see on the page. Register the method like any other RPC method.
- **Page side panel.** A `navPanel`, a `projectTab`, or an enabled plugin's Settings page shares the host rail and tabbed side panel across desktop and web. Eligible detached windows share the layout and have their own tabs. `useZccContext().sidePanel` is `true` for the plugin owning that page (absent or `false` elsewhere, including inside thread-panel tabs). `useZccNavigate().openPanelAgent({ threadId, title? } | { draft: { prompt, projectId?, view? }, title? })` shows a conversation or prefills a blank composer so the user picks the harness and sends it. `openPanelTool?({ actionId, title?, params? })` opens one of the plugin's own `threadPanelAction` tabs there, provided it lists `'plugin-page'` in `scopes`; an open tab for the action is focused and given the new `params`. Both return `false` when the page has no side panel or the request does not match, so keep a navigation fallback. Use the host for conversations and page tools. The New Tab page lists only the page owner's `'plugin-page'` actions. A tool scoped only to `'plugin-page'` opens exclusively on plugin pages, including when restored from a saved tab. Settings keeps its side-panel tabs separate from the plugin's other pages.
- **Current page context.** Side-panel messages include lightweight plugin, panel, project and route identity, including the first message and follow-ups to an existing conversation. Plugins expose internal navigation with optional `useZccNavigate().setPageContext?.({ title, resourceId?, path?, view?, mention?: { providerId, itemId } })`. Update this value whenever the visible resource, file or view changes; publish list, settings, loading and unavailable states too. Clear it with `setPageContext?.(null)` on unmount so the previous resource cannot remain current. Host-visible route and detached-resource changes automatically invalidate earlier publications; plugins still publish internal navigation that the host cannot observe. The host captures the page identity and retrieval reference at submission and preserves them for queued messages, edits and retries; later navigation does not retarget earlier work. Older plugins still receive basic host page identity; optional calls keep new plugins usable on hosts without this API.

  For readable resource content, register `zcc.ui.registerMentionProvider` on the server and publish its local `providerId` and `itemId` in `mention`. Each message carries that retrieval reference alongside the page identity. The agent fetches content when needed by calling the host tool `page_context_read({ pluginId, providerId, itemId })`, which resolves the item through the owning plugin's server provider. Content is read live at tool invocation, including for an earlier message's retained resource reference after navigation or queued delivery. Full page content is not fetched or embedded automatically on the first message or follow-ups. The provider must validate the item, authorize its reads, and return bounded canonical data with guidance for reading more. The renderer supplies identity hints, never trusted resource content or file access. Titles are capped at 160 characters, `view` at 500, resource IDs, paths and item IDs at 4096, and resolved content at 60,000; an unavailable resolver or oversized content produces a tool error when read. Startup instructions and `openPanelAgent` draft prompts remain useful task briefs, but do not replace current-page publication.

  ```tsx
  const { setPageContext } = useZccNavigate();
  useEffect(() => {
    setPageContext?.(document ? {
      title: document.title,
      resourceId: document.id,
      ...(activePath ? { path: activePath } : {}),
      mention: { providerId: 'document', itemId: document.id }
    } : { title: 'Document catalogue', view: 'list' });
    return () => setPageContext?.(null);
  }, [setPageContext, document?.id, document?.title, activePath]);
  ```
- `experimental_cliAgentTerminal` displays a running local CLI Agent in its project terminal or inspector. Register an `id` and a React `component`. Its `PluginCliAgentTerminalProps` include `pluginId`, `projectId`, `sessionId`, `profile`, `title`, and the scoped `attachmentId` for this PTY. The host mounts one renderer on first display and passes `active` as visibility changes. Call `onUnavailable()` if the client cannot attach. Zana then restores the standard terminal for the same agent. Release the plugin client on unmount. The host owns the attachment and the running process.
- `experimental_agentsView` — add a layout after Board, List and Flow in the global and project Agents view selectors. See [Adding an Agents view](#adding-an-agents-view).
- `experimental_agentsBoardAction` — toolbar control on the Agents board (`projectId` is `null` on the cross-project Agents nav)
- `experimental_agentCardAction` — right-click item on an Agents board card
- `experimental_threadCardAction` — right-click item on a Modern conversation card. `isAvailable` and `run` receive host-derived `threadId` and `projectId`
- `projectStatusbarItem` — project statusbar chip (`align` left/right; `run` may `toProject` / `toPluginPanel` / `openDialog` / `openMenu`)

### Home

- `homepageSection` — card on the Home compose surface
- `experimental_newThreadPanelAction` — CTA under New Chat compose (can open a compose-time side panel)

### Composer

- **Copied editor selections.** An editor can add `EDITOR_SELECTION_MIME` (`application/x-zcc-editor-selection`, exported by the app SDK) alongside normal `text/plain` on its copy event. The JSON shape is `{ version: 1, path, startLine, endLine, text }`, with one-based inclusive lines and a maximum of 100,000 text characters. The composer validates the metadata against the plain text and inserts an inspectable, removable file-and-line chip. Paste as plain text bypasses it. Sending expands the copied snapshot into ordinary prompt text, including unsaved edits; clipboard paths never grant filesystem access. Missing, malformed, oversized, or mismatched metadata falls back to normal paste.

- `composer` — `composer.customize`: actions, banners, plus-menu items, meta chips, advanced fields, and rich-text effects. Scope to `thread`, `new-thread`, `cli-agent`, `queued-message`, or `side-chat`. `useComposer().experimental_setLaunchPatch` overlays spawn extraArgs / profile / routing

### Thread

- `threadPanelAction` — side-panel tabs. `scopes` default to `["thread"]`; add `"agent-session"` for the CLI-agent inspector and `"plugin-page"` for the side panel beside this plugin's own pages. With `"plugin-page"`, optional `pages` (the `navPanel` / `projectTab` ids) narrows which pages list it. The component's `surface` prop says which panel shows it (absent on older hosts: treat as `"thread"`); `threadId` is empty beside a plugin page. `tabId` names the tab showing it: the same across tab switches, new when a closed tab is opened again, so a component can keep state while switched away and start fresh in a reopened tab. Both this slot and `experimental_newThreadPanelAction` accept an optional `category` label for the New Tab launcher. Omit it to group under the installed plugin’s display name. Categories are collapsible; search matches tool titles and category names across all groups. The optional `icon` is shown beside the tool.
- `pendingInteraction` — custom in-thread prompt UI (`id` must match `zcc.ui.requestInput` `rendererId`)
- In the Basic interface, a thread panel receives `basic: true`. Older hosts omit this optional flag. A Basic sidebar section may receive `conversationPreviews`, a read-only map of recent visible replies from its own contributor keyed by thread ID. Each entry has `text` and a millisecond timestamp `at`. Entries are optional and limited to recent history. Show a status when no preview is available.
- A `threadPanelAction` may register `experimental_ownedThreadTitle`, a component receiving `{ threadId, title, openPanel }`. It appears in the heading of threads created by that plugin and opens its panel with `openPanel()`. The host omits this action from the general New Tab catalogue. Render `title` when the record no longer exists. The same action can provide `experimental_ownedThreadIcon({ threadId, size, fallback })` for the Advanced project tree and Kanban cards. Render a decorative icon at the requested size, or return the provider icon supplied as `fallback`.
- `experimental_threadHeaderAction` — action in the thread detail header
- `experimental_threadList` — replace the thread list in the global and project sidebars (exclusive); projects and CLI Agents remain host-owned
- `experimental_timelineRenderer` — custom body for a timeline row kind
- `messageDirective` — render `::name{attr}` leaves in markdown
- `messageAction` — per-message menu item on the timeline
- `fileOpener` — open a previewed file by extension
- `experimental_browserToolbarAction` — control in each thread browser tab toolbar. Props carry `threadId`, `tabId`, `url`, an optional desktop `page` (`evaluate`, `onMessage`) and a thread-scoped `composer` for context badges.

### Command palette

- `commandPaletteAction` — a row in ⌘P Extensions (`toPluginPanel` / `toProject` / `openPanel`)

### Configure

- `notificationSoundProvider` — controls in Settings → Notifications, plus an exclusive host-gated background audio lifecycle.
- `settingsSection` — React settings UI under **Settings → Plugins → [plugin name]** (`/settings/plugins/:pluginId`). An enabled plugin's settings share the page side panel, so `openPanelAgent` can prepare a draft or reopen a conversation beside the settings. The Plugins hub keeps installation and management actions.

### Platform

Headless (no pixels), plus picker chrome:

- `skills` — `zcc.skills` / `contributeSkills`
- `cli` — `zcc.cli.register`. Set `topLevel: true` on an entry in `commands` to also expose `zcc <verb>` as shorthand for `zcc <plugin-command> <verb>`. The same handler receives the verb and remaining arguments. Core names are reserved. Exact plugin commands win, and conflicting shortcuts require the full form. Include both forms in `usage` for agent discovery.
- `mcp` — `zcc.mcpServers`
- `settings-define` — `zcc.settings.define`
- `background` — `zcc.background.service` / `schedule`
- `desktop-browsers` — `zcc.sdk.experimental_desktopBrowsers` (experimental; first-party Browser Automation)
- `providers` — `zcc.agents.experimental_registerProvider` adds a coding-agent harness (experimental; first-party Claude Code, Codex, Pi, ACP)
- `hooks` — `zcc.hooks.on` / `onToolPolicy` dispatch admission and native tool policy (see [Platform hooks](#platform-hooks))
- `server-io` — `rpc`, `http`, `realtime`, `storage`, `process`, `status`, `onDispose`
- `services` — `zcc.services.provide` / `use` / `has` (experimental, see [Plugin services](#plugin-services-experimental))
- `remote-hosts` — `zcc.sshConnections.register`, `zcc.remoteEnvironment.provide`, `zcc.host.projectCall`
- `approvals` — stable `zcc.ui.requestToolApproval({ binding, title, summary?, details?, confirmLabel?, tone?, timeoutMs? })` waits for a main-owned sandboxed sheet from an active registered **server tool**. The host derives plugin/thread/invocation identity; supplied scope is only an assertion and mismatches are refused. Wait is a positive integer, at most five minutes (default five minutes). `requestApproval` and `experimental_requestApproval` are aliases with the same active-invocation restriction. Button flows use `requestApproval(pluginId, request)` from `@zana-ai/zcc-plugin-sdk/app`, without tool scope.

### Tool Approval

Zana opens a separate, sandboxed approval window in the current app theme. Review the requesting plugin, target, scope and consequences before approving. Expand **Technical details** to inspect the action identifier and revision, if present. Long requests scroll independently of the buttons. **Cancel**, **Esc** and the header close button all decline the request. If a confirmation phrase is required, type it exactly to enable approval.

```ts
async execute(input, ctx) {
  const binding = await rebuildBindingFromServerState(input);
  const approval = await zcc.ui.requestToolApproval({
    binding, title: 'Activate agent', confirmLabel: 'Activate', tone: 'danger'
  });
  if (!approval.approved) throw new Error(`Approval refused: ${approval.reason}`);
  // Re-read state after the wait; a changed target/revision needs new approval.
  const current = await rebuildBindingFromServerState(input);
  if (!(await zcc.ui.consumeApproval({ token: approval.token, binding: current }))) {
    throw new Error('Approval no longer matches');
  }
  return activate(current);
}
```

Main signs an opaque MAC over plugin/thread/invocation and binding (`action`, `target`, `targetLabel`, `subject`, `revision?`, `confirmText?`). Server `consumeApproval` injects the active scope and verifies exactly once before mutation. A proof expires **at** five minutes, not after; replay-cache capacity rejects fresh consumption rather than evicting live entries. `experimental_consumeApproval` is a compatibility alias. Never return tokens in tool results, transcripts, metadata or agent environment.

Thread/project/environment local scope is re-read before requesting, after the wait, and before consumption. Main re-resolves the owning window and running plugin before signing. Archiving, hiding, deleting, moving to a remote host, or ending the invocation invalidates pending approval. Only this authenticated approval control operation extends the normal ten-second control deadline to its bounded approval wait.

Only the authenticated product server can request a tool sheet through main control. Operator/agent control requests and renderer requests for scoped proofs are refused. Missing desktop credential/window, headless/remote/hidden/unresolvable thread, cancellation, timeout, abort and runtime failure never grant approval. Existing provider and local permission checks still apply; this proof does not bypass them. Typed `confirmText` is compared by main. Tests can use `harness.approve(binding)` and an explicit fake-host `requestToolApproval` stub; default fake hosts return `unavailable`.

### Other Platform Hooks
- `contentScripts` — `contentScripts.register`; background renderer subscriptions, including optional generic agent activity, own-plugin realtime signals and `experimental_setThreadRowStatus` sidebar row status. See [Background activity and sound plugins](#background-activity-and-sound-plugins).
- `experimental_providerIcon` — picker glyph for a provider id

Registrations replace wholesale per plugin id. Each carries a `generation` used
as the React remount key. Wrap UI in `PluginSlotBoundary`. Live-reload with
`zcc plugin dev`.

## Background activity and sound plugins

Register a content script when an effect must run while the plugin page is
closed. It mounts per window and plugin generation. Its
`PluginContentScriptContext` contains `pluginId`, `generation`, `signal`, and
these optional, experimental methods:

| Method | Contract |
| --- | --- |
| `experimental_observeAgents(listener)` | Initial `PluginAgentActivitySnapshot`, then deduplicated changes from the main shell's existing stores. At most 1,000 visible agents; each has `id`, `kind: 'thread' \| 'cli'`, and `state: 'working' \| 'idle' \| 'needs-you' \| 'unknown'`. No prompts, tool arguments or output. |
| `experimental_onSignal(channel, listener)` | Receives payloads published on this plugin's own realtime channel, useful for reloading saved preferences. |

Both return an unsubscribe function and are also released when the script's
`signal` aborts. Return a disposer for resources you create: timers, audio
contexts and any cross-window lock. Disable, reload, generation replacement
and shutdown dispose the script. Feature-detect the methods because older
hosts omit them; automatic activity needs a host containing these APIs.

Plugin-app RPC requests accept up to 3 MiB of encoded JSON. Account for base64
overhead when transporting binary data, and impose smaller per-file and stored
data quotas in the plugin. Sound Studio's pair of 1 MiB clips fits this bound.

`ready: false` means unavailable: reset the transition baseline and cancel
pending notifications. Project, thread and detached plugin windows remain
unready. Seed the first ready snapshot silently, then detect changes; do not
replay existing idle or needs-you states at startup. Readiness remains true
through routine roster refreshes after initial hydration. Treat `unknown` as
uncertain and idle as a display state, never proof of task success. Hidden or
archived threads and shell, headless, scheduled or exited CLI sessions are
excluded. The host starts no additional activity poller for this API.

This example observes new input requests without playing audio:

```ts
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';

export default definePluginApp(app => {
  app.contentScripts.register({
    id: 'activity',
    mount(context) {
      if (!context.experimental_observeAgents) return;
      let previous = new Map<string, string>();
      return context.experimental_observeAgents(snapshot => {
        if (!snapshot.ready) { previous.clear(); return; }
        const next = new Map<string, string>();
        for (const agent of snapshot.agents) {
          const key = `${agent.kind}:${agent.id}`;
          next.set(key, agent.state);
          if (previous.has(key) && previous.get(key) !== 'needs-you' && agent.state === 'needs-you') {
            console.info('Agent needs input', key);
          }
        }
        previous = next;
      });
    }
  });
});
```

### Replacing sounds or sound behavior

**Choose your own audio:** Settings → Notifications → Chimes & custom audio
lets users select an MP3, WAV, or OGG for each event, with previews and no plugin
required. Native main selects and copies files; the renderer never supplies a
playback path. Completed turns and idle are separate notifications.

**Optional collections:** import audio or an OpenPeon pack into Sound Studio.
Packs are data only; they do not execute hooks or change the plugin's rules.

**Change behavior:** fork Sound Studio or create an independent plugin using
the activity API. The example lives at `plugins/agent-sounds/`: `policy.ts`
owns transitions, stability and cooldowns, `player.ts` owns playback, and
`server.ts` validates and persists packs. Its README covers installation,
limits and customization. The plugin imports only the public SDK and React;
it needs no core renderer imports or daemon credentials.

### Machine settings

Set `experimental_showInMachines: true` on a settings section to show it below the
machine list in **Settings → Machines**. The section also stays on your plugin’s
settings page. Use this for controls such as a cloud job launcher. Each mount
receives the usual plugin context and `pluginId`. The flag grants no extra
permissions and does not enroll a machine. Older hosts ignore the flag.

```tsx
app.slots.settingsSection({
  id: 'remote-jobs',
  title: 'Remote jobs',
  experimental_showInMachines: true,
  component: RemoteJobs
});
```

### Connection providers

Use a titled settings section with `experimental_machineSetup: true` to add a
method to **Machines → +** and **Add a bot host**. The title and description appear beside the built-in
connection methods. The host mounts the selected component inline. Untitled
sections keep their shortcut placement in the native form.

```tsx
app.slots.settingsSection({
  id: 'connect',
  title: 'Cloud workspaces',
  description: 'Connect an existing workspace',
  experimental_machineSetup: true,
  component: ({ machineSetup }) => machineSetup
    ? <WorkspacePicker setup={machineSetup} />
    : <OpenWorkspaceSettings />
});
```

The optional `machineSetup` prop is present only in the connection flow.
Pause polling while `machineSetup.active` is false. Use
`machineSetup.lookup(hostId)` with a known enrollment ID to get the current
connection state and an `addProject()` callback that opens the native folder
picker on a connected machine. Missing IDs return `undefined`. The host keeps
the roster and pairing credentials private. Always verify workspace ownership
again before acting. The registration grants no shell or pairing authority.

### Workspace rows in the Machines sidebar

Use the optional `experimental_machineRows` component on a settings section to
list individually addressable workspaces under Machines in the expanded desktop
sidebar. The component receives the current `filter` string and a numeric
`refreshKey` that changes on a manual refresh. Honor the filter without issuing
a network request per keystroke. Include the provider and connection status in
each accessible name. Use the supplied plugin context to open a specific
workload in the plugin panel. The component is unmounted in scoped project
windows, the flat Agents view and the collapsed section.

```tsx
app.slots.settingsSection({
  id: 'remote-projects',
  component: RemoteSettings,
  experimental_machineRows: WorkspaceRows
});
```

Rows do not allocate host IDs or grant native host access. The plugin owns
discovery, validation and transport. Verify the target again in the backend on
each action, including actions from a bookmarked or stale link. Keep a panel
entry point for older app versions.

### Notification sound providers

Register the controls and background runtime together:

```tsx
app.slots.notificationSoundProvider({
  id: 'voice',
  title: 'My voices',
  description: 'Custom clips and notification rules.',
  component: VoiceSettings, // receives { pluginId }
  mount: startVoicePlayer   // receives PluginContentScriptContext; returns disposer
});
```

The host lists enabled plugins' providers under **Settings → Notifications → Sounds**.
The provider picker searches titles and descriptions and displays one provider's
settings at a time. Use a clear title and short description so users can find it.
It mounts only the selected provider while the master sound switch is on, even
when Settings is closed. The provider owns its own clips, imports, volume,
event choices, cooldowns and playback policy. Do not add a second master switch
or register the same player using general contentScripts. Ordinary
By default, a settings section appears under Settings → Plugins on the plugin’s page.

A titled section can opt into machine setup with `experimental_machineSetup: true` (Connect / Reconnect) or `'configure'` (Configure). Its component receives an optional `machineSetup` context with `active` and `lookup(hostId)`. A registered remote machine returns `{ connected, addProject() }`. The host owns the connection status and the Project dialog. Embed `experimental_MachineSetup` from the app SDK to show these choices along with native machine setup. Its `onClose()` callback signals the caller to refresh the catalog and leaves unsaved selections alone.

The stable provider key is pluginId/slotId. The persisted app settings are
notificationSoundProvider (builtin by default) and notificationSoundsEnabled.
Main validates the bounded reference; it grants no paths or credentials.
Switching providers turns the master off. Configure links and Settings search
only inspect a provider; they never select it or enable sound. Installed plugin
details retain installation controls and a **Configure sounds** deep link.

Disable, switch, uninstall, reload and shutdown abort the provider signal and
release its resources. Missing or failed providers stay silent; the host never
falls back to another player. Existing built-in chime preferences keep their
behavior until the master is explicitly set. Existing plugin packs and settings
remain stored, but users must select their migrated provider and enable the
host master. New profiles and previously off configurations stay off.

Feature-detect notificationSoundProvider on older hosts; offer settings and
previews without starting automatic audio when it is absent. The registry
coordinates providers using this contract, not legacy independent content
scripts. Migrate those players to participate in selection.

A provider must still elect one owner across main windows using a Chromium
Web Lock, taken only after a ready activity snapshot. Seed initial activity
silently, give input requests priority, bound/coalesce queues, and release
timers/audio on signal abort.
Verify actual playback, page-closed operation, cross-window deduplication and
disable/switch cleanup in built Electron. Core contains no concrete plugin ids.

## Adding an Agents view

`app.slots.experimental_agentsView` adds a selectable Agents layout. Multiple plugins
can contribute views; the host keeps the built-in Board, List and Flow choices.
Agent City uses this slot for World. A view contribution does not add a sidebar
page; its plugin remains manageable under **Plugins → Installed plugins**.

```tsx
import { definePluginApp, type PluginAgentsViewProps } from '@zana-ai/zcc-plugin-sdk/app';

function WorldView({ projects, members, onInspect }: PluginAgentsViewProps) {
  return (
    <section aria-label="Project agents" style={{ height: '100%', overflow: 'auto' }}>
      {projects.map((project) => (
        <section key={project.id}>
          <h2>{project.name}</h2>
          {members.filter((member) => member.projectId === project.id).map((member) => (
            <button key={member.key} onClick={() => onInspect(member.key)}>
              {member.title} · {member.status}
            </button>
          ))}
        </section>
      ))}
    </section>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_agentsView?.({
    id: 'world',
    title: 'World',
    icon: 'Building2',
    component: WorldView
  });
});
```

The registration is `PluginAgentsViewRegistration`: a plugin-local `id`, selector
`title`, optional icon name, and React `component`. The host namespaces the saved
view choice by plugin id and registration id.

`PluginAgentsViewProps` provides:

| Prop | Meaning |
| --- | --- |
| `projectId` | Current project id, or `null` for the global Agents view. |
| `projects` | Projects in the current scope, with id, name and optional color. |
| `members` | `PluginFleetMember` records for CLI Agents and threads, including live and exited sessions. |
| `schedules` | `PluginFleetSchedule` plans, including enabled state, next run and whether running. |
| `executions` | `PluginFleetExecution` team-run summaries, with state and attention flag. |
| `population` | Optional full scoped `members`, `schedules` and `executions` before search, for stable spatial layouts and live counts. It still respects the calendar toggle. Older hosts omit it. |
| `searchQuery`, `includeScheduled` | Current host search and calendar-toggle values; supplied fleet data already respects these filters. |
| `onInspect(key)` | Opens the host inspector for a supplied member, schedule or execution key, including search-hidden records in `population`. Pass the opaque key unchanged; the host resolves only the current scope. |

Use `member.live` for live population counts. Member statuses are `working`,
`needs-you`, `idle`, `done`, `error` and `unknown`. `done` indicates an ended
session, not proven task success. Schedules and executions are separate from
member counts. The host updates these props; a visualization needs no duplicate
polling, launch permission or server implementation.

Desktop selection persists across reloads. Phones use an independent selection
for their current app session and initially fall back to Board when the desktop
has selected a plugin view. Disabling, removing or failing to load the selected
plugin makes the selector fall back to Board. Reloading a plugin remounts its
view, so components must clean up timers, observers and subscriptions.

This API is experimental and requires the updated host that implements it.
Optional chaining in the example makes registration a no-op on older hosts;
it does not provide the view there. `experimental_threadList` replaces the sidebar's thread list and does not add a
layout to this selector.

## Manifest

`package.json` `zcc` block, parsed by `@zana-ai/zcc-domain` `readPluginManifest`.
Id from `derivePluginId(package.name)`. Reserved sentinel `__builtin__` is
host chrome, not a plugin.

| Field | Meaning |
| --- | --- |
| `skills` | Directory roots. Default `["skills"]`; `[]` opts out. Each child dir with a regular `SKILL.md` is a skill named after the folder. |
| `mcpServers` | Map of MCP servers for PTY / CLI Agent and Modern sessions (parity matrix below). PTY: Claude (`--mcp-config`), Codex (`-c mcp_servers.*`) and OpenCode (inline and file config). A server is added to a session unless the launching persona restricts MCP servers (`Persona.mcpServers` allowlist): with no allowlist, `alwaysOn` servers are added and others only when a persona names them; with an allowlist, only named servers are kept and `alwaysOn` is not exempt (`zcc-inbox` is always allowed). All three CLIs apply the same rule, with names rewritten to `plugin_<id>_<name>` on Codex and OpenCode. Cursor PTY does not receive them. stdio `command` is basename-only; relative `args` are rewritten to contained paths. Modern threads receive them through the bridge session (see matrix); they also get `zcc.agents.registerTool` via zcc. |
| `extra` | Opaque JSON object (≤32 keys, ≤8 KiB). Displayed on install; never synced as skills/MCP. |
| `requires` | Other plugin ids this plugin consumes via `zcc.services.use`. Host topo-sorts load order. A missing required plugin marks the consumer `needs-configuration`. |
| `sandbox` | What the plugin worker needs beyond its own folder and data directory when the OS sandbox is enforced (see below). Strict: an unknown key fails the manifest. |

**Sandbox grants.** The OS sandbox is on by default on macOS and Linux. Set `pluginSandbox` to `"off"` in the config file, or start Zana with `ZCC_PLUGIN_SANDBOX=off`, to run plugin workers unsandboxed; this is the rollback switch and applies when a worker next starts. A plugin with no `sandbox` block keeps the legacy profile. The block is shown on the plugin's page under "Sandbox access", and a plugin with an `exception` is labelled "Not sandboxed: runs programs you choose". Where enforcement is on and Linux or macOS cannot provide a sandbox, the plugin does not start instead of running unsandboxed. Windows is the exception: it has no sandbox backend yet, so an enforced plugin there runs unsandboxed and the Plugins hub reports the sandbox as unavailable. On Linux that means `bubblewrap` (`/usr/bin/bwrap`) and unprivileged user namespaces must work; the plugin shows as degraded in the Plugins hub with the first line of the failed probe as its reason, and Zana posts one plain-language Inbox notice per launch (see [Plugin sandbox](help/plugin-sandbox.md)) (common causes: an AppArmor user-namespace restriction on Ubuntu 24.04, SELinux, or a container with the default seccomp profile). The setting is read from the config file only and cannot be changed through `PATCH /api/v1/config`.

```json
{ "zcc": { "sandbox": { "fs": { "read": ["~/.config/gh"], "write": [] }, "net": true, "netHosts": ["api.github.com"], "exec": ["gh"], "env": [] } } }
```

- `fs.read` and `fs.write`: absolute or `~/` paths, up to 32 each. A write path is also readable. A plugin's own folder is never writable from its worker, even when a write path covers it, because Zana reads the manifest, skills and MCP definitions back from that folder. Refused, and listed on the plugin page: the filesystem root, your home folder or a parent of it, relative or `..` paths, and anything inside or above Zana's own data and token folders.
- `exec`: program names (looked up on `PATH`) or absolute paths. Enforced on macOS. Linux cannot filter by program path yet (a seccomp filter never sees the path), so there it is declared only: a plugin that declares `exec` can start any program visible in the read-only root, confined to the worker's filesystem and network grants. A plugin with **no** `exec` entry cannot start a child process on either OS: on Linux the worker is started with a seccomp filter that makes `fork`, `vfork` and a process `clone` fail with `EPERM` (threads and `worker_threads` still work). A granted program started by the worker itself runs under the same sandbox as the worker. The same list gates `process.spawn` while the sandbox is enforced; a program started that way runs outside the sandbox.
- `net`: `true` or `false`, enforced. Once a block has grants, network is off unless `net` is `true`. A plugin with no block, or a block that only has an `exception`, keeps today's profile.
- `netHosts`: the hosts the plugin says it talks to. Shown to users, not enforced: neither macOS nor Linux can restrict by host.
- `env`: exact variable names. Honoured for bundled plugins only, and the credential denylist still applies.
- `envFrom`: bundled plugins only. A list of `{ name, command, args }`. Before the worker starts, Zana runs each command once outside the sandbox (a bare program name plus arguments, no shell, 5 second limit, 4 KB output) and gives the worker the answer as variable `name`. A variable already set in the server environment wins and the command is not run; a failure skips the variable and the plugin still starts. This lets a plugin hold a credential, such as the GitHub CLI token, without being granted the keychain or the program that reads it. Listed on the plugin page as "Filled by Zana before start".
- `hostFiles`: bundled plugins only. A list of `{ name, file, keys }`, up to 4. `file` is a bare file name inside the `plugin-host-files` folder of the Zana data directory, never a path, so a manifest cannot name `auth.json` or any other file there. The worker calls `zcc.sandbox.hostFile(name)` and Zana, outside the sandbox, opens that one file (no symlinks, one link, your user, regular file, at most 4 KB), parses JSON and returns only the declared `keys`, each a string, number or boolean. `null` means the file does not exist (whatever writes it is not running); a rejection means it exists but is unusable. The list is fixed when the worker starts. Use this instead of an `exception` when a plugin only needs a port, token or similar from a desktop-written file. A loopback call to that port still needs `net: true`, unless you declare it under `hostServices`. Listed on the plugin page as "Read for it by Zana".
- `hostServices`: bundled plugins only, up to 4. Requires `engines.zccPluginSdk` to be a range that admits nothing below `0.2.0` (for example `>=0.2.0`); with a missing or wider range Zana refuses the feature. Each entry is `{ name, hostFile, portKey, tokenKey, actions }`: `hostFile` names one of this plugin's own `hostFiles` entries and `portKey` and `tokenKey` must be keys that entry declares. Each action is `{ name, method?, path, timeoutMs, params? }` with `method` `GET` (default) or `POST`, a fixed `path` (lowercase letters, digits, `/`, `_`, `-`; no `//`), `timeoutMs` at most 30000, and up to 4 integer `params` `{ name, min, max }` that are all required. Bounds may be any safe integers (up to ±9007199254740991), for example millisecond timestamps; a value outside its range or a non-integer is refused. The worker calls `zcc.sandbox.hostService(service, action, params)`; Zana, outside the sandbox, builds `http://127.0.0.1:<port><path>?<params>` from the declared text, adds `Authorization: Bearer <token>` (read from the host file, never given to the worker) and returns parsed JSON. No body is sent, redirects are never followed, responses are capped at 1 MiB, at most 4 calls per service run at once and 30 per 10 seconds, and the declared table must equal the one in the bundled definition or the feature is refused. A plugin that uses it needs no `net` grant: it has no direct IP access and no token. Listed on the plugin page as "Calls Zana makes for it" with service and action names only.
- `exception`: one sentence on why the plugin cannot run inside a fixed profile (for example it runs a downloaded binary). Shown with the grants.

**Undeclared-access scan.** Zana scans a plugin's server code for use of programs, files outside its folder, the network, dynamic code (`eval`, the `Function` constructor, `vm`, a `require` or `import()` whose specifier is not a single string) and native addons, and compares it with the `sandbox` block. Installing a plugin from a local folder that has a `sandbox` block is refused when the code uses something the block does not declare; the error lists each `file:line` and capability. A plugin with no block is not checked at install and keeps the legacy profile. A block with only an `exception` counts as covering everything; a block that declares grants is checked against those grants even when it also has an `exception`. The scan starts at `zcc.server` and follows relative imports; it does not read `zcc.app`, `zcc.host`, `zcc.pty`, tests or `node_modules`. It is a check for honest mistakes, not a security boundary: aliased or computed names (`cp['spa' + 'wn']`), paths built at run time and code in dependencies are not seen, and the OS sandbox stays the boundary. To check the plugins in this repository run `pnpm lint:plugin-sandbox`. Plugins with no block fail it only for dynamic code and native addons for now; exec, file and network use is printed in a usage table.

Durable skills belong in `zcc.skills`. `agents.contributeSkills` is a runtime extra. There is no `registerMcpServer`. `registerTool` (`parameters`: Zod or JSON Schema) is the conversation-thread tool path and also reaches local PTY sessions through the per-session zcc-inbox MCP server; `zcc.mcpServers` adds your own MCP servers to PTYs.

**Persona MCP allowlist.** `Persona.mcpServers` (also on the persona contributions passed to `zcc.agents.registerPersonas`) is an exclusive, server-level allowlist and a context filter, not a security boundary: absent means no limit, `[]` keeps only `zcc-inbox`, a list keeps exactly those servers plus `zcc-inbox`. Entries are `name` (matches user, project, plugin and extension servers), `plugin:<id>:<name>` or `ext:<id>:<name>`; no globs, no `server:tool` selectors (tools stay with `allowedTools`/`deniedTools`), at most 63 entries of 128 characters. Your plugin server's allowlist key is `plugin:<id>:<name>` or the bare `<name>` (not the `plugin_<id>_<name>` harness name). On Modern and ACP sessions only the plugin servers Zana injects are limited, because the agent's own configured servers cannot be excluded; harnesses without MCP support and SSH sessions ignore the allowlist; Cursor does not receive plugin servers either way. Authentication for an allowlisted server stays with the harness. Behaviour change: a stored list was previously additive, and now narrows.

Do not put secrets in `extra`. Env values on `mcpServers` are passed to the harness that launches the server (`.mcp.json`, Codex/OpenCode config, bridge session params) and are never logged — the hub sees `envKeys`.

**Plugin MCP server parity** (one enablement rule: enabled plugin, then `alwaysOn` or persona-named, unless the persona's `mcpServers` allowlist restricts it, in which case only allowlisted names are kept; names `plugin_<id>_<name>`; stdio `command` basename-only):

| Surface | Harness | `zcc.mcpServers` |
| --- | --- | --- |
| PTY / CLI Agent | Claude | Supported (`--mcp-config`) |
| PTY / CLI Agent | Codex | Supported (`-c mcp_servers.*`) |
| PTY / CLI Agent | OpenCode | Supported (inline and file config) |
| PTY / CLI Agent | Cursor | Limit: not received |
| Modern | Claude | Supported (SDK `mcpServers`); `alwaysOn` entries only, calls use the session's normal permission flow |
| Modern | Codex | Supported (thread `config` `mcp_servers.*`); `alwaysOn` entries only; URL servers without headers |
| Modern (ACP) | OpenCode | Supported (ACP `session/new` servers); stdio always, URL servers only when the agent advertises HTTP MCP |
| Modern (ACP) | Cursor | Limit: Cursor runs only user-approved MCP servers and Zana pre-approves only its own zcc bridge, so plugin servers are withheld |
| Modern | Pi | Limit: Pi has no MCP client ("No MCP" by design) |

Automated (unattended) Modern sessions receive none. Selection reads the plugin registry of the process that starts the session. Servers are bounded to 32 per session; malformed entries are dropped, never partially applied.

Legacy `extension.json` is shimmed for one release via `shimLegacyExtensionManifest`.

## Platform hooks

Generic, provider-agnostic contracts a plugin can use without naming a
specific host, provider, or extension (`@zana-ai/zcc-domain` /
`@zana-ai/zcc-plugin-sdk/server`). Main resolves every id/path to local
authority; a plugin only ever supplies identifiers and bounded JSON.

| Surface | Purpose |
| --- | --- |
| `zcc.host.projectCall({ projectId, hostId?, method, input?, timeoutMs? })` | Project-bound host RPC. Main resolves `projectId` → host/root before the call reaches the host daemon; a plugin cannot forge a root path or a token. Returns `{ result }`. |
| `zcc.ui.interactions.get/upsert/acknowledge/cancel` | Resumable, correlation-keyed interactions. `upsert({ projectId, correlationId, kind, payload })` is idempotent per correlation id while the row exists. Pending rows count toward per-plugin+project (100) and global (10,000) quotas; exceeding either throws `INTERACTION_CAPACITY_EXCEEDED`. Ack/cancel free capacity. Pending rows expire to `ack-timeout` 30 days after creation; acknowledgement instead starts a new 30-day resolution window (`expiresAt`), after which an unresolved row becomes `cancelled`. Generation-checked acknowledgement/resolution rejects stale or expired writes even between sweeps. Terminal rows retain their correlation key as a tombstone for 7 days after the deadline or explicit resolution/cancellation, then are deleted; the same correlation id may be reused after deletion. Cleanup runs at startup and daily (also opportunistically during service use). |
| `zcc.hooks.on(handler)` | One message-dispatch admission handler per plugin. `handler({ dispatchId, threadId?, sessionId?, projectId, generation, surface, entry, origin })` returns `{ action: 'proceed' }`, `{ action: 'wait', reason, overrideable }`, or `{ action: 'reject', message }`. A `reject` is terminal and cannot be bypassed. A `wait` can only be overridden by an explicit, authenticated human Send-now action in the UI — a plugin, agent, or programmatic caller can never invoke the override itself. `overrideable: false` additionally blocks even the human override (force-flush included). |
| `zcc.sdk.capabilities.forThread({ threadId })` / `forExecution({ executionId })` | Live capability descriptors (`{ id, available, reason? }`) derived from main's own registered host/provider state — never from a caller-supplied provider id, so a spoofed id cannot report a capability as available that main did not actually wire. `forExecution` always reports provider-specific descriptors (native tool hooks) as unavailable, since an execution can span more than one provider slot. |
| `zcc.ui.registerProjectTabAvailability({ tabId, evaluate })` | `evaluate({ projectId })` returns `{ available, reason? }` for a `projectTab` registered by the same plugin. An unavailable tab stays visible, disabled, with the bounded `reason` shown to the user — it never silently disappears. A throwing/erroring `evaluate` degrades to unavailable rather than crashing the tab. |
| `zcc.agents.registerPersonas(personas)` / `registerTeams(teams)` | Namespaced persona/team contributions (`ext:<pluginId>:<slug>` ids), host-stamped provenance. Replaces this plugin's own prior generation wholesale on each call; cannot override a user or built-in record. Cleared automatically on uninstall, disable, or crash. |

#### Project calls on another machine

`zcc.host.projectCall({ projectId, hostId?, method, input?, timeoutMs? })` resolves
the registered Project on its configured machine. An explicit machine must have
a registered checkout. An SSH Project uses only its bound daemon. The server asks
that daemon to inspect the directory and checks the registration again before
giving the worker a canonical `projectRoot`. An unbound SSH host, an inaccessible
directory or an implicit home-directory fallback fails the call.

The host operation defaults to 30 seconds. For slow startup operations, pass
`timeoutMs` as an integer from 1 through 90,000. The directory probe has its own
deadline. When an acknowledgement is lost, check the resulting state before
repeating a command.

Lifecycle events (`PluginThreadEvent` from `zcc.events.on`) now always carry a
host-generated `id`, a process-local `sequence`, and a `timestamp` — do not
derive identity from event content, and do not expect a durable replay stream;
delivery is best-effort.

#### Durable background jobs

An installed host entry may define `experimental_backgroundJob: { version, execute }`. Its Project-bound methods get `context.experimental_backgroundJobs` with `enqueue(id, input)`, `status(id)`, `cancel(id)` and `resume(id)`. Check for the optional capability first. Use a fresh UUID for each intentional attempt. Wait for the remote receipt before confirming submission. Query the same ID after a lost reply. Reusing an ID with different input fails.

The daemon worker serializes jobs across that plugin's Projects on the machine. A retained worker runs through a network disconnect. It calls `execute({id, root, input}, signal)` with the canonical Project root and a job-scoped abort signal. Recheck the repository and eligibility before starting, honor cancellation, and bound runtime. Only store JSON needed for offline execution. Use credentials already configured on the machine. Do not persist credentials, arbitrary commands, or executable paths supplied by a task.

The queue accepts up to 100 pending jobs and retains the latest 100 terminal records. Use at most 128 KiB of serialized input including the version envelope and 2 MiB of serialized output. The daemon saves larger results separately and checks their content on read. Retrieve results promptly. IDs that have aged out of history no longer prevent a duplicate submission.

Return a bounded JSON result for a completed job, including task-level blockers. Reject to block a job. To stop processing pending jobs after a machine-level failure, throw an error with `pauseQueue: true`. Use a safe message without raw process diagnostics. Change the handler version when saved input is incompatible. A subsequent Project call after worker restart reopens the queue. Interrupted operations are never automatically repeated.

#### PTY lifecycle events

PTY sessions Zana's desktop app owns emit the same `thread.*` events as Modern
threads, with `surface: 'pty'` and the PTY's `sessionId`. Modern events carry
`surface: 'modern'`. `projectId` always comes from the app's own session record,
never from anything the session reports.

| Moment | Event |
| --- | --- |
| Session first seen live | `thread.created` |
| A turn starts or resumes (hook callback) | `thread.active` |
| A turn ends (stop hook callback) | `thread.idle` |
| Process exits with a non-zero code, not by signal | `thread.failed` (`error: 'exited with code N'`), then `thread.deleted` |
| Any other exit, including a close the app requested | `thread.deleted` |

A PTY the app has not bound to a thread record has no thread: `threadId` equals
`sessionId`, exactly as in native tool policy requests, and `surface === 'pty'` says
so. Do not look the id up as a thread. Active and idle come from the harness's
turn hooks, so only an interactive Claude or Codex session with a hook base reports
them. A headless session, or one without hooks, delivers `thread.created` and the
exit-derived `thread.failed` / `thread.deleted` only; the capability descriptor
`lifecycle-delivery` says so in its `reason`. Delivery is queued, bounded
(the oldest undelivered events are dropped under sustained overload), ordered, and
never blocks the terminal. A session that reconnects after an app restart reports
`thread.created` again.

### Native tool policy (Claude / Codex only)

A native pre-tool hook is capability-gated per surface and harness, from the
host's own wiring (`zcc.sdk.capabilities.forThread` reports
`tool-before-native` / `tool-after-native` per thread; see the matrix below).
Claude (PTY and Modern), Codex (PTY only) and OpenCode (PTY only) advertise a veto. Modern Codex and Cursor PTY wire one but report it unavailable until it is proven live; every
other surface reports `tool-before-native` unavailable with a reason, and no
surface delivers `tool-after-native`. The lifecycle for an intercepted invocation
is strictly ordered and exactly-once-terminal:

```
announced -> awaiting-decision -> allowed|denied -> executing -> succeeded|failed|cancelled
```

A `denied` decision blocks the tool's side effect before it starts; a
transport failure or decision timeout fails closed (denied), never open.

Plugins that register `onToolPolicy` must declare `"toolPolicy": true` next
to `zcc.server` in their manifest. An enabled declared policy plugin denies
native tools until its active generation has registered and sealed exactly one
handler. Legacy enabled server plugins without a declaration are conservatively
treated as unknown during startup and degradation, so they also deny until a
successful activation proves that no handler is registered. There is no grace
period or automatic disable: disable or uninstall a failed plugin to release
only that plugin's obligation. A healthy reload keeps its prior sealed handler
authoritative until replacement succeeds.

Each handler's decision deadline is `zcc.toolPolicyTimeoutMs` in the manifest,
clamped to 1000-9000 ms (default 5000; a non-number fails manifest validation).
It is read at activation, so an on-disk edit applies at the next activation, and
plugin details show the effective value. Handlers run serially under one
9000 ms decision budget per call: each gets the lesser of its clamp and the
time left, and an exhausted budget denies. Expiry always denies. A human `ask`
wait is a separate approval phase and does not draw on this budget, so the
main ceiling stays `mainCeilingMs(9000, approvalMs)` whatever the number of
plugins or their clamps, below the relay backstop.

`allow` means no plugin objected; it is never an approval. The provider's own
permission flow still decides: both PTY hooks stay silent on `allow` instead
of auto-approving (Claude reads a hook `allow` as "skip the permission
prompt", and Codex rejects a bare hook `allow` as invalid output).

A `deny` reason is shown to the agent. A blank or ill-formed reason (empty
after trimming, control characters, unpaired surrogates) is replaced, and
reasons are capped at 1024 characters.

#### The `ask` decision

A handler may answer `{ action: 'ask', prompt, timeoutMs? }`. The host, not the
plugin, opens a human approval card showing `prompt` (plain text, capped at 2000
characters) and a bounded preview of the tool input, in the Agents monitor for a
PTY session or the thread for a Modern thread, then confirms with a sheet drawn
by the desktop main process (`requireHuman: 'native-sheet'`). Only an explicit human allow lets
the call continue, and the provider's own permission flow still decides after it.
A deny, cancel, timeout, session end, missing UI (headless, web), a transport or
handler error, and any answer that is not from a human all deny. The plugin
cannot answer its own ask: the card's renderer id is host-only. `timeoutMs` is
clamped to 10-120 s and defaults to 60 s. Asks are serialised per thread or
session, and time spent queued behind another ask counts against the budget, so a
held agent can wait the full ceiling; use `ask` sparingly.

Every transport time bound derives from one budget:

| Bound | Value |
| --- | --- |
| Decision phase (all plugin handlers together) | 9 s |
| Approval phase (`ask` only) | 10-120 s, default 60 s |
| Margin the decider keeps | 1 s |
| Main ceiling per call | 10 s without an ask (9 s + 1 s); 20-130 s with one (9 s + approval + 1 s) |
| Relay backstop (relay curl, bridge awaits, product route) | 134 s |
| Claude hook timeout | 140 s |

Every expiry denies; a transport timeout only ever bounds a hung decider.

Each `invocationId` is deduplicated at the server boundary, so a retried
request with the same id replays the same decision rather than re-deciding. If
the policy inventory or active generation changes while an `allow` is in
flight, that invocation becomes denied instead of replaying a stale allow; a
new invocation is needed after recovery.
For PTY sessions the host derives it from the live session plus the
provider's turn id (when it sends one), tool call id, tool name and input: an
identical retry replays its decision, and different content never reuses one.
PTY tool input over 256 KiB (counted in JSON characters of the parsed input,
not wire bytes) is denied with an explicit reason, without calling plugins.
The same holds in a `pnpm dev` build.

`hooks.onToolPolicy` is public and stable. Capability descriptors describe host
wiring, not provider-family guesses. Unknown surfaces fail closed with a reason.
PTY native availability requires recorded hook-base evidence. Local headless
Claude and Codex sessions receive the same fail-closed native-policy hook;
remote headless sessions remain unavailable because remote hook forwarding is
not wired.

Codex hook delivery and trust: the host delivers its lifecycle and native-policy
hooks to Codex PTY sessions as config overrides in Codex's session-flags layer
(no file is written to the user's `~/.codex/config.toml`). Codex discovers hooks
per config layer and appends them, so the user's and project's hooks still run
alongside the host's. A session-injected hook is untrusted by Codex until its
content hash is trusted. For a local Codex binary the host has verified (a
once-per-binary-and-version conformance probe confirms Codex computes the same
hook hashes the host does), it passes one `hooks.state` config override carrying
the trusted hash of exactly the handlers it generates, so user and project hooks
keep their normal trust state. When the probe has not completed, fails, or
mismatches, and for every remote (SSH) Codex launch, the host falls back to the
global `--dangerously-bypass-hook-trust` flag instead; that degraded mode also
skips the trust prompt for any enabled user or project hook in the launched
session. Codex Modern (app-server) sessions pass no such flag.

### Tool settled events

`zcc.events.on('tool.settled', handler)` observes the completion of native tool
calls on Claude and Codex (PTY and Modern). It is observational: it cannot veto,
delay or alter the tool, and the relay is fire-and-forget (a hung main never
delays the tool; the host-side post is bounded by `TOOL_SETTLED_POST_MS`, 1.5 s).

```ts
zcc.events.on('tool.settled', (e) => {
  // e: { invocationId, sessionId?, threadId?, projectId, providerId, toolName,
  //      state: 'succeeded' | 'failed' | 'cancelled', durationMs,
  //      exitCode?, outputBytes?, outputPreview? }
});
```

- `invocationId` is the same id the matching `onToolPolicy` request carried, so
  a plugin can pair a decision with its outcome. PTY events carry `sessionId`,
  Modern events carry `threadId`.
- Subscribing is the opt-in for metadata-only events (everything above except
  `outputPreview`). `outputPreview` is present only when the manifest declares
  `"toolResults": "preview"` next to `zcc.server`; the flag is read at
  activation, so changing it needs a reload and, like other new capabilities,
  does not trigger a re-consent prompt. The preview is redacted for secret-shaped
  spans in core and capped at 4 KiB of UTF-8. Tool results can carry secrets:
  the host never logs or persists them, and a plugin should not either.
- `outputBytes` is the UTF-8 size of the output the provider reported (after the
  bridge's own bound), not the size of anything the tool wrote elsewhere.
  Reports whose output exceeds 4 MiB are dropped rather than truncated.
- Delivery is best effort with no replay: events are lost if the host, a hook or
  the relay is down, and ordering across invocations is not guaranteed. A handler
  that throws is contained and does not affect other plugins or the tool.
- Only calls the host allowed produce an event. On Modern, a settle whose
  allow was not remembered (for example after a server restart) is dropped.
- PTY delivery requires a supervised runtime with hook-base evidence, the same
  condition as native policy; this is not the `tool-after-native` capability,
  which stays unavailable.

Parity: Claude PTY and Modern (PostToolUse / PostToolUseFailure) and Codex PTY
(PostToolUse) and Modern (`item/completed` for command and file-change items)
deliver it. Other harnesses (pi, acp, OpenCode, Cursor) do not.

Scaffolded plugins declare `engines.zccPluginSdk: >=0.1.0`, the public host
compatibility baseline. This range is intentionally independent from the SDK
package version selected for development dependencies.

The matrix below is checked against the host's capability registry. `Headless`
and `Hook base` say which session shape a row covers (`any` covers both; Modern
sessions always have a hook base). Native After is not delivered anywhere.

| Surface | Harness | Headless | Hook base | Admission | Lifecycle | Native Before | Native After | Interactions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| modern | claude-code | no | any | available | available | available | unavailable | available |
| modern | claude-code | yes | any | available | available | available | unavailable | unavailable |
| modern | codex, pi, acp, acp-opencode, acp-cursor | no | any | available | available | unavailable | unavailable | available |
| modern | codex, pi, acp, acp-opencode, acp-cursor | yes | any | available | available | unavailable | unavailable | unavailable |
| pty | claude, codex | no | yes | available | available | available | unavailable | available |
| pty | claude, codex | no | no | available | created and exit only | unavailable | unavailable | available |
| pty | claude, codex | yes | yes | available | created and exit only | available | unavailable | unavailable |
| pty | claude, codex | yes | no | available | created and exit only | unavailable | unavailable | unavailable |
| pty | opencode | no | yes | available | created and exit only | available | unavailable | available |
| pty | cursor | no | yes | available | created and exit only | unavailable | unavailable | available |
| pty | opencode | no | no | available | created and exit only | unavailable | unavailable | available |
| pty | cursor | no | no | available | created and exit only | unavailable | unavailable | available |
| pty | opencode | yes | yes | available | created and exit only | available | unavailable | unavailable |
| pty | cursor | yes | yes | available | created and exit only | unavailable | unavailable | unavailable |
| pty | opencode | yes | no | available | created and exit only | unavailable | unavailable | unavailable |
| pty | cursor | yes | no | available | created and exit only | unavailable | unavailable | unavailable |
| pty | pi, shell | no | any | available | created and exit only | unavailable | unavailable | available |
| pty | pi, shell | yes | any | available | created and exit only | unavailable | unavailable | unavailable |
| pty | unknown | any | any | unavailable | unavailable | unavailable | unavailable | unavailable |

Remote (SSH) PTYs: a remote headless session reports Native Before unavailable
because remote hook forwarding is not wired, and a remote launch carries no
OpenCode or Cursor veto and no plugin instructions. The matrix describes local
sessions. Modern native veto covers the tools the provider raises for approval:
Codex web search and MCP tool calls raise none and stay outside it. Modern
OpenCode in ACP full mode is not gated.

Cursor notes (cursor-agent 2026.08.11 source; the hook loading itself is unverified-live, because no logged-in cursor-agent was available):

- PTY Native Before is the blocking `preToolUse` hook of a per-session `--plugin-dir` directory, `failClosed`, so a crash, timeout or invalid reply denies. A command typed into the TUI, Tab completion edits and remote launches are not gated.
- PTY lifecycle stays "created and exit only": no turn-end hook is wired for Cursor, so it never reports active or idle.
- Not delivered on a Cursor PTY: the `zcc-inbox` MCP server and plugin instructions. Cursor asks for per-server MCP approval and keeps it in its own shared data directory (`mcp-approvals.json`), which Zana does not write for a PTY launch; rules and MCP in the plugin directory are unverified-live, so neither is claimed.
- Modern / acp-cursor Native Before stays unavailable: permission requests Cursor raises over ACP are decided by host policy before any allow (unit-tested with the Cursor dialect), but a tool it runs without raising a request is not gated, and request coverage is unverified against a logged-in cursor-agent.

#### Dispatch admission request

Every admitted dispatch carries `surface` (`'modern' | 'pty'`), `entry`, and `origin`.
`entry` is `initial` (a create or a PTY opening prompt), `reply` (a send to an
existing thread or PTY), `fork`, `squad-member-start`, or `job-team-dispatch`.
`origin` is `user`, `agent`, or `system` (Zana-generated turns such as compaction,
wrap-up, and parent notifications). Names a `threadId` for Modern sends and forks,
and a `sessionId` for a PTY reply; an initial dispatch (a Modern create, a PTY
launch prompt) names neither, because the target does not exist yet. A PTY is not
a thread: do not read `threadId` as a thread when `surface === 'pty'`.

Only a Modern reply can be held: `wait` there is recorded and can be released by
the human Send-now action. Create, fork, and every PTY dispatch cannot be held, so
a `wait` is a refusal (error code `dispatch_waiting` or `DISPATCH_WAITING`) and
nothing is recorded or created. Admission failure or timeout always rejects.

##### Prompt text (opt-in)

By default the request carries no prompt content. A plugin that declares
`zcc.promptAccess: true` in its `zcc` manifest block also receives
`prompt: { text, truncated, attachmentCount }` on dispatches that carry text:
Modern create, Modern send, squad member start, and PTY opening prompts, replies,
and Job Team dispatches. A fork carries no text, so it has no `prompt`.
`text` is redacted first (values of token, secret, password, key, and credential
assignments, bearer tokens, well-known API key shapes, and private key blocks are
replaced with `[REDACTED]`), then cut to 32 KiB of UTF-8; `truncated` is true when
anything was cut. `attachmentCount` counts attachments; their content is never
provided. The field is absent for a plugin without the declaration. The host
reads the declaration when it activates the plugin, so a change on disk applies at
the next activation. Redaction is best-effort pattern matching: do not treat the
text as free of sensitive content. Core does not store prompt text in admission
records and does not log it. The 9 s admission deadline and its timeout and
failure semantics are unchanged.

Admitted: Modern create and send, Modern fork, PTY opening prompts (interactive
launch, CLI Agent spawn, control-plane launch), CLI Agent and inbox/menu-bar
reply, and Job Team dispatch (entry `job-team-dispatch`). Not admitted: raw keystrokes (`term.write`), because
terminal input is not a message; Stop and background-task stop; Zana's own PTY
recovery nudges and agent-to-agent mesh messages. A Modern squad member start is
admitted with entry `squad-member-start`; a refusal releases the member's slot.
Raw `term.write` input and restores of an existing session are not admitted.

A registered agent tool (`agents.registerTool`) is reachable from Modern
Claude/Codex threads; `zcc.mcpServers` is the matching path for Claude, Codex and
OpenCode PTY and CLI Agent sessions and, per the parity matrix under the manifest table, for
Modern Claude, Modern Codex and OpenCode ACP. Declare both if a tool must work on every
surface supported above; PTY/CLI sessions read `agents.registerTool` over the session's zcc-inbox MCP server. Main-owned tool policy (`surface: 'pty'`) runs before every call and fails closed; `configure()` selection (`tools`) applies per session; only plugins enabled for the project are listed; results are size-capped and a call times out after 4 minutes. A tool whose bare name equals a built-in zcc-inbox tool is dropped (the built-in wins). Thread-route and member-fenced sessions do not receive plugin tools.

### Actor-attributed request input

`ui.requestInput({ threadId, rendererId, title, payload, timeoutMs?, requireHuman? })`
defaults `requireHuman` to `false`. Submitted results include `actor`:
`human | cli | agent | unknown`; the actor is also persisted in the resolution.
Only `requireHuman: true` or `'native-sheet'` rejects unproven/agent answers. Bare
HTTP is `unknown`, never human; session-marked HTTP is `agent`; a response over the
desktop control socket (`zcc interaction respond`) is `cli`, never `human`, because
any same-user process can reach that socket. Invalid, forged, expired, mismatched,
or reused proofs return 403. Responses without the opt-in remain usable by agents.

- `requireHuman: true` — a human acted in the Zana window or on a native sheet.
- `requireHuman: 'native-sheet'` — stricter. The window's Submit is not enough:
  the desktop main process draws its own confirmation sheet (plugin name, your
  `title`, and a preview of the answer) and only that sheet's Approve settles the
  request. Cancelling the sheet leaves the request pending. Use it when your
  workflow decides a step needs a person who cannot be impersonated by renderer
  code; Zana never decides that for you.

Desktop responses pass through verified main-window IPC. Main sends a short-lived,
single-use MAC proof directly to the product server, bound to thread, interaction,
response body, actor, window/sheet/control source and expiry. A `human` actor is
only accepted from a `window:` or `sheet:` source; the signing secret reaches the
server over its start message, never through process environment. Proofs never reach plugin
processes, renderer storage, or agent environment.

`zcc thread interactions <threadId> respond <interactionId> --value '<JSON>'`
uses the desktop control socket. Any same-uid process can reach that socket, so every caller on it answers as `cli`,
never `human`, and a human-required gate rejects it with 403; agent and
orchestrator callers answer as `agent` and are rejected the same way. Only the
Zana window or the main-drawn sheet can satisfy `requireHuman`. Non-desktop HTTP
cannot satisfy it either.

#### Request input on a PTY session

`ui.requestInput` also accepts a PTY session id as `threadId`. The prompt appears
as a banner on the session in the Agents monitor and is answered through the same
verified main-window path, with a proof bound to the session id (a separate
signing domain from thread proofs). The `interactions` capability reports it:
available for a PTY shown in the monitor once its `thread.created` event has been
delivered, unavailable for a headless session, which has nothing to present it.
A timeout, a session that ends (`thread-stopped`) or a server restart resolves `cancelled` with that reason.

### Known limits

Stated plainly so a plugin does not assume more than the host wires:

- Cursor: loading of the per-session `preToolUse` hook and Cursor's ACP permission
  coverage are unverified against a logged-in cursor-agent. A Cursor PTY gets no
  `zcc-inbox` MCP server and no plugin instructions.
- OpenCode in ACP full mode is not gated by native tool policy. The OpenCode and
  Cursor PTY vetoes do not cover a command the user types into the TUI.
- Codex: hook trust is scoped to the generated hooks only for a local binary the
  host has verified; otherwise the launch uses `--dangerously-bypass-hook-trust`
  (see above).
- Remote PTYs receive no plugin instructions, and Native Before is unavailable for
  some harnesses (remote headless, OpenCode, Cursor).
- An unbound PTY is not a thread: `threadId` equals `sessionId`, `GET
  /api/v1/sessions/self` returns 404 for it, and the CLI falls back to its
  environment identity.
- Admission does not cover raw `term.write` input or restored sessions.
- Modern lifecycle events carry no `sessionId`; only PTY events do.
- When the watchdog terminates an unresponsive plugin worker, `onDispose` does
  not run. Release external resources on the next activation, not only in
  `onDispose`.
- Plugin process reaping covers the worker's process group. A grandchild that
  starts its own session (`setsid`) escapes it.
- `ZCC_THREAD_ID` is set only when the host bound the session to a thread. Modern
  threads always have it; a PTY session has `ZCC_SESSION_ID` and gets
  `ZCC_THREAD_ID` only when main supplied a binding.
- The menu bar shows `ended` as the reason when a dispatch is refused.
- A second project checkout added through `POST /projects/:id/sources` is refused
  for remote project calls unless catalogued on the target machine. This is an
  open product decision.

## CLI Agents read API

`zcc.sdk.cliAgents` lets a plugin observe CLI Agents (terminal-hosted coding
agents) without polling. It is read-only and needs no permission: like
`sdk.threads` and `sdk.hosts` it is a global read, so any enabled plugin can see
every CLI Agent in every project, not only its own. Do not forward the records
to a third party without the user's consent. Feature-detect `sdk.cliAgents` on
older hosts.

| Method | Meaning |
|---|---|
| `list({ projectId?, limit?, signal? })` | Newest first, exited agents included while the desktop retains them. `limit` defaults to 200, maximum 1,000. Empty when no desktop is attached. |
| `get(id, { signal? })` | One record, or `null`. |
| `subscribe({ projectId?, onEvent, onError })` | Returns `{ dispose() }`, or a promise of it: always `await` it, because an isolated plugin worker receives the handle across a process boundary. Delivers one `snapshot` event per existing agent (the newest 1000; older agents are not snapshotted and appear only when they change), then deltas. At most 32 subscriptions per plugin, 256 in total; the 33rd throws. Subscriptions are released when the plugin unloads. |

Each `CliAgentRecord` has `id`, `projectId`, `profile`, `title`, `status`,
`pid`, `createdAt`, `exitCode`, `launchModel`, `providerSessionId`,
`providerSessionIdKind`, `providerSessionIdState`, `state` and `stateSource`.
Ids are the same ids as `GET /api/v1/cli-agents`.

Live records also carry three input hints, used by the [write API](#cli-agents-write-api):
`draftPending` (heuristic: the user probably left a half-typed line), `lastKeyInputAt`
(epoch ms of the last real key press; absent if nobody has typed) and `inputDirty`
(sticky: text may sit in the prompt and no Return or Ctrl-C has cleared it). Use them to
disable a Send button before calling; `inputDirty` is the one the host enforces.

`status` is the process lifecycle: `starting` (no pid yet), `running` or
`exited`. `state` is what the agent is doing:

| `state` | Meaning |
|---|---|
| `working` | Producing output or running a tool. |
| `idle` | At its prompt. |
| `waiting` | Output went quiet in the middle of a turn. |
| `blocked` | Waiting on a permission or question. |
| `done` | Part of the union, but the status tracker never produces it today. Do not wait on it. |
| `unknown` | No status edge seen yet (state is lazy: a cold cache reads `unknown`). |

Two fidelity tiers, reported in `stateSource`:

- `tracked`: a local agent. `state` follows the desktop status tracker.
- `unavailable`: an SSH project or another machine. These publish no status
  edges, so `state` is absent; do not infer one.

Events carry `type` (`snapshot`, `created`, `state`, `providerSessionId`,
`updated` or `exited`), `agent`, a per-listener, strictly increasing `seq`, and
`previousState` on `state` events. `seq` orders delivery to your listener only.
`exited` is the last event for an id. Delivery is snapshot-then-deltas and
best effort: each listener has a 200-event queue; on overflow the oldest events
are dropped and `onError` receives `events dropped (n)`. After that error, call
`list()` to resynchronise. A throwing `onEvent` or `onError` is isolated and
never affects other listeners. `launchModel` is launch-time only and does not
follow an in-session model switch.

```ts
const sub = await zcc.sdk.cliAgents.subscribe({
  projectId,
  onEvent: (event) => {
    if (event.type === 'state' && event.agent.state === 'idle') notify(event.agent.id);
  },
  onError: (error) => zcc.log.warn(error.message)
});
zcc.onDispose(async () => { await sub.dispose(); });
```

In tests, `createFakePluginHost()` exposes `harness.cliAgents.setAgents([...])`
and `harness.cliAgents.emit({ type, agent })`.

## CLI Agents write API

Reads are ungated; writes are gated. `insertText` and `submitText` need the
`zcc.cliAgents` manifest tokens `"insert"` and `"submit"` (see
[Permissions in `package.json`](./extensions-authoring.md#permissions-in-packagejson)).
Both require `projectId` (read it from `cliAgents.get(id)`); a wrong Project and an
unknown session both reject with `NOT_FOUND`. These checks are consistency guards,
not a sandbox against a hostile plugin: plugins run in-process as the user.

| Method | Meaning |
|---|---|
| `insertText(id, text, { projectId })` | Inserts text at the prompt's current cursor position without sending it: the end of an empty prompt, but a user's existing draft can be split if their cursor is mid-text. Single line only (multi-line is refused for now). Claude Code sessions only; other harnesses reject with `AGENT_BUSY` (reason `harness_unsupported`). Resolves `{ inserted: true, draftWasPending }`. Up to 16,000 characters; 30 calls a minute per plugin and session, 120 a minute per plugin. No replace or clear. |
| `submitText(id, text, { projectId })` | Types one line and presses Enter, after the user approves this exact text in a sheet Zana draws (once per call, never remembered). Resolves `{ submitted: true }` after the user answers and Zana writes, up to 120 seconds. Single line, up to 2,000 characters, 5 calls a minute per plugin, one open sheet per plugin. |
| `canSubmit()` | `false` when `submitText` cannot work now: not declared, switched off, or no desktop window (web, mobile, headless). In an isolated worker it returns a promise; `await` it. Hide "run" buttons when false. |
| `sanitizeForPrompt(text, { allowNewline? })` | Exported helper. Replaces every code point the host rejects with a space; tab survives; newline survives only with `allowNewline`. It does not guarantee acceptance: the leading-character rule, length caps and empty text still apply. |

**Text rules (current behavior).** Rejected: control, format (bidi, zero-width, tag),
private-use, surrogate and line/paragraph-separator code points. Tab is allowed on insert
only. Newline is allowed on insert only, and only for a harness that always uses
bracketed paste; submit is single-line. Text whose first character is `!`, `/`, `#`,
`@`, tab, or a lone `?` is refused with `INVALID_TEXT` and `reason: 'leading_char'` when
the prompt is clean (always for submit). That list is a conservative guard, not a
statement about what each harness does with those characters.

**Readiness.** Both methods need the agent idle at its prompt, no key pressed for a short
quiet window, and a harness whose blocked-prompt detection is proven to see every menu:
Claude Code today. Codex and OpenCode are not yet, because they accept an insert while a
non-permission menu is open. Other harnesses reject with `AGENT_BUSY` and
`reason: 'harness_unsupported'`. `submitText` also rejects with `DRAFT_PENDING` while
`inputDirty` is true. There is no force option in v1; ask the user to clear the prompt.
While text you inserted is still in the prompt, Zana's own automated replies (inbox answers,
heartbeats, resumes) are refused instead of sending your text; they go through again once the
user sends or clears the prompt.

**Errors.** Calls reject with an `Error` whose `code` is one of these. The message never
contains the text, and `INVALID_TEXT` reports `index` and `codepoint`, never the character.

| `code` | Meaning | Extras |
|---|---|---|
| `PERMISSION_DENIED` | Token not declared, or the kill switch is on. | |
| `BAD_ARGS` | Missing id, text or `projectId`. | |
| `NOT_FOUND` | Unknown, exited or other-Project session. | |
| `INVALID_TEXT` | Rejected code point, newline, empty text, or leading character. | `index`, `codepoint`, `reason` |
| `TEXT_TOO_LONG` | Over the cap. | `max`, `length` |
| `DRAFT_PENDING` | Submit while the user has unsent text. | |
| `SESSION_BUSY` | Another write to this session is in progress. | |
| `AGENT_BUSY` | Agent not idle, user typing, or unsupported harness. | `reason` (`not_at_rest`, `user_typing`, `harness_unsupported`, `state_unknown`), `retryAfterMs` for `user_typing` |
| `RECONNECTING` | Remote session is reattaching. | `retryAfterMs` |
| `RATE_LIMITED` | Plugin-layer limit hit. | `retryAfterMs` |
| `APPROVAL_DENIED` / `APPROVAL_TIMEOUT` | User denied or dismissed the sheet; 120 s passed. Nothing was written. | |
| `APPROVAL_BUSY` | Another sheet is open for this plugin. | `retryAfterMs` |
| `APPROVAL_UNAVAILABLE` | No desktop window to show the sheet. | |
| `ADMISSION_REFUSED` | A `zcc.hooks.on` decider rejected the write. | |
| `HOST_UNSUPPORTED` | The session lives on a host that cannot take this op. | |
| `PARTIAL` / `WRITE_FAILED` | The text may be written but Enter was not (submit), or the write failed. | |
| `UNAVAILABLE` | Desktop not connected or the host call failed. | |

Rate-limit slots are refunded when a call is refused before anything touches the prompt
or opens a sheet. State is kept per plugin id, so a plugin restart does not reset it.

**Admission deciders.** Writes pass through `zcc.hooks.on`. The request's `entry` gains
`insert` and `submit`, and `origin` gains `plugin` (the other values are unchanged), so
exhaustive `switch` statements over these fields need new cases.

**Audit.** Zana appends one record per write attempt (including refusals) to
`audit.jsonl` in the `cli-agent-prompts` folder of the Zana data directory (default
`~/.zcc/cli-agent-prompts/`). Records hold ids, mode, origin, length, a SHA-256 and the
outcome, never the text. It rotates at 5 MB, keeps 5 files for 30 days, and is
diagnostic only: a same-user plugin could edit it. A submit fails closed if its record
cannot be written; an insert does not. There is no audit UI yet.

In tests, `harness.cliAgents.insertCalls` and `submitCalls` record calls; `denyNext(code)`,
`answerApproval('approve' | 'deny' | 'timeout')`, `setDirty(bool)` and `setGrants(...)` script
the outcomes, and the fake host applies the same text validator as production. See the `zcc-plugin-authoring`
skill's server SDK reference for a worked example.
