# Cockpit starter

Run `npm install` and `npm run dev` to preview the sample cockpit. Use `npm run build` for a static preview build.

Open the **Canvas controls** gear to find **Cards**, **Fit**, and the layout tools. Choose **Cards** to hide or restore cards. Choices are saved for the View across wide and narrow layouts. Restored cards retain their position and size. **Show all cards** restores every available card. **Fit** frames the visible cards.

Use **Hand** beside the gear to reveal move and resize grips, or choose **Select** to interact with cards. Hold **Cmd** on Mac or **Ctrl** while dragging to pan. Card positions and sizes are saved separately for wide and narrow panes.

The work queue keeps its heading and filters in view while its named item list scrolls. Use `zcc-cockpit-panel` on the card root and `zcc-cockpit-scroll` on the focusable list. Scrollbars are hidden. Try the wheel or trackpad, or tab to the list and press **End**.

The sample agenda uses the shared Calendar Agenda. Try the source picker, click an event, and resize the card to see its compact list. The sample links point to example.com.

Use **Show loading view** in the browser preview to see the metric, work queue, and agenda stencils. Use `CockpitStencil` for an empty results area while its first request is pending. Keep the card title and controls visible and preserve loaded results during refresh.

Edit `Cockpit.tsx` to replace the cards and sample data. Use `app.tsx` as the Zana plugin entry. Run `zcc plugin build` before installing it with `zcc plugin install .`.
