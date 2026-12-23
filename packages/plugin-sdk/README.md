# `@zana-ai/zcc-plugin-sdk`

Public contract for Zana Command Center plugins. A plugin is a TypeScript
package whose `package.json` carries a `zcc` block. After install it is
**full-trust in-process code on the server**. It never receives host-daemon
tokens.

### Page through conversation history

`sdk.threads.list()` returns visible threads in ascending creation order by default.
To load the newest conversations first, pass `order: 'desc'`. For the next page,
pass the last row’s `{ createdAt, id }` as `before` and keep the filters unchanged.
The cursor excludes that row. Threads created in the same millisecond are ordered
by ID. A new thread at the front of the list will not move the next page.

Use `originPluginId` to filter by contributor, `includeHidden: true` to include
background work, and `archived` to select active or archived history. Omitting
`archived` includes both. The page size defaults to 100 and is capped at 500.
Offset pagination remains available without a cursor.

### Foreground SSH connection preparation

An integration that manages SSH aliases can register one `zcc.sshConnections`
provider per plugin generation. The server chooses it by calling `owns(remote,
signal)` with a validated SSH identity. Ownership must be read-only, use local
state, and finish within five seconds. It must never open authentication.

For explicit bootstrap or machine repair, the selected provider's
`prepare(remote, signal)` runs before SSH installation. It returns
`{ status: 'ready' }` or `{ status: 'blocked', message: 'Public recovery advice' }`.
Only this explicit public message is displayed; thrown exception text is hidden.
Preparation has a six-minute deadline, is serialized per plugin, and is cancelled
when the request closes, the plugin generation ends, or the user retries a conflict
for that same SSH identity. The replacement waits for the cancelled callback to
finish cleaning up before it starts. Honor the signal and stop
child processes on cancellation. Do not enroll a machine or call bootstrap/repair
recursively from this callback. Background host recovery never calls preparation;
already-connected bootstrap requests reuse their connection without sign-in.
Multiple matching providers fail before authentication. Plugins supporting older
hosts should feature-detect this API and retain their foreground Connect flow.

`createFakePluginHost().harness.sshConnections` exposes the registered provider
and its generation signal for tests.

```ts
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';

export default function plugin(zcc: ZccPluginApi) {
  zcc.rpc.method('ping', () => 'pong');
}

export default definePluginApp((app) => {
  app.slots.navPanel({ id: 'main', title: 'Tasks', icon: 'ListTodo', component: Panel });
});
```

V1 slots: `navPanel`, `settingsSection`, `notificationSoundProvider`, `homepageSection`, `projectTab`,
`sidebarFooterAction`, `projectStatusbarItem`, `pendingInteraction`. Experimental slots include
`experimental_createProjectAction` (Add project menu) and
`experimental_projectMenuAction` (Organize / row overflow). Open **Plugin Guide**
for the full surface map.

### Views

A standalone `navPanel` can supply a starter view. Use `placement: 'unlisted'`
for a page entered through the desktop view switcher.

```ts
experimental_workMode: {
  sidebar: RecordsTree,
  destinations: [
    { id: 'today', label: 'Today', icon: 'Calendar' },
    { id: 'open', label: 'Open records', icon: 'List' },
    { id: 'urgent', label: 'Urgent records', visible: false }
  ],
  listConnections: async pluginId => listAvailableConnections(pluginId),
  destinationPath: (id, connectionId) => connectionId ? id + '~' + connectionId : id
}
```

Users can add these pages and the collection tree to other views. Set `sidebarLabel` to the name of the collection (for example, “Accounts and opportunities”) so users can find it in the view editor. The host renders the destination list. The sidebar component renders its collection tree
and receives `pluginId`, `subPath`, and `openPage(subPath?)`. Use `active` to highlight a selected item only while one of the contributor’s pages is open. Both page and sidebar receive
`viewProfile` for the active view and the provider that contributed the page or tree. Read its `id`, `connectionId`, and `showContext`,
and persist an explicitly chosen connection with `setConnection(id)`. Supply public opaque
connection identifiers and verify record reads in the provider. Use the selected record's
identity for pinned items and conversation drafts. Each personal copy has its own tabs,
last destination and connection binding. A legacy provider that declares only `sidebar`
continues to own its sidebar navigation. Set `supportsRecordContext: false` for a work mode that uses only project context. The view editor and its AI suggestions then omit the record-context setting.

