---
name: create-cockpit
description: Build or adapt a Zana View cockpit with movable, resizable cards, saved layouts, and the shared Calendar Agenda. Use for cockpit and dashboard requests in Zana.
---

# Create a cockpit

Use the Sales interaction model via `CockpitCanvas` from `@zana-ai/zcc-ui/cockpit-canvas`. Give each card a stable ID, title, minimum size, default rectangle, and render function. Supply layouts for wide and narrow viewports. Use a namespaced storage key with the stable View ID. A temporarily hidden card keeps its ID and default rectangle.

## Start from the runnable demo

From the project directory, invoke this skill's scaffold script with a new destination and a title. Resolve the script path relative to this skill file.

```sh
node /path/to/create-cockpit/scripts/scaffold.mjs ./delivery-cockpit "Delivery cockpit"
cd delivery-cockpit
npm install
npm run dev
```

The demo runs with sample data. Edit `Cockpit.tsx` to replace the summary, work queue, milestones, and data sources. `preview.tsx` runs it in the browser. `app.tsx` mounts the same cockpit in Zana. For a requested plugin installation, use the ordinary `zcc plugin build` and `zcc plugin install .` workflow. In an existing plugin, adopt the example's card definitions and storage key conventions. If needed, refresh its pinned UI snapshot from a Zana checkout with `node scripts/sync-cockpit-ui.mjs <plugin>/vendor/zcc-ui`.

## Keep the default interactions

The shared canvas owns move and resize grips in Hand mode, layering, Cmd/Ctrl-drag panning, zoom, Fit, Undo, Reset, and per-View wide/narrow persistence. Use one responsive root element per card and keep its normal clicks and scrolling available.

Keep **Select** and **Hand** visible beside the **Canvas controls** gear. Zooming reveals the zoom controls and **Fit** until the user clicks **Fit**. The gear keeps them visible alongside **Cards** and the remaining layout tools. **Cards** saves visibility choices per View across both widths and keeps hidden cards in the layout. **Fit** frames the visible cards. Use `toolbarActions` for cockpit-wide shortcuts that belong under the gear. Reserve a definition's `hidden` property for cards the plugin makes unavailable.

Keep the initial canvas focused on daily work. Use `defaultHiddenCardIds` for optional cards, and give them default positions for when users enable them. Saved visibility choices take precedence. Use the canvas `header` for compact totals and primary shortcuts that zoom and pan with the cards. The toolbar stays outside the zoomed area.

Use the Sales cockpit as the reference for calendar cards. Render `CalendarAgenda` from `@zana-ai/zcc-ui/calendar-agenda` and pass the card size to `calendarAgendaPresentation(size)` to switch from the timeline to a list in a narrow or short card. Supply a stable Calendar client and map provider events to the shared type. Include original and join links, location, and plain-text notes when the source provides them. The shared component owns date controls, source selection, event details, and connection states.

## Keep card controls in view

Use the Engineering cockpit as the visual reference for compact cards and quiet scrolling. Fit summaries and other compact content to the card. Give each card root `zcc-cockpit-panel` so it stays fixed. In a list card, use a constrained flex column and put `zcc-cockpit-scroll` on the item list. The shared styles let the list use the remaining height, contain overscroll, and hide scrollbar chrome. Keep the header, filters, and actions outside that list. Use one scrollable list for results. For a summary card, show a short preview with a direct link to the full view. Give each scrollable list an accessible name and `tabIndex={0}` so the shared focus outline and keyboard scrolling are available. Verify wheel, trackpad, touch, and keyboard scrolling. The shared Calendar Agenda already scrolls its timeline or event list inside the card. For long read-only text, scroll the text field within the card and keep copy or open actions visible.

## Show stencils while data loads

Use `CockpitStencil` from `@zana-ai/zcc-ui/cockpit-canvas` while a card has no data to display. Match the placeholder to the content. Use rows for queues, tiles for schedules, and a metric for a pending count. Calendar Agenda chooses rows or a timeline stencil using the same presentation as its events.

Keep titles, filters, and actions in place. Reserve the results area for the stencil and keep it clipped to the card. Leave loaded results visible during a refresh of the same scope. Use a fresh stencil when switching to an uncached account, project, date, or org. Show clear text for empty, unavailable, and disconnected states once the request settles.

## Reopen from cache

A reopened cockpit should paint its last results at once and refresh them in the background (stale-while-revalidate), so stencils appear only on a first visit or for an uncached scope. Save each card's last successful result in `localStorage` under a versioned key that includes its scope, such as the assignee, org, or project. Ignore entries older than a week and treat a full or blocked store as a cache miss. Seed the card's initial state from that entry, show when it was read (for example “Updated 9:14”) and a refreshing state while the request runs. If the refresh fails, keep the cached results next to the error. Pass `cacheKey="zcc:calendar-cache:v1"` to `CalendarAgenda` so every cockpit shares the last agenda, and set `cacheId` on a supplement whose events depend on an account or org.

Give the stencil a short status label such as “Loading sprint tickets”. The shared component hides the decorative shapes from assistive technology and disables the pulse for reduced motion. In the browser starter, toggle **Show loading view** to compare the stencil and loaded states.

## Verify the cockpit

Open the generated cockpit in a browser or Zana panel. Select **Hand**, move and resize a card, then open the gear and hide it using **Cards**. Check that **Fit** frames the visible cards, resize the pane, and reload to verify that visibility persists. Restore the card and confirm its saved position and size. Resize the agenda until the list appears and open the same event in both presentations. Fill a list past the card’s minimum height and verify the rows scroll while controls stay in place. Test wheel or trackpad, keyboard access, and a narrow card in both themes. Use sample data in previews and tests.
