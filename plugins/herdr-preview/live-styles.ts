export default `
.herdr-live .herdr-project-terminal {
  display:flex; flex:1 1 0; flex-direction:column; min-height:0; min-width:0;
  overflow:hidden; color:var(--herdr-text); background:var(--herdr-canvas);
}
.herdr-live .live-toolbar {
  display:flex; align-items:center; gap:8px; padding:6px 12px; min-width:0;
  border-bottom:1px solid var(--herdr-line); background:var(--herdr-rail);
}
.herdr-live .live-toolbar button, .herdr-live .live-notice button {
  display:inline-flex; align-items:center; justify-content:center; gap:5px;
  min-height:30px; padding:3px 8px; border-radius:5px; color:var(--herdr-muted); font-size:12px;
}
.herdr-live .live-toolbar button:hover:enabled, .herdr-live .live-notice button:hover {
  background:var(--herdr-hover); color:var(--herdr-text);
}
.herdr-live .agent-workbench-label { margin-inline-end:auto; color:var(--herdr-muted); font-size:12px; font-weight:600; }
.herdr-live .live-picker { min-width:0; max-width:50%; }
.herdr-live .live-toolbar .live-choose {
  max-width:100%; border:1px solid var(--herdr-line); color:var(--herdr-text); background:var(--herdr-chrome);
}
.herdr-live .live-choose > span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.herdr-live .live-toolbar .live-new { margin-inline-start:auto; flex:none; }
.herdr-compact .live-toolbar { flex-wrap:nowrap; flex:none; gap:4px; padding:4px 8px; }
.herdr-fleet .live-toolbar { justify-content:flex-end; }
.herdr-compact .live-toolbar .pane-actions { border:0; padding:0; }
.herdr-compact .live-toolbar .pane-actions + .terminal-theme-picker { margin-inline-start:2px; padding-inline-start:4px; border-inline-start:1px solid var(--herdr-line); }
.herdr-compact .live-toolbar .terminal-theme-trigger { width:30px; padding-inline:4px; }
.herdr-compact .live-toolbar .terminal-theme-trigger > span { display:none; }
.herdr-live .live-screen {
  display:flex; flex-direction:column; flex:1 1 0; min-width:0; min-height:0; overflow:hidden; position:relative;
}
.herdr-live .live-xterm { flex:1 1 0; min-height:0; min-width:0; padding:4px; overflow:hidden; background:var(--terminal-background, var(--herdr-canvas)); }
.herdr-live .live-notice {
  display:flex; flex:none; align-items:center; justify-content:space-between; gap:10px; padding:4px 12px;
  background:var(--herdr-chrome); color:var(--herdr-text); font-size:12px;
}
.herdr-live .live-notice p { overflow-wrap:anywhere; }
.herdr-live .live-notice button { color:var(--herdr-blue); }
.herdr-live .live-empty { flex:1; display:grid; place-items:center; padding:15px; color:var(--herdr-muted); }
.herdr-live .live-connecting { position:absolute; top:8px; left:12px; z-index:1; color:var(--herdr-muted); }
@container herdr-panel (max-width:420px) {
  .herdr-live .live-toolbar { gap:4px; padding-inline:6px; }
  .herdr-live .live-back span, .herdr-live .live-new span { display:none; }
  .herdr-live .live-picker { max-width:32%; }
}
`;
