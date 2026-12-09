# Cockpit starter

Run `npm install` and `npm run dev` to preview the sample cockpit. Use `npm run build` for a static preview build.

Select **Hand** to reveal move and resize grips. Drag a move grip to rearrange a card, or hover an edge or corner to resize it. Hold **Cmd** on Mac or **Ctrl** while dragging to pan. Use **Fit** to bring all cards into view. Layouts are saved separately for wide and narrow viewports.

The sample agenda uses the shared Calendar Agenda. Try the source picker, click an event, and resize the card to see its compact list. The sample links point to example.com.

Edit `Cockpit.tsx` to replace the cards and sample data. Use `app.tsx` as the Zana plugin entry. Run `zcc plugin build` before installing it with `zcc plugin install .`.
