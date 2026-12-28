export const cockpitCanvasStyles = `
.zcc-cockpit {
  display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; gap: 8px;
}
.zcc-cockpit[data-tool="select"] { background: none; }
.zcc-cockpit[data-tool="hand"] {
  background-color: color-mix(in srgb, var(--bg-panel, #fff) 18%, var(--bg-base, #f0f3f6));
  background-image: radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--text-muted, #526479) 29%, transparent) 1px, transparent 1.2px);
  background-size: var(--zcc-canvas-grid-size) var(--zcc-canvas-grid-size); background-position: var(--zcc-canvas-grid-position);
}
:root[data-theme="dark"] .zcc-cockpit { --cockpit-selected: color-mix(in srgb, var(--accent, #8abfff) 24%, var(--bg-panel, #202833)); }
.zcc-cockpit { position: relative; }
/* Float the tools over the canvas instead of spending a row on them. */
.zcc-canvas-toolbar {
  position: absolute; top: 8px; right: 10px; left: 10px; z-index: 5; display: flex; flex-flow: row-reverse wrap;
  align-items: start; gap: 6px; padding: 0; pointer-events: none;
}
.zcc-canvas-toolbar > * { pointer-events: auto; }
.zcc-canvas-quick-actions { opacity: .6; transition: opacity .15s; }
.zcc-canvas-toolbar:is(:hover, :focus-within) .zcc-canvas-quick-actions,
.zcc-cockpit[data-tool="hand"] .zcc-canvas-quick-actions { opacity: 1; }
.zcc-canvas-toolbar > .zcc-canvas-actions:not([hidden]) {
  padding: 4px; border: 1px solid var(--border, #d5deea); border-radius: 9px; background: var(--bg-panel, #fff);
  box-shadow: 0 8px 22px #0003;
}
.zcc-canvas-quick-actions { display: flex; align-items: center; gap: 6px; }
.zcc-canvas-toolbar > .zcc-canvas-actions {
  display: flex; justify-content: flex-end; align-items: center; gap: 6px; flex-wrap: wrap;
}
/* Keep the toolbar reachable while the header moves with the cards. */
.zcc-cockpit[data-header="true"] > .zcc-canvas-toolbar {
  position: relative; inset: auto; flex: none; padding: 6px 8px 0; align-items: center;
}
.zcc-cockpit[data-header="true"] > .zcc-canvas-toolbar > .zcc-canvas-actions:not([hidden]) {
  padding: 0; border: 0; background: none; box-shadow: none;
}
.zcc-canvas-toolbar > .zcc-canvas-actions[hidden] { display: none; }
.zcc-canvas-zoom, .zcc-canvas-tools { display: inline-flex; align-items: center; gap: 3px; }
.zcc-canvas-zoom .zcc-canvas-percent { min-width: 42px; padding-inline: 2px; font-variant-numeric: tabular-nums; background: none; border-color: transparent; }
.zcc-canvas-button, .zcc-canvas-arrange button {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-height: 28px; padding: 4px 7px;
  border: 1px solid var(--border, #d5deea); border-radius: 7px; background: var(--bg-panel, #fff);
  color: var(--text-primary, #172333); font: inherit; font-size: 12px; cursor: pointer;
}
.zcc-canvas-button:hover:enabled, .zcc-canvas-arrange button:hover:enabled { background: var(--cockpit-selected, #e7f1ff); }
.zcc-canvas-button:is([aria-pressed="true"], [aria-expanded="true"]) { color: var(--accent, #1469bf); background: var(--cockpit-selected, #e7f1ff); }
.zcc-canvas-button:disabled, .zcc-canvas-arrange button:disabled { opacity: .52; cursor: default; }
.zcc-canvas-hidden-count { color: var(--text-muted, #526479); }
.zcc-canvas-empty-header { flex: none; padding-inline: 8px; }
.zcc-canvas-header { position: absolute; pointer-events: auto; cursor: grab; touch-action: none; }
.zcc-canvas-header :is(a, button) { cursor: pointer; }
.zcc-canvas-visibility {
  position: absolute; inset: calc(100% + 4px) 8px auto auto; width: min(298px, calc(100% - 16px));
  display: flex; flex-direction: column; color: var(--text-primary, #172333); background: var(--bg-panel, #fff);
  border: 1px solid var(--border, #d5deea); border-radius: 12px; box-sizing: border-box;
  box-shadow: 0 10px 26px #0004;
}
.zcc-canvas-visibility :is(header, footer) {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 12px;
}
.zcc-canvas-visibility header { border-bottom: 1px solid var(--border, #d5deea); }
.zcc-canvas-visibility footer { border-top: 1px solid var(--border, #d5deea); }
.zcc-canvas-visibility :is(header, footer) > span { color: var(--text-muted, #526479); font-size: 12px; }
.zcc-canvas-card-options {
  min-height: 0; max-height: min(320px, 46dvh); overflow: auto; overscroll-behavior: contain;
  scrollbar-width: none; padding: 4px;
}
.zcc-canvas-card-options::-webkit-scrollbar { display: none; }
.zcc-canvas-card-options label {
  display: flex; align-items: center; gap: 8px; min-height: 30px; padding: 4px 8px;
  border-radius: 6px; overflow-wrap: anywhere; cursor: pointer;
}
.zcc-canvas-card-options label:is(:hover, :focus-within) { background: var(--cockpit-selected, #e7f1ff); }
.zcc-canvas-card-options input { flex: none; margin: 0; accent-color: var(--accent, #1469bf); }
.zcc-canvas-card-options:focus-visible, .zcc-canvas-card-options input:focus-visible {
  outline: 2px solid var(--accent, #1469bf); outline-offset: -1px;
}
.zcc-canvas-empty { display: grid; justify-items: center; gap: 10px; margin: min(12vh, 64px) 12px 0; }
.zcc-canvas { position: relative; flex: 1; min-height: 0; overflow: clip; cursor: grab; overscroll-behavior: none; }
.zcc-cockpit[data-tool="select"] .zcc-canvas-card { cursor: auto; }
.zcc-cockpit[data-tool="hand"] .zcc-canvas-card { cursor: grab; }
.zcc-canvas:focus-visible { outline: 2px solid var(--accent, #1469bf); outline-offset: -2px; }
.zcc-canvas[data-panning="true"] { cursor: grabbing; }
.zcc-canvas[data-panning="true"] :is(.zcc-canvas-card, .zcc-canvas-header) { pointer-events: none; }
.zcc-canvas:is([data-dragging="true"], [data-panning="true"]) { user-select: none; }
.zcc-canvas-plane { position: absolute; inset: 0; transform-origin: top left; pointer-events: none; }
.zcc-canvas-card {
  container: cockpit-card / size; position: absolute; inset: 0 auto auto 0; pointer-events: auto;
  min-width: 0; min-height: 0; border-radius: 16px;
}
.zcc-canvas-card[data-active="true"] { outline: 2px solid var(--accent, #1469bf); }
.zcc-canvas-body { height: 100%; min-width: 0; min-height: 0; }
.zcc-canvas-body > * {
  box-sizing: border-box; height: 100%; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: none;
}
.zcc-canvas-body > :is(.zcc-cockpit-panel, .zcc-cockpit-calendar) { overflow: clip; }
.zcc-canvas-body .zcc-cockpit-scroll {
  flex: 1 1 0; min-height: 0; min-width: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none;
}
.zcc-canvas-body > .zcc-cockpit-calendar { display: flex; flex-direction: column; }
.zcc-canvas-body > .zcc-cockpit-calendar > * { flex-shrink: 0; }
.zcc-canvas-body .zcc-cockpit-calendar > .agenda-scroll {
  flex: 1 1 0; min-height: 0; overflow: auto; scrollbar-width: none; overscroll-behavior: contain;
}
.zcc-canvas-body > *::-webkit-scrollbar,
.zcc-canvas-body :is(.zcc-cockpit-scroll, .zcc-cockpit-calendar > .agenda-scroll)::-webkit-scrollbar { display: none; }
.zcc-canvas-body .zcc-cockpit-scroll:focus-visible { outline: 2px solid var(--accent, #1469bf); outline-offset: -2px; }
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
