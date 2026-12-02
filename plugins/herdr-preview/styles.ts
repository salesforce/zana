import { terminalFont } from './terminal-appearance';

export default `
.herdr-live {
  --herdr-canvas:var(--bg-panel,#141517); --herdr-rail:var(--bg-base,#191a1c); --herdr-chrome:var(--bg-elevated,#1d1e20);
  --herdr-hover:var(--bg-hover,#272a2f); --herdr-line:var(--border,#303337);
  --herdr-text:var(--text-primary,#e3e6eb); --herdr-muted:var(--text-muted,#a0a7b1);
  --herdr-blue:var(--settings-link,#9ec4f2); --herdr-selection:color-mix(in srgb,var(--herdr-blue) 10%,var(--herdr-canvas));
  --herdr-mono:${terminalFont};
  --herdr-warning:color-mix(in srgb,var(--accent-gold,#bb9552) 60%,var(--herdr-text));
  container:herdr-panel / inline-size; display:flex; flex:1 1 0; flex-direction:column; min-width:0; min-height:0;
  width:100%;height:100%;overflow:hidden;background:var(--herdr-canvas);color:var(--herdr-text);font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
}
.herdr-live,.herdr-live *{box-sizing:border-box}
.herdr-live :is(h2,h3,p,pre){margin:0}
.herdr-live :is(button,input){font:inherit;color:inherit}
.herdr-live button{appearance:none;border:0;border-radius:0;background:transparent;padding:0;text-transform:none;cursor:pointer}
.herdr-live button:disabled{cursor:default;opacity:.5}
.herdr-live svg{display:block;width:16px;height:16px;flex:none}
.herdr-live :is(button,input,pre):focus-visible{outline:2px solid var(--herdr-blue);outline-offset:-2px}
.herdr-live :is(.page-head,.session-actions,.title,.detail-actions,.pane-actions,.pane-context,.follow-choose,.workbench-link,.search-field,.status-filter){display:flex;align-items:center}
.herdr-live :is(.page-head,.inspector-head){flex:none;gap:8px;min-height:42px;padding:6px 12px;border-bottom:1px solid var(--herdr-line)}
.herdr-live .page-head{background:var(--herdr-rail)}
.herdr-live .title{gap:7px}.herdr-live .page-head :is(h2,h3){font-size:13px;font-weight:600;letter-spacing:-.015em}
.herdr-live .session-actions,.herdr-live .detail-actions{gap:3px;margin-inline-start:auto}
.herdr-live .pane-actions,.herdr-live .pane-context{gap:1px;flex:none;border-inline-start:1px solid var(--herdr-line);padding-inline-start:6px}
.herdr-live .live-toolbar .pane-actions{margin-inline-start:auto}
.herdr-live .live-toolbar .terminal-theme-picker{margin-inline-start:auto}
.herdr-live .live-toolbar .pane-context + .terminal-theme-picker,.herdr-live .live-toolbar .terminal-theme-picker + .live-new{margin-inline-start:0}
.herdr-live .live-toolbar :is(.pane-actions,.pane-context) button{height:30px;min-width:30px;padding:3px 6px}
.herdr-live .live-toolbar [aria-pressed=true]{color:var(--herdr-blue);background:var(--herdr-selection)}
.herdr-live :is(.icon-button,.workbench-link,.follow-choose,.detail-actions button,.primary-action,.empty-action,.workbench-error button){display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:30px;padding:4px 8px;border-radius:5px;color:var(--herdr-muted);font-size:12px;white-space:nowrap}
.herdr-live :is(.icon-button,.detail-actions button){min-width:30px}
.herdr-live :is(.icon-button,.workbench-link,.follow-choose,.detail-actions button,.empty-action,.workbench-error button):hover:enabled{background:var(--herdr-hover);color:var(--herdr-text)}
.herdr-live .primary-action,.herdr-live .detail-actions .open-pane{border:1px solid var(--herdr-line);background:var(--herdr-chrome);color:var(--herdr-text)}
.herdr-live .primary-action:hover:enabled{background:var(--herdr-hover)}
.herdr-live .detail-actions .open-pane{margin-inline-start:3px}
.herdr-live .browser{display:grid;flex:1 1 0;grid-template-columns:clamp(204px,25%,272px) minmax(0,1fr);min-width:0;min-height:0}
.herdr-live .browser-list{container:herdr-list / inline-size;display:flex;flex-direction:column;min-width:0;min-height:0;border-inline-end:1px solid var(--herdr-line);background:var(--herdr-rail)}
.herdr-live .list-tools{display:flex;align-items:center;flex:none;gap:5px;padding:9px 8px 5px}
.herdr-live :is(.search-field,.status-filter,.follow-choose){min-width:0;min-height:30px;gap:6px;padding:0 8px;border:1px solid var(--herdr-line);border-radius:5px;background:var(--herdr-canvas);color:var(--herdr-muted);font-size:12px}
.herdr-live .search-field{flex:1 1 0}.herdr-live .search-field:focus-within{border-color:var(--herdr-blue)}
.herdr-live .search-field input{flex:1;width:100%;min-width:0;height:28px;padding:0;outline:0;border:0;background:transparent;color:var(--herdr-text)}
.herdr-live .filter-active .status-filter{color:var(--herdr-blue);background:var(--herdr-selection)}
.herdr-live .list-scroll{flex:1 1 0;min-height:0;padding:5px 8px 10px;overflow:auto}
.herdr-live .pane-group + .pane-group{margin-top:15px}
.herdr-live .group-heading{margin:0 7px 5px;color:var(--herdr-muted);font-size:11px;font-weight:550;overflow-wrap:anywhere}
.herdr-live .pane-row{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:5px 8px;border-radius:5px;text-align:start}
.herdr-live .pane-row:hover{background:var(--herdr-hover)}.herdr-live .pane-row[aria-pressed=true]{background:var(--herdr-selection)}
.herdr-live .row-copy{display:grid;gap:1px;min-width:0}.herdr-live .row-copy :is(strong,small){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.herdr-live .row-copy strong{font-size:12px;font-weight:550}.herdr-live :is(.row-copy small,.pane-state,.inspector-head p,.read-label){color:var(--herdr-muted);font-size:11px}
.herdr-live .pane-state[data-state=Blocked i]{color:var(--herdr-warning)}
.herdr-live .pane-detail{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0}
.herdr-live .inspector-head{display:flex;align-items:center;min-width:0;flex-wrap:wrap}
.herdr-live .inspector-head > div:first-child{flex:1 1 auto;min-width:0}.herdr-live .inspector-head h3{font-size:13px;overflow-wrap:anywhere}
.herdr-live .pane-map{position:relative;flex:none;width:min(calc(100% - 24px),230px);height:65px;margin:12px 12px 0}
.herdr-live .pane-map button{position:absolute;overflow:hidden;padding:1px}
.herdr-live .pane-map button span{display:flex;align-items:center;justify-content:center;width:100%;height:100%;overflow:hidden;white-space:nowrap;border:1px solid var(--herdr-line);border-radius:3px;background:var(--herdr-rail);font-size:10px;color:var(--herdr-muted)}
.herdr-live .pane-map button[aria-pressed=true] span{border-color:var(--herdr-blue);background:var(--herdr-selection);color:var(--herdr-text)}
.herdr-live .terminal-content{display:flex;flex:1 1 0;min-width:0;min-height:0;overflow:hidden}
.herdr-live .terminal-content pre{flex:1;min-width:0;min-height:0;overflow:auto;padding:12px 14px;font:var(--herdr-output-size,13px)/1.55 var(--herdr-mono);background:var(--herdr-output-background,var(--herdr-canvas));color:var(--herdr-output-foreground,var(--herdr-text));tab-size:4}
.herdr-live .terminal-content :is(pre,.terminal-line)::selection{background:var(--herdr-output-selection,Highlight);color:var(--herdr-output-selection-foreground,HighlightText)}
.herdr-live .terminal-line{display:block;white-space:pre-wrap;overflow-wrap:anywhere}
.herdr-live :is(.empty-state,.loading,.workbench-start){display:grid;flex:1;align-content:center;justify-content:center;justify-items:center;gap:8px;min-height:0;padding:16px;overflow:auto;color:var(--herdr-muted);text-align:center}
.herdr-live .workbench-appearance{display:flex;flex:none;justify-content:flex-end;padding:6px 8px 0}
.herdr-live .workbench-start h2{margin:3px 0;font-size:15px;color:var(--herdr-text);font-weight:600}.herdr-live .workbench-start > div{display:flex;align-items:center;gap:6px}
.herdr-live .workbench-start > svg{width:26px;height:26px}.herdr-live .follow-head .read-label{margin-inline-start:auto}
.herdr-live .project-choose{max-width:min(100%,320px);padding-inline:12px}.herdr-live .workbench-start > p{max-width:36ch}.herdr-live .follow-choose{max-width:65%}.herdr-live .follow-choose span{overflow:hidden;text-overflow:ellipsis}
.herdr-live .workbench-error{display:flex;flex:none;align-items:center;justify-content:space-between;gap:8px;padding:5px 12px;border-bottom:1px solid var(--herdr-line);color:var(--herdr-text);font-size:12px}
.herdr-live .workbench-error span{overflow-wrap:anywhere}.herdr-live .workbench-error button{color:var(--herdr-blue)}
.herdr-live .terminal-theme-picker{position:relative;flex:none}
.herdr-live .terminal-theme-trigger > svg:last-child{display:none}
.herdr-live .terminal-theme-error{position:absolute;z-index:4;inset-block-start:100%;inset-inline-end:0;width:min(220px,75cqi);padding:8px 10px;background:var(--herdr-chrome);color:var(--herdr-text);border:1px solid var(--herdr-line);border-radius:6px;box-shadow:0 3px 8px #0002;font-size:12px;white-space:normal}
.herdr-live .terminal-theme-error button{display:block;padding:3px 0;min-height:0;color:var(--herdr-blue)}
@container herdr-panel (max-width:700px){.herdr-live .terminal-theme-trigger{width:30px;padding-inline:4px}.herdr-live .terminal-theme-trigger > span{display:none}}
@container herdr-list (max-width:240px){.herdr-live .status-filter{width:30px;justify-content:center;padding:0}.herdr-live .status-filter > span,.herdr-live .status-filter > svg:last-child{display:none}}
@container herdr-panel (max-width:700px){.herdr-live .pane-context > button > span{display:none}.herdr-live .live-toolbar .live-picker{flex:0 1 auto;min-width:36px;max-width:36%}.herdr-live .live-toolbar{gap:3px}}
@container herdr-panel (max-width:560px){.herdr-live .browser{display:flex;flex-direction:column}.herdr-live .browser-list{flex:0 1 35%;min-height:100px;max-height:220px;border-inline-end:0;border-bottom:1px solid var(--herdr-line)}.herdr-live .browser[data-empty=true] .browser-list{flex:none;min-height:0}.herdr-live .browser[data-empty=true] .list-scroll{display:none}.herdr-live .page-head{padding-inline:7px}.herdr-live .live-toolbar .live-back span{display:none}.herdr-live .pane-map{height:48px}}
@container herdr-panel (max-width:430px){.herdr-live .live-toolbar{flex-wrap:wrap}.herdr-live .live-toolbar .live-picker{flex:1 1 30%;max-width:44%}.herdr-live .live-toolbar .pane-actions,.herdr-live .live-toolbar .pane-context{padding-inline-start:4px;gap:0}.herdr-live .live-toolbar :is(.pane-actions,.pane-context) button{min-width:26px;padding-inline:4px}.herdr-live .live-toolbar .live-new{font-size:0;gap:0}.herdr-live .live-toolbar .live-new svg{width:16px;height:16px}}
`;
