# Renderer (apps/app) Coupling Notes

## Custom views in Basic and Advanced

Both interfaces use the same saved View selection. Default inherits the existing native sidebar and main-window tabs. Work mode starters appear when their provider registers them. The editor’s **Basic** tab controls which pages appear as direct sidebar links and saves a separate Basic order for those pages and sections. Work mode plugins can identify related routes with `destinationForPath` so a selected page can open its records without exposing sibling pages. Project-scoped windows retain their project navigation.

## Calendar agendas

Reuse `CalendarAgenda` from `@zana-ai/zcc-ui/calendar-agenda` for calendar surfaces. See [Calendar agendas](../../docs/extensions-authoring.md#calendar-agendas). Check the timeline, week controls, and event details at the width of the pane that hosts them.

## Shared CSS classes for disk extensions

**Invariant:** `gus-*` / `zana-*` CSS classes in `apps/app/src/styles/global.css` cascade into disk extensions.

**Why:** Tickets kanban/modal styles (`gus-modal`, `gus-card-type`, `gus-chatter-*`, `gus-spin`, `gus-facts`; Tickets overrides `zana-modal`, `zana-blocker-chip`, `zana-timeline-spinner`, `zana-ver-*`) are consumed by `gus` and `zana` disk extensions (`extensions/zana/src/renderer/*`). Extensions mount into `.module-panel-slot`, so core `global.css` cascades into them.

**Guard:** No automated guard.

**When changing:**
- Restyle affects both extensions' panels silently — scope changes under `zana-*` modifiers, or split shared base first.
- Do NOT delete as "unused" — source search of `apps/app/src` shows no consumers after Tickets extraction, but extensions depend at runtime.

## Extension-panel placement (.module-panel-slot)

**Invariant:** Host owns extension-panel placement via `.module-panel-slot` wrapper.

**Why:** `ModulePanelHost` (`apps/app/src/modules/ModulePanelHost.tsx`) mounts each extension panel in a `.module-panel-slot` (defined in `apps/app/src/styles/global.css`). Slot spans shell grid's content columns (`grid-column: 2 / -1`), full height, own scroll, stretches child (`flex: 1 1 auto; min-height/min-width: 0`). Exists because `ListPane` returns `null` for module nav — bare panel would auto-place into narrow list track (col 2), leaving col 3 empty.

**Guard:** No automated guard.

**When changing:**
- Built-in panels self-setting `grid-column: 2 / -1` (`.gus-panel`, `.cu-panel`) still work as harmless no-op — do NOT rely on it for new panels; fill the slot.
- Slot contract change means updating teaching artifacts: `packages/plugin-templates/src/files.ts` (panel root `height: '100%'`), generated starter instructions, `extension-creator` / `zcc-plugin-authoring` skills (full-slot root `height:'100%'` / `flex:1` + own `overflow`, `max-width` only on inner reading-width wrapper).

## Plugin side panels

Every plugin page (nav panel, project tab, legacy module, detached plugin window) uses `PluginPanelHostLayout`. The host owns the collapsed rail, tabs, resize, maximize/restore and compact layout. Never hide its launchers or gate the host on native-browser availability: only the browser tool requires that capability. Plugins open conversations with `navigate.openPanelAgent` and page tools with `navigate.openPanelTool`; do not build another embedded agent chat beside the page. Navigation trees and inspectors inside a tool remain plugin content. Keep saved panel state isolated by plugin, page, project and detached window. Guards: `plugin-side-panel-host.guard.test.ts`; behavior: `PluginPanelHostLayout.test.tsx`, `e2e/plugin-side-panel-layout.spec.ts`.

## Sidebar automation toggles config round-trip

**Invariant:** `AutomationToggles` (`apps/app/src/components/Sidebar.tsx`) write `AppConfig` directly.

**Why:** Switches (auto-close-idle + Overseer) call `useData.setAutoCloseIdleEnabled` / `setOverseerMode` — UNLIKE pure-local Settings mirrors (`setCloseIdleEnabled` et al., driven after panel's own `config.set`). Optimistic flip → persist → roll back on failure. Both mirrors hydrate in `useData.init`.

**Guard:** No automated guard.

**When changing:**
- Overseer rail toggle only flips `off`↔`on`; full `off/dryRun/on` range stays in Settings — keep store field tri-state, not boolean.

## Rule 6 renderer guard

**Invariant:** `'zana'` module-id literal BANNED in `apps/app/src/**` code.

**Why:** Rule 6 — core never names a specific extension in logic. `'zana'` literal in renderer violates seam.

**Guard:** `apps/app/src/__tests__/rule6-zana-literal.guard.test.ts` — scans comment-stripped renderer code, fails on ANY bare `'zana'`/`"zana"` token.

**When changing:**
- Guard tests must pass before PR. No `'zana'` string literal in apps/app/src/** source (registration site guarded by `apps/server/src/services/extensions/__tests__/core-extension-separation.guard.test.ts`).

## Sidebar destination visibility

`SidebarRail` owns destination hiding for both global and project rails. Keep the full catalogue in `useSortableSidebarNav` and filter only while rendering; otherwise hiding drops saved positions. `sidebarNavHidden` / `projectSidebarNavHidden` persist independently on AppConfig and hydrate through `applySidebarChrome`, including config changes from other windows. Main normalizes and bounds the id lists in the project config store.

In the standard global and project rails, hidden destinations remain enabled and reachable through More, the last icon button in the utility bar. Its menu opens upward. Customize navigation lists available rows (including hidden ones); collection sections and Settings stay accessible. Restore defaults writes visibility and order together; failed writes roll back. In a View, More has actions only. Remove from View returns a shortcut to Available to add in Customize view. Keep its home shortcut visible. Tests: `components/sidebar/SidebarNavigation.test.tsx`, `e2e/sidebar-visibility.spec.ts`, `e2e/work-modes.spec.ts`.

Every view can combine contributed pages, provider sidebars, pinned bots and the host’s Machines and Projects tree. Keep their visibility and order in the individual view. Render each contributed section with its own provider binding, and preserve the chosen view when opening its links. The expanded sidebar, compact rail, mobile picker and AI view editor use the same catalogue.
