var s=globalThis.__ZCC_HOST_REACT__;var ga=s.Children,La=s.Component,xa=s.Fragment,Ia=s.StrictMode,Ca=s.Suspense,ha=s.cloneElement,xe=s.createContext,Z=s.createElement,Sa=s.createRef,re=s.forwardRef,Pa=s.isValidElement,wa=s.lazy,ba=s.memo,Aa=s.startTransition,ka=s.useCallback,Ie=s.useContext,Ta=s.useDebugValue,ya=s.useDeferredValue,_=s.useEffect,Ce=s.useId,Ra=s.useImperativeHandle,va=s.useInsertionEffect,he=s.useLayoutEffect,ue=s.useMemo,Ma=s.useReducer,O=s.useRef,v=s.useState,Se=s.useSyncExternalStore,Ba=s.useTransition,Da=s.version;var W=globalThis.__ZCC_HOST_REACT_DOM__;if(W==null)throw new Error("host react-dom is not available");var Pe=W.createPortal,qa=W.flushSync,Oa=W.hydrate,Ea=W.render,Ha=W.unmountComponentAtNode,Ua=W.findDOMNode,Na=W.version;var we=e=>e?.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase();function be(e,a,r=[]){if(a==null)throw new Error("[lucide]: iconNode is required when icon name is used");return{name:we(e),size:24,node:a,...r.length>0?{aliases:r}:{}}}var Ae=e=>{let a="",r=!1;for(let o of e){if(o==="-"||o==="_"||o<=" "){r=a.length>0;continue}a.length===0?a+=o.toLowerCase():a+=r?o.toUpperCase():o,r=!1}return a};var ke=e=>{let a=Ae(e);return a.charAt(0).toUpperCase()+a.slice(1)};var Y=(...e)=>e.filter((a,r,o)=>!!a&&a.trim()!==""&&o.indexOf(a)===r).join(" ").trim();var z={xmlns:"http://www.w3.org/2000/svg",width:24,height:24,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":2,"stroke-linecap":"round","stroke-linejoin":"round"};function ne(e){return e!=null}function Te(e,a={}){let r=a.attributeNames??{},o=m=>r[m]??m,d=e.size??e.width??z.width,f=e.size??e.height??z.height,c=e.aliases?.filter(m=>typeof m=="string"&&m.trim()!=="").map(m=>`lucide-${m}`)??[],h=[...e.name?[`lucide-${e.name}`]:[],...c],p=a.className?.split(" ").filter(Boolean)??[],I=a.includeDefaultClasses===!1?Y(...p):Y("lucide",...h,...p),P=a.absoluteStrokeWidth?Number(a.strokeWidth??z["stroke-width"])*Number(e.size??e.width??z.width)/Number(a.size??a.width??z.width):a.strokeWidth??z["stroke-width"];return["svg",{...Object.entries(z).reduce((m,[S,T])=>(m[o(S)]=T,m),{}),..."color"in a&&a.color&&{[o("stroke")]:a.color},..."size"in a&&ne(a.size)&&{[o("width")]:a.size,[o("height")]:a.size},..."width"in a&&ne(a.width)&&{[o("width")]:a.width},..."height"in a&&ne(a.height)&&{[o("height")]:a.height},[o("stroke-width")]:P,...I&&{[o("class")]:I},[o("viewBox")]:`0 0 ${d} ${f}`,...a.hasA11yProp===!1?{[o("aria-hidden")]:"true"}:{},..."attributes"in a&&a.attributes},e.node.map(m=>{let[S,T,i]=m,M=a.nonScalingStroke?{[o("vector-effect")]:"non-scaling-stroke",...T}:T;return i?[S,M,i]:[S,M]})]}function ye(e,a={}){return Te(e,{...a,attributeNames:{...a.attributeNames,class:"className","stroke-width":"strokeWidth","stroke-linecap":"strokeLinecap","stroke-linejoin":"strokeLinejoin","vector-effect":"vectorEffect"}})}var Re=e=>{for(let a in e)if(a.startsWith("aria-")||a==="role"||a==="title")return!0;return!1};var Ke=xe({});var ve=()=>Ie(Ke);var Me=re(({color:e,size:a,width:r,height:o,strokeWidth:d,absoluteStrokeWidth:f,nonScalingStroke:c,className:h="",children:p,iconNode:I=[],icon:P={node:I,aliases:[],size:24},...k},m)=>{let{size:S=24,strokeWidth:T=2,absoluteStrokeWidth:i=!1,nonScalingStroke:M=!1,color:y="currentColor",className:E=""}=ve()??{},C=!!p||Re(k),[w,D,H=[]]=ye(P,{color:e??y,width:r??a??S,height:o??a??S,strokeWidth:d??T,absoluteStrokeWidth:f??i,nonScalingStroke:c??M,className:Y(E,h),hasA11yProp:C,attributes:k});return Z(w,{ref:m,...D},[...H.map(([R,$])=>Z(R,$)),...Array.isArray(p)?p:[p]])});function K(e,a=[],r=[]){let o=typeof e=="string"?be(e,a,r):e,d=re(({className:f,...c},h)=>Z(Me,{ref:h,icon:o,className:f,...c}));return o.name&&(d.displayName=ke(o.name)),d}var Be={name:"check",size:24,node:[["path",{d:"M20 6 9 17l-5-5",key:"1gmf2c"}]]};Be.node;var ee=K(Be);var De={name:"chevron-down",size:24,node:[["path",{d:"m6 9 6 6 6-6",key:"qrunsl"}]]};De.node;var ae=K(De);var Fe={name:"search",size:24,node:[["path",{d:"m21 21-4.34-4.34",key:"14j7rj"}],["circle",{cx:"11",cy:"11",r:"8",key:"4ej97u"}]]};Fe.node;var te=K(Fe);var oe=null,ie=new Set;function Oe(){ie.forEach(e=>e())}function $e(e){oe!==e&&(oe=e,Oe())}function Je(e){oe===e&&(oe=null,Oe())}function qe(e){return oe===e}function Qe(e){return ie.add(e),()=>ie.delete(e)}function fe(){let e=O(null);e.current||(e.current=Symbol("popover"));let a=e.current;return[Se(Qe,()=>qe(a),()=>!1),d=>{(typeof d=="function"?d(qe(a)):d)?$e(a):Je(a)}]}var Ee=globalThis.__ZCC_HOST_REACT__,le=Ee.Fragment;function u(e,a,r){return Ee.createElement(e,r===void 0?a:{...a,key:r})}var g=u;var Ye=typeof window>"u"?_:he,G=8,ce=4,ea=160,aa=360,ta=.55;function oa(e,a,r){let o=Math.min(Math.max(e.width,r),Math.max(0,a.width-2*G)),d=e.left;d+o>a.width-G&&(d=e.right-o),d<G&&(d=G),d+o>a.width-G&&(d=Math.max(G,a.width-o-G));let f=a.height-e.bottom-G,c=e.top-G,h=f<ea&&c>f,p=Math.max(0,(h?c:f)-ce),I=Math.min(aa,Math.floor(a.height*ta)),P=Math.min(p,I);return h?{left:d,width:o,maxHeight:P,bottom:a.height-e.top+ce}:{left:d,width:o,maxHeight:P,top:e.bottom+ce}}function ra(e,a){if(e.sticky)return!0;let r=a.trim().toLowerCase();return r?`${e.label} ${e.compactLabel??""} ${e.description??""}`.toLowerCase().includes(r):!0}function ua(e,a,r=!0){let o=[],d=[];for(let f of e){if(f.sticky){d.push(f);continue}(!r||ra(f,a))&&o.push(f)}return{items:o,sticky:d}}function He({option:e,previousGroup:a,optionId:r,selected:o,active:d,onHover:f,onSelect:c}){return g("div",{children:[e.group&&e.group!==a&&u("div",{className:"launch-model-picker-group-label",children:e.group}),g("button",{type:"button",id:r,className:`launch-model-picker-option${e.description?" launch-model-picker-option--stacked":""}${e.className?` ${e.className}`:""}${o?" is-selected":""}${d?" is-active":""}${e.tone==="warning"?" is-warning":""}`,role:"option","aria-selected":o,"aria-disabled":e.disabled||void 0,disabled:e.disabled,tabIndex:-1,onMouseEnter:f,onFocus:f,onClick:c,children:[e.content||e.description?g("span",{className:"launch-model-picker-option-copy",children:[e.content??u("span",{children:e.label}),e.description?u("span",{className:"launch-model-picker-option-description",children:e.description}):null]}):u("span",{children:e.label}),o&&u(ee,{size:14,"aria-hidden":"true"})]})]})}function Ue({id:e,ariaLabel:a,value:r,options:o,onChange:d,placeholder:f="Select\u2026",disabled:c,title:h,ariaKeyshortcuts:p,searchable:I=!0,searchPlaceholder:P="Search\u2026",emptyHint:k="No matches",className:m="",triggerClassName:S="launch-model-picker-trigger",triggerTestId:T,triggerProps:i,triggerIcon:M,minWidth:y=200,anchorToParent:E=!1}){let[C,w]=fe(),[D,H]=v(""),[R,$]=v(null),B=O(null),V=O(null),L=O(null),x=O(!1),U=Ce(),[F,q]=v(0),de=o.find(t=>t.value===r),{items:X,sticky:J}=ue(()=>ua(o,D,I),[o,D,I]),b=ue(()=>[...X,...J],[J,X]),N=b[F],Q=t=>`${U}-${t.value}`,se=t=>{!t||t.disabled||B.current?.matches(":disabled")||(B.current?.focus({preventScroll:!0}),d(t.value),w(!1))},ge=t=>{b.length!==0&&q(n=>{for(let l=1;l<=b.length;l+=1){let A=(n+t*l+b.length)%b.length;if(!b[A].disabled)return A}return n})},Xe=t=>{if(t.key==="Tab")B.current?.focus({preventScroll:!0}),w(!1);else if(t.key==="ArrowDown")t.preventDefault(),ge(1);else if(t.key==="ArrowUp")t.preventDefault(),ge(-1);else if(t.key==="Home"){t.preventDefault();let n=b.findIndex(l=>!l.disabled);n>=0&&q(n)}else if(t.key==="End"){t.preventDefault();let n=b.length-1-[...b].reverse().findIndex(l=>!l.disabled);n>=0&&q(n)}else t.key==="Enter"&&(t.preventDefault(),se(N))};Ye(()=>{if(!C||!B.current)return;let t=B.current,n=E&&t.parentElement||t,l=()=>{$(oa(n.getBoundingClientRect(),{width:window.innerWidth,height:window.innerHeight},y))},A=Ze=>{V.current?.contains(Ze.target)||l()};l(),window.addEventListener("resize",l),document.addEventListener("scroll",A,!0);let j=typeof ResizeObserver>"u"?void 0:new ResizeObserver(l);return j?.observe(n),()=>{j?.disconnect(),window.removeEventListener("resize",l),document.removeEventListener("scroll",A,!0)}},[C,E,y]),_(()=>{if(!C)return;let t=l=>{let A=l.target;B.current?.contains(A)||V.current?.contains(A)||w(!1)},n=l=>{l.key==="Escape"&&(V.current?.contains(l.target)&&(l.preventDefault(),l.stopPropagation()),w(!1))};return document.addEventListener("mousedown",t,!0),window.addEventListener("keydown",n,!0),()=>{document.removeEventListener("mousedown",t,!0),window.removeEventListener("keydown",n,!0)}},[C]),_(()=>{if(C){let t=b.findIndex(l=>l.value===r&&!l.disabled),n=b.findIndex(l=>!l.disabled);q(t>=0?t:Math.max(0,n))}else{H("");let t=B.current;x.current&&t&&t.ownerDocument.activeElement===t.ownerDocument.body&&t.focus({preventScroll:!0})}x.current=C},[C,I,r]);let Le=C&&R!==null;return _(()=>{Le&&(I?L.current?.focus({preventScroll:!0}):V.current?.focus({preventScroll:!0}))},[Le,I]),_(()=>{F>=b.length&&q(0)},[F,b.length]),_(()=>{if(!C||!N||N.sticky)return;let t=V.current,n=t?.ownerDocument.getElementById(Q(N));if(!n||!t?.contains(n))return;let l=n.closest(".launch-model-picker-options");if(!l)return;let A=n.getBoundingClientRect(),j=l.getBoundingClientRect();A.bottom>j.bottom?l.scrollTop+=A.bottom-j.bottom:A.top<j.top&&(l.scrollTop-=j.top-A.top)},[F,N,C]),g(le,{children:[g("button",{...i,ref:B,id:e,type:"button",className:`${S} ${m}${de?.tone==="warning"?" is-warning":""}`,disabled:c,title:h,"aria-keyshortcuts":p,onClick:()=>w(t=>!t),onKeyDown:t=>{(t.key==="ArrowDown"||t.key==="ArrowUp")&&(t.preventDefault(),w(!0))},"aria-haspopup":"listbox","aria-expanded":C,"aria-controls":C?U:void 0,"aria-label":a,"data-testid":T??e,children:[M,u("span",{children:de?.compactLabel??de?.label??f}),u(ae,{size:14,"aria-hidden":"true"})]}),C&&Pe(g("div",{ref:V,className:"launch-model-picker-menu launch-model-picker-menu--split",role:"listbox",id:U,tabIndex:-1,"aria-label":a,"aria-activedescendant":N?Q(N):void 0,onKeyDown:Xe,style:R?{left:R.left,width:R.width,maxHeight:R.maxHeight,...R.bottom!=null?{bottom:R.bottom,top:"auto"}:{top:R.top}}:{visibility:"hidden"},children:[I&&g("div",{className:"launch-model-picker-search",children:[u(te,{size:13,"aria-hidden":"true"}),u("input",{ref:L,value:D,onChange:t=>H(t.target.value),placeholder:P,"aria-label":P,"aria-activedescendant":N?Q(N):void 0})]}),g("div",{className:"launch-model-picker-options",children:[X.map((t,n)=>u(He,{option:t,previousGroup:X[n-1]?.group,optionId:Q(t),selected:r===t.value,active:F===n,onHover:()=>q(n),onSelect:()=>se(t)},t.value)),X.length===0&&u("div",{className:"launch-model-picker-hint",children:k})]}),J.length>0&&u("div",{className:"launch-model-picker-footer",children:J.map((t,n)=>{let l=X.length+n;return u(He,{option:t,previousGroup:n===0?void 0:J[n-1]?.group,optionId:Q(t),selected:r===t.value,active:F===l,onHover:()=>q(l),onSelect:()=>se(t)},t.value)})})]}),B.current?.closest('dialog[open], [role="dialog"]')??document.body)]})}function Ne(){return globalThis.__ZCC_PLUGIN_RUNTIME__??{}}function _e(e){throw new Error(`${e} is not available until the host plugin runtime is installed`)}function Ge(e){return{__zccPluginApp:!0,setup:e}}function Ve(){return Ne().useRpc?.()??_e("useRpc")}function We(){return Ne().useComposer?.()??_e("useComposer")}var ze="prompt-library-plugin-styles",pe=`
.pl-trigger-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-panel, var(--bg-surface, transparent));
  color: var(--text-secondary, var(--text-primary));
  padding: 4px 10px;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.pl-trigger-btn:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.06));
  color: var(--text-primary);
  border-color: var(--border-strong, var(--border));
}
.pl-trigger-btn svg {
  flex-shrink: 0;
  color: var(--text-muted);
}
.pl-trigger-btn:hover svg {
  color: var(--accent, currentColor);
}