Background content scripts can observe generic agent activity without a page
being open. Feature-detect the optional
`context.experimental_observeAgents(listener)` and
`context.experimental_onSignal(channel, listener)` methods. The first delivers
an initial snapshot and changes from the main shell's existing stores, capped
at 1,000 visible agents: ID, thread/CLI kind, and
working/idle/needs-you/unknown state. It carries no prompts or output, and idle
does not claim success. Treat `ready: false` as unavailable and reset any
transition baseline; scoped windows remain unready. The second receives only
this plugin's realtime channel. Both return an unsubscribe function and are
also released on the script's abort signal. Return your own disposer for timers,
audio and other resources, and coordinate across windows for effects that
should happen only once. Older hosts omit these APIs.

Users can select their own MP3, WAV, or OGG directly in Settings → Notifications,
without installing or building a plugin. Sound Studio (`plugins/agent-sounds/`)
is an optional forkable example for audio collections and custom playback rules. Users choose one notificationSoundProvider in
Settings → Notifications; the host master gates that provider and built-in
chimes. Legacy independent content scripts must migrate to participate. See the public
[background activity and sound-plugin guide](../../docs/extensions-sdk-reference.md#background-activity-and-sound-plugins)
for the contract and lifecycle.

Question plugins should use the host's shared question UI instead of custom form controls.
Register `pendingInteraction({ id, questionForm })`, where `questionForm(interaction)`
returns `{ questions, toResponse }`. Each question has `id`, `prompt`, `multiSelect`,
`allowFreeText`, optional `shortLabel`, and `options: [{ value, label, description? }]`.
`toResponse(answers)` maps the answers keyed by question ID (`{ selected, freeText? }`)
to the plugin's JSON response. The host handles styling, question steps, keyboard
shortcuts, retained drafts, submission, and cancellation. Supply either `questionForm`
or a custom `component`, never both.

Plugins can assign a saved project icon after creating or connecting a project:

```ts
await zcc.sdk.projects.setIcon({ projectId, icon: 'Cloud' });
```

Import `PROJECT_ICONS` and `ProjectIcon` from `@zana-ai/zcc-plugin-sdk` for the
supported names. `sdk.projects.list()` includes each project's saved `icon`.
The icon uses the project color, and users can change it from the project menu.
`Circle` restores the ordinary dot; the default project always displays Home.
Set the icon during setup rather than overwriting the user's choice on refresh.

`package.json` `zcc` also declares `skills` (directory roots, default `["skills"]`),
`mcpServers` (Claude CLI map), and `extra` (opaque bag — not executed).

## Testing

The fake host does not reproduce layout, routing, or crash boundaries. Prefer
`storage.kv` in authoring tests — `storage.database()` is an in-memory stub.

```ts
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';

const { zcc, harness } = createFakePluginHost({ pluginId: 'notes' });
export default function plugin(api = zcc) {
  api.rpc.method('ping', () => 'pong');
  api.cli.register({
    name: 'notes',
    summary: 'Notes',
    run(argv) {
      return { exitCode: 0, stdout: argv.join(' ') };
    }
  });
}
await expect(harness.callRpc('ping')).resolves.toBe('pong');
await expect(harness.runCli(['list'])).resolves.toMatchObject({ stdout: 'list' });
```

App slots can be collected without mounting React, or mounted with `renderSlot`:

```ts
import { collectTestPluginApp, loadPluginApp, renderSlot } from '@zana-ai/zcc-plugin-sdk/testing/app';
import definition from './app.js';

const set = collectTestPluginApp(definition, 'notes');
expect(set.navPanels[0]?.title).toBe('Notes');

const app = await loadPluginApp(() => import('./app.tsx'));
const slot = renderSlot(app.navPanels[0]!, { pluginId: 'notes', subPath: '' }, {
  rpc: { list: () => [] }
});
await slot.findByText('No todos');
```

Pass a thunk to `loadPluginApp` so hooks bind after the test runtime is installed.
Unit tests need no running ZCC app and no `zcc plugin dev`.

Day-one host APIs that are implemented (not stubs): `settings.define` (persisted + Settings UI),
`storage.kv` (on disk), `rpc.method` (callable from the app via `callPluginRpc`), `realtime.publish`,
`background.schedule`, `status.needsConfiguration` / `status.configured`, `agents.contributeSkills` / `contributeInstructions`.
`zcc.services.provide` / `zcc.services.use` / `zcc.services.has` is experimental plugin-to-plugin SDK sharing — see `docs/api_to_audit.md`.
`agents.experimental_registerProvider` and `agents.experimental_registerPtyHarness` are experimental — see `docs/api_to_audit.md`.

Provider bridges emit harness-native todo/plan updates as settled `planSteps` items (`item/completed` `{ type: "planSteps", steps: [{ step, status }] }` with `pending` / `active` / `completed`). Use `planStepsPresentation` from `@zana-ai/zcc-plugin-sdk/provider-bridge`. Durable thread plans stay in core — there is no `zcc.plans` plugin SDK.

`sdk.cliAgents.list({ projectId?, limit? })`, `get(id)` and `subscribe({ projectId?, onEvent, onError })` read CLI Agents without polling. They are read-only and global-read (any plugin sees every project's agents). `subscribe` delivers a `snapshot` per agent, then best-effort `created` / `state` / `providerSessionId` / `updated` / `exited` deltas with a per-listener `seq`; at most 32 subscriptions per plugin. `await` the `subscribe` result (isolated plugin workers return the handle as a promise). `status` is `starting`, `running` or `exited`; `state` is `tracked` for local agents and absent (`stateSource: 'unavailable'`) for SSH and other machines. `done` is in the `state` union but is not produced today. Tests drive it with `harness.cliAgents.setAgents` and `emit`.

Product SDK delegation accepts `sdk.threads.spawn({ projectId, prompt, providerId?, harness?, hostId?, environment?, serviceTier?, ... })`.
`harness: 'project-default'` runs the project's effective AI harness (Settings → AI Harness) and rejects when none is usable;
`providerId` wins when set. With neither, the first registered provider is used (legacy).
A `project-default` spawn also applies that harness's Global → Project AI-harness overrides; explicit `model`/`permissionMode` win, and an override a thread cannot apply rejects.
`sdk.threads.search({ query, archived?, limit? })` searches visible saved titles and messages,
including older and archived threads, newest first. Results are capped at 25.
For files saved in a plugin-owned conversation's local thread storage, `sdk.threads.storageFiles.list({ threadId })` returns a bounded list of relative paths. Pass a listed path to `sdk.threads.storageFiles.open({ threadId, path })` to open the native preview for that conversation. Check for `storageFiles` on older hosts.

For scheduled output that is already computed, `sdk.threads.postMessage({ threadId, text })` appends a durable chat message without starting a model turn. The thread must be unarchived and belong to the calling plugin. Messages accept up to 8,000 characters. Check for the method when supporting older hosts.

Use `sdk.threads.postMessageOnce({ threadId, text, requestId })` for a delivery that can be retried after a lost acknowledgement. Save the destination, text and request ID before sending. The same ID and text in the same plugin-owned thread acknowledge the existing post, including after the thread is archived. Different text with that ID is rejected. Check for this method on older hosts.
When a message comes from something other than the user, such as a bot reply, pass `source: { kind, label, color?, threadId?, detail? }` to `sdk.threads.send` or `sdk.threads.spawn`. `kind` is `bot`, `thread`, `user`, `routine` or `job`. The chat then shows the sender's name and kind instead of a plain user prompt. The host stamps the calling plugin's id and rejects labels with control or bidirectional characters. `agentContext` (up to 500 characters) goes to the model as a hidden header, for example `[Reply from bot Scout]`, and is never shown. Check `sdk.threads.messageSources` before passing either on older hosts. Use `mode: 'steer-if-active'` so a reply joins the running turn instead of waiting in the Next-turn queue.
Provider capabilities advertise `supportsServiceTier` for execution pickers.
Environment choices are validated by the server; omit the choice for the project default.
`sdk.providers.models` discovers models on the selected host and reports discovery errors.
`sdk.system.defaultHost`, confined `sdk.files.read` / `write`, and
`sdk.environments.pullRequest` support task attachments and delegated worktrees.
HTTP routes receive request `headers` and bounded `rawBody` (25 MiB maximum),
plus parsed `body` for JSON. Response `body` accepts `Uint8Array` for binary downloads.

Plugins can read a bounded inbox page with `sdk.inbox.search({ projectIds, query, unreadOnly, reportsOnly, limit, before })` and open an attached report with `sdk.inbox.read({ projectIds, entryId, documentIndex })`. Main validates every Project ID; report paths come from the stored inbox entry and are confined to its registered checkout, including symlinks. Reads preserve unread and archive state. Plugins remain responsible for authorizing the destination before sharing returned content.

`sdk.assistant.complete({ instructions, prompt, model, signal })` provides bounded text-only inference. Omitting `model` uses Claude Code Haiku. `gpt-5.4-mini` uses the primary machine’s Codex login. Check `sdk.assistant.models` for supported IDs (absent on older Haiku-only hosts); this does not check login. There is no model fallback. Calls have no tools or Project access, a 30-second timeout, a 6,000-character output cap and a shared limit of two concurrent requests.


### Copied context references

A plugin can opt a read-only surface into compact selection badges:

```tsx
import { copyContextSelection, type ContextReference } from '@zana-ai/zcc-plugin-sdk/app';

<div ref={contentRoot} onCopy={event => {
  if (contentRoot.current) copyContextSelection(event, contentRoot.current, {
    version: 1,
    label: 'Build log (selection)',
    source: { kind: 'plugin', pluginId: 'builds', resourceId: buildId }
  });
}} />
```

The helper writes `text/plain` and `application/x-zcc-context-reference` synchronously.
For an iframe, register the copy handler inside its document. Both selection endpoints
must be in the supplied root; editable widgets keep native copy. Use `writeContextReference`
for selections from editors or other non-DOM models. Keep the exact copied text.

`useComposer().insertContextReference?.(reference)` inserts at the caret of the enclosing
composer. `useZccNavigate().addThreadContext?.(reference)` targets the thread owning a
plugin's panel; it returns false if that composer is unavailable or ambiguous. Neither sends.
A page assistant accepts `openPanelAgent({ draft: { prompt, references: [reference] } })`;
check `navigate.supportsContextReferences` before using that field on older hosts.

References contain an immutable text snapshot, a label and an optional descriptive source.
They never authorize a source read. The host validates packets, renders inspect/remove/convert
controls, preserves metadata in saved prompts, and expands snapshots into ordinary provider
text on send. Limits are 100,000 characters per snapshot, 24 references and 400,000 snapshot
characters per composer. Ordinary clipboard text stays ordinary; paste as plain text bypasses
metadata. Compact display does not reduce model tokens. See `docs/context-references.md`.

### Browser toolbar actions

Register `app.slots.experimental_browserToolbarAction({ id, title, component })` to mount a control in each thread browser toolbar. The component receives `PluginBrowserToolbarActionProps`: a desktop-only `page` (`evaluate`, `onMessage`) and a thread-scoped `composer` (`insert`, `update`, `onSubmitted`, `focus`). Page expressions can use `bridge.postMessage(data)`; messages are untrusted and must be schema-validated by the plugin. Evaluation defaults to an isolated world, with an explicit main-world option for framework inspection. Main confines operations to an existing tab owned by the sender window and thread and refuses active control leases. Keep a reference's plugin source id equal to the supplied `pluginId`; update/remove uses that plugin's resource id. See `docs/thread-annotations.md` for lifecycle and limits.

Sound plugins register app.slots.notificationSoundProvider({ id, title, component, mount }).
Controls appear in Settings → Notifications; only the selected provider mounts
while the host master is on. Provider changes leave playback off. Configure
links inspect settings without enabling audio. Return a disposer and honor
signal abort; do not duplicate the player in general contentScripts. Ordinary
settingsSection appears under Settings → Plugins → [plugin name]. See the SDK reference
for migration, missing-provider behavior and cross-window playback ownership.


### Provider usage

Provider plugins can declare `usage(hostId)` on their provider registration. The
host-scoped callback returns `PluginProviderUsageResult`; credentials stay on the
execution host. Other plugins read it with
`zcc.sdk.providers.usage({ providerId, hostId })`. Providers without a callback
return `{ supported: false }`.

### Personal pages in a view

Open **View → Customize view → Customize with AI**. Describe the page in the thread, select **Review View changes** on the reply, and check the name before choosing **Build page**. A project-bound thread builds a local plugin. **Build thread** opens the conversation if the builder needs input.

Try the working page in the editor. **Add to [view name]** adds the page to the sidebar. **Make Basic home** also makes it the landing page in Basic. Select **Save view** to keep the placement. To revise an existing page, choose it under **Your plugin pages** and describe the change in the same prompt. Its plugin and saved shortcuts keep the same identities.
