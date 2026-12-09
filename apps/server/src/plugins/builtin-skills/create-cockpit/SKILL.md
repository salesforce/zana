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

When the cockpit includes an agenda, use `CalendarAgenda` from `@zana-ai/zcc-ui/calendar-agenda`. Pass the card size to `calendarAgendaPresentation(size)` to switch from the timeline to a list in a narrow or short card. Supply a stable Calendar client and map provider events to the shared type. Include original and join links, location, and plain-text notes when the source provides them. The shared component owns date controls, source selection, event details, and connection states.

## Verify the cockpit

Open the generated cockpit in a browser or Zana panel. Move and resize a card, pan, use Fit, and reload to confirm the saved layout. Resize the agenda until the list appears and open the same event in both presentations. Use sample data in previews and tests.
