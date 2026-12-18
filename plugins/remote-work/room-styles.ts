export const roomStyles = `
.rw-rooms{container-type:inline-size;display:flex;flex-direction:column;flex:1;height:100%;min-height:0;overflow:hidden;background:var(--bg-base);color:var(--text-primary);font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;overflow-wrap:anywhere;--tint:color-mix(in srgb,var(--accent-blue) 14%,transparent)}
.rw-rooms *{box-sizing:border-box;min-width:0}
.rw-rooms :is(button,input,textarea){font:inherit;color:inherit;border-radius:7px;border:1px solid var(--border-strong);background:var(--bg-input);padding:6px 9px}
.rw-rooms :is(input:not([type=checkbox]),textarea){width:100%}
.rw-rooms input[type=checkbox]{accent-color:var(--accent-blue);flex:none}
.rw-rooms textarea{resize:vertical;max-height:180px;min-height:48px;background:transparent;border:0}
.rw-rooms :is(button,summary){cursor:pointer;font-size:12px}
.rw-rooms button{background:none;flex-shrink:0;border-color:transparent;font-weight:500}
.rw-rooms button:hover:not(:disabled){background:var(--bg-hover)}
.rw-rooms button:disabled{opacity:.52;cursor:default}
.rw-rooms button:is([aria-pressed=true],[aria-current=true],[aria-expanded=true]){background:var(--tint);color:var(--settings-link)}
.rw-rooms button.rr-primary{background:var(--accent-blue,#2264c5);color:white;padding:6px 14px}
.rw-rooms button.rr-primary:hover:not(:disabled){background:#2558ab}
.rw-rooms :focus-visible{outline:2px solid var(--accent-blue);outline-offset:1px}
.rw-rooms :is(small,time){font-size:12px;color:var(--text-muted)}
.rw-rooms small{display:block}
.rw-rooms :is(h2,h3,p){margin:0}
.rw-rooms h2{font-size:17px;letter-spacing:-.3px}
.rw-rooms h3{margin:18px 0 5px;font-size:14px}
.rw-rooms p{white-space:pre-wrap;margin:4px 0}
.rw-rooms summary{color:var(--text-muted);margin:4px 0 10px}
.rw-rooms :is(.rr-bar,.rr-heading,.rr-line,.rr-person,.rr-message,label){display:flex;align-items:center;gap:8px}
.rw-rooms :is(.rr-bar,.rr-heading,.rr-line){flex-wrap:wrap}
.rw-rooms :is(.rr-bar,.rr-heading){padding:10px 16px;border-bottom:1px solid var(--border);flex:none}
.rw-rooms .rr-bar>span{color:var(--text-muted);font-size:12px}
.rw-rooms :is(.rr-end,.rr-heading>div,.rr-person>div,.rr-line>input){flex:1}
.rw-rooms .rr-body,.rw-rooms .rr-center{display:flex;flex:1;min-height:0;overflow:hidden}
.rw-rooms :is(.rr-main,.rr-feed){display:flex;flex:1;min-height:0;flex-direction:column}
.rw-rooms .rr-list{width:clamp(190px,23%,280px);background:var(--bg-panel,var(--bg-base));padding:12px;border-right:1px solid var(--border);overflow:auto}
.rw-rooms .rr-list .rr-line{margin-bottom:9px}
.rw-rooms .rr-row{display:block;text-align:left;width:100%;padding:10px;font-size:13px;margin-bottom:3px}
.rw-rooms .rr-row small{margin-top:4px}
.rw-rooms .rr-scroll{flex:1;min-height:0;overflow:auto;padding:12px clamp(14px,3cqw,36px)}
.rw-rooms .rr-message,.rw-rooms .rr-person{align-items:flex-start;gap:11px;margin:18px 0}
.rw-rooms .rr-avatar{display:grid;place-items:center;width:30px;height:30px;border-radius:50%;font-size:11px;font-weight:600;background:var(--tint);color:var(--settings-link);flex:none}
.rw-rooms time{margin-left:6px;font-size:11px}
.rw-rooms .rr-agent{border-left:2px solid var(--accent-blue);padding:8px 14px;background:var(--tint);border-radius:0 8px 8px 0}
.rw-rooms .rr-agent b{color:var(--settings-link);font-size:12px}
.rw-rooms .rr-compose{margin:10px 16px 16px;border:1px solid var(--border-strong);padding:8px;background:var(--bg-elevated);border-radius:13px;max-height:50%;overflow:auto}
.rw-rooms .rr-mode{width:110px;max-width:100%}
.rw-rooms .rr-compose textarea{display:block;resize:none;padding:4px 8px}
.rw-rooms .rr-compose:focus-within{border-color:var(--accent-blue)}
.rw-rooms .rr-people{order:1;width:266px;border-left:1px solid var(--border);overflow:auto;padding:12px 16px}
.rw-rooms .rr-people button:not(.rr-primary){color:var(--settings-link)}
.rw-rooms label{margin:14px 0;cursor:pointer}
.rw-rooms .rr-people>.rr-line{margin-bottom:9px}
.rw-rooms .rr-notice{padding:6px 16px;font-size:12px;color:var(--text-muted);background:var(--bg-elevated)}
.rw-rooms .rr-back{display:none}
.rw-rooms .rr-empty{margin:auto;width:min(100%,430px);display:grid;gap:12px;padding:24px;overflow:auto}
.rw-rooms .rr-launch{display:block;width:100%;text-align:left;margin-bottom:10px;background:var(--tint);color:var(--settings-link)}
.rw-rooms .rr-share-form{margin:auto;gap:10px;max-height:100%}
.rw-rooms .rr-share-form label{align-items:stretch;flex-direction:column;gap:5px;margin:5px 0}
.rw-rooms .rr-share-form textarea{border:1px solid var(--border-strong);background:var(--bg-input)}
.rw-rooms .rr-share-form p{color:var(--text-muted)}
.rw-rooms .rr-members,.rw-rooms .rr-stack{display:inline-flex;align-items:center}
.rw-rooms .rr-stack{margin:0 7px}
.rw-rooms .rr-stack span{font-size:10px;position:relative;border-radius:50%;background:var(--bg-elevated);border:2px solid var(--bg-base);margin-left:-6px;width:27px;height:27px;display:grid;place-items:center}
.rw-rooms .rr-stack .rr-online:after{content:'';position:absolute;bottom:-1px;right:0;border-radius:50%;width:6px;height:6px;background:#52ba83;border:1px solid var(--bg-base)}
@container(max-width:420px){.rw-rooms .rr-stack{display:none}.rw-rooms .rr-share-form{padding:12px}}
@container (max-width:880px){.rw-rooms .rr-collapse{display:none}.rw-rooms .rr-people{width:100%;border:0}}
@container (max-width:640px){.rw-rooms .rr-main,.rw-rooms .rr-selected .rr-list{display:none}.rw-rooms .rr-list{width:100%}.rw-rooms .rr-selected .rr-main,.rw-rooms .rr-back{display:flex}.rw-rooms .rr-back{align-self:flex-start;margin:4px 8px}.rw-rooms .rr-compose{margin:8px}.rw-rooms .rr-bar{gap:4px;padding:6px 10px}}
`;