.pl-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.pl-dialog {
  width: min(680px, 100%);
  max-height: min(640px, 82vh);
  background: var(--bg-panel, var(--bg-elevated, var(--bg, #181818)));
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--text-primary);
}

.pl-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px 12px;
}

.pl-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pl-title-group h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.pl-title-icon {
  color: var(--accent, currentColor);
  display: inline-flex;
}

.pl-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 20px 14px;
  border-bottom: 1px solid var(--border);
}

.pl-select {
  height: 34px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-input, var(--bg-panel, var(--bg, transparent)));
  color: var(--text-primary);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  outline: none;
}
.pl-select:focus {
  border-color: var(--accent);
}

.pl-search-wrap {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  align-items: center;
}

.pl-search-icon {
  position: absolute;
  left: 10px;
  color: var(--text-muted);
  pointer-events: none;
}

.pl-search-input {
  width: 100%;
  height: 34px;
  padding: 0 12px 0 32px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-input, var(--bg-panel, var(--bg, transparent)));
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  outline: none;
}
.pl-search-input::placeholder {
  color: var(--text-muted);
}
.pl-search-input:focus {
  border-color: var(--accent);
}

.pl-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary, var(--text-muted));
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.pl-close-btn:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.06));
  color: var(--text-primary);
}

.pl-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 14px 20px 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pl-alert {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--danger, #ef4444) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger, #ef4444) 35%, transparent);
  color: var(--danger-text, var(--danger, #ef4444));
  font-size: 12.5px;
}

.pl-status {
  margin: 0;
  padding: 6px 0;
  color: var(--text-muted);
  font-size: 12.5px;
}

.pl-empty {
  margin: 28px 0;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
}

.pl-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-surface, var(--bg-panel, var(--bg, transparent)));
  transition: border-color 120ms ease;
}
.pl-card:hover {
  border-color: var(--border-strong, var(--border));
}

