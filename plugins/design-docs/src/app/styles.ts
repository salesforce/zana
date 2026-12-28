/**
 * Design Docs styles. Every colour is a Zana token, so the panel follows the
 * active theme (light, dark, or a plugin theme) without its own palette.
 */
export const DESIGN_DOCS_STYLES = `
.dd-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  background: var(--bg-panel);
  color: var(--text-primary);
  font-size: 13px;
}
.dd-root *, .dd-root *::before, .dd-root *::after,
.dd-dialog-backdrop *, .dd-context-menu * { box-sizing: border-box; }
.dd-root button, .dd-dialog-backdrop button, .dd-context-menu button { font: inherit; color: inherit; }
.dd-root :focus-visible, .dd-dialog-backdrop :focus-visible, .dd-context-menu :focus-visible { outline: 2px solid var(--focus-ring, var(--accent-blue)); outline-offset: 1px; }
.dd-spacer { flex: 1 1 auto; min-width: 0; }
.dd-muted { color: var(--text-muted); }
.dd-center { display: flex; align-items: center; justify-content: center; flex: 1 1 auto; min-height: 120px; padding: 16px; }
.dd-spin { animation: dd-spin 0.9s linear infinite; }
@keyframes dd-spin { to { transform: rotate(360deg); } }
.dd-spinner { display: inline-flex; color: var(--text-muted); }
.dd-section-label {
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.dd-count {
  min-width: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--bg-hover);
  color: var(--text-muted);
  font-size: 10.5px;
  line-height: 16px;
  text-align: center;
}
.dd-root code, .dd-pop code, .dd-dialog code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.92em; }
.dd-root kbd {
  padding: 0 4px;
  border: 1px solid var(--border);
  border-bottom-width: 2px;
  border-radius: 4px;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11px;
}

/* ── Inputs ─────────────────────────────────────────────────────────── */
.dd-input {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-input, var(--bg-base));
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  line-height: 1.45;
  resize: vertical;
}
.dd-input:focus { outline: none; border-color: var(--accent-blue); box-shadow: 0 0 0 1px var(--accent-blue); }
.dd-input::placeholder { color: var(--text-dim); }
.dd-select { gap: 6px; padding: 5px 6px; }
.dd-select > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-select > svg { flex-shrink: 0; }
.dd-check { display: inline-flex; align-items: center; gap: 6px; color: var(--text-muted); font-size: 12px; cursor: pointer; }
.dd-check code { color: var(--text-primary); }
.dd-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1 1 0; }
.dd-field-row { display: flex; gap: 12px; }
.dd-field-label { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; color: var(--text-primary); }
.dd-field-help { margin: 8px 0 0; font-size: 12px; }
.dd-field-inline { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-muted); }
.dd-field-inline .dd-select { width: auto; max-width: 180px; }
.dd-map-section { margin: 0 0 8px; font-size: 12px; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; }
.dd-map-card { border: 1px solid var(--border); border-radius: 8px; background: var(--bg-elevated); padding: 10px 12px; margin-bottom: 10px; }
.dd-map-card-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.dd-map-preview { margin: 6px 0 4px; font-size: 12px; }
.dd-map-link { display: inline-flex; align-items: center; gap: 4px; align-self: flex-start; background: none; border: 0; border-radius: 4px; color: var(--accent-blue, #2563eb); cursor: pointer; padding: 2px 6px 2px 2px; margin-left: -2px; font: inherit; font-size: 12px; font-weight: 500; }
.dd-map-link:hover { background: color-mix(in srgb, var(--accent-blue, #2563eb) 12%, transparent); text-decoration: underline; }
.dd-map-link:focus-visible { outline: 2px solid var(--accent-blue, #2563eb); outline-offset: 1px; }
.dd-map-link-count { opacity: 0.75; font-weight: 400; }
.dd-map-tlist { margin: 6px 0; padding: 6px 8px 6px 26px; max-height: 240px; overflow-y: auto; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-base); font-size: 12px; }
.dd-map-tlist li { padding: 1px 0; }
.dd-map-tlist .dd-map-more { list-style: none; margin-left: -18px; color: var(--text-muted); font-style: italic; }
.dd-map-status { margin: 6px 0; font-size: 12px; }
.dd-map-pick { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px; }
.dd-map-pick .dd-select { width: auto; max-width: 100%; min-width: 180px; }
.dd-map-chip { font-size: 11px; padding: 1px 8px; border-radius: 10px; border: 1px solid var(--accent-blue); color: var(--accent-blue); white-space: nowrap; }
.dd-map-mapped { margin-top: 18px; }
.dd-map-acc { width: 100%; display: flex; align-items: center; gap: 6px; background: none; border: 0; border-top: 1px solid var(--border); padding: 12px 0 8px; color: var(--text-primary); font: inherit; font-weight: 600; cursor: pointer; text-align: left; }
.dd-map-grid { display: grid; grid-template-columns: minmax(0, 1fr) 190px max-content; gap: 8px; align-items: center; padding: 7px 0; border-bottom: 1px solid var(--border); }
.dd-map-src { min-width: 0; }
.dd-map-exp { margin-right: 4px; }
.dd-map-tgt { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; min-width: 0; }
.dd-map-tgt-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-map-act { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; min-width: 70px; }
.dd-map-grid-titles { grid-column: 1 / -1; }
.dd-map-tag { font-size: 11px; padding: 1px 7px; border-radius: 4px; background: color-mix(in srgb, var(--warning, #b7791f) 18%, transparent); color: var(--warning, #b7791f); border: 1px solid var(--warning, #b7791f); font-weight: 500; }
.dd-form { display: flex; flex-direction: column; gap: 14px; }

.dd-segmented {
  display: inline-flex;
  flex: 0 0 auto;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-base);
}
.dd-segmented button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
}
.dd-segmented button:hover:not(:disabled) { color: var(--text-primary); }
.dd-segmented button.on { background: var(--bg-elevated); color: var(--text-primary); box-shadow: 0 0 0 1px var(--border); }
.dd-segmented button:disabled { opacity: 0.4; cursor: default; }
.dd-btn-danger.btn.primary { background: var(--danger); border-color: var(--danger); }
.dd-icon-btn { flex: 0 0 auto; background: transparent; cursor: pointer; }
.dd-icon-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.dd-icon-btn.danger:hover:not(:disabled) { color: var(--danger); }
.dd-icon-btn:disabled { opacity: 0.35; cursor: default; }
.dd-icon-btn[data-tip] { position: relative; }
.dd-icon-btn[data-tip]:hover::after, .dd-icon-btn[data-tip]:focus-visible::after {
  content: attr(data-tip);
  position: absolute; top: calc(100% + 6px); right: 0; z-index: 30;
  width: max-content; max-width: 220px; padding: 4px 8px; border-radius: 6px;
  background: var(--bg-elevated, var(--bg-panel)); color: var(--text-primary); border: 1px solid var(--border);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18); font-size: 11px; line-height: 1.35; text-align: left; white-space: normal; pointer-events: none;
}

/* ── Peers view (inside the workbench) ──────────────────────────────── */
.dd-peers-view { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; background: var(--bg-base); }
.dd-peers-view-head { gap: 8px; }
.dd-peers-view-title { margin: 0; }
.dd-peers-view-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; }
.dd-peers-view-body { max-width: 760px; margin: 0 auto; padding: 18px 20px 28px; }
.dd-settings-view { container-type: inline-size; }
.dd-settings-header { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; padding: 10px 14px; border-bottom: 1px solid var(--border); flex-wrap: wrap; }
.dd-settings-header-icon { color: var(--accent-blue); flex: 0 0 auto; }
.dd-settings-heading { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.dd-settings-heading h2 { margin: 0; font-size: 14px; font-weight: 600; }
.dd-settings-heading p { margin: 0; font-size: 11px; color: var(--text-muted); }
.dd-settings-body { flex: 1 1 auto; min-height: 0; display: flex; overflow: hidden; }
.dd-settings-nav { width: 184px; flex: 0 0 auto; display: flex; flex-direction: column; gap: 14px; padding: 20px 10px; overflow-y: auto; border-right: 1px solid var(--border); }
.dd-nav-group { display: flex; flex-direction: column; gap: 2px; }
.dd-nav-group-label { padding: 0 8px 4px; font-size: 10px; font-weight: 600; letter-spacing: 0.6px; color: var(--text-muted); }
.dd-nav-row { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 32px; padding: 6px 8px; border: 0; border-radius: 6px; background: transparent; color: var(--text-muted); font-size: 12px; text-align: left; cursor: pointer; transition: background 0.12s, color 0.12s; }
.dd-nav-row:hover, .dd-nav-row.active { background: var(--bg-hover); color: var(--text-primary); }
.dd-nav-row.active { font-weight: 550; }
.dd-settings-section-head { margin-bottom: 16px; }
.dd-settings-section-head h3 { margin: 0; font-size: 15px; font-weight: 650; }
.dd-settings-section-head p { margin: 4px 0 0; font-size: 12px; line-height: 1.6; }
@container (max-width: 640px) {
  .dd-settings-body { flex-direction: column; }
  .dd-settings-nav { width: 100%; flex-direction: row; gap: 12px; padding: 8px; overflow-x: auto; overflow-y: hidden; border-right: 0; border-bottom: 1px solid var(--border); }
  .dd-nav-group { flex-direction: row; }
  .dd-nav-group-label { display: none; }
  .dd-nav-row { width: auto; white-space: nowrap; }
}
.dd-agent-settings { display: flex; flex-direction: column; gap: 10px; }
.dd-agent-intro, .dd-agent-help { margin: 0; font-size: 12px; line-height: 1.5; }
.dd-agent-scopes { display: flex; gap: 2px; border-bottom: 1px solid var(--border); overflow-x: auto; }
.dd-agent-scope { position: relative; flex: 0 0 auto; margin-bottom: -1px; padding: 7px 12px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--text-muted); font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; transition: color 0.12s, border-color 0.12s; }
.dd-agent-scope:hover { color: var(--text-primary); }
.dd-agent-scope.active { border-bottom-color: var(--accent-blue); color: var(--text-primary); font-weight: 550; }
.dd-agent-scope:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--accent-blue); border-radius: 4px 4px 0 0; }
.dd-agent-scope-panel { display: flex; flex-direction: column; gap: 12px; padding-top: 4px; }
.dd-agent-project { flex: 0 0 auto; max-width: 360px; }
.dd-agent-project .dd-select { min-height: 32px; padding: 6px 8px; font-size: 13px; }
.dd-agent-error { margin: 0; font-size: 12px; color: var(--danger, #d33); }
.dd-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dd-peers { display: flex; flex-direction: column; gap: 12px; min-width: 0; font-size: 13px; color: var(--text-primary); }
.dd-peers p { margin: 0; }
.dd-peers *, .dd-peers *::before, .dd-peers *::after { box-sizing: border-box; }
.dd-peers code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.92em; }
.dd-peers .dd-banner-error { margin: 0; }
.dd-peers-guide { padding: 10px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-elevated); }
.dd-peers-guide { display: flex; flex-direction: column; gap: 12px; }
.dd-peers-guide > p, .dd-peers-guide > .dd-peers-heading { margin: 0; }
.dd-peers-guide ol { margin: 6px 0 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; line-height: 1.5; }
.dd-peers-heading { margin: 0; font-size: 12.5px; font-weight: 650; }
.dd-peers-block { display: flex; flex-direction: column; gap: 4px; }
.dd-peers-behavior { gap: 6px; padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-elevated); }
.dd-peers-behavior > h4 { margin: 0 0 4px; color: var(--text-muted); font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.dd-peers-toggle { display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; }
.dd-peers-toggle > input { flex: none; width: 16px; height: 16px; margin: 0; accent-color: var(--accent-blue, #2563eb); }
.dd-peers-behavior > .dd-peers-hint { padding-left: 24px; line-height: 1.5; }
.dd-peers-core-link { align-self: flex-start; font-size: 12px; color: var(--text-muted); text-decoration: none; }
.dd-peers-core-link:hover { color: var(--text-primary); text-decoration: underline; }
.dd-peers-connect { align-self: flex-start; }
.dd-diag { gap: 10px; padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-elevated); }
.dd-diag > h4 { margin: 0 0 2px; color: var(--text-muted); font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.dd-diag p { margin: 0; line-height: 1.5; }
.dd-peers-diag { display: flex; flex-direction: column; gap: 4px; padding-top: 10px; border-top: 1px solid var(--border); }
.dd-peers-diag .dd-peers-list { margin-top: 2px; line-height: 1.5; }
.dd-diag > .dd-actions { margin-top: 4px; padding-top: 10px; border-top: 1px solid var(--border); }
.dd-peers-computers { gap: 14px; padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-elevated); }
.dd-peers-computers > h4 { margin: 0; color: var(--text-muted); font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.dd-peers-list { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.dd-peers-member { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.dd-peers-member-name { min-width: 0; overflow-wrap: anywhere; }
.dd-peers-status { display: block; }
.dd-peers-cards { gap: 10px; }
.dd-peers-card { display: flex; flex-direction: column; gap: 6px; padding: 8px 0; border: 0; border-radius: 0; background: transparent; min-width: 0; }
.dd-peers-card + .dd-peers-card { border-top: 1px solid var(--border); padding-top: 14px; }
.dd-peers-card-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.dd-peers-card-name { flex: 1; min-width: 0; font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.dd-peers-badge { --dd-dot: var(--text-muted); display: inline-flex; align-items: center; gap: 6px; font-size: 11px; line-height: 1.4; color: var(--text-muted); cursor: default; user-select: none; }
.dd-peers-badge::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--dd-dot); flex: none; }
.dd-peers-badge[data-state='connected'] { --dd-dot: var(--success); color: var(--success); }
.dd-peers-badge[data-state='setting-up'], .dd-peers-badge[data-state='unsynced'], .dd-peers-badge[data-state='reconnecting'], .dd-peers-badge[data-state='paused'], .dd-peers-badge[data-state='removing'] { --dd-dot: var(--warning, #b7791f); color: var(--warning, #b7791f); }
.dd-peers-badge[data-state='disconnected'], .dd-peers-badge[data-state='not-syncing'] { --dd-dot: var(--danger, #d33); color: var(--danger, #d33); }
.dd-peers-card-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: flex-end; margin-left: auto; padding-left: 12px; border-left: 1px solid var(--border); }
.dd-btn-remove.btn { color: var(--danger, #d33); border-color: var(--danger, #d33); background: transparent; font-weight: 500; }
.dd-btn-remove.btn:hover:not(:disabled) { background: color-mix(in srgb, var(--danger, #d33) 12%, transparent); }
.dd-peers-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; padding: 2px 4px; font-size: 12px; }
.dd-peers-summary .btn { margin-left: auto; }
@media (max-width: 560px) { .dd-peers-card-actions { margin-left: 0; padding-left: 0; border-left: 0; width: 100%; justify-content: flex-start; } }
.dd-peers-hint { color: var(--text-muted); }
.dd-peers-confirm { line-height: 1.6; overflow-wrap: anywhere; }
.dd-peers code.dd-fp { display: inline; padding: 1px 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-base); color: var(--text-primary); word-break: break-all; overflow-wrap: anywhere; white-space: normal; }
.dd-peers-member > .dd-actions { margin-left: auto; flex: none; }
.dd-peers .btn.dd-btn-secondary { border: 1px solid var(--border); border-radius: 6px; background: var(--bg-elevated); color: var(--text-primary); font-weight: 500; cursor: pointer; }
.dd-peers .btn.dd-btn-secondary:hover:not(:disabled) { background: var(--bg-hover); border-color: var(--border-strong, var(--border)); }
.dd-peers .btn.dd-btn-secondary:disabled { opacity: 0.5; cursor: default; }
.dd-peers-note { font-size: 12px; line-height: 1.5; }

/* ── Banners, empty states ──────────────────────────────────────────── */
.dd-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elevated);
  font-size: 12px;
}
.dd-banner-text { flex: 1 1 auto; min-width: 0; display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.dd-banner-warn { background: color-mix(in srgb, var(--accent-gold) 12%, var(--bg-panel)); border-color: color-mix(in srgb, var(--accent-gold) 35%, var(--border)); }
.dd-banner-warn > svg { color: var(--accent-gold); }
.dd-banner-error { margin: 8px; border: 1px solid color-mix(in srgb, var(--danger) 40%, var(--border)); border-radius: 6px; color: var(--danger); background: color-mix(in srgb, var(--danger) 8%, var(--bg-panel)); }
.dd-banner-info > svg { color: var(--accent-blue); }
.dd-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 28px 18px;
  text-align: center;
  color: var(--text-muted);
}
.dd-empty-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  margin-bottom: 4px;
  border-radius: 10px;
  background: var(--bg-elevated);
  color: var(--text-muted);
}
.dd-empty-title { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.dd-empty-body { max-width: 280px; font-size: 12px; line-height: 1.5; }

/* ── Status, actors, time ───────────────────────────────────────────── */
.dd-status {
  --dd-status: var(--text-muted);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dd-status) 14%, transparent);
  color: var(--dd-status);
  font-size: 11.5px;
  font-weight: 550;
  white-space: nowrap;
}
.dd-status-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.dd-status-compact { height: 18px; padding: 0 6px; font-size: 10.5px; }
.dd-status-review { --dd-status: var(--accent-gold); }
.dd-status-approved { --dd-status: var(--success); }
.dd-status-implemented { --dd-status: var(--accent-blue); }
.dd-status-archived { --dd-status: var(--text-dim); }
.dd-status-button { padding: 0; border: 0; background: none; cursor: pointer; border-radius: 999px; }
.dd-status-button:hover .dd-status { filter: brightness(1.15); }
.dd-actor { display: inline-flex; align-items: center; gap: 4px; min-width: 0; color: var(--text-muted); }
.dd-actor-agent { color: var(--accent-blue); }
.dd-actor-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px; }
.dd-time { color: var(--text-dim); white-space: nowrap; font-size: 11.5px; }
.dd-file-icon { flex: 0 0 auto; color: var(--text-muted); }
.dd-kind-mermaid, .dd-kind-svg { color: var(--accent-blue); }
.dd-kind-html { color: var(--accent-gold); }
.dd-kind-image { color: var(--success); }

/* ── Popovers, menus, dialogs ───────────────────────────────────────── */
.dd-pop-anchor { position: relative; display: inline-flex; flex: 0 0 auto; }
.dd-pop {
  position: absolute;
  top: calc(100% + 4px);
  z-index: 40;
  min-width: 200px;
  padding: 4px;
  border: 1px solid var(--border-strong, var(--border));
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-primary);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
  font-size: 13px;
}
.dd-context-menu { position: fixed; z-index: 60; }
.dd-menu-add { min-width: 300px; }
.dd-menu-add .dd-menu-label { white-space: nowrap; flex: 0 0 auto; }
.dd-menu-add .dd-menu-hint { flex: 1 1 auto; text-align: right; max-width: none; }
.dd-pop-fixed { position: fixed; }
.dd-pop-end { right: 0; }
.dd-pop-start { left: 0; }
.dd-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.dd-menu-item:hover:not(:disabled) { background: var(--bg-hover); }
.dd-menu-item:disabled { opacity: 0.45; cursor: default; }
.dd-menu-item > svg { color: var(--text-muted); flex: 0 0 auto; }
.dd-menu-label { flex: 1 1 auto; min-width: 0; }
.dd-menu-hint { color: var(--text-dim); font-size: 11.5px; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-menu-danger, .dd-menu-danger > svg { color: var(--danger); }
.dd-menu-checked { background: color-mix(in srgb, var(--accent-blue) 12%, transparent); }
.dd-menu-section { padding: 6px 8px 2px; font-size: 10.5px; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-dim); }

.dd-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.45);
}
.dd-dialog {
  display: flex;
  flex-direction: column;
  width: min(460px, 100%);
  max-height: min(760px, 100%);
  border: 1px solid var(--border-strong, var(--border));
  border-radius: 10px;
  background: var(--bg-panel);
  color: var(--text-primary);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.4);
  font-size: 13px;
}
.dd-dialog-wide { width: min(680px, 100%); }
.dd-dialog-header { display: flex; align-items: center; gap: 8px; height: 44px; padding: 0 10px 0 16px; border-bottom: 1px solid var(--border); }
.dd-dialog-title { flex: 1 1 auto; font-size: 14px; font-weight: 600; }
.dd-dialog-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 16px; }
.dd-dialog-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); }
.dd-dialog-hint { font-size: 12px; }
.dd-confirm-body { line-height: 1.55; }

/* ── Workbench: list | doc ──────────────────────────────────────────── */
.dd-workbench { flex-direction: row; }
.dd-list {
  display: flex;
  flex-direction: column;
  flex: 0 0 296px;
  width: 296px;
  min-height: 0;
  border-right: 1px solid var(--border);
  background: var(--bg-panel);
}
.dd-list-head, .dd-picker-head {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 44px;
  padding: 0 10px 0 14px;
  border-bottom: 1px solid var(--border);
}
.dd-list-head { gap: 4px; }
.dd-list-head .dd-list-count { margin-left: 2px; }
.dd-list-title { min-width: 0; overflow: hidden; font-size: 13px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.dd-list-count { flex: 0 0 auto; color: var(--text-dim); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.dd-list-total { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; padding: 4px 14px; border-bottom: 1px solid var(--border); color: var(--text-dim); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.dd-link { padding: 0; border: 0; background: none; color: var(--accent, inherit); font: inherit; text-decoration: underline; cursor: pointer; }
.dd-link:focus-visible { outline: 2px solid var(--accent, currentColor); outline-offset: 2px; }
.dd-list-collapsed {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: 0 0 40px;
  width: 40px;
  gap: 4px;
  padding: 8px 0;
  border-right: 1px solid var(--border);
  background: var(--bg-panel);
}
.dd-head-btn {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
}
.dd-head-btn:not(.primary) { background: var(--bg-elevated); color: var(--text-primary); }
.dd-head-btn:not(.primary):hover:not(:disabled) { background: var(--bg-hover); border-color: var(--border-strong, var(--border)); }
.dd-head-btn:focus-visible { outline: 2px solid var(--accent-blue); outline-offset: 1px; }
.dd-head-btn[aria-pressed='true'] { border-color: var(--border-strong, var(--border)); }
.dd-head-icon { justify-content: center; width: 26px; padding: 0; }
.dd-settings-toggle:not(.dd-head-icon), .dd-sync:not(.dd-head-icon) { gap: 4px; padding: 0 7px; }
.dd-head-count { font-variant-numeric: tabular-nums; }
.dd-list-tools { display: flex; align-items: center; gap: 4px; padding: 8px 8px 6px 10px; }
.dd-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-input, var(--bg-panel));
  color: var(--text-dim);
}
.dd-search:focus-within { border-color: var(--accent-blue); }
.dd-search input { flex: 1 1 auto; min-width: 0; border: 0; outline: none; background: transparent; color: var(--text-primary); font: inherit; font-size: 12.5px; }
.dd-search-clear { display: grid; place-items: center; padding: 2px; border: 0; border-radius: 4px; background: none; color: var(--text-muted); cursor: pointer; }
.dd-list-filters { display: flex; align-items: center; gap: 2px; padding: 0 8px 6px 6px; }
.dd-workbench .dd-pick {
  display: inline-flex;
  flex: 0 1 auto;
  width: fit-content;
  max-width: 160px;
  min-width: 0;
  height: 24px;
  gap: 4px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
}
.dd-workbench .dd-pick:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.dd-workbench .dd-pick.on { color: var(--accent-blue); background: color-mix(in srgb, var(--accent-blue) 10%, transparent); }
.dd-workbench .dd-pick > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-pick-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.dd-pick-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-pick-count { flex: 0 0 auto; color: var(--text-dim); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.dd-list-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 2px 6px 12px; }
.dd-list-empty { padding: 20px 10px; text-align: center; font-size: 12px; }
.dd-doc-row {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
  width: 100%;
  margin-bottom: 1px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.dd-doc-row:hover { background: var(--bg-hover); }
.dd-doc-row.on { background: var(--bg-elevated); border-color: var(--border); }
.dd-doc-row-top { display: flex; align-items: center; gap: 6px; }
.dd-doc-row-title { flex: 1 1 auto; min-width: 0; overflow: hidden; font-weight: 550; line-height: 1.35; text-overflow: ellipsis; white-space: nowrap; }
.dd-doc-row-top > .dd-time { flex: 0 0 auto; color: var(--text-dim); font-size: 11px; font-variant-numeric: tabular-nums; }
.dd-doc-row-excerpt { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--text-muted); font-size: 11.5px; }
.dd-doc-row-excerpt > svg { flex: 0 0 auto; color: var(--accent-gold); }
.dd-doc-row-excerpt-body { flex: 0 1 auto; min-width: 3em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Agent labels can be a whole thread title: never let one crowd out the comment. */
.dd-doc-row-excerpt-author { flex: 0 1 auto; min-width: 0; max-width: 40%; overflow: hidden; color: var(--text-dim); text-overflow: ellipsis; white-space: nowrap; }
.dd-doc-row-excerpt-author::before { content: '— '; }
.dd-doc-row-summary {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}
.dd-doc-row-meta { display: flex; align-items: center; gap: 8px; color: var(--text-dim); font-size: 11.5px; }
.dd-doc-row-meta > span { display: inline-flex; align-items: center; gap: 3px; }
.dd-doc-row-meta > span.dd-doc-row-project { flex: 0 1 auto; gap: 5px; min-width: 0; color: var(--text-muted); }
.dd-doc-row-project-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-doc-row-unseen { flex: 0 0 auto; color: var(--accent-blue); font-weight: 600; }
.dd-doc-row-comments { color: var(--accent-gold); }
.dd-doc-row-alt { position: relative; width: calc(100% - 14px); margin-left: 14px; padding-top: 4px; padding-bottom: 4px; }
.dd-doc-row-alt::before { content: ''; position: absolute; left: -8px; top: 0; height: 50%; width: 6px; border-left: 1px solid var(--border); border-bottom: 1px solid var(--border); border-bottom-left-radius: 4px; }
.dd-doc-row-badge { flex: 0 0 auto; margin-top: 1px; padding: 0 5px; border-radius: 4px; background: color-mix(in srgb, var(--accent-gold) 14%, transparent); color: var(--accent-gold); font-size: 10.5px; font-weight: 600; line-height: 16px; }
.dd-list-group + .dd-list-group { margin-top: 4px; }
.dd-list-actions { padding: 10px 10px 6px; margin-top: 6px; }
.dd-list-unassigned { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--border); }
.dd-list-section {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 6px 6px 4px;
  border: 0;
  background: var(--bg-panel);
  color: var(--text-dim);
  font-size: 11px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.dd-list-section:hover { color: var(--text-primary); }
.dd-list-section-caret { flex: 0 0 auto; transition: transform 120ms ease; }
.dd-list-section[aria-expanded='false'] .dd-list-section-caret { transform: rotate(-90deg); }
.dd-list-section-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-list-section-here { flex: 0 0 auto; padding: 0 5px; border-radius: 4px; background: color-mix(in srgb, var(--accent-blue) 14%, transparent); color: var(--accent-blue); font-size: 10px; line-height: 15px; }
.dd-list-section-count { flex: 0 0 auto; font-variant-numeric: tabular-nums; letter-spacing: 0; }
.dd-list-section-pinned { color: var(--accent-blue); }
.dd-list-section-needs-me { color: var(--accent-gold); }
/* Peer-project subgroups of the Unassigned section. */
.dd-list-subhead { position: relative; display: flex; align-items: center; gap: 4px; padding: 2px 6px 2px 14px; color: var(--text-dim); font-size: 11.5px; }
.dd-list-subhead:hover { background: var(--bg-hover, color-mix(in srgb, var(--text-primary) 6%, transparent)); }
.dd-list-subtoggle { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 5px; flex: 1 1 auto; flex-wrap: wrap; row-gap: 2px; min-width: 0; cursor: pointer; padding: 3px 0; }
.dd-list-subtoggle:focus-visible, .dd-map-short:focus-visible { outline: 2px solid var(--accent-blue); outline-offset: -2px; }
.dd-list-subtoggle[aria-expanded='false'] .dd-list-section-caret { transform: rotate(-90deg); }
.dd-list-sublabel { flex: 0 1 auto; min-width: min(8ch, 100%); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-primary); font-weight: 600; }
.dd-list-chip { flex: 0 0 auto; padding: 0 7px; border-radius: 9px; background: color-mix(in srgb, var(--accent-blue) 12%, transparent); color: var(--text-dim); font-size: 10.5px; line-height: 16px; max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-map-short { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); z-index: 1; max-width: calc(100% - 28px); background: var(--bg-elevated); box-shadow: 0 0 0 4px var(--bg-elevated); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: inherit; font-size: 10.5px; color: var(--accent-blue); border: 1px solid var(--accent-blue); border-radius: 4px; padding: 0 6px; line-height: 16px; cursor: pointer; opacity: 0; pointer-events: none; }
.dd-list-subhead:hover .dd-map-short, .dd-list-subhead:focus-within .dd-map-short, .dd-map-short:focus-visible { opacity: 1; pointer-events: auto; }
@media (pointer: coarse) { .dd-list-subhead { flex-wrap: wrap; } .dd-map-short { position: static; transform: none; box-shadow: none; opacity: 1; pointer-events: auto; flex: 0 0 auto; margin-left: 28px; } }
.dd-list-subbody { margin-left: 18px; border-left: 2px dashed var(--border); }
.dd-skel { display: inline-block; flex: 0 0 auto; width: 11ch; height: 0.9em; border-radius: 4px; background: linear-gradient(90deg, var(--bg-elevated) 25%, var(--border) 50%, var(--bg-elevated) 75%); background-size: 200% 100%; animation: dd-skel-shimmer 1.2s linear infinite; }
@keyframes dd-skel-shimmer { to { background-position: -200% 0; } }
@media (prefers-reduced-motion: reduce) { .dd-skel { animation: none; background: var(--border); } }
.dd-vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.dd-map-card-focus { border-color: var(--accent-blue); box-shadow: 0 0 0 1px var(--accent-blue); }
.dd-map-detail { display: grid; grid-template-columns: max-content 1fr; gap: 2px 10px; margin: 6px 0; font-size: 12px; }
.dd-map-detail dt { color: var(--text-dim); }
.dd-map-detail dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.dd-main { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; }

/* ── Landing ────────────────────────────────────────────────────────── */
.dd-landing { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.dd-landing-inner { max-width: 760px; margin: 0 auto; padding: 56px 32px 48px; }
.dd-landing-icon {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  margin-bottom: 18px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent-blue) 16%, var(--bg-elevated));
  color: var(--accent-blue);
}
.dd-landing-title { margin: 0 0 10px; font-size: 22px; font-weight: 650; letter-spacing: -0.01em; color: var(--text-bright, var(--text-primary)); }
.dd-landing-lede { margin: 0 0 18px; max-width: 620px; color: var(--text-muted); font-size: 14px; line-height: 1.6; }
.dd-landing-points { display: flex; flex-direction: column; gap: 8px; margin: 0 0 32px; padding: 0; list-style: none; color: var(--text-muted); }
.dd-landing-points li { display: flex; align-items: baseline; gap: 8px; line-height: 1.5; }
.dd-landing-points svg { flex: 0 0 auto; position: relative; top: 2px; color: var(--accent-blue); }
.dd-landing-points strong { color: var(--text-primary); }
.dd-landing-start { display: flex; flex-direction: column; gap: 10px; }
.dd-template-heading { display: flex; align-items: center; gap: 8px; }
.dd-template-filter { margin: 4px 0 6px; }
.dd-template-wrap { position: relative; display: flex; }
.dd-template-wrap .dd-template { width: 100%; padding-right: 36px; }
.dd-template-wrap > .dd-pop-anchor { position: absolute; top: 6px; right: 6px; }
.dd-template-bar { flex: 0 0 auto; display: flex; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--border); }
.dd-templates { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px; }
.dd-template {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
  text-align: left;
  cursor: pointer;
}
.dd-template:hover { border-color: var(--border-strong, var(--border)); background: var(--bg-hover); }
.dd-template.on { border-color: var(--accent-blue); box-shadow: 0 0 0 1px var(--accent-blue); }
.dd-template-label { font-weight: 600; }
.dd-template-desc { color: var(--text-muted); font-size: 12px; line-height: 1.45; }
.dd-template-files { margin-top: 2px; color: var(--text-dim); font-family: var(--font-mono, ui-monospace, monospace); font-size: 10.5px; }

/* ── Doc ────────────────────────────────────────────────────────────── */
.dd-doc:focus { outline: none; }
.dd-doc { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; }
.dd-doc-header { flex: 0 0 auto; padding: 12px 16px 10px 20px; border-bottom: 1px solid var(--border); }
.dd-doc-header-compact { padding: 8px 8px 8px 12px; }
.dd-doc-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dd-doc-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 6px; min-width: 0; }
.dd-doc-project { display: inline-flex; align-items: center; gap: 4px; color: var(--text-muted); font-size: 12px; }
.dd-sync-dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: var(--text-muted, #888); display: inline-block; }
.dd-sync-waiting .dd-sync-dot, .dd-sync-dot.dd-sync-waiting { background: var(--accent-amber, #d9a400); }
.dd-sync-needs-choice .dd-sync-dot, .dd-sync-dot.dd-sync-needs-choice { background: var(--accent-orange, #e07a1f); }
.dd-sync-failed .dd-sync-dot, .dd-sync-dot.dd-sync-failed { background: var(--accent-red, #d64545); }
.dd-sync-up-to-date .dd-sync-dot { background: var(--accent-green, #3a9d5d); }
.dd-sync-line { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; background: none; border: 0; color: inherit; cursor: pointer; padding: 2px 4px; border-radius: 4px; }
.dd-sync-line:hover { background: var(--bg-hover, rgba(128,128,128,.15)); }
.dd-sync-help-body { padding: 10px 12px; max-width: 280px; display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
.dd-sync-help-body p { margin: 0; }
.dd-doc-updated { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; }
.dd-editable {
  display: block;
  min-width: 0;
  max-width: 100%;
  padding: 2px 6px;
  margin-left: -6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  cursor: text;
  overflow-wrap: anywhere;
}
.dd-editable:hover { border-color: var(--border); background: var(--bg-elevated); }
.dd-editable-empty { color: var(--text-dim); font-style: italic; }
.dd-editable-input {
  min-width: 0;
  flex: 1 1 auto;
  margin-left: -6px;
  padding: 2px 6px;
  border: 1px solid var(--accent-blue);
  border-radius: 6px;
  outline: none;
  background: var(--bg-input, var(--bg-base));
  color: var(--text-primary);
  font: inherit;
  resize: none;
}
.dd-editable-wrap { display: flex; flex-direction: column; gap: 2px; flex: 1 1 auto; min-width: 0; }
.dd-field-error { color: var(--accent-red, #d64545); font-size: 12px; }
.dd-rename-pencil { display: inline-flex; opacity: 0; transition: opacity .12s; }
.dd-doc-header:hover .dd-rename-pencil, .dd-rename-pencil:focus-within { opacity: 1; }
.dd-rename-stale { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 6px; padding: 6px 8px; border: 1px solid var(--accent-amber, #d9a400); border-radius: 6px; font-size: 12px; }
.dd-menu-sep { height: 1px; margin: 4px 6px; background: var(--border); }
.dd-doc-row-editing { display: flex; flex-direction: column; gap: 4px; cursor: default; }
.dd-doc-row-input { margin-left: 0; width: 100%; box-sizing: border-box; }
.dd-doc-title { font-size: 18px; font-weight: 650; line-height: 1.3; letter-spacing: -0.01em; color: var(--text-bright, var(--text-primary)); flex: 0 1 auto; }
.dd-doc-header-compact .dd-doc-title { font-size: 14px; }
.dd-doc-header-compact button.dd-doc-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.dd-doc-header-compact .dd-doc-updated { min-width: 0; overflow: hidden; white-space: nowrap; }
.dd-doc-header-compact .dd-doc-updated > * { overflow: hidden; text-overflow: ellipsis; }
input.dd-doc-title { width: 100%; }
.dd-doc-summary { margin-top: 2px; color: var(--text-muted); font-size: 13px; line-height: 1.5; width: 100%; }
textarea.dd-doc-summary { display: block; }
.dd-tags { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 4px; }
.dd-tag {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
}
.dd-tag-add { border-style: dashed; cursor: pointer; }
.dd-tag-add:hover { color: var(--text-primary); }
/* Collapsed, not display:none, so keyboard users can still tab to it. */
.dd-tag-remove { display: inline-flex; width: 0; overflow: hidden; opacity: 0; padding: 0; margin-left: 0; border: 0; background: none; color: inherit; cursor: pointer; }
.dd-tag:hover .dd-tag-remove, .dd-tag-remove:focus-visible { width: 10px; margin-left: 2px; opacity: 1; }
.dd-tag-input { width: 140px; height: 22px; padding: 0 6px; font-size: 12px; }
.dd-doc-body { position: relative; display: flex; flex: 1 1 auto; min-height: 0; }

/* Ask agent */
.dd-ask-trigger { height: 28px; padding: 0 10px; }
.dd-ask-compact { padding: 0 8px; gap: 4px; }
.dd-publish-trigger { height: 28px; padding: 0 10px; gap: 5px; }
.dd-publish-intro { margin: 0 0 14px; font-size: 12px; line-height: 1.5; }
.dd-publish-fields { display: flex; flex-direction: column; gap: 12px; }
.dd-publish-problem { margin: 10px 0 0; font-size: 12px; color: var(--danger); }
.dd-ask { width: min(560px, calc(100vw - 24px)); max-height: calc(100vh - 100px); overflow-y: auto; padding: 0; }
.dd-ask-head { display: flex; flex-direction: column; gap: 6px; padding: 18px 20px 14px; }
.dd-ask-head .dd-muted { font-size: 12px; }
.dd-ask-title { font-weight: 650; }
.dd-ask-actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); gap: 8px; padding: 0 16px 16px; }
.dd-ask-action {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-panel);
  text-align: left;
  cursor: pointer;
}
.dd-ask-action:hover:not(:disabled) { border-color: var(--accent-blue); background: color-mix(in srgb, var(--accent-blue) 8%, var(--bg-panel)); }
.dd-ask-action:disabled { opacity: 0.6; cursor: default; }
.dd-ask-action-icon { display: grid; place-items: center; flex: 0 0 auto; width: 22px; height: 22px; border-radius: 6px; background: color-mix(in srgb, var(--accent-blue) 14%, transparent); color: var(--accent-blue); }
.dd-ask-action-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.dd-ask-action-label { font-size: 14px; font-weight: 600; }
.dd-ask-action-desc { color: var(--text-muted); font-size: 12px; line-height: 1.5; }
.dd-ask-custom { display: flex; flex-direction: column; gap: 12px; padding: 16px; border-top: 1px solid var(--border); }
.dd-ask-custom textarea { min-height: 132px; font-size: 14px; line-height: 1.6; }
.dd-ask-context { display: flex; align-items: flex-start; gap: 4px; padding: 5px 8px; border-radius: 6px; background: color-mix(in srgb, var(--accent-blue) 16%, var(--bg-panel)); color: var(--accent-blue); }
.dd-ask-context details { min-width: 0; flex: 1; }
.dd-ask-context summary { display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 13px; overflow-wrap: anywhere; }
.dd-ask-context pre { margin: 8px 0 0; max-height: 160px; overflow: auto; white-space: pre-wrap; color: var(--text-primary); font: 12px/1.6 var(--font-mono, monospace); }
.dd-ask-options { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }

/* ── File tree ──────────────────────────────────────────────────────── */
.dd-tree { display: flex; flex-direction: column; flex: 0 0 220px; width: 220px; min-height: 0; border-right: 1px solid var(--border); background: var(--bg-panel); }
.dd-tree-head { display: flex; align-items: center; gap: 4px; height: 36px; padding: 0 6px 0 12px; border-bottom: 1px solid var(--border); }
.dd-tree-count { color: var(--text-dim); font-size: 11px; }
.dd-tree-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 4px 12px; }
.dd-tree-row {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-height: 26px;
  padding-right: 2px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
}
.dd-tree-folder { gap: 5px; color: var(--text-muted); cursor: pointer; }
.dd-tree-folder:hover, .dd-tree-file:hover { background: var(--bg-hover); }
.dd-tree-file.on { background: color-mix(in srgb, var(--accent-blue) 16%, transparent); }
.dd-tree-file.on .dd-tree-name { color: var(--text-bright, var(--text-primary)); font-weight: 550; }
.dd-tree-open { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; height: 26px; padding: 0; border: 0; background: none; text-align: left; cursor: pointer; }
.dd-tree-name { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-tree-entry { flex: 0 0 auto; color: var(--text-dim); }
.dd-tree-badge { flex: 0 0 auto; margin-left: auto; min-width: 16px; padding: 0 4px; border-radius: 999px; background: color-mix(in srgb, var(--accent-gold) 22%, transparent); color: var(--accent-gold); font-size: 10px; line-height: 15px; text-align: center; }
.dd-tree-row .dd-pop-anchor { visibility: hidden; }
.dd-tree-row:hover .dd-pop-anchor, .dd-tree-row:focus-within .dd-pop-anchor, .dd-tree-row .dd-pop-anchor:has(.dd-pop) { visibility: visible; }
.dd-tree-row .icon-btn { width: 22px; height: 22px; }
.dd-tree-input { flex: 1 1 auto; padding: 2px 0; }
.dd-tree-input .dd-input { height: 24px; padding: 0 6px; font-size: 12.5px; }
.dd-switcher-pop { padding: 0; width: 280px; max-height: 60vh; display: flex; }
.dd-switcher-pop .dd-tree { flex: 1 1 auto; width: auto; border: 0; border-radius: 8px; max-height: 60vh; }
.dd-switcher {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-base);
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
}
.dd-switcher:hover { color: var(--text-primary); }

/* ── File pane ──────────────────────────────────────────────────────── */
.dd-file-pane { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; }
.dd-file-toolbar { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; height: 36px; padding: 0 8px 0 12px; border-bottom: 1px solid var(--border); min-width: 0; }
.dd-file-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; }
.dd-file-dir { color: var(--text-dim); }
.dd-file-name { color: var(--text-primary); font-weight: 550; }
.dd-file-meta { display: inline-flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; white-space: nowrap; color: var(--text-dim); font-size: 11.5px; }
.dd-flash {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent-blue) 16%, transparent);
  color: var(--accent-blue);
  font-size: 11.5px;
  white-space: nowrap;
  animation: dd-flash-in 0.25s ease-out;
}
@keyframes dd-flash-in { from { opacity: 0; transform: translateY(-3px); } }
.dd-file-body { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.dd-doc-compact .dd-file-meta, .dd-doc-compact .dd-mode-label { display: none; }
.dd-preview-html, .dd-preview-image { overflow: hidden; }
.dd-preview-image .dd-image-stage { height: 100%; overflow: auto; }

/* Preview */
.dd-preview { position: relative; flex: 1 1 auto; min-height: 0; overflow: auto; }
.dd-preview { outline: none; }
.dd-preview > .dom-find-bar { position: sticky; top: 8px; float: right; margin-right: 20px; }
.dd-md-toolbar { position: sticky; top: 0; z-index: 2; }
.dd-prose { max-width: 860px; margin: 0 auto; padding: 28px 40px 96px; }
.dd-doc-compact .dd-prose { padding: 16px 16px 64px; }
.dd-prose .inbox-md { font-size: 14px; line-height: 1.7; }
.dd-prose .inbox-md h1 { margin: 0 0 16px; padding-bottom: 10px; border-bottom: 1px solid var(--border); font-size: 26px; line-height: 1.25; letter-spacing: -0.015em; color: var(--text-bright, var(--text-primary)); }
.dd-prose .inbox-md h2 { margin: 32px 0 10px; padding-bottom: 6px; border-bottom: 1px solid var(--border); font-size: 19px; line-height: 1.3; color: var(--text-bright, var(--text-primary)); }
.dd-prose .inbox-md h3 { margin: 24px 0 8px; font-size: 15.5px; }
.dd-prose .inbox-md h4 { margin: 18px 0 6px; font-size: 14px; color: var(--text-muted); }
.dd-prose .inbox-md p, .dd-prose .inbox-md ul, .dd-prose .inbox-md ol { margin: 0 0 14px; }
.dd-prose .inbox-md li { margin: 3px 0; }
.dd-prose .inbox-md blockquote { margin: 0 0 14px; padding: 6px 14px; border-left: 3px solid var(--accent-blue); border-radius: 0 6px 6px 0; background: color-mix(in srgb, var(--accent-blue) 6%, transparent); color: var(--text-muted); }
.dd-prose .inbox-md table { font-size: 13px; }
.dd-prose .inbox-md img { max-width: 100%; border-radius: 6px; }
.dd-prose .inbox-md input[type='checkbox'] { margin-right: 6px; }
.dd-prose-mermaid, .dd-prose-code { max-width: none; }
.dd-prose-mermaid .inbox-md pre:has(svg), .dd-prose-mermaid .inbox-md svg { background: transparent; }
.dd-plain { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--font-mono, ui-monospace, monospace); font-size: 12.5px; line-height: 1.6; }
.dd-image-stage {
  display: grid;
  place-items: center;
  min-height: 100%;
  padding: 32px;
  background-color: var(--bg-base);
  background-image: linear-gradient(45deg, var(--bg-hover) 25%, transparent 25%, transparent 75%, var(--bg-hover) 75%), linear-gradient(45deg, var(--bg-hover) 25%, transparent 25%, transparent 75%, var(--bg-hover) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 8px 8px;
}
.dd-image-stage img { max-width: 100%; max-height: 100%; border-radius: 4px; box-shadow: 0 4px 20px rgba(0, 0, 0, 0.2); }
.dd-html-stage { position: relative; outline: none; display: flex; flex-direction: column; height: 100%; min-height: 0; }
.dd-html-stage .dom-find-bar { top: 40px; }
.dd-html-toolbar { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 8px; padding: 4px 8px; border-bottom: 1px solid var(--border); background: var(--bg-base); }
.dd-html-status { display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; }
.dd-html-widths { display: inline-flex; gap: 2px; }
.dd-html-actions { display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px; }
.dd-html-viewport { position: relative; display: flex; justify-content: center; flex: 1 1 auto; min-height: 0; overflow: auto; background: var(--bg-base); }
.dd-page-badge { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px; border: 1px solid color-mix(in srgb, var(--accent-gold) 40%, var(--border)); border-radius: 12px; background: color-mix(in srgb, var(--accent-gold) 12%, transparent); color: var(--text-primary); font-size: 12px; font-variant-numeric: tabular-nums; cursor: pointer; }
.dd-page-badge svg { color: var(--accent-gold); }
.dd-page-badge:hover { background: color-mix(in srgb, var(--accent-gold) 20%, transparent); }
.dd-page-problems { width: min(440px, 80vw); max-height: 320px; overflow: auto; }
.dd-page-problems ul { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; }
.dd-page-problem { display: grid; grid-template-columns: auto 1fr; column-gap: 8px; padding: 6px 8px; border-radius: 5px; font-size: 12px; line-height: 1.45; }
.dd-page-problem:hover { background: var(--bg-hover); }
.dd-page-problem-kind { grid-row: span 2; align-self: start; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; background: var(--bg-hover); }
.dd-page-problem-error .dd-page-problem-kind { color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, transparent); }
.dd-page-problem-missing .dd-page-problem-kind { color: var(--accent-gold); background: color-mix(in srgb, var(--accent-gold) 14%, transparent); }
.dd-page-problem-blocked .dd-page-problem-kind { color: var(--accent-blue); background: color-mix(in srgb, var(--accent-blue) 12%, transparent); }
.dd-page-problem-message { overflow-wrap: anywhere; }
.dd-page-problem-source { grid-column: 2; font-family: var(--font-mono, ui-monospace, monospace); font-size: 11px; overflow-wrap: anywhere; }
.dd-html-frame { flex: 1 1 auto; width: 100%; height: 100%; min-height: 360px; border: 0; background: var(--bg-panel); }
.dd-html-frame-device { flex: 0 0 auto; margin: 16px; height: calc(100% - 32px); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.25); }

/* Comment highlights (CSS Custom Highlight API) */
::highlight(dd-comment) { background-color: color-mix(in srgb, var(--accent-gold) 28%, transparent); text-decoration: underline; text-decoration-color: var(--accent-gold); text-decoration-thickness: 2px; }
::highlight(dd-comment-focus) { background-color: color-mix(in srgb, var(--accent-gold) 55%, transparent); }

.dd-passage-reference { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 8px; padding: 6px 9px; border-radius: 6px; background: var(--bg-hover); font-size: 12px; }
.dd-passage-reference details { flex: 1; min-width: 0; }
.dd-passage-reference summary { cursor: pointer; }
.dd-passage-reference button { border: 0; background: transparent; color: inherit; cursor: pointer; }
.dd-root .dd-marker { position:absolute; right:5px; z-index:6; width:22px; height:22px; border-radius:50%; border:1px solid var(--border);
  display:grid; place-items:center; cursor:pointer; background:var(--bg-elevated); color:var(--accent-blue); padding:0; }
.dd-root .dd-marker:hover { background:var(--bg-hover); }
.dd-selection-chip {
  position: absolute;
  z-index: 20;
  display: flex;
  gap: 2px;
  padding: 3px;
  transform: translateX(-50%);
  border: 1px solid var(--border-strong, var(--border));
  border-radius: 8px;
  background: var(--bg-elevated);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
.dd-selection-chip button { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 9px; border: 0; border-radius: 5px; background: transparent; font-size: 12px; white-space: nowrap; cursor: pointer; }
.dd-selection-chip button:hover { background: var(--bg-hover); }
.dd-selection-chip svg { color: var(--accent-blue); }

/* Editor */
.dd-editor { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.dd-editor-body { position: relative; display: flex; flex: 1 1 auto; min-height: 0; }
.dd-editor-find { display: contents; }
.dd-editor-field { position: relative; display: flex; flex: 1 1 0; min-width: 0; }
/* While find is open the matches are painted on a backdrop behind the transparent textarea (a blurred textarea draws no selection). */
.dd-editor-field-find { background: var(--bg-panel); }
.dd-editor-split .dd-editor-field-find { background: var(--bg-base); }
.dd-editor-field-find .dd-editor-input { position: relative; background: transparent; overflow-y: scroll; }
.dd-editor-backdrop {
  position: absolute; inset: 0; overflow-y: scroll; overflow-x: hidden; pointer-events: none; scrollbar-color: transparent transparent;
  padding: 20px 24px 64px; color: transparent; white-space: pre-wrap; overflow-wrap: break-word;
  font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; line-height: 1.65; tab-size: 2;
}
.dd-find-hit { background: rgba(255, 200, 0, 0.35); color: transparent; border-radius: 2px; }
.dd-find-current { background: rgba(255, 140, 0, 0.7); }
/* In split mode the bar sits over the text pane, not the preview. */
.dd-editor-split .dd-editor-find .dom-find-bar { right: calc(50% + 20px); }
.dd-editor-input {
  flex: 1 1 0;
  min-width: 0;
  padding: 20px 24px 64px;
  border: 0;
  outline: none;
  resize: none;
  background: var(--bg-panel);
  color: var(--text-primary);
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 13px;
  line-height: 1.65;
  tab-size: 2;
}
.dd-editor-split .dd-editor-input { border-right: 1px solid var(--border); background: var(--bg-base); }
/* Must follow the rule above: with find open the split textarea stays transparent so the backdrop shows, and the backdrop takes the same border so both wrap at one width. */
.dd-editor-split .dd-editor-field-find .dd-editor-input { background: transparent; }
.dd-editor-split .dd-editor-backdrop { border-right: 1px solid transparent; }
.dd-editor-preview { display: flex; flex: 1 1 0; min-width: 0; min-height: 0; }
.dd-editor-preview .dd-prose { padding: 20px 28px 64px; }
.dd-editor-footer { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; height: 40px; padding: 0 10px 0 14px; border-top: 1px solid var(--border); }
.dd-editor-state { display: inline-flex; align-items: center; gap: 6px; flex: 1 1 auto; color: var(--text-muted); font-size: 12px; }
.dd-editor-hint { color: var(--text-dim); font-size: 11.5px; }
.dd-editor-footer .btn { height: 26px; }

/* Revision view + diff */
.dd-revision { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.dd-revision-banner { flex: 0 0 auto; }
.dd-revision-note { color: var(--text-muted); }
.dd-revision-body { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: auto; }
.dd-revision-hint { margin: 12px 16px 0; font-size: 12px; }
.dd-diff { padding: 12px 0 48px; font-family: var(--font-mono, ui-monospace, monospace); font-size: 12.5px; line-height: 1.6; }
.dd-diff-stats { display: flex; gap: 10px; padding: 0 16px 10px; font-size: 12px; }
.dd-diff-added { color: var(--success); }
.dd-diff-removed { color: var(--danger); }
.dd-diff-line { display: flex; padding: 0 16px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.dd-diff-sign { flex: 0 0 28px; text-align: center; color: var(--text-dim); user-select: none; }
.dd-diff-text { flex: 1 1 auto; min-width: 0; }
.dd-diff-add { background: color-mix(in srgb, var(--success) 13%, transparent); }
.dd-diff-add .dd-diff-sign { color: var(--success); }
.dd-diff-del { background: color-mix(in srgb, var(--danger) 12%, transparent); }
.dd-diff-del .dd-diff-sign { color: var(--danger); }
.dd-diff-del .dd-diff-text { text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--danger) 45%, transparent); }
.dd-diff-gap { margin: 4px 0; padding: 2px 16px 2px 28px; background: var(--bg-base); color: var(--text-dim); font-size: 11.5px; }

/* ── Rail ───────────────────────────────────────────────────────────── */
.dd-rail { display: flex; flex-direction: column; flex: 0 0 320px; width: 320px; min-height: 0; border-left: 1px solid var(--border); background: var(--bg-panel); }
.dd-rail-floating .dd-rail { position: absolute; top: 0; right: 0; bottom: 0; z-index: 15; width: min(340px, 100%); box-shadow: -12px 0 32px rgba(0, 0, 0, 0.25); }
.dd-rail-tabs { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; height: 36px; padding: 0 6px; border-bottom: 1px solid var(--border); }
.dd-rail-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
}
.dd-rail-tab:hover { color: var(--text-primary); }
.dd-rail-tab.on { background: var(--bg-elevated); color: var(--text-primary); box-shadow: 0 0 0 1px var(--border); }
.dd-comments { position: relative; }
.dd-rail-pane { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.dd-rail-toolbar { display: flex; align-items: center; padding: 8px 10px 4px; }
.dd-rail-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 6px 10px 12px; }

.dd-comment { margin-bottom: 8px; padding: 9px 10px 4px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-panel); }
.dd-comment-resolved { opacity: 0.7; }
.dd-comment-head { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.dd-comment-head .icon-btn { width: 22px; height: 22px; }
.dd-comment-anchor { display: flex; flex-direction: column; gap: 3px; width: 100%; margin: 6px 0 2px; padding: 0; border: 0; background: none; text-align: left; cursor: pointer; }
.dd-comment-anchor:disabled { cursor: default; }
.dd-comment-path { color: var(--text-dim); font-family: var(--font-mono, ui-monospace, monospace); font-size: 11px; }
.dd-comment-path-gone { font-style: italic; }
.dd-comment-quote {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  padding-left: 8px;
  border-left: 2px solid var(--accent-gold);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}
.dd-comment-anchor:hover:not(:disabled) .dd-comment-quote { color: var(--text-primary); }
.dd-comment-body .inbox-md { font-size: 12.5px; line-height: 1.55; }
.dd-comment-body .inbox-md p { margin: 4px 0 6px; }
.dd-replies { margin: 2px 0 6px; padding: 0 0 0 10px; border-left: 1px solid var(--border); list-style: none; }
.dd-reply { padding: 4px 0 0; }
.dd-reply .dd-comment-head { font-size: 11.5px; }
.dd-reply .icon-btn { width: 20px; height: 20px; }
.dd-reply-composer { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 8px; }
.dd-reply-composer .dd-composer-input { min-height: 48px; }
.dd-reply-buttons { display: inline-flex; gap: 6px; }
.dd-resolved { margin-top: 8px; }
.dd-disclosure { display: inline-flex; align-items: center; gap: 4px; margin-bottom: 6px; padding: 2px 0; border: 0; background: none; color: var(--text-muted); font-size: 12px; cursor: pointer; }
.dd-composer { display: flex; flex-direction: column; gap: 6px; flex: 0 0 auto; padding: 10px; border-top: 1px solid var(--border); }
.dd-composer-quote { display: flex; align-items: flex-start; gap: 4px; }
.dd-composer-quote .dd-comment-quote { flex: 1 1 auto; }
.dd-composer-input { min-height: 64px; font-size: 12.5px; }
.dd-composer-actions { display: flex; align-items: center; justify-content: space-between; }
.dd-composer-actions .btn { height: 26px; }

.dd-history-list { margin: 0; padding: 0; list-style: none; }
.dd-history-row { display: flex; align-items: flex-start; gap: 8px; width: 100%; padding: 7px 8px; border: 0; border-radius: 6px; background: transparent; text-align: left; cursor: pointer; }
.dd-history-row:hover { background: var(--bg-hover); }
.dd-history-row.on { background: color-mix(in srgb, var(--accent-blue) 14%, transparent); }
.dd-op { flex: 0 0 auto; margin-top: 2px; color: var(--text-muted); }
.dd-op-create { color: var(--success); }
.dd-op-delete { color: var(--danger); }
.dd-op-rename { color: var(--accent-gold); }
.dd-history-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dd-history-title { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px; font-size: 12.5px; font-weight: 550; }
.dd-history-path { font-family: var(--font-mono, ui-monospace, monospace); font-size: 11.5px; font-weight: 400; color: var(--text-muted); overflow-wrap: anywhere; }
.dd-history-rev { color: var(--text-dim); font-size: 11px; font-weight: 400; }
.dd-history-note { color: var(--text-muted); font-size: 12px; }
.dd-history-meta { display: flex; align-items: center; gap: 6px; font-size: 11.5px; }

.dd-thread-list { margin: 0 0 12px; padding: 0; list-style: none; }
.dd-thread { display: flex; align-items: center; gap: 4px; margin-bottom: 4px; padding-right: 4px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-panel); }
.dd-thread-open { display: flex; align-items: flex-start; gap: 8px; flex: 1 1 auto; min-width: 0; padding: 8px 10px; border: 0; background: none; text-align: left; cursor: pointer; }
.dd-thread-open > svg { flex: 0 0 auto; margin-top: 2px; color: var(--accent-blue); }
.dd-thread-open:hover .dd-thread-title { color: var(--accent-blue); }
.dd-thread-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.dd-thread-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; }
.dd-thread-meta { display: flex; align-items: center; gap: 6px; }
.dd-role { padding: 0 6px; border-radius: 999px; background: var(--bg-hover); color: var(--text-muted); font-size: 10.5px; line-height: 16px; }
.dd-role-reviewer { background: color-mix(in srgb, var(--accent-gold) 18%, transparent); color: var(--accent-gold); }
.dd-role-editor, .dd-role-author { background: color-mix(in srgb, var(--accent-blue) 16%, transparent); color: var(--accent-blue); }
.dd-agents-hint { display: flex; gap: 8px; padding: 10px; border: 1px dashed var(--border); border-radius: 8px; color: var(--text-muted); font-size: 12px; line-height: 1.5; }
.dd-agents-hint > svg { flex: 0 0 auto; margin-top: 2px; }

/* ── Thread panel ───────────────────────────────────────────────────── */
.dd-picker { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.dd-picker .dd-list-scroll { padding-top: 6px; }

/* ── Chat card ──────────────────────────────────────────────────────── */
.dd-card-icon { display: grid; place-items: center; flex: 0 0 auto; width: 24px; height: 24px; border-radius: 6px; background: color-mix(in srgb, var(--accent-blue) 16%, transparent); color: var(--accent-blue); }
.dd-card-meta { display: inline-flex; align-items: center; gap: 6px; }
.dd-card-meta code { color: var(--text-muted); font-size: 11.5px; }

/* ── Narrow workbench ───────────────────────────────────────────────── */
@media (max-width: 900px) {
  .dd-list { flex-basis: 220px; width: 220px; }
  .dd-tree { flex-basis: 180px; width: 180px; }
  .dd-mode-label, .dd-file-meta { display: none; }
}
/* A phone already is the phone width: the preview-width switcher is noise. */
.dd-doc-narrow .dd-html-widths { display: none; }
.dd-doc-narrow .dd-html-toolbar { padding: 2px 8px; }

/* The document keeps its place when the library, review rail or agent changes. */
.dd-workbench { position: relative; container: workbench / inline-size; }
.dd-workbench[data-library-overlay] .dd-list {
  position: absolute; inset: 0 auto 0 0; z-index: 24;
  max-width: 100%; box-shadow: 8px 0 32px #10203524;
}
.dd-workbench[data-panel-layout] .dd-main { container: reader / inline-size; }
.dd-workbench .dd-doc-row { gap: 4px; padding: 9px 10px; }
.dd-workbench .dd-doc-row.on { color: var(--accent-blue); background: color-mix(in srgb, var(--accent-blue) 9%, transparent); border-color: transparent; }
.dd-doc-row-title { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; white-space: normal; overflow-wrap: anywhere; }
.dd-workbench .dd-doc-row-unseen { font-size: 11px; font-weight: 500; }
.dd-doc-meta[hidden] { display: none; }
.dd-focus-action { display: inline-flex; }
.dd-workbench[data-panel-layout] .dd-doc-header { padding: 10px 14px; }
.dd-workbench[data-panel-layout] .dd-doc-title-row { min-height: 30px; gap: 7px; }
.dd-workbench .dd-doc-title-row button.dd-doc-title {
  display: block; min-width: 0; font-weight: 600; font-size: 14px; line-height: 1.35;
  letter-spacing: -.015em; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
}
.dd-root .dd-crumb { padding: 3px 0; white-space: nowrap; background: none; border: 0; color: var(--text-muted); cursor: pointer; }
.dd-crumb::after { content: '/'; margin: 0 4px 0 12px; color: var(--text-dim); }
.dd-crumb:hover { color: var(--accent-blue); }
.dd-workbench .dd-doc-title-row .dd-publish-trigger { background: transparent; border: 0; padding: 6px; color: var(--text-muted); }
.dd-workbench .dd-doc-title-row .dd-publish-trigger:hover { background: var(--bg-hover); }
.dd-workbench .dd-doc-title-row .dd-ask-trigger { border-radius: 7px; font-weight: 550; font-size: 13px; height: 30px; }
.dd-workbench .dd-file-toolbar { height: 39px; padding: 0 12px; gap: 7px; background: var(--bg-base); }
.dd-workbench[data-panel-layout] .dd-file-meta { display: none; }
.dd-workbench .dd-file-name { font-weight: 500; }
.dd-page-tools:empty { display: none; }
.dd-page-tools .dd-html-toolbar { display: flex; padding: 0; background: none; border: none; gap: 5px; }
.dd-page-tools .dd-html-status:empty { display: none; }
.dd-root .dd-review-trigger { display: inline-flex; align-items: center; gap: 5px; background: transparent; border: none; border-radius: 6px; color: var(--accent-blue); cursor: pointer; font-size: 12px; white-space: nowrap; padding: 5px; }
.dd-root .dd-review-trigger:hover { background: var(--bg-hover); }
.dd-review-pop { width: min(300px, 85vw); max-height: 48vh; overflow: auto; }
.dd-review-pop > strong { display: block; padding: 8px; }
.dd-review-pop .dd-history-main { overflow-wrap: anywhere; }
.dd-workbench[data-panel-focus] :is(.dd-doc-title-row > :not(.dd-doc-title, .dd-spacer, .dd-focus-action), .dd-doc-meta, .dd-doc-summary, .dd-tree, .dd-rail, .dd-file-toolbar) { display: none; }
.dd-workbench[data-panel-focus] .dd-focus-action .icon-btn { width: auto; gap: 7px; padding: 0 9px; }
.dd-workbench[data-panel-focus] .dd-focus-action .icon-btn::after { content: 'Exit focus'; position: static; opacity: 1; transform: none; background: none; color: inherit; font-size: 12px; }
@container workbench (max-width: 720px) {
  .dd-workbench[data-panel-layout] .dd-list { position: absolute; inset: 0 auto 0 0; z-index: 24; max-width: 100%; box-shadow: 8px 0 32px #10203524; }
}
@container reader (max-width: 830px) {
  .dd-crumb, .dd-mode-label, .dd-review-trigger span { display: none; }
  .dd-workbench .dd-doc-title-row { gap: 3px; }
}
@container reader (max-width: 600px) {
  .dd-workbench[data-panel-layout] .dd-doc-header { padding: 6px; }
  .dd-workbench[data-panel-layout] .dd-doc-title-row { gap: 2px; flex-wrap: wrap; }
  .dd-workbench .dd-doc-title-row .dd-doc-title { flex: 1 1 110px; }
  .dd-workbench .dd-file-toolbar { padding: 4px 6px; gap: 4px; height: auto; min-height: 36px; flex-wrap: wrap; }
  .dd-workbench .dd-rename-pencil, .dd-workbench .dd-html-widths { display: none; }
  .dd-workbench .dd-file-path { flex: 1 1 40px; }
}
@container reader (max-width: 460px) {
  .dd-workbench:not([data-panel-focus]) .dd-doc-title-row .dd-doc-title { flex: 1 1 calc(100% - 48px); }
  .dd-workbench .dd-doc-title-row > .dd-spacer { flex: 1; }
  .dd-workbench .dd-doc-title-row > .dd-pop-anchor:has(.dd-status-button) { margin-right: auto; }
  .dd-workbench .dd-switcher { padding: 0 4px; }
  .dd-workbench .dd-file-toolbar > .dd-file-icon { display: none; }
}

.dd-workbench[data-panel-focus] :is(.dd-editor-field,.dd-editor-footer,.dd-html-toolbar,.dd-editor-body > .dom-find-bar) { display:none; }
.dd-workbench[data-panel-focus] .dd-editor-preview { flex: 1 1 100%; }
.dd-review-outlet:empty::before { content: 'Open a design doc to see this panel.'; padding: 18px; color: var(--text-muted); }
.dd-linked { padding: 0 18px 10px; }
.dd-linked summary { cursor: pointer; color: var(--accent-blue); font-weight: 550; }
.dd-linked .dd-agents { max-height: 170px; overflow: auto; }
.dd-root .dd-comments-trigger { color: var(--text-muted); background:none; padding:5px 6px; border:none; }
.dd-root .dd-comments-trigger:hover { background:var(--bg-hover); }
.dd-comment-nav { display:flex; align-items:center; gap:4px; padding:0 10px; font-size:12px; color:var(--text-muted); }
.dd-comment-nav span { margin-right:auto; }
.dd-doc-row-unseen::before { content:''; display:block; width:7px; height:7px; border-radius:50%; background:var(--accent-blue); }
.dd-unread-label { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
.dd-root .dd-marker { position:absolute; right:5px; z-index:6; width:22px; height:22px; border-radius:50%; border:1px solid var(--border);
  display:grid; place-items:center; cursor:pointer; background:var(--bg-elevated); color:var(--accent-blue); padding:0; }
.dd-root .dd-marker:hover { background:var(--bg-hover); }
.dd-selection-chip { flex-wrap:wrap; max-width:min(310px, calc(100% - 12px)); width:max-content; left:clamp(min(160px, 50%), var(--selection-x), max(50%, 100% - 160px)); }
.dd-passage-actions { flex-basis:100%; display:flex; flex-wrap:wrap; border-top:1px solid var(--border); background:var(--bg-elevated); }
.dd-root .dd-preview-width { border:0; background:transparent; color:var(--text-muted); font-size:12px; max-width:136px; }
.dd-switcher { max-width: min(200px, 24cqw); }
.dd-switcher span { text-overflow:ellipsis; overflow:hidden; white-space:nowrap; }
@container reader (max-width:600px) {
  .dd-root .dd-preview-width {max-width:90px;}
  .dd-switcher {max-width:100px;}
}

.dd-comment[aria-current] { box-shadow: inset 3px 0 var(--accent-blue); background:var(--bg-hover); }
.dd-suggestion,.dd-checkpoints form {display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:8px 0}
.dd-checkpoints,.dd-turn { border-bottom:1px solid var(--border); padding:8px 5px; font-size:12px; overflow-wrap:anywhere }
.dd-checkpoints summary,.dd-turn summary {cursor:pointer;font-weight:600;padding:5px}
.dd-checkpoints p {color:var(--text-muted);margin:4px}
.dd-turn .dd-history-row {white-space:normal;overflow-wrap:anywhere}
.dd-checkpoints input {flex:1 1 130px;min-width:0}
.dd-review-outlet .dd-rail-toolbar {flex-wrap:wrap}
.dd-review-outlet .dd-segmented {max-width:100%;flex-wrap:wrap}
.dd-review-outlet .dd-rail-pane {height:100%;min-height:0}
.dd-approval {padding:6px 0 0;font-size:12px;color:var(--text-muted)}
.dd-approval button {margin-left:8px}
.dd-suggestion-diff del,.dd-suggestion-diff ins {display:block;padding:8px 12px;white-space:pre-wrap;overflow-wrap:anywhere}
.dd-suggestion-diff del {background:color-mix(in srgb,var(--danger) 12%,transparent)}
.dd-suggestion-diff ins {background:color-mix(in srgb,var(--success) 15%,transparent)}
.dd-page-compare {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:minmax(0,1fr) auto;flex:1;min-height:0;gap:8px;padding:8px}
.dd-page-compare section {display:flex;flex-direction:column;min-height:0;border:1px solid var(--border)}
.dd-page-compare section>strong {font-size:12px;padding:7px 12px}
.dd-page-compare .dd-html-toolbar {display:none}
.dd-page-compare .dd-html-frame {min-height:0}
.dd-page-compare small {grid-column:1/-1;color:var(--text-muted)}
.dd-revision-banner {flex-wrap:wrap}
@container reader (max-width:700px) {
  .dd-page-compare {grid-template-columns:1fr; grid-template-rows:repeat(2,minmax(0,1fr)) auto;}
}
`;
