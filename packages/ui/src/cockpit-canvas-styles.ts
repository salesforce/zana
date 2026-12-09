export const cockpitCanvasStyles = `
.zcc-cockpit {
  display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; gap: 8px;
  background-color: color-mix(in srgb, var(--bg-panel, #fff) 18%, var(--bg-base, #f0f3f6));
  background-image: radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--text-muted, #526479) 29%, transparent) 1px, transparent 1.2px);
  background-size: var(--zcc-canvas-grid-size) var(--zcc-canvas-grid-size); background-position: var(--zcc-canvas-grid-position);
}
:root[data-theme="dark"] .zcc-cockpit { --cockpit-selected: color-mix(in srgb, var(--accent, #8abfff) 24%, var(--bg-panel, #202833)); }
.zcc-canvas-actions { display: flex; justify-content: flex-end; align-items: center; gap: 6px; flex-wrap: wrap; padding: 6px 8px 0; }
.zcc-canvas-zoom, .zcc-canvas-tools { display: inline-flex; align-items: center; gap: 3px; }
.zcc-canvas-tools { margin-inline-end: auto; }
.zcc-canvas-zoom output { min-width: 39px; text-align: center; font-variant-numeric: tabular-nums; font-size: 12px; }
.zcc-canvas-button, .zcc-canvas-arrange button {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-height: 28px; padding: 4px 7px;
  border: 1px solid var(--border, #d5deea); border-radius: 7px; background: var(--bg-panel, #fff);
  color: var(--text-primary, #172333); font: inherit; font-size: 12px; cursor: pointer;
}
.zcc-canvas-button:hover:enabled, .zcc-canvas-arrange button:hover:enabled { background: var(--cockpit-selected, #e7f1ff); }
.zcc-canvas-button[aria-pressed="true"] { color: var(--accent, #1469bf); background: var(--cockpit-selected, #e7f1ff); }
.zcc-canvas-button:disabled, .zcc-canvas-arrange button:disabled { opacity: .52; cursor: default; }
.zcc-canvas { position: relative; flex: 1; min-height: 0; overflow: clip; }
.zcc-canvas:focus-visible { outline: 2px solid var(--accent, #1469bf); outline-offset: -2px; }
.zcc-canvas[data-panning="true"] { cursor: grabbing; }
.zcc-canvas[data-panning="true"] .zcc-canvas-card { pointer-events: none; }
.zcc-canvas:is([data-dragging="true"], [data-panning="true"]) { user-select: none; }
.zcc-canvas-plane { position: absolute; inset: 0; transform-origin: top left; pointer-events: none; }
.zcc-canvas-card {
  container: cockpit-card / size; position: absolute; inset: 0 auto auto 0; pointer-events: auto;
  min-width: 0; min-height: 0; border-radius: 16px;
}
.zcc-canvas-card[data-active="true"] { outline: 2px solid var(--accent, #1469bf); }
.zcc-canvas-body { height: 100%; min-width: 0; min-height: 0; }
.zcc-canvas-body > * {
  box-sizing: border-box; height: 100%; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin;
}
.zcc-canvas-body > .zcc-cockpit-calendar { display: flex; flex-direction: column; }
.zcc-canvas-body > .zcc-cockpit-calendar > * { flex-shrink: 0; }
.zcc-canvas-body .zcc-cockpit-calendar > .agenda-scroll {
  flex: 1 1 0; min-height: 44px; overflow: auto; scrollbar-width: thin; overscroll-behavior: contain;
}
.zcc-canvas-grip {
  position: absolute; z-index: 2; display: grid; place-items: center; padding: 0; width: 24px; height: 24px;
  color: var(--text-muted, #526479); background: var(--bg-panel, #fff); border: 1px solid var(--border, #d5deea); border-radius: 6px; touch-action: none;
}
.zcc-canvas-grip[data-direction="move"] { top: 3px; left: 50%; transform: translateX(-50%); width: 38px; height: 21px; cursor: grab; }
.zcc-canvas-grip[data-direction="move"]:is(:hover, :focus-visible) { color: var(--accent, #1469bf); background: var(--cockpit-selected, #e7f1ff); }
.zcc-canvas-grip[data-direction^="resize-"] { border: 0; background: transparent; }
.zcc-canvas-grip:is([data-direction="resize-top"], [data-direction="resize-bottom"]) {
  left: 50%; transform: translateX(-50%); width: 40px; height: 12px; cursor: ns-resize;
}
.zcc-canvas-grip[data-direction="resize-top"] { top: -9px; }
.zcc-canvas-grip[data-direction="resize-bottom"] { bottom: -6px; }
.zcc-canvas-grip:is([data-direction="resize-top"], [data-direction="resize-bottom"])::after {
  content: ''; width: 22px; height: 3px; border-radius: 3px; background: currentColor;
}
.zcc-canvas-grip:is([data-direction="resize-left"], [data-direction="resize-right"]) {
  /* Keep the hit area on the perimeter, clear of the card’s footer. */
  bottom: -18px;
}
.zcc-canvas-grip:is([data-direction="resize-left"], [data-direction="resize-right"])::after {
  content: ''; box-sizing: border-box; position: absolute; top: 4px; width: 9px; height: 9px;
  border-block-end: 2px solid currentColor;
}
.zcc-canvas-grip[data-direction="resize-left"] { left: -3px; cursor: nesw-resize; }
.zcc-canvas-grip[data-direction="resize-left"]::after {
  left: 5px; border-left: 2px solid currentColor; border-bottom-left-radius: 6px;
}
.zcc-canvas-grip[data-direction="resize-right"] { right: -3px; cursor: nwse-resize; }
.zcc-canvas-grip[data-direction="resize-right"]::after {
  right: 5px; border-right: 2px solid currentColor; border-bottom-right-radius: 6px;
}
.zcc-canvas-grip[data-direction^="resize-"]:is(:hover, :focus-visible) { color: var(--accent, #1469bf); }
@media (hover: hover) {
  .zcc-canvas-card:not(:is(:hover, :focus-within, [data-active="true"])) .zcc-canvas-grip[data-direction="move"],
  .zcc-canvas-grip[data-direction^="resize-"]:not(:is(:hover, :focus-visible, :active)) { opacity: 0; }
}
.zcc-canvas-dimensions {
  position: absolute; z-index: 2; bottom: 6px; left: 50%; transform: translateX(-50%); pointer-events: none;
  background: var(--bg-panel, #fff); color: var(--text-primary, #172333); border: 1px solid var(--border, #d5deea);
  border-radius: 5px; padding: 2px 6px; font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap;
}
.zcc-canvas-screen-reader { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.zcc-canvas-arrange {
  width: min(380px, calc(100vw - 28px)); max-height: calc(100dvh - 24px); overflow: auto; box-sizing: border-box;
  background: var(--bg-panel, #fff); color: var(--text-primary, #172333); border: 1px solid var(--border, #d5deea); border-radius: 12px; padding: 14px;
}
.zcc-canvas-arrange::backdrop { background: #14203375; }
.zcc-canvas-arrange h2 { margin: 0 0 4px; font-size: 17px; }
.zcc-canvas-arrange p { margin: 0 0 9px; color: var(--text-muted, #526479); }
.zcc-canvas-arrange fieldset {
  min-width: 0; margin: 0 0 8px; padding: 7px; border: 1px solid var(--border, #d5deea); border-radius: 7px;
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px;
}
.zcc-canvas-arrange legend { padding-inline: 4px; color: var(--text-muted, #526479); font-size: 12px; }
.zcc-canvas-arrange footer { display: flex; justify-content: flex-end; }
@container cockpit-card (max-width: 395px) {
  .zcc-canvas-body .zcc-cockpit-calendar > header { grid-template-columns: minmax(0, 1fr); }
  .zcc-canvas-body .zcc-cockpit-calendar .agenda-source { grid-column: 1; grid-row: 3; justify-self: start; }
  .zcc-canvas-body .zcc-cockpit-calendar .agenda-week { padding-bottom: 6px; }
}
`;