.pl-card-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-primary);
  max-height: 160px;
  overflow-y: auto;
}

.pl-card-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.pl-btn-primary,
.pl-btn-secondary,
.pl-btn-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: 6px;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}

.pl-btn-primary {
  background: var(--accent);
  border: 1px solid var(--accent, transparent);
  color: var(--accent-contrast, #fff);
}
.pl-btn-primary:hover {
  filter: brightness(1.08);
}

.pl-btn-secondary {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-secondary, var(--text-primary));
}
.pl-btn-secondary:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.06));
  color: var(--text-primary);
}

.pl-btn-more {
  align-self: center;
  margin-top: 6px;
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-secondary, var(--text-primary));
}
.pl-btn-more:hover:not(:disabled) {
  background: var(--bg-hover, rgba(255, 255, 255, 0.06));
  color: var(--text-primary);
}
.pl-btn-more:disabled {
  opacity: 0.5;
  cursor: default;
}
`;function je({size:e=16}){return g("svg",{width:e,height:e,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":"true",children:[u("path",{d:"M10 2v8l3-3 3 3V2"}),u("path",{d:"M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"})]})}function ia(){if(typeof document>"u")return;let e=document.getElementById(ze);if(e instanceof HTMLStyleElement){e.textContent!==pe&&(e.textContent=pe);return}let a=document.createElement("style");a.id=ze,a.textContent=pe,document.head.appendChild(a)}var me=e=>e.input.filter(a=>a.type==="text").map(a=>a.text).join(`
`);function fa({onClick:e}){return g("button",{type:"button",className:"pl-trigger-btn",onClick:e,children:[u(je,{size:14}),u("span",{children:"Prompt Library"})]})}function ca({row:e,scope:a,onUse:r,onToggleStar:o}){return g("article",{className:"pl-card",children:[u("p",{className:"pl-card-text",children:me(e).slice(0,800)||"Attachments"}),g("div",{className:"pl-card-actions",children:[u("button",{type:"button",className:"pl-btn-primary",onClick:()=>r(e),children:"Use prompt"}),u("button",{type:"button",className:"pl-btn-secondary",onClick:()=>o(e),children:a==="starred"?"Unstar":"Star"})]})]})}function pa({dialogRef:e,scope:a,setScope:r,threadId:o,projectId:d,query:f,setQuery:c,error:h,loading:p,filteredEntries:I,cursor:P,onClose:k,onUse:m,onToggleStar:S,onMore:T}){return u("div",{className:"pl-backdrop",onMouseDown:i=>{i.target===i.currentTarget&&k()},children:g("div",{ref:e,className:"pl-dialog",role:"dialog","aria-modal":"true","aria-label":"Prompt Library",onKeyDown:i=>{if(i.key==="Escape"&&k(),i.key==="Tab"){let M=[...e.current?.querySelectorAll("button:not([disabled]), input, select")??[]],y=M[0],E=M.at(-1);i.shiftKey&&document.activeElement===y?(i.preventDefault(),E?.focus()):!i.shiftKey&&document.activeElement===E&&(i.preventDefault(),y?.focus())}},children:[u("div",{className:"pl-header",children:g("div",{className:"pl-title-group",children:[u("span",{className:"pl-title-icon","aria-hidden":"true",children:u(je,{size:16})}),u("h2",{children:"Prompt Library"})]})}),g("div",{className:"pl-toolbar",children:[u(Ue,{ariaLabel:"Prompt scope",className:"pl-select",value:a,onChange:i=>r(i),searchable:!1,options:[{value:"starred",label:"Starred"},...o?[{value:"thread",label:"Thread"}]:[],...d||o?[{value:"project",label:"Project"}]:[],{value:"all",label:"All"}]}),g("div",{className:"pl-search-wrap",children:[g("svg",{className:"pl-search-icon",width:"14",height:"14",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":"true",children:[u("circle",{cx:"11",cy:"11",r:"8"}),u("path",{d:"m21 21-4.3-4.3"})]}),u("input",{autoFocus:!0,className:"pl-search-input",type:"search","aria-label":"Search prompts",placeholder:"Search prompts\u2026",value:f,onChange:i=>c(i.target.value)})]}),u("button",{type:"button",className:"pl-close-btn",onClick:k,children:"Close"})]}),g("div",{className:"pl-body",children:[h&&u("p",{className:"pl-alert",role:"alert",children:h}),p&&u("p",{className:"pl-status",role:"status",children:"Loading\u2026"}),I.map(i=>u(ca,{row:i,scope:a,onUse:m,onToggleStar:S},i.id)),!p&&!h&&!I.length&&u("p",{className:"pl-empty",children:"No prompts found."}),P&&u("button",{type:"button",className:"pl-btn-more",disabled:p,onClick:T,children:"Load more"})]})]})})}function ma(){let e=We(),a=Ve(),r=O(0),o=O(null),[d,f]=v(!1),[c,h]=v("starred"),[p,I]=v(""),[P,k]=v({scope:"starred",entries:[]}),[m,S]=v(null),[T,i]=v(""),[M,y]=v(!1),E=P.scope===c?P.entries:[],C=L=>k(x=>({...x,entries:L(x.entries)})),w=e.scope,D="threadId"in w?w.threadId:void 0,H="projectId"in w?w.projectId:void 0;_(()=>{if(!d)return;let L=++r.current,x=!1;y(!0),i(""),S(null);let U=setTimeout(()=>{a.call(c==="starred"?"list":"history",{scope:c,threadId:D,projectId:H,query:p}).then(F=>{if(x||L!==r.current)return;let q=F;k({scope:c,entries:q.entries}),S(q.nextCursor??null)}).catch(F=>{x||i(String(F))}).finally(()=>{x||y(!1)})},150);return()=>{x=!0,r.current++,clearTimeout(U)}},[d,c,p,D,H,a]);let R=async()=>{let L=r.current;y(!0);try{let x=await a.call("history",{scope:c,threadId:D,projectId:H,query:p,cursor:m});if(L!==r.current)return;C(U=>[...U,...x.entries]),S(x.nextCursor??null)}catch(x){L===r.current&&i(String(x))}finally{L===r.current&&y(!1)}},$=L=>{e.experimental_replacePrompt?e.experimental_replacePrompt(L.input,L.threadId):e.setText(me(L)),e.focus(),f(!1)},B=L=>{a.call(c==="starred"?"remove":"star",L).then(()=>{c==="starred"&&C(x=>x.filter(U=>U.id!==L.id))}).catch(x=>i(String(x)))},V=E.filter(L=>c!=="starred"||me(L).toLowerCase().includes(p.toLowerCase()));return g(le,{children:[u(fa,{onClick:()=>f(!0)}),d&&u(pa,{dialogRef:o,scope:c,setScope:h,threadId:D,projectId:H,query:p,setQuery:I,error:T,loading:M,filteredEntries:V,cursor:m,onClose:()=>f(!1),onUse:$,onToggleStar:B,onMore:()=>{R()}})]})}var ho=Ge(e=>{ia(),e.composer.customize({id:"library",scopes:["thread","new-thread"],actions:[{id:"open",component:ma}]})});export{je as BookMarkedIcon,pe as PROMPT_LIBRARY_STYLES,ma as PromptLibrary,ze as STYLE_TAG_ID,ho as default,ia as injectStyles};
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
