var h=globalThis.__ZCC_HOST_REACT__;var Ja=h.Children,Qa=h.Component,Ya=h.Fragment,et=h.StrictMode,at=h.Suspense,tt=h.cloneElement,Be=h.createContext,X=h.createElement,ot=h.createRef,ue=h.forwardRef,rt=h.isValidElement,lt=h.lazy,st=h.memo,ut=h.startTransition,ee=h.useCallback,De=h.useContext,dt=h.useDebugValue,nt=h.useDeferredValue,q=h.useEffect,Fe=h.useId,it=h.useImperativeHandle,ft=h.useInsertionEffect,Oe=h.useLayoutEffect,$=h.useMemo,ct=h.useReducer,D=h.useRef,v=h.useState,qe=h.useSyncExternalStore,pt=h.useTransition,mt=h.version;var H=globalThis.__ZCC_HOST_REACT_DOM__;if(H==null)throw new Error("host react-dom is not available");var Ee=H.createPortal,Lt=H.flushSync,xt=H.hydrate,It=H.render,ht=H.unmountComponentAtNode,Ct=H.findDOMNode,St=H.version;var He=e=>e?.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase();function Ne(e,a,o=[]){if(a==null)throw new Error("[lucide]: iconNode is required when icon name is used");return{name:He(e),size:24,node:a,...o.length>0?{aliases:o}:{}}}var Ue=e=>{let a="",o=!1;for(let r of e){if(r==="-"||r==="_"||r<=" "){o=a.length>0;continue}a.length===0?a+=r.toLowerCase():a+=o?r.toUpperCase():r,o=!1}return a};var _e=e=>{let a=Ue(e);return a.charAt(0).toUpperCase()+a.slice(1)};var ae=(...e)=>e.filter((a,o,r)=>!!a&&a.trim()!==""&&r.indexOf(a)===o).join(" ").trim();var N={xmlns:"http://www.w3.org/2000/svg",width:24,height:24,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":2,"stroke-linecap":"round","stroke-linejoin":"round"};function Le(e){return e!=null}function Ge(e,a={}){let o=a.attributeNames??{},r=c=>o[c]??c,s=e.size??e.width??N.width,d=e.size??e.height??N.height,f=e.aliases?.filter(c=>typeof c=="string"&&c.trim()!=="").map(c=>`lucide-${c}`)??[],i=[...e.name?[`lucide-${e.name}`]:[],...f],x=a.className?.split(" ").filter(Boolean)??[],m=a.includeDefaultClasses===!1?ae(...x):ae("lucide",...i,...x),I=a.absoluteStrokeWidth?Number(a.strokeWidth??N["stroke-width"])*Number(e.size??e.width??N.width)/Number(a.size??a.width??N.width):a.strokeWidth??N["stroke-width"];return["svg",{...Object.entries(N).reduce((c,[b,n])=>(c[r(b)]=n,c),{}),..."color"in a&&a.color&&{[r("stroke")]:a.color},..."size"in a&&Le(a.size)&&{[r("width")]:a.size,[r("height")]:a.size},..."width"in a&&Le(a.width)&&{[r("width")]:a.width},..."height"in a&&Le(a.height)&&{[r("height")]:a.height},[r("stroke-width")]:I,...m&&{[r("class")]:m},[r("viewBox")]:`0 0 ${s} ${d}`,...a.hasA11yProp===!1?{[r("aria-hidden")]:"true"}:{},..."attributes"in a&&a.attributes},e.node.map(c=>{let[b,n,p]=c,k=a.nonScalingStroke?{[r("vector-effect")]:"non-scaling-stroke",...n}:n;return p?[b,k,p]:[b,k]})]}function Ve(e,a={}){return Ge(e,{...a,attributeNames:{...a.attributeNames,class:"className","stroke-width":"strokeWidth","stroke-linecap":"strokeLinecap","stroke-linejoin":"strokeLinejoin","vector-effect":"vectorEffect"}})}var ze=e=>{for(let a in e)if(a.startsWith("aria-")||a==="role"||a==="title")return!0;return!1};var La=Be({});var We=()=>De(La);var je=ue(({color:e,size:a,width:o,height:r,strokeWidth:s,absoluteStrokeWidth:d,nonScalingStroke:f,className:i="",children:x,iconNode:m=[],icon:I={node:m,aliases:[],size:24},...g},c)=>{let{size:b=24,strokeWidth:n=2,absoluteStrokeWidth:p=!1,nonScalingStroke:k=!1,color:y="currentColor",className:T=""}=We()??{},w=!!x||ze(g),[B,U,_=[]]=Ve(I,{color:e??y,width:o??a??b,height:r??a??b,strokeWidth:s??n,absoluteStrokeWidth:d??p,nonScalingStroke:f??k,className:ae(T,i),hasA11yProp:w,attributes:g});return X(B,{ref:c,...U},[..._.map(([S,ce])=>X(S,ce)),...Array.isArray(x)?x:[x]])});function Z(e,a=[],o=[]){let r=typeof e=="string"?Ne(e,a,o):e,s=ue(({className:d,...f},i)=>X(je,{ref:i,icon:r,className:d,...f}));return r.name&&(s.displayName=_e(r.name)),s}var Xe={name:"check",size:24,node:[["path",{d:"M20 6 9 17l-5-5",key:"1gmf2c"}]]};Xe.node;var te=Z(Xe);var $e={name:"chevron-down",size:24,node:[["path",{d:"m6 9 6 6 6-6",key:"qrunsl"}]]};$e.node;var oe=Z($e);var Ze={name:"search",size:24,node:[["path",{d:"m21 21-4.34-4.34",key:"14j7rj"}],["circle",{cx:"11",cy:"11",r:"8",key:"4ej97u"}]]};Ze.node;var re=Z(Ze);var le=null,xe=new Set;function Je(){xe.forEach(e=>e())}function xa(e){le!==e&&(le=e,Je())}function Ia(e){le===e&&(le=null,Je())}function Ke(e){return le===e}function ha(e){return xe.add(e),()=>xe.delete(e)}function Ie(){let e=D(null);e.current||(e.current=Symbol("popover"));let a=e.current;return[qe(ha,()=>Ke(a),()=>!1),s=>{(typeof s=="function"?s(Ke(a)):s)?xa(a):Ia(a)}]}var Qe=globalThis.__ZCC_HOST_REACT__,K=Qe.Fragment;function t(e,a,o){return Qe.createElement(e,o===void 0?a:{...a,key:o})}var l=t;var Ca=typeof window>"u"?q:Oe,E=8,he=4,Sa=160,Pa=360,wa=.55;function ba(e,a,o){let r=Math.min(Math.max(e.width,o),Math.max(0,a.width-2*E)),s=e.left;s+r>a.width-E&&(s=e.right-r),s<E&&(s=E),s+r>a.width-E&&(s=Math.max(E,a.width-r-E));let d=a.height-e.bottom-E,f=e.top-E,i=d<Sa&&f>d,x=Math.max(0,(i?f:d)-he),m=Math.min(Pa,Math.floor(a.height*wa)),I=Math.min(x,m);return i?{left:s,width:r,maxHeight:I,bottom:a.height-e.top+he}:{left:s,width:r,maxHeight:I,top:e.bottom+he}}function ka(e,a){if(e.sticky)return!0;let o=a.trim().toLowerCase();return o?`${e.label} ${e.compactLabel??""} ${e.description??""}`.toLowerCase().includes(o):!0}function Aa(e,a,o=!0){let r=[],s=[];for(let d of e){if(d.sticky){s.push(d);continue}(!o||ka(d,a))&&r.push(d)}return{items:r,sticky:s}}function Ye({option:e,previousGroup:a,optionId:o,selected:r,active:s,onHover:d,onSelect:f}){return l("div",{children:[e.group&&e.group!==a&&t("div",{className:"launch-model-picker-group-label",children:e.group}),l("button",{type:"button",id:o,className:`launch-model-picker-option${e.description?" launch-model-picker-option--stacked":""}${e.className?` ${e.className}`:""}${r?" is-selected":""}${s?" is-active":""}${e.tone==="warning"?" is-warning":""}`,role:"option","aria-selected":r,"aria-disabled":e.disabled||void 0,disabled:e.disabled,tabIndex:-1,onMouseEnter:d,onFocus:d,onClick:f,children:[e.content||e.description?l("span",{className:"launch-model-picker-option-copy",children:[e.content??t("span",{children:e.label}),e.description?t("span",{className:"launch-model-picker-option-description",children:e.description}):null]}):t("span",{children:e.label}),r&&t(te,{size:14,"aria-hidden":"true"})]})]})}function ea({id:e,ariaLabel:a,value:o,options:r,onChange:s,placeholder:d="Select\u2026",disabled:f,title:i,ariaKeyshortcuts:x,searchable:m=!0,searchPlaceholder:I="Search\u2026",emptyHint:g="No matches",className:c="",triggerClassName:b="launch-model-picker-trigger",triggerTestId:n,triggerProps:p,triggerIcon:k,minWidth:y=200,anchorToParent:T=!1}){let[w,B]=Ie(),[U,_]=v(""),[S,ce]=v(null),F=D(null),z=D(null),ve=D(null),Te=D(!1),pe=Fe(),[W,G]=v(0),me=r.find(u=>u.value===o),{items:j,sticky:Q}=$(()=>Aa(r,U,m),[r,U,m]),R=$(()=>[...j,...Q],[Q,j]),O=R[W],Y=u=>`${pe}-${u.value}`,ge=u=>{!u||u.disabled||F.current?.matches(":disabled")||(F.current?.focus({preventScroll:!0}),s(u.value),B(!1))},Re=u=>{R.length!==0&&G(C=>{for(let L=1;L<=R.length;L+=1){let M=(C+u*L+R.length)%R.length;if(!R[M].disabled)return M}return C})},ma=u=>{if(u.key==="Tab")F.current?.focus({preventScroll:!0}),B(!1);else if(u.key==="ArrowDown")u.preventDefault(),Re(1);else if(u.key==="ArrowUp")u.preventDefault(),Re(-1);else if(u.key==="Home"){u.preventDefault();let C=R.findIndex(L=>!L.disabled);C>=0&&G(C)}else if(u.key==="End"){u.preventDefault();let C=R.length-1-[...R].reverse().findIndex(L=>!L.disabled);C>=0&&G(C)}else u.key==="Enter"&&(u.preventDefault(),ge(O))};Ca(()=>{if(!w||!F.current)return;let u=F.current,C=T&&u.parentElement||u,L=()=>{ce(ba(C.getBoundingClientRect(),{width:window.innerWidth,height:window.innerHeight},y))},M=ga=>{z.current?.contains(ga.target)||L()};L(),window.addEventListener("resize",L),document.addEventListener("scroll",M,!0);let V=typeof ResizeObserver>"u"?void 0:new ResizeObserver(L);return V?.observe(C),()=>{V?.disconnect(),window.removeEventListener("resize",L),document.removeEventListener("scroll",M,!0)}},[w,T,y]),q(()=>{if(!w)return;let u=L=>{let M=L.target;F.current?.contains(M)||z.current?.contains(M)||B(!1)},C=L=>{L.key==="Escape"&&(z.current?.contains(L.target)&&(L.preventDefault(),L.stopPropagation()),B(!1))};return document.addEventListener("mousedown",u,!0),window.addEventListener("keydown",C,!0),()=>{document.removeEventListener("mousedown",u,!0),window.removeEventListener("keydown",C,!0)}},[w]),q(()=>{if(w){let u=R.findIndex(L=>L.value===o&&!L.disabled),C=R.findIndex(L=>!L.disabled);G(u>=0?u:Math.max(0,C))}else{_("");let u=F.current;Te.current&&u&&u.ownerDocument.activeElement===u.ownerDocument.body&&u.focus({preventScroll:!0})}Te.current=w},[w,m,o]);let Me=w&&S!==null;return q(()=>{Me&&(m?ve.current?.focus({preventScroll:!0}):z.current?.focus({preventScroll:!0}))},[Me,m]),q(()=>{W>=R.length&&G(0)},[W,R.length]),q(()=>{if(!w||!O||O.sticky)return;let u=z.current,C=u?.ownerDocument.getElementById(Y(O));if(!C||!u?.contains(C))return;let L=C.closest(".launch-model-picker-options");if(!L)return;let M=C.getBoundingClientRect(),V=L.getBoundingClientRect();M.bottom>V.bottom?L.scrollTop+=M.bottom-V.bottom:M.top<V.top&&(L.scrollTop-=V.top-M.top)},[W,O,w]),l(K,{children:[l("button",{...p,ref:F,id:e,type:"button",className:`${b} ${c}${me?.tone==="warning"?" is-warning":""}`,disabled:f,title:i,"aria-keyshortcuts":x,onClick:()=>B(u=>!u),onKeyDown:u=>{(u.key==="ArrowDown"||u.key==="ArrowUp")&&(u.preventDefault(),B(!0))},"aria-haspopup":"listbox","aria-expanded":w,"aria-controls":w?pe:void 0,"aria-label":a,"data-testid":n??e,children:[k,t("span",{children:me?.compactLabel??me?.label??d}),t(oe,{size:14,"aria-hidden":"true"})]}),w&&Ee(l("div",{ref:z,className:"launch-model-picker-menu launch-model-picker-menu--split",role:"listbox",id:pe,tabIndex:-1,"aria-label":a,"aria-activedescendant":O?Y(O):void 0,onKeyDown:ma,style:S?{left:S.left,width:S.width,maxHeight:S.maxHeight,...S.bottom!=null?{bottom:S.bottom,top:"auto"}:{top:S.top}}:{visibility:"hidden"},children:[m&&l("div",{className:"launch-model-picker-search",children:[t(re,{size:13,"aria-hidden":"true"}),t("input",{ref:ve,value:U,onChange:u=>_(u.target.value),placeholder:I,"aria-label":I,"aria-activedescendant":O?Y(O):void 0})]}),l("div",{className:"launch-model-picker-options",children:[j.map((u,C)=>t(Ye,{option:u,previousGroup:j[C-1]?.group,optionId:Y(u),selected:o===u.value,active:W===C,onHover:()=>G(C),onSelect:()=>ge(u)},u.value)),j.length===0&&t("div",{className:"launch-model-picker-hint",children:g})]}),Q.length>0&&t("div",{className:"launch-model-picker-footer",children:Q.map((u,C)=>{let L=j.length+C;return t(Ye,{option:u,previousGroup:C===0?void 0:Q[C-1]?.group,optionId:Y(u),selected:o===u.value,active:W===L,onHover:()=>G(L),onSelect:()=>ge(u)},u.value)})})]}),F.current?.closest('dialog[open], [role="dialog"]')??document.body)]})}function Ce(){return globalThis.__ZCC_PLUGIN_RUNTIME__??{}}function aa(e){throw new Error(`${e} is not available until the host plugin runtime is installed`)}function ta(e){return{__zccPluginApp:!0,setup:e}}function oa(){return Ce().useRpc?.()??aa("useRpc")}function Se(e,a){Ce().useRealtime?.(e,a)}function Pe(){return Ce().useZccNavigate?.()??aa("useZccNavigate")}var ra=["B","KB","MB","GB","TB"];function P(e){if(e<1024)return`${e} B`;let a=Math.min(Math.floor(Math.log(e)/Math.log(1024)),ra.length-1);return`${Number((e/1024**a).toFixed(1))} ${ra[a]}`}function de(e,a=Date.now()){let o=Math.round((a-e)/6e4);if(o<1)return"just now";if(o<60)return`${o}m ago`;let r=Math.round(o/60);return r<24?`${r}h ago`:`${Math.round(r/24)}d ago`}function la(e){return e%365===0?e===365?"1 year":`${e/365} years`:e%7===0&&e<=28?e===7?"1 week":`${e/7} weeks`:e===1?"1 day":`${e} days`}function A(e,a,o=`${a}s`){return`${e.toLocaleString("en-US")} ${e===1?a:o}`}function J(e){return e instanceof Error?e.message:String(e)}function sa(e,a){let o=(r,s)=>s===null||r!==null&&s>=r;return o(e.archiveAfterDays,a.archiveAfterDays)&&o(e.clearAfterDays,a.clearAfterDays)&&(!a.clearStorageOnArchive||e.clearStorageOnArchive)}var we=`/*
 * Storage & retention \u2014 plugin-scoped styles. Everything is prefixed \`.sr-\` so
 * it cannot collide with core or another plugin. The panel is a centered
 * reading/configuration surface; colors come from the app's CSS custom
 * properties so light and dark themes both work.
 */

.sr-panel {
  height: 100%;
  overflow-y: auto;
  background: var(--bg-panel);
  color: var(--text-primary);
  font-size: 13px;
}

.sr-page {
  box-sizing: border-box;
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  padding: 20px 20px 40px;
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.sr-page > * {
  min-width: 0;
}

.sr-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sr-muted {
  color: var(--text-muted);
}

.sr-small {
  font-size: 12px;
  line-height: 1.4;
}

.sr-num {
  font-variant-numeric: tabular-nums;
}

/* \u2500\u2500 Headings \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.sr-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.sr-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.sr-heading h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.sr-heading p {
  margin: 2px 0 0;
}

.sr-header {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sr-header-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.sr-header-row p {
  margin: 2px 0 0;
}

/* \u2500\u2500 Cards and rows \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.sr-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
  overflow: hidden;
}

.sr-card-pad {
  padding: 12px 14px;
}

.sr-list > * + * {
  border-top: 1px solid var(--border);
}

.sr-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
}

.sr-row-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sr-row-name {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  word-break: break-word;
}

.sr-row-side {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.sr-row-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
}

.sr-row-block > .sr-row-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.sr-row-block p,
.sr-row p {
  margin: 0;
}

.sr-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 28px 16px;
  text-align: center;
  border: 1px dashed var(--border);
  border-radius: 8px;
}

.sr-empty h2,
.sr-empty p {
  margin: 0;
}

.sr-info {
  display: flex;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-base);
}

.sr-info h2,
.sr-info p {
  margin: 0;
}

.sr-info h2 {
  font-size: 13px;
  font-weight: 500;
  margin-bottom: 2px;
}

/* \u2500\u2500 Controls \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.sr-button {
  font: inherit;
  font-size: 12px;
  padding: 5px 11px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--bg-panel);
  color: var(--text-primary);
  cursor: pointer;
  white-space: nowrap;
}

.sr-button:hover:not(:disabled) {
  background: var(--bg-hover);
}

.sr-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.sr-button:focus-visible,
.sr-link:focus-visible,
.sr-select:focus-visible,
.sr-switch:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.sr-button-danger {
  border-color: var(--danger);
  color: var(--danger);
}

.sr-button-danger:hover:not(:disabled) {
  background: var(--danger);
  color: var(--bg-panel);
}

.sr-link {
  font: inherit;
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.sr-link:hover {
  text-decoration: underline;
}

.sr-link-muted {
  color: var(--text-muted);
  font-size: 12px;
}

.sr-select {
  font: inherit;
  font-size: 12px;
  min-width: 150px;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--bg-input);
  color: var(--text-primary);
}

.sr-select:disabled {
  opacity: 0.5;
}

.sr-switch {
  width: 16px;
  height: 16px;
  margin: 2px 0 0;
  accent-color: var(--accent);
  flex-shrink: 0;
}

.sr-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

/* \u2500\u2500 Status \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.sr-pill {
  display: inline-block;
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-muted);
  white-space: nowrap;
  vertical-align: middle;
}

.sr-size {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-hover);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  white-space: nowrap;
}

.sr-notice {
  margin: 0;
  padding: 8px 12px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-base);
  font-size: 12px;
}

.sr-notice-error,
.sr-error {
  color: var(--danger);
  border-color: var(--danger);
}

.sr-error {
  margin: 0;
  font-size: 12px;
}

.sr-notice-success {
  color: var(--success);
  border-color: var(--success);
}

.sr-confirm {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--danger);
  background: var(--bg-base);
}

.sr-confirm p {
  margin: 0;
}

.sr-confirm-title {
  font-size: 13px;
  font-weight: 500;
}

.sr-review {
  border-color: var(--accent);
}

/* \u2500\u2500 Tables \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.sr-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.sr-table th,
.sr-table td {
  padding: 6px 0 6px 12px;
  text-align: right;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.sr-table th:first-child {
  padding-left: 0;
  text-align: left;
}

.sr-table thead th {
  color: var(--text-muted);
}

.sr-table tbody tr {
  border-top: 1px solid var(--border);
}

.sr-total {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.sr-total p {
  margin: 0;
}

.sr-total-value {
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.sr-facts {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sr-facts p {
  margin: 0;
}

.sr-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
`;var ie="storage",da="sr-plugin-styles",Ba=[7,14,30,60,90,180,365],Da=[7,30,90,180,365],be=5;function Fa(){if(typeof document>"u")return;let e=typeof we=="string"?we:"",a=document.getElementById(da);if(a instanceof HTMLStyleElement){a.textContent=e;return}let o=document.createElement("style");o.id=da,o.textContent=e,document.head.appendChild(o)}Fa();function Oa(){let e=oa();return $(()=>{let a=(o,r=null)=>e.call(o,r);return{state:()=>a("state"),hosts:()=>a("hosts"),scanHost:o=>a("scanHost",{hostId:o}),scanAll:()=>a("scanAll"),preview:o=>a("preview",o),configure:o=>a("configure",o),clearLargeFiles:o=>a("startClearLargeFiles",{hostId:o}),clearArchivedFiles:o=>a("startClearArchivedFiles",{hostId:o}),removeOrphans:o=>a("startRemoveOrphans",{hostId:o}),clearThread:o=>a("clearThread",{threadId:o})}},[e])}function fa(e){let[a,o]=v(!1),[r,s]=v(null),[d,f]=v(null),i=ee(async(m,I)=>{o(!0),s(null);try{let g=await I();return s(g?{kind:"success",text:g}:null),e(),!0}catch(g){return s({kind:"error",text:`${m}: ${J(g)}`}),!1}finally{o(!1)}},[e]),x=ee(async()=>{if(d===null)return;await i(d.failure,async()=>(await d.run(),d.started))&&f(null)},[d,i]);return{busy:a,notice:r,confirmation:d,setConfirmation:f,run:i,confirm:x}}function qa({subPath:e}){let a=Oa(),[o,r]=v(null),[s,d]=v(null),f=D(0),i=D(0),x=ee(I=>{f.current++,r(g=>g===null?null:{...g,state:I})},[]),m=ee(async()=>{let I=f.current,g=++i.current;try{let[c,b]=await Promise.all([a.state(),a.hosts()]);if(g!==i.current)return;r(n=>({state:n!==null&&I!==f.current?n.state:c,hosts:b.hosts})),d(null)}catch(c){g===i.current&&d(J(c))}},[a]);return q(()=>(m(),()=>{i.current++}),[m]),Se("changed",()=>{m()}),Se("policy-changed",()=>{let I=f.current;a.state().then(g=>{I===f.current&&x(g)},g=>d(J(g)))}),t("div",{className:"sr-panel",children:l("div",{className:"sr-page",children:[s!==null&&l("div",{role:"alert",className:"sr-notice sr-notice-error",children:[t("p",{style:{margin:"0 0 8px"},children:s}),t("button",{className:"sr-button",onClick:()=>{m()},children:"Try again"})]}),o===null?s===null&&t("p",{role:"status",className:"sr-muted",children:"Loading storage\u2026"}):e?t(Za,{hostId:e,hosts:o.hosts,api:a,refresh:m},e):t(Ha,{state:o.state,hosts:o.hosts,api:a,refresh:m,updateState:x})]})})}function fe({title:e,description:a,badge:o,action:r}){return l("div",{className:"sr-heading",children:[l("div",{children:[l("h2",{children:[e,o!==void 0&&t("span",{className:"sr-pill",children:o})]}),a!==void 0&&t("p",{className:"sr-muted sr-small",children:a})]}),r]})}function ca({notice:e}){return e===null?null:e.kind==="error"?t("p",{role:"alert",className:"sr-notice sr-notice-error",children:e.text}):t("p",{role:"status",className:"sr-notice sr-notice-success",children:e.text})}function se({actions:e}){let{confirmation:a,busy:o,setConfirmation:r,confirm:s}=e;return a===null?null:l("div",{role:"region","aria-label":"Confirm cleanup",className:"sr-confirm",children:[l("div",{children:[t("p",{className:"sr-confirm-title",children:a.title}),t("p",{className:"sr-muted sr-small",children:a.detail})]}),l("div",{className:"sr-actions",children:[t("button",{className:"sr-button",disabled:o,onClick:()=>r(null),children:"Cancel"}),t("button",{className:"sr-button sr-button-danger",disabled:o,onClick:()=>{s()},children:o?"Working\u2026":a.action})]})]})}function Ea({value:e}){return e>0?t("span",{className:"sr-size",children:P(e)}):null}function pa(e,a,o){return{key:"large-files",title:`Delete ${o.fileCount.toLocaleString("en-US")} large ${o.fileCount===1?"file":"files"} (${P(o.bytes)})?`,detail:`Delete files of ${P(10485760)} or more from ${A(o.threadCount,"archived thread")}. Smaller files and conversation history will be kept. Pinned and running threads are skipped. This cannot be undone.`,action:"Delete large files",failure:"Could not start the large-file cleanup",started:"Large-file cleanup started in the background.",run:()=>e.clearLargeFiles(a)}}function Ha({state:e,hosts:a,api:o,refresh:r,updateState:s}){let d=Pe(),f=fa(r),{busy:i,confirmation:x,setConfirmation:m,run:I}=f,g=a.reduce((p,k)=>k.report===null?p:{threadCount:p.threadCount+k.report.archivedLargeFiles.threadCount,fileCount:p.fileCount+k.report.archivedLargeFiles.fileCount,bytes:p.bytes+k.report.archivedLargeFiles.bytes},{threadCount:0,fileCount:0,bytes:0}),c=a.filter(p=>p.largeFileCleanup.state==="running"),b=g.bytes>=1073741824||c.length>0,n=a.filter(p=>p.scan.state!=="scanning");return l(K,{children:[l("header",{className:"sr-header",children:[t("h1",{className:"sr-title",children:"Storage & retention"}),t("p",{className:"sr-muted sr-small",style:{margin:0},children:"See what threads keep on each machine and decide what ZCC may clean up. Nothing is archived or cleared unless you turn a policy on or confirm a cleanup."})]}),t(ca,{notice:f.notice}),b&&l("div",{className:"sr-card sr-card-pad sr-stack",children:[l("div",{className:"sr-row-top",style:{display:"flex",justifyContent:"space-between",gap:12},children:[l("div",{children:[t("p",{className:"sr-row-name",style:{margin:0},children:g.bytes>=1073741824?`Free up ${P(g.bytes)} from archived threads`:"Large-file cleanup"}),l("p",{className:"sr-muted sr-small",style:{margin:"2px 0 0"},children:[A(g.fileCount,"file")," of ",P(10485760)," or more sit in the thread storage of ",A(g.threadCount,"archived thread"),". Deleting them keeps smaller files and conversation history."]})]}),t("button",{className:"sr-button",disabled:i||g.fileCount===0||c.length>0,onClick:()=>m(pa(o,null,g)),children:"Delete large files"})]}),x?.key==="large-files"&&t(se,{actions:f}),c.map(p=>l("p",{role:"status",className:"sr-muted sr-small",style:{margin:0},children:[p.hostName,": Deleting large files\u2026"]},p.hostId))]}),l("section",{"aria-label":"Machine storage",className:"sr-stack",children:[t(fe,{title:"Machine storage",action:t("button",{className:"sr-button",disabled:i||n.length===0,onClick:()=>{I("Could not start the scan",async()=>{await o.scanAll()})},children:"Scan all"})}),l("div",{className:"sr-card sr-list",children:[a.length===0&&l("div",{className:"sr-row-block",style:{textAlign:"center"},children:[t("p",{className:"sr-row-name",children:"No machines found"}),t("p",{className:"sr-muted sr-small",children:"Connect a machine to inspect its storage."})]}),a.map(p=>t(Na,{host:p,busy:i,onOpen:()=>d.toPluginPanel(ie,{subPath:p.hostId}),onScan:()=>{I("Could not start the scan",async()=>{await o.scanHost(p.hostId)})}},p.hostId))]})]}),t(Ga,{state:e,api:o,updateState:s})]})}function ye(e){return e.activeThreadBytes+e.archivedThreadBytes+e.orphanBytes}function Na({host:e,busy:a,onOpen:o,onScan:r}){let s=e.report,d=e.scan.state==="scanning",f=d?"scanning\u2026":e.scan.state==="failed"?"scan failed":s?`scanned ${de(s.scannedAt)}`:"not scanned",i=s?[`${P(ye(s))} in ${A(s.threadsWithStorageCount,"thread")}`,...s.disk?[`${P(s.disk.freeBytes)} free`]:[]]:[];return l("div",{className:"sr-row",children:[l("div",{className:"sr-row-main",children:[t("p",{className:"sr-row-name",children:t("button",{className:"sr-link",onClick:o,children:e.hostName})}),t("p",{className:"sr-muted sr-small",children:f}),e.scan.state==="failed"&&t("p",{className:"sr-error",children:e.scan.message}),i.length>0&&t("p",{className:"sr-muted sr-small sr-num",children:i.map((x,m)=>l("span",{children:[x,m<i.length-1&&" \xB7 "]},x))})]}),l("div",{className:"sr-row-side",children:[s&&t("span",{className:"sr-num",children:P(ye(s))}),t("button",{className:"sr-button","aria-label":`${s?"Rescan":"Scan"} ${e.hostName}`,disabled:a||d,onClick:r,children:d?"Scanning\u2026":s?"Rescan":"Scan"})]})]})}var Ua=(e,a)=>e.archiveAfterDays===a.archiveAfterDays&&e.clearAfterDays===a.clearAfterDays&&e.clearStorageOnArchive===a.clearStorageOnArchive;function _a(e,a,o){if(e===null)return"Checking what this would affect\u2026";let r=[`With these settings the next hourly check would archive ${A(e.archiveCount,"thread")} and clear the files of ${A(e.clearCount,"archived thread")}.`];return a.clearStorageOnArchive&&!o.clearStorageOnArchive&&r.push("Files of threads you archive from now on would be cleared about 30 seconds after archiving, once an undo is no longer possible."),r.join(" ")}function Ga({state:e,api:a,updateState:o}){let[r,s]=v(null),[d,f]=v(null),[i,x]=v(!1),m=D(0),I=r?.policy??e.policy,g=e.policy.archiveAfterDays!==null||e.policy.clearAfterDays!==null;async function c(p){x(!0),f(null);try{o(await a.configure(p)),m.current++,s(null)}catch(k){f(`Could not save: ${J(k)}`)}finally{x(!1)}}function b(p,k){if(i)return;let y={...I,[p]:k},T=++m.current;if(f(null),Ua(y,e.policy)){s(null);return}if(sa(e.policy,y)){s(null),c(y);return}s({policy:y,preview:null}),a.preview(y).then(w=>{T===m.current&&s({policy:y,preview:w})},w=>{T===m.current&&f(`Could not preview: ${J(w)}`)})}function n(){m.current++,s(null),f(null)}return l("section",{"aria-label":"Automatic retention",className:"sr-stack",children:[t(fe,{title:"Automatic retention",description:"Archive inactive threads and clear the files of old archives, across all projects. Checked hourly. Everything is off until you turn it on.",badge:g?"Checks hourly":"Off"}),l("p",{role:"note",className:"sr-notice",children:[t("strong",{children:"Pinned threads are never archived or cleared."})," Pin the threads you want to keep. Conversation history and uploaded attachments are never removed by these settings."]}),l("div",{className:"sr-card sr-list",children:[t(ia,{label:Va,description:"After this long with no activity.",presets:Ba,value:I.archiveAfterDays,disabled:i,onChange:p=>b("archiveAfterDays",p)}),t(ia,{label:za,description:"After a thread has been archived this long. The thread itself stays.",presets:Da,value:I.clearAfterDays,disabled:i,onChange:p=>b("clearAfterDays",p)}),l("label",{className:"sr-row",children:[l("span",{className:"sr-row-main",children:[t("span",{className:"sr-row-name",children:na}),t("span",{className:"sr-muted sr-small",children:"About 30 seconds after archiving, so an undo still works. Conversations and uploaded attachments are kept. Pinned threads are skipped."})]}),t("input",{type:"checkbox",role:"switch",className:"sr-switch","aria-label":na,checked:I.clearStorageOnArchive,disabled:i,onChange:p=>b("clearStorageOnArchive",p.target.checked)})]}),(e.lastRun!==null||g)&&t("div",{className:"sr-row",children:t("p",{className:"sr-muted sr-small",children:e.lastRun?`Last checked ${de(e.lastRun.ranAt)} \xB7 ${e.lastRun.archivedCount} archived \xB7 ${e.lastRun.clearedCount} cleared${e.lastRun.failedCount?` \xB7 ${e.lastRun.failedCount} failed`:""}`:"The first check runs within the hour."})})]}),r!==null&&l("div",{role:"region","aria-label":"Review retention change",className:"sr-confirm sr-review",children:[t("p",{className:"sr-confirm-title",children:"Review before saving"}),t("p",{className:"sr-muted sr-small",children:_a(r.preview,r.policy,e.policy)}),l("div",{className:"sr-actions",children:[t("button",{className:"sr-button",disabled:i,onClick:n,children:"Cancel"}),t("button",{className:"sr-button",disabled:i||r.preview===null,onClick:()=>{c(r.policy)},children:i?"Saving\u2026":"Save retention settings"})]})]}),d!==null&&t("p",{role:"alert",className:"sr-error",children:d})]})}var Va="Archive inactive threads",za="Clear files of archived threads",na="Clear files when a thread is archived";function ia({label:e,description:a,presets:o,value:r,disabled:s,onChange:d}){let f=r===null||o.includes(r)?o:[...o,r].sort((i,x)=>i-x);return l("div",{className:"sr-row",children:[l("div",{className:"sr-row-main",children:[t("p",{className:"sr-row-name",children:e}),t("p",{className:"sr-muted sr-small",children:a})]}),t(ea,{ariaLabel:e,searchable:f.length>8,className:"sr-select",disabled:s,value:r===null?"never":String(r),onChange:i=>d(i==="never"?null:Number(i)),options:[{value:"never",label:"Never"},...f.map(i=>({value:String(i),label:`After ${la(i)}`}))]})]})}function Wa(e){switch(e.state){case"running":return{kind:"info",text:"Deleting large files in the background\u2026"};case"completed":return{kind:"success",text:`Deleted ${A(e.clearedFiles,"file")} (${P(e.clearedBytes)}).`};case"failed":return{kind:"error",text:`Large-file cleanup failed: ${e.message}`};default:return null}}function ja(e){switch(e.state){case"running":return{kind:"info",text:`Clearing archived files in the background. Cleared ${P(e.clearedBytes)} from ${A(e.clearedThreads,"thread")} so far.`};case"completed":return{kind:"success",text:`Cleared ${P(e.clearedBytes)} from ${A(e.clearedThreads,"archived thread")}.`};case"failed":return{kind:"error",text:`Archived-file cleanup failed: ${e.message}${e.clearedThreads>0?` (cleared ${P(e.clearedBytes)} from ${A(e.clearedThreads,"thread")} first)`:""}`};default:return null}}function Xa(e){switch(e.state){case"running":return{kind:"info",text:"Removing orphaned storage\u2026"};case"completed":return{kind:"success",text:e.message};case"failed":return{kind:"error",text:`Orphan cleanup failed: ${e.message}`};default:return null}}function ke({job:e}){return e===null?null:e.kind==="error"?t("p",{role:"alert",className:"sr-error",children:e.text}):t("p",{role:"status",className:"sr-muted sr-small",children:e.text})}function $a(e){return[{label:"Active threads",count:e.threadsWithStorageCount-e.archivedThreadCount,value:e.activeThreadBytes},{label:"Archived threads",count:e.archivedThreadCount,value:e.archivedThreadBytes},...e.orphanCount>0||e.orphanBytes>0?[{label:"Orphaned",count:e.orphanCount,value:e.orphanBytes}]:[]]}function Za({hostId:e,hosts:a,api:o,refresh:r}){let s=Pe(),d=fa(r),{busy:f,confirmation:i,setConfirmation:x,run:m}=d,[I,g]=v(!1),c=a.find(S=>S.hostId===e)??null,b=t("button",{className:"sr-link sr-link-muted",onClick:()=>s.toPluginPanel(ie),children:"All machines"});if(c===null)return l("header",{className:"sr-header",children:[b,t("p",{className:"sr-muted",children:"This machine is not available."})]});let n=c.report,p=c.scan.state==="scanning",k=c.largeFileCleanup.state==="running"||c.archivedFileCleanup.state==="running"||c.maintenance.state==="running",y=f||k,T=n?.largestThreads??[],w=I?T:T.slice(0,be),B=n?n.hiddenThreads.activeCount+n.hiddenThreads.archivedCount:0,U=n?n.hiddenThreads.activeBytes+n.hiddenThreads.archivedBytes:0,_=p&&t("p",{role:"status",className:"sr-muted sr-small",children:"Scanning in the background. Large directories may take a few minutes."});return l(K,{children:[l("header",{className:"sr-header",children:[b,l("div",{className:"sr-header-row",children:[l("div",{children:[t("h1",{className:"sr-title",children:c.hostName}),t("p",{className:"sr-muted sr-small",children:"Review stored files and free up space on this machine."})]}),t("button",{className:"sr-button",disabled:f||p,onClick:()=>{m("Could not start the scan",async()=>{await o.scanHost(c.hostId)})},children:p?"Scanning\u2026":n?"Rescan machine":"Scan machine"})]})]}),t(ca,{notice:d.notice}),t("aside",{"aria-label":"What is thread storage?",className:"sr-info",children:l("div",{children:[t("h2",{children:"What is thread storage?"}),t("p",{className:"sr-muted sr-small",children:"A place for an agent to keep things that do not belong in the repository, like plans, reports and scratch files. Clearing it removes those files for good. Conversation history and uploaded attachments are kept separately."})]})}),c.scan.state==="failed"&&l("p",{role:"alert",className:"sr-error",children:["Scan failed: ",c.scan.message]}),n===null?l("div",{className:"sr-empty",children:[t("h2",{children:p?"Scanning this machine":"See what is taking up space"}),p?_:t("p",{className:"sr-muted sr-small",children:"Scan this machine to measure thread files and find storage you can clean up. Nothing is removed during a scan."})]}):l(K,{children:[l("section",{"aria-label":"Storage breakdown",className:"sr-card sr-card-pad",children:[l("div",{className:"sr-total",children:[t("p",{children:"Thread storage"}),t("p",{className:"sr-total-value",children:P(ye(n))})]}),l("table",{className:"sr-table",children:[t("caption",{className:"sr-sr-only",children:"Storage by category"}),t("thead",{children:l("tr",{children:[t("th",{scope:"col",children:"Category"}),t("th",{scope:"col",children:"Count"}),t("th",{scope:"col",children:"Size"})]})}),t("tbody",{children:$a(n).map(S=>l("tr",{children:[t("th",{scope:"row",children:S.label}),t("td",{className:"sr-muted",children:S.count.toLocaleString("en-US")}),t("td",{children:P(S.value)})]},S.label))})]}),l("div",{className:"sr-facts sr-muted sr-small",children:[n.disk&&l("p",{className:"sr-num",children:["Disk space: ",P(n.disk.freeBytes)," free of ",P(n.disk.totalBytes)]}),l("p",{title:new Date(n.scannedAt).toLocaleString(),children:["Scanned ",de(n.scannedAt)]}),n.partialCount>0&&l("p",{children:[A(n.partialCount,"folder")," ",n.partialCount===1?"was":"were"," too large to measure completely, so ",n.partialCount===1?"its size is a lower bound":"their sizes are lower bounds","."]}),B>0&&l("p",{children:["Includes ",A(B,"hidden thread")," (",P(U),") that"," ",B===1?"does":"do"," not appear in the thread list."]}),_]})]}),l("section",{"aria-label":"Clean up",className:"sr-stack",children:[t(fe,{title:"Clean up",description:"Each cleanup asks for confirmation first and cannot be undone."}),l("div",{className:"sr-card sr-list",children:[l(Ae,{title:"All files in archived threads",size:n.archivedFiles.bytes,description:`Clear stored files of any size from ${A(n.archivedFiles.threadCount,"archived thread")}. Pinned and running threads are skipped. Conversations and uploaded attachments are kept.`,action:"Clear archived files",disabled:y||n.archivedFiles.threadCount===0,onAction:()=>x({key:"archived-files",title:"Clear all archived thread files?",detail:`Delete ${P(n.archivedFiles.bytes)} of stored files from ${A(n.archivedFiles.threadCount,"archived thread")} on this machine. This includes small files. Conversations and uploaded attachments will be kept. Pinned and running threads are skipped. This cannot be undone.`,action:"Clear archived files",failure:"Could not start the archived-file cleanup",started:"Archived-file cleanup started in the background.",run:()=>o.clearArchivedFiles(c.hostId)}),children:[i?.key==="archived-files"&&t(se,{actions:d}),t(ke,{job:ja(c.archivedFileCleanup)})]}),l(Ae,{title:"Large files in archived threads",size:n.archivedLargeFiles.bytes,description:n.archivedLargeFiles.fileCount>0?`${A(n.archivedLargeFiles.fileCount,"file")} of ${P(10485760)} or more across ${A(n.archivedLargeFiles.threadCount,"archived thread")}. Smaller files and conversation history are kept.`:`No files of ${P(10485760)} or more in archived threads.`,action:"Delete large files",disabled:y||n.archivedLargeFiles.fileCount===0,onAction:()=>x(pa(o,c.hostId,n.archivedLargeFiles)),children:[i?.key==="large-files"&&t(se,{actions:d}),t(ke,{job:Wa(c.largeFileCleanup)})]}),l(Ae,{title:"Orphaned storage",size:n.orphanBytes,description:"Folders in this machine's thread storage that no thread of this ZCC server owns. Only folders older than 10 minutes are removed.",action:"Remove orphans",disabled:y||n.orphanCount===0,onAction:()=>x({key:"orphans",title:`Remove ${P(n.orphanBytes)} of orphaned storage?`,detail:"Delete folders that no thread knows about. Existing threads and their files are kept. If this machine is also used by another ZCC server, check that those folders are not in use there first. This cannot be undone.",action:"Remove orphans",failure:"Could not start the orphan cleanup",started:"Orphan cleanup started in the background.",run:()=>o.removeOrphans(c.hostId)}),children:[i?.key==="orphans"&&t(se,{actions:d}),t(ke,{job:Xa(c.maintenance)})]})]})]}),l("section",{"aria-label":"Threads using the most storage",className:"sr-stack",children:[t(fe,{title:"Threads using the most storage",description:"Clear files permanently removes a stopped thread's stored files, including small ones. Conversation history is kept."}),l("div",{className:"sr-card sr-list",children:[T.length===0&&t("p",{className:"sr-muted sr-small",style:{textAlign:"center",padding:20,margin:0},children:"No thread files found in the last scan."}),w.map(S=>t(Ka,{thread:S,disabled:y||S.running,onOpen:()=>s.toThread(S.threadId),onClear:()=>x({key:`thread:${S.threadId}`,title:`Clear the files of \u201C${S.title}\u201D?`,detail:`Delete ${P(S.sizeBytes)} of stored files, including small ones. Conversation history and uploaded attachments are kept. Conversation history is kept. This cannot be undone.`,action:"Clear files",failure:"Could not clear the thread files",started:`Cleared the files of \u201C${S.title}\u201D.`,run:()=>o.clearThread(S.threadId)}),children:i?.key===`thread:${S.threadId}`&&t(se,{actions:d})},S.threadId)),T.length>be&&t("div",{className:"sr-row",children:t("button",{className:"sr-link sr-link-muted","aria-expanded":I,onClick:()=>g(!I),children:I?"Show fewer":`Show ${T.length-be} more`})})]})]})]})]})}function Ae({title:e,size:a,description:o,action:r,disabled:s,onAction:d,children:f}){return l("div",{className:"sr-row-block",children:[l("div",{className:"sr-row-top",children:[l("div",{className:"sr-row-main",children:[l("p",{className:"sr-row-name",children:[e," ",t(Ea,{value:a})]}),t("p",{className:"sr-muted sr-small",children:o})]}),t("button",{className:"sr-button",disabled:s,onClick:d,children:r})]}),f]})}function Ka({thread:e,disabled:a,onOpen:o,onClear:r,children:s}){let d=[...e.hidden?["hidden"]:[],...e.pinned?["pinned"]:[],...e.running?["running"]:e.archivedAt!==null?["archived"]:[]];return l("div",{className:"sr-row-block",children:[l("div",{className:"sr-row-top",children:[t("div",{className:"sr-row-main",children:l("p",{className:"sr-row-name",children:[t("button",{className:"sr-link",title:e.title,onClick:o,children:e.title})," ",d.map(f=>t("span",{className:"sr-pill",children:f},f))]})}),l("div",{className:"sr-row-side",children:[t("span",{className:"sr-muted sr-small sr-num",children:P(e.sizeBytes)}),t("button",{className:"sr-button","aria-label":`Clear files: ${e.title}`,disabled:a,onClick:r,children:"Clear files"})]})]}),s]})}var sr=ta(e=>{e.slots.navPanel({id:ie,title:"Storage & retention",icon:"DatabaseBackup",path:ie,component:qa})});export{sr as default};
/*! Bundled license information:

lucide-react/dist/esm/shared/src/utils/toKebabCase.mjs:
lucide-react/dist/esm/shared/src/utils/toLucideIconData.mjs:
lucide-react/dist/esm/shared/src/utils/toCamelCase.mjs:
lucide-react/dist/esm/shared/src/utils/toPascalCase.mjs:
lucide-react/dist/esm/shared/src/utils/mergeClasses.mjs:
lucide-react/dist/esm/shared/src/build/defaultAttributes.mjs:
lucide-react/dist/esm/shared/src/build/buildLucideIconNode.mjs:
lucide-react/dist/esm/shared/src/build/buildLucideIconForReact.mjs:
lucide-react/dist/esm/shared/src/utils/hasA11yProp.mjs:
lucide-react/dist/esm/context.mjs:
lucide-react/dist/esm/Icon.mjs:
lucide-react/dist/esm/createLucideIcon.mjs:
lucide-react/dist/esm/icons/check.mjs:
lucide-react/dist/esm/icons/chevron-down.mjs:
lucide-react/dist/esm/icons/search.mjs:
lucide-react/dist/esm/lucide-react.mjs:
  (**
   * @license lucide-react v1.47.0 - ISC
   *
   * This source code is licensed under the ISC license.
   * See the LICENSE file in the root directory of this source tree.
   *)
*/
