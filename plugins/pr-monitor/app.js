var J=globalThis.__ZCC_HOST_REACT__;var Zs=J.Children,Js=J.Component,Ys=J.Fragment,Qs=J.StrictMode,ei=J.Suspense,ai=J.cloneElement,oo=J.createContext,Oa=J.createElement,ti=J.createRef,ht=J.forwardRef,oi=J.isValidElement,ri=J.lazy,ni=J.memo,si=J.startTransition,ae=J.useCallback,ro=J.useContext,ii=J.useDebugValue,li=J.useDeferredValue,$=J.useEffect,xt=J.useId,di=J.useImperativeHandle,ui=J.useInsertionEffect,bt=J.useLayoutEffect,oe=J.useMemo,ci=J.useReducer,Y=J.useRef,u=J.useState,Lt=J.useSyncExternalStore,fi=J.useTransition,pi=J.version;function En(){let e=globalThis.__ZCC_PLUGIN_HOST__;if(!e)throw new Error("plugin host is not available");return e}function Bn(){return globalThis.__ZCC_PLUGIN_RUNTIME__??{}}async function xa(e,t,n){return En().callRpc(e,t,n)}function no(e){return{__zccPluginApp:!0,setup:e}}function It(e,t){Bn().useRealtime?.(e,t)}var so=e=>e?.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase();function io(e,t,n=[]){if(t==null)throw new Error("[lucide]: iconNode is required when icon name is used");return{name:so(e),size:24,node:t,...n.length>0?{aliases:n}:{}}}var lo=e=>{let t="",n=!1;for(let r of e){if(r==="-"||r==="_"||r<=" "){n=t.length>0;continue}t.length===0?t+=r.toLowerCase():t+=n?r.toUpperCase():r,n=!1}return t};var uo=e=>{let t=lo(e);return t.charAt(0).toUpperCase()+t.slice(1)};var ja=(...e)=>e.filter((t,n,r)=>!!t&&t.trim()!==""&&r.indexOf(t)===n).join(" ").trim();var ba={xmlns:"http://www.w3.org/2000/svg",width:24,height:24,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":2,"stroke-linecap":"round","stroke-linejoin":"round"};function Bt(e){return e!=null}function co(e,t={}){let n=t.attributeNames??{},r=L=>n[L]??L,s=e.size??e.width??ba.width,l=e.size??e.height??ba.height,d=e.aliases?.filter(L=>typeof L=="string"&&L.trim()!=="").map(L=>`lucide-${L}`)??[],m=[...e.name?[`lucide-${e.name}`]:[],...d],b=t.className?.split(" ").filter(Boolean)??[],p=t.includeDefaultClasses===!1?ja(...b):ja("lucide",...m,...b),I=t.absoluteStrokeWidth?Number(t.strokeWidth??ba["stroke-width"])*Number(e.size??e.width??ba.width)/Number(t.size??t.width??ba.width):t.strokeWidth??ba["stroke-width"];return["svg",{...Object.entries(ba).reduce((L,[g,y])=>(L[r(g)]=y,L),{}),..."color"in t&&t.color&&{[r("stroke")]:t.color},..."size"in t&&Bt(t.size)&&{[r("width")]:t.size,[r("height")]:t.size},..."width"in t&&Bt(t.width)&&{[r("width")]:t.width},..."height"in t&&Bt(t.height)&&{[r("height")]:t.height},[r("stroke-width")]:I,...p&&{[r("class")]:p},[r("viewBox")]:`0 0 ${s} ${l}`,...t.hasA11yProp===!1?{[r("aria-hidden")]:"true"}:{},..."attributes"in t&&t.attributes},e.node.map(L=>{let[g,y,f]=L,c=t.nonScalingStroke?{[r("vector-effect")]:"non-scaling-stroke",...y}:y;return f?[g,c,f]:[g,c]})]}function fo(e,t={}){return co(e,{...t,attributeNames:{...t.attributeNames,class:"className","stroke-width":"strokeWidth","stroke-linecap":"strokeLinecap","stroke-linejoin":"strokeLinejoin","vector-effect":"vectorEffect"}})}var po=e=>{for(let t in e)if(t.startsWith("aria-")||t==="role"||t==="title")return!0;return!1};var Fn=oo({});var mo=()=>ro(Fn);var go=ht(({color:e,size:t,width:n,height:r,strokeWidth:s,absoluteStrokeWidth:l,nonScalingStroke:d,className:m="",children:b,iconNode:p=[],icon:I={node:p,aliases:[],size:24},...C},L)=>{let{size:g=24,strokeWidth:y=2,absoluteStrokeWidth:f=!1,nonScalingStroke:c=!1,color:v="currentColor",className:D=""}=mo()??{},B=!!b||po(C),[T,H,Z=[]]=fo(I,{color:e??v,width:n??t??g,height:r??t??g,strokeWidth:s??y,absoluteStrokeWidth:l??f,nonScalingStroke:d??c,className:ja(D,m),hasA11yProp:B,attributes:C});return Oa(T,{ref:L,...H},[...Z.map(([E,q])=>Oa(E,q)),...Array.isArray(b)?b:[b]])});function x(e,t=[],n=[]){let r=typeof e=="string"?io(e,t,n):e,s=ht(({className:l,...d},m)=>Oa(go,{ref:m,icon:r,className:l,...d}));return r.name&&(s.displayName=uo(r.name)),s}var ho={name:"arrow-down",size:24,node:[["path",{d:"M12 5v14",key:"s699le"}],["path",{d:"m19 12-7 7-7-7",key:"1idqje"}]]};ho.node;var Va=x(ho);var xo={name:"arrow-left",size:24,node:[["path",{d:"m12 19-7-7 7-7",key:"1l729n"}],["path",{d:"M19 12H5",key:"x3x0zl"}]]};xo.node;var Ha=x(xo);var bo={name:"arrow-up",size:24,node:[["path",{d:"m5 12 7-7 7 7",key:"hav0vg"}],["path",{d:"M12 19V5",key:"x0mq9r"}]]};bo.node;var Wa=x(bo);var Lo={name:"bell-off",size:24,node:[["path",{d:"M10.268 21a2 2 0 0 0 3.464 0",key:"vwvbt9"}],["path",{d:"M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742",key:"178tsu"}],["path",{d:"m2 2 20 20",key:"1ooewy"}],["path",{d:"M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05",key:"1hqiys"}]]};Lo.node;var la=x(Lo);var Io={name:"bell",size:24,node:[["path",{d:"M10.268 21a2 2 0 0 0 3.464 0",key:"vwvbt9"}],["path",{d:"M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326",key:"11g9vi"}]]};Io.node;var qe=x(Io);var Co={name:"book-bookmark",size:24,node:[["path",{d:"M10 2v7.751a.25.25 0 00.407.195l2.28-1.834a.5.5 0 01.627 0l2.28 1.834A.25.25 0 0016 9.751V2",key:"x9x4jl"}],["path",{d:"M4 19.5v-15A2.5 2.5 0 016.5 2H19a1 1 0 011 1v18a1 1 0 01-1 1H6.5a1 1 0 010-5H20",key:"1889un"}]],aliases:["book-marked"]};Co.node;var La=x(Co);var So={name:"building-complex",size:24,node:[["path",{d:"M10 12h4",key:"a56b0p"}],["path",{d:"M10 8h4",key:"1sr2af"}],["path",{d:"M14 21v-3a2 2 0 0 0-4 0v3",key:"1rgiei"}],["path",{d:"M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2",key:"secmi2"}],["path",{d:"M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16",key:"16ra0t"}]],aliases:["building-2"]};So.node;var Ia=x(So);var yo={name:"check",size:24,node:[["path",{d:"M20 6 9 17l-5-5",key:"1gmf2c"}]]};yo.node;var Ee=x(yo);var wo={name:"chevron-down",size:24,node:[["path",{d:"m6 9 6 6 6-6",key:"qrunsl"}]]};wo.node;var da=x(wo);var Po={name:"chevron-right",size:24,node:[["path",{d:"m9 18 6-6-6-6",key:"mthhwq"}]]};Po.node;var ua=x(Po);var vo={name:"circle-alert",size:24,node:[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["line",{x1:"12",x2:"12",y1:"8",y2:"12",key:"1pkeuh"}],["line",{x1:"12",x2:"12.01",y1:"16",y2:"16",key:"4dfq90"}]],aliases:["alert-circle"]};vo.node;var Te=x(vo);var ko={name:"circle-check",size:24,node:[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"m16 9-5.5 5.5L8 12",key:"xofnsj"}]],aliases:["check-circle-2"]};ko.node;var Ce=x(ko);var Ao={name:"circle-dashed",size:24,node:[["path",{d:"M10.1 2.182a10 10 0 0 1 3.8 0",key:"5ilxe3"}],["path",{d:"M13.9 21.818a10 10 0 0 1-3.8 0",key:"11zvb9"}],["path",{d:"M17.609 3.721a10 10 0 0 1 2.69 2.7",key:"1iw5b2"}],["path",{d:"M2.182 13.9a10 10 0 0 1 0-3.8",key:"c0bmvh"}],["path",{d:"M20.279 17.609a10 10 0 0 1-2.7 2.69",key:"1ruxm7"}],["path",{d:"M21.818 10.1a10 10 0 0 1 0 3.8",key:"qkgqxc"}],["path",{d:"M3.721 6.391a10 10 0 0 1 2.7-2.69",key:"1mcia2"}],["path",{d:"M6.391 20.279a10 10 0 0 1-2.69-2.7",key:"1fvljs"}]]};Ao.node;var Xa=x(Ao);var Ro={name:"circle-question-mark",size:24,node:[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3",key:"1u773s"}],["path",{d:"M12 17h.01",key:"p32p05"}]],aliases:["help-circle","circle-help"]};Ro.node;var _e=x(Ro);var To={name:"circle-x",size:24,node:[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"m15 9-6 6",key:"1uzhvr"}],["path",{d:"m9 9 6 6",key:"z0biqf"}]],aliases:["x-circle"]};To.node;var Me=x(To);var Mo={name:"clock",size:24,node:[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"M12 6v6l4 2",key:"mmk7yg"}]]};Mo.node;var ze=x(Mo);var Do={name:"cloud-off",size:24,node:[["path",{d:"M10.94 5.274A7 7 0 0 1 15.71 10h1.79a4.5 4.5 0 0 1 4.222 6.057",key:"1uxyv8"}],["path",{d:"M18.796 18.81A4.5 4.5 0 0 1 17.5 19H9A7 7 0 0 1 5.79 5.78",key:"99tcn7"}],["path",{d:"m2 2 20 20",key:"1ooewy"}]]};Do.node;var Ka=x(Do);var No={name:"columns-3",size:24,node:[["rect",{width:"18",height:"18",x:"3",y:"3",rx:"2",key:"afitv7"}],["path",{d:"M9 3v18",key:"fh3hqa"}],["path",{d:"M15 3v18",key:"14nvp0"}]],aliases:["panels-left-right"]};No.node;var Ca=x(No);var Eo={name:"download",size:24,node:[["path",{d:"M12 15V3",key:"m9g1x1"}],["path",{d:"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",key:"ih7n3h"}],["path",{d:"m7 10 5 5 5-5",key:"brsn70"}]]};Eo.node;var Za=x(Eo);var Bo={name:"ellipsis",size:24,node:[["circle",{cx:"12",cy:"12",r:"1",key:"41hilf"}],["circle",{cx:"19",cy:"12",r:"1",key:"1wjl8i"}],["circle",{cx:"5",cy:"12",r:"1",key:"1pcz8c"}]],aliases:["more-horizontal"]};Bo.node;var Sa=x(Bo);var Fo={name:"external-link",size:24,node:[["path",{d:"M15 3h6v6",key:"1q9fwt"}],["path",{d:"M10 14 21 3",key:"gplh6r"}],["path",{d:"M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",key:"a6xqqp"}]]};Fo.node;var Ue=x(Fo);var Oo={name:"eye-off",size:24,node:[["path",{d:"M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49",key:"ct8e1f"}],["path",{d:"M14.084 14.158a3 3 0 0 1-4.242-4.242",key:"151rxh"}],["path",{d:"M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143",key:"13bj9a"}],["path",{d:"m2 2 20 20",key:"1ooewy"}]]};Oo.node;var Ja=x(Oo);var Ho={name:"eye",size:24,node:[["path",{d:"M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0",key:"1nclc0"}],["circle",{cx:"12",cy:"12",r:"3",key:"1v7zrd"}]]};Ho.node;var Ya=x(Ho);var qo={name:"folder-git-2",size:24,node:[["path",{d:"M18 19a5 5 0 0 1-5-5v8",key:"sz5oeg"}],["path",{d:"M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5",key:"1w6njk"}],["circle",{cx:"13",cy:"12",r:"2",key:"1j92g6"}],["circle",{cx:"20",cy:"19",r:"2",key:"1obnsp"}]]};qo.node;var Qa=x(qo);var _o={name:"folder-search",size:24,node:[["path",{d:"M10.7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v4.1",key:"1bw5m7"}],["path",{d:"m21 21-1.9-1.9",key:"1g2n9r"}],["circle",{cx:"17",cy:"17",r:"3",key:"18b49y"}]]};_o.node;var qa=x(_o);var zo={name:"folder",size:24,node:[["path",{d:"M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",key:"1kt360"}]]};zo.node;var et=x(zo);var Uo={name:"git-branch",size:24,node:[["path",{d:"M15 6a9 9 0 0 0-9 9V3",key:"1cii5b"}],["circle",{cx:"18",cy:"6",r:"3",key:"1h7g24"}],["circle",{cx:"6",cy:"18",r:"3",key:"fqmcym"}]]};Uo.node;var je=x(Uo);var Go={name:"git-merge",size:24,node:[["circle",{cx:"18",cy:"18",r:"3",key:"1xkwt0"}],["circle",{cx:"6",cy:"6",r:"3",key:"1lh9wr"}],["path",{d:"M6 21V9a9 9 0 0 0 9 9",key:"7kw0sc"}]]};Go.node;var ca=x(Go);var $o={name:"git-pull-request-closed",size:24,node:[["path",{d:"m15.5 3.5 5 5",key:"1kmx7t"}],["path",{d:"m15.5 8.5 5-5",key:"saftza"}],["path",{d:"M18 11.62V15",key:"1greaj"}],["path",{d:"M6 9v12",key:"1sc30k"}],["circle",{cx:"18",cy:"18",r:"3",key:"1xkwt0"}],["circle",{cx:"6",cy:"6",r:"3",key:"1lh9wr"}]]};$o.node;var fa=x($o);var jo={name:"git-pull-request-draft",size:24,node:[["circle",{cx:"18",cy:"18",r:"3",key:"1xkwt0"}],["circle",{cx:"6",cy:"6",r:"3",key:"1lh9wr"}],["path",{d:"M18 6V5",key:"1oao2s"}],["path",{d:"M18 11v-1",key:"11c8tz"}],["line",{x1:"6",x2:"6",y1:"9",y2:"21",key:"rroup"}]]};jo.node;var ea=x(jo);var Vo={name:"git-pull-request",size:24,node:[["circle",{cx:"18",cy:"18",r:"3",key:"1xkwt0"}],["circle",{cx:"6",cy:"6",r:"3",key:"1lh9wr"}],["path",{d:"M13 6h3a2 2 0 0 1 2 2v7",key:"1yeb86"}],["line",{x1:"6",x2:"6",y1:"9",y2:"21",key:"rroup"}]]};Vo.node;var Se=x(Vo);var Wo={name:"globe",size:24,node:[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20",key:"13o1zl"}],["path",{d:"M2 12h20",key:"9i4pu4"}]]};Wo.node;var at=x(Wo);var Xo={name:"layout-list",size:24,node:[["rect",{width:"7",height:"7",x:"3",y:"3",rx:"1",key:"1g98yp"}],["rect",{width:"7",height:"7",x:"3",y:"14",rx:"1",key:"1bb6yr"}],["path",{d:"M14 4h7",key:"3xa0d5"}],["path",{d:"M14 9h7",key:"1icrd9"}],["path",{d:"M14 15h7",key:"1mj8o2"}],["path",{d:"M14 20h7",key:"11slyb"}]]};Xo.node;var tt=x(Xo);var Ko={name:"link-2",size:24,node:[["path",{d:"M9 17H7A5 5 0 0 1 7 7h2",key:"8i5ue5"}],["path",{d:"M15 7h2a5 5 0 1 1 0 10h-2",key:"1b9ql8"}],["line",{x1:"8",x2:"16",y1:"12",y2:"12",key:"1jonct"}]]};Ko.node;var Ve=x(Ko);var Zo={name:"loader-circle",size:24,node:[["path",{d:"M21 12a9 9 0 1 1-6.219-8.56",key:"13zald"}]],aliases:["loader-2"]};Zo.node;var K=x(Zo);var Jo={name:"mail-open",size:24,node:[["path",{d:"M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z",key:"1jhwl8"}],["path",{d:"m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10",key:"1qfld7"}]]};Jo.node;var aa=x(Jo);var Yo={name:"mail",size:24,node:[["path",{d:"m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7",key:"132q7q"}],["rect",{x:"2",y:"4",width:"20",height:"16",rx:"2",key:"izxlao"}]]};Yo.node;var pa=x(Yo);var Qo={name:"panel-left-close",size:24,node:[["rect",{width:"18",height:"18",x:"3",y:"3",rx:"2",key:"afitv7"}],["path",{d:"M9 3v18",key:"fh3hqa"}],["path",{d:"m16 15-3-3 3-3",key:"14y99z"}]],aliases:["sidebar-close"]};Qo.node;var ya=x(Qo);var er={name:"pen",size:24,node:[["path",{d:"M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z",key:"1a8usu"}]],aliases:["edit-2"]};er.node;var ta=x(er);var ar={name:"plus",size:24,node:[["path",{d:"M5 12h14",key:"1ays0h"}],["path",{d:"M12 5v14",key:"s699le"}]]};ar.node;var _a=x(ar);var tr={name:"refresh-cw",size:24,node:[["path",{d:"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8",key:"v9h5vc"}],["path",{d:"M21 3v5h-5",key:"1q7to0"}],["path",{d:"M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16",key:"3uifl3"}],["path",{d:"M8 16H3v5",key:"1cv678"}]]};tr.node;var ve=x(tr);var or={name:"search",size:24,node:[["path",{d:"m21 21-4.34-4.34",key:"14j7rj"}],["circle",{cx:"11",cy:"11",r:"8",key:"4ej97u"}]]};or.node;var oa=x(or);var rr={name:"settings",size:24,node:[["path",{d:"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915",key:"1i5ecw"}],["circle",{cx:"12",cy:"12",r:"3",key:"1v7zrd"}]]};rr.node;var ot=x(rr);var nr={name:"shield-alert",size:24,node:[["path",{d:"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",key:"oel41y"}],["path",{d:"M12 8v4",key:"1got3b"}],["path",{d:"M12 16h.01",key:"1drbdi"}]]};nr.node;var rt=x(nr);var sr={name:"sliders-horizontal",size:24,node:[["path",{d:"M10 5H3",key:"1qgfaw"}],["path",{d:"M12 19H3",key:"yhmn1j"}],["path",{d:"M14 3v4",key:"1sua03"}],["path",{d:"M16 17v4",key:"1q0r14"}],["path",{d:"M21 12h-9",key:"1o4lsq"}],["path",{d:"M21 19h-5",key:"1rlt1p"}],["path",{d:"M21 5h-7",key:"1oszz2"}],["path",{d:"M8 10v4",key:"tgpxqk"}],["path",{d:"M8 12H3",key:"a7s4jb"}]]};sr.node;var nt=x(sr);var ir={name:"sparkles",size:24,node:[["path",{d:"M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z",key:"1s2grr"}],["path",{d:"M20 2v4",key:"1rf3ol"}],["path",{d:"M22 4h-4",key:"gwowj6"}],["circle",{cx:"4",cy:"20",r:"2",key:"6kqj1y"}]],aliases:["stars"]};ir.node;var Ge=x(ir);var lr={name:"square-check-big",size:24,node:[["path",{d:"M21 10.656V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.344",key:"2acyp4"}],["path",{d:"m9 11 3 3L22 4",key:"1pflzl"}]],aliases:["check-square"]};lr.node;var wa=x(lr);var dr={name:"star",size:24,node:[["path",{d:"M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z",key:"r04s7s"}]]};dr.node;var Be=x(dr);var ur={name:"trash",size:24,node:[["path",{d:"M10 11v6",key:"nco0om"}],["path",{d:"M14 11v6",key:"outv1u"}],["path",{d:"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6",key:"miytrc"}],["path",{d:"M3 6h18",key:"d0wm0j"}],["path",{d:"M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",key:"e791ji"}]],aliases:["trash-2"]};ur.node;var ce=x(ur);var cr={name:"triangle-alert",size:24,node:[["path",{d:"m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",key:"wmoenq"}],["path",{d:"M12 9v4",key:"juzpu7"}],["path",{d:"M12 17h.01",key:"p32p05"}]],aliases:["alert-triangle"]};cr.node;var We=x(cr);var fr={name:"users",size:24,node:[["path",{d:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",key:"1yyitq"}],["path",{d:"M16 3.128a4 4 0 0 1 0 7.744",key:"16gr8j"}],["path",{d:"M22 21v-2a4 4 0 0 0-3-3.87",key:"kshegd"}],["circle",{cx:"9",cy:"7",r:"4",key:"nufk8"}]]};fr.node;var st=x(fr);var pr={name:"wifi-off",size:24,node:[["path",{d:"M12 20h.01",key:"zekei9"}],["path",{d:"M8.5 16.429a5 5 0 0 1 7 0",key:"1bycff"}],["path",{d:"M5 12.859a10 10 0 0 1 5.17-2.69",key:"1dl1wf"}],["path",{d:"M19 12.859a10 10 0 0 0-2.007-1.523",key:"4k23kn"}],["path",{d:"M2 8.82a15 15 0 0 1 4.177-2.643",key:"1grhjp"}],["path",{d:"M22 8.82a15 15 0 0 0-11.288-3.764",key:"z3jwby"}],["path",{d:"m2 2 20 20",key:"1ooewy"}]]};pr.node;var it=x(pr);var mr={name:"wifi",size:24,node:[["path",{d:"M12 20h.01",key:"zekei9"}],["path",{d:"M2 8.82a15 15 0 0 1 20 0",key:"dnpr2z"}],["path",{d:"M5 12.859a10 10 0 0 1 14 0",key:"1x1e6c"}],["path",{d:"M8.5 16.429a5 5 0 0 1 7 0",key:"1bycff"}]]};mr.node;var Ma=x(mr);var gr={name:"wrench",size:24,node:[["path",{d:"M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z",key:"1ngwbx"}]]};gr.node;var lt=x(gr);var hr={name:"x",size:24,node:[["path",{d:"M18 6 6 18",key:"1bl5f8"}],["path",{d:"m6 6 12 12",key:"d8bk6v"}]]};hr.node;var Xe=x(hr);var ut={fast:{id:"fast",label:"Fast",warnHours:1,dangerHours:2},standard:{id:"standard",label:"Standard",warnHours:4,dangerHours:6},"long-running":{id:"long-running",label:"Long-running",warnHours:12,dangerHours:24}},Ct="standard",dt={fast:{id:"fast",label:"Fast",warnDays:1,dangerDays:2},standard:{id:"standard",label:"Standard",warnDays:3,dangerDays:5},"long-running":{id:"long-running",label:"Long-running",warnDays:7,dangerDays:14}},St="standard";function On(e){let t=e?.buildTisPreset??e?.tisPreset;return t&&t in ut?t:Ct}function xr(e,t){let n=(e??"").toLowerCase();return n?(t??[]).find(r=>`${r.owner}/${r.repo}`.toLowerCase()===n):void 0}function ct(e,t,n,r){let s=xr(e,t);if(s){let l=ut[On(s)];return{warnHours:l.warnHours,dangerHours:l.dangerHours}}return{warnHours:n,dangerHours:r}}function Ft(e,t,n,r){let s=xr(e,t);if(s){let l=s.reviewTisPreset&&s.reviewTisPreset in dt?s.reviewTisPreset:St,d=dt[l];return{warnDays:d.warnDays,dangerDays:d.dangerDays}}return{warnDays:n,dangerDays:r}}var br={disconnectedHosts:[],outageHosts:[],remoteGone:[],keptGone:[]},Ot="organizations",Da={pollIntervalMinutes:15,notifyOnChange:!0,badgeMode:"total",watchedRepos:[],watchedPeople:[],relevanceModes:{authored:!0,reviewRequested:!0,involved:!0},autoDiscover:!1,discoverHosts:void 0,tisWarnHours:4,tisDangerHours:6,reviewWarnDays:3,reviewDangerDays:5,gusLocatorBaseUrl:void 0,settingsActiveNav:Ot,organizations:[],repositories:[],orgDiscovered:!1,authorDiscovered:!1,notifyInApp:!0,sendToInbox:!1,autoSyncEnabled:!0},De="monitoredCount",de="monitoredPrs",Na="settings",ft="prefetch:orgs",Ht="prefetch:repos",qt="prefetch:author",Hn=/^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/(\d+)(?:[/?#].*)?$/i;function _t(e){let t=Hn.exec(e);if(!t)throw new Error(`Not a GitHub PR URL: ${e}`);return t[1]}var qn={failed:7,conflict:6,yellow:5,"review-required":4,pending:3,integrating:2,green:1,"closed-abandoned":0,"closed-merged":0};function zt(e){return qn[e]}var _n={conflict:1,failed:2,yellow:3,"review-required":4,pending:5,integrating:6,green:7,"closed-merged":8,"closed-abandoned":9};function Ut(e){return _n[e]}var zn=/\bW-\d{8}\b/i;function Pa(e,t,n){for(let r of[e,t,n]){if(typeof r!="string"||!r)continue;let s=zn.exec(r);if(s)return s[0].toUpperCase()}}function yt(e,t){if(!e||!t||!/^W-\d{8}$/i.test(e))return null;let n;try{n=new URL(t)}catch{return null}return n.protocol!=="http:"&&n.protocol!=="https:"?null:`${t.replace(/\/+$/,"")}/${encodeURIComponent(e.toUpperCase())}`}var Un=Symbol.for("react.portal");function va(e,t){return{$$typeof:Un,key:null,children:e,containerInfo:t,implementation:null}}var Lr=globalThis.__ZCC_HOST_REACT__,te=Lr.Fragment;function a(e,t,n){return Lr.createElement(e,n===void 0?t:{...t,key:n})}var o=a;function pe({title:e,icon:t,onClose:n,busy:r=!1,children:s,footer:l,wide:d=!1,className:m="",titleId:b,closeLabel:p="Close",backdropTestId:I}){let C=xt(),L=b??C,g=Y(null),y=Y(typeof document>"u"?null:document.activeElement),f=Y({onClose:n,busy:r});f.current={onClose:n,busy:r},$(()=>{let v=y.current,D=g.current;D.focus();let B=T=>{if(T.defaultPrevented)return;let H=document.querySelectorAll(".prm-modal");if(H[H.length-1]===D){if(T.key==="Escape")T.preventDefault(),f.current.busy||f.current.onClose();else if(T.key==="Tab"){let Z=Array.from(D.querySelectorAll("button, [href], input, select, textarea, [tabindex]")).filter(j=>j.tabIndex>=0&&!j.matches(":disabled")&&!j.closest("[hidden], [inert]")&&getComputedStyle(j).display!=="none"&&getComputedStyle(j).visibility!=="hidden"),E=Z[0],q=Z[Z.length-1];E?T.shiftKey&&(document.activeElement===E||document.activeElement===D)?(T.preventDefault(),q.focus()):!T.shiftKey&&(document.activeElement===q||document.activeElement===D)&&(T.preventDefault(),E.focus()):(T.preventDefault(),D.focus())}}};return window.addEventListener("keydown",B),()=>{window.removeEventListener("keydown",B),v?.isConnected&&v.focus()}},[]);let c=a("div",{className:"modal-backdrop prm-modal-backdrop","data-testid":I,onClick:v=>{v.target===v.currentTarget&&!r&&n()},children:o("div",{ref:g,tabIndex:-1,role:"dialog","aria-modal":"true","aria-labelledby":L,className:`modal prm-modal${d?" prm-modal--wide":""} ${m}`,children:[o("header",{className:"prm-modal-header",children:[o("h3",{id:L,children:[t&&a("span",{className:"prm-modal-icon","aria-hidden":!0,children:t}),e]}),a("button",{type:"button",className:"prm-row-icon-btn",onClick:n,disabled:r,title:"Close","aria-label":p,children:a(Xe,{size:16,"aria-hidden":!0})})]}),s,l]})});return typeof document>"u"?c:va(c,document.body)}var ka=globalThis.__ZCC_HOST_REACT_DOM__;if(ka==null)throw new Error("host react-dom is not available");var Ir=ka.createPortal,Ec=ka.flushSync,Bc=ka.hydrate,Fc=ka.render,Oc=ka.unmountComponentAtNode,Hc=ka.findDOMNode,qc=ka.version;var pt=null,Gt=new Set;function Sr(){Gt.forEach(e=>e())}function Gn(e){pt!==e&&(pt=e,Sr())}function $n(e){pt===e&&(pt=null,Sr())}function Cr(e){return pt===e}function jn(e){return Gt.add(e),()=>Gt.delete(e)}function $t(){let e=Y(null);e.current||(e.current=Symbol("popover"));let t=e.current;return[Lt(jn,()=>Cr(t),()=>!1),s=>{(typeof s=="function"?s(Cr(t)):s)?Gn(t):$n(t)}]}var Vn=typeof window>"u"?$:bt,ma=8,jt=4,Wn=160,Xn=360,Kn=.55;function Zn(e,t,n){let r=Math.min(Math.max(e.width,n),Math.max(0,t.width-2*ma)),s=e.left;s+r>t.width-ma&&(s=e.right-r),s<ma&&(s=ma),s+r>t.width-ma&&(s=Math.max(ma,t.width-r-ma));let l=t.height-e.bottom-ma,d=e.top-ma,m=l<Wn&&d>l,b=Math.max(0,(m?d:l)-jt),p=Math.min(Xn,Math.floor(t.height*Kn)),I=Math.min(b,p);return m?{left:s,width:r,maxHeight:I,bottom:t.height-e.top+jt}:{left:s,width:r,maxHeight:I,top:e.bottom+jt}}function Jn(e,t){if(e.sticky)return!0;let n=t.trim().toLowerCase();return n?`${e.label} ${e.compactLabel??""} ${e.description??""}`.toLowerCase().includes(n):!0}function Yn(e,t,n=!0){let r=[],s=[];for(let l of e){if(l.sticky){s.push(l);continue}(!n||Jn(l,t))&&r.push(l)}return{items:r,sticky:s}}function yr({option:e,previousGroup:t,optionId:n,selected:r,active:s,onHover:l,onSelect:d}){return o("div",{children:[e.group&&e.group!==t&&a("div",{className:"launch-model-picker-group-label",children:e.group}),o("button",{type:"button",id:n,className:`launch-model-picker-option${e.description?" launch-model-picker-option--stacked":""}${e.className?` ${e.className}`:""}${r?" is-selected":""}${s?" is-active":""}${e.tone==="warning"?" is-warning":""}`,role:"option","aria-selected":r,"aria-disabled":e.disabled||void 0,disabled:e.disabled,tabIndex:-1,onMouseEnter:l,onFocus:l,onClick:d,children:[e.content||e.description?o("span",{className:"launch-model-picker-option-copy",children:[e.content??a("span",{children:e.label}),e.description?a("span",{className:"launch-model-picker-option-description",children:e.description}):null]}):a("span",{children:e.label}),r&&a(Ee,{size:14,"aria-hidden":"true"})]})]})}function ke({id:e,ariaLabel:t,value:n,options:r,onChange:s,placeholder:l="Select\u2026",disabled:d,title:m,ariaKeyshortcuts:b,searchable:p=!0,searchPlaceholder:I="Search\u2026",emptyHint:C="No matches",className:L="",triggerClassName:g="launch-model-picker-trigger",triggerTestId:y,triggerProps:f,triggerIcon:c,minWidth:v=200,anchorToParent:D=!1}){let[B,T]=$t(),[H,Z]=u(""),[E,q]=u(null),j=Y(null),w=Y(null),z=Y(null),X=Y(!1),V=xt(),[A,Q]=u(0),se=r.find(P=>P.value===n),{items:F,sticky:me}=oe(()=>Yn(r,H,p),[r,H,p]),re=oe(()=>[...F,...me],[me,F]),M=re[A],_=P=>`${V}-${P.value}`,N=P=>{!P||P.disabled||j.current?.matches(":disabled")||(j.current?.focus({preventScroll:!0}),s(P.value),T(!1))},ee=P=>{re.length!==0&&Q(U=>{for(let G=1;G<=re.length;G+=1){let W=(U+P*G+re.length)%re.length;if(!re[W].disabled)return W}return U})},fe=P=>{if(P.key==="Tab")j.current?.focus({preventScroll:!0}),T(!1);else if(P.key==="ArrowDown")P.preventDefault(),ee(1);else if(P.key==="ArrowUp")P.preventDefault(),ee(-1);else if(P.key==="Home"){P.preventDefault();let U=re.findIndex(G=>!G.disabled);U>=0&&Q(U)}else if(P.key==="End"){P.preventDefault();let U=re.length-1-[...re].reverse().findIndex(G=>!G.disabled);U>=0&&Q(U)}else P.key==="Enter"&&(P.preventDefault(),N(M))};Vn(()=>{if(!B||!j.current)return;let P=j.current,U=D&&P.parentElement||P,G=()=>{q(Zn(U.getBoundingClientRect(),{width:window.innerWidth,height:window.innerHeight},v))},W=Je=>{w.current?.contains(Je.target)||G()};G(),window.addEventListener("resize",G),document.addEventListener("scroll",W,!0);let be=typeof ResizeObserver>"u"?void 0:new ResizeObserver(G);return be?.observe(U),()=>{be?.disconnect(),window.removeEventListener("resize",G),document.removeEventListener("scroll",W,!0)}},[B,D,v]),$(()=>{if(!B)return;let P=G=>{let W=G.target;j.current?.contains(W)||w.current?.contains(W)||T(!1)},U=G=>{G.key==="Escape"&&(w.current?.contains(G.target)&&(G.preventDefault(),G.stopPropagation()),T(!1))};return document.addEventListener("mousedown",P,!0),window.addEventListener("keydown",U,!0),()=>{document.removeEventListener("mousedown",P,!0),window.removeEventListener("keydown",U,!0)}},[B]),$(()=>{if(B){let P=re.findIndex(G=>G.value===n&&!G.disabled),U=re.findIndex(G=>!G.disabled);Q(P>=0?P:Math.max(0,U))}else{Z("");let P=j.current;X.current&&P&&P.ownerDocument.activeElement===P.ownerDocument.body&&P.focus({preventScroll:!0})}X.current=B},[B,p,n]);let xe=B&&E!==null;return $(()=>{xe&&(p?z.current?.focus({preventScroll:!0}):w.current?.focus({preventScroll:!0}))},[xe,p]),$(()=>{A>=re.length&&Q(0)},[A,re.length]),$(()=>{if(!B||!M||M.sticky)return;let P=w.current,U=P?.ownerDocument.getElementById(_(M));if(!U||!P?.contains(U))return;let G=U.closest(".launch-model-picker-options");if(!G)return;let W=U.getBoundingClientRect(),be=G.getBoundingClientRect();W.bottom>be.bottom?G.scrollTop+=W.bottom-be.bottom:W.top<be.top&&(G.scrollTop-=be.top-W.top)},[A,M,B]),o(te,{children:[o("button",{...f,ref:j,id:e,type:"button",className:`${g} ${L}${se?.tone==="warning"?" is-warning":""}`,disabled:d,title:m,"aria-keyshortcuts":b,onClick:()=>T(P=>!P),onKeyDown:P=>{(P.key==="ArrowDown"||P.key==="ArrowUp")&&(P.preventDefault(),T(!0))},"aria-haspopup":"listbox","aria-expanded":B,"aria-controls":B?V:void 0,"aria-label":t,"data-testid":y??e,children:[c,a("span",{children:se?.compactLabel??se?.label??l}),a(da,{size:14,"aria-hidden":"true"})]}),B&&Ir(o("div",{ref:w,className:"launch-model-picker-menu launch-model-picker-menu--split",role:"listbox",id:V,tabIndex:-1,"aria-label":t,"aria-activedescendant":M?_(M):void 0,onKeyDown:fe,style:E?{left:E.left,width:E.width,maxHeight:E.maxHeight,...E.bottom!=null?{bottom:E.bottom,top:"auto"}:{top:E.top}}:{visibility:"hidden"},children:[p&&o("div",{className:"launch-model-picker-search",children:[a(oa,{size:13,"aria-hidden":"true"}),a("input",{ref:z,value:H,onChange:P=>Z(P.target.value),placeholder:I,"aria-label":I,"aria-activedescendant":M?_(M):void 0})]}),o("div",{className:"launch-model-picker-options",children:[F.map((P,U)=>a(yr,{option:P,previousGroup:F[U-1]?.group,optionId:_(P),selected:n===P.value,active:A===U,onHover:()=>Q(U),onSelect:()=>N(P)},P.value)),F.length===0&&a("div",{className:"launch-model-picker-hint",children:C})]}),me.length>0&&a("div",{className:"launch-model-picker-footer",children:me.map((P,U)=>{let G=F.length+U;return a(yr,{option:P,previousGroup:U===0?void 0:me[U-1]?.group,optionId:_(P),selected:n===P.value,active:A===G,onHover:()=>Q(G),onSelect:()=>N(P)},P.value)})})]}),j.current?.closest('dialog[open], [role="dialog"]')??document.body)]})}function Fe(e){let t=Date.now(),n=Math.max(0,t-e),r=Math.floor(n/1e3);if(r<60)return"just now";let s=Math.floor(r/60);if(s<60)return`${s}m ago`;let l=Math.floor(s/60);if(l<24)return`${l}h ago`;let d=Math.floor(l/24);if(d===1)return"yesterday";if(d<30)return`${d}d ago`;let m=Math.floor(d/30);return m<12?`${m}mo ago`:`${Math.floor(m/12)}y ago`}var Qn={pending:"Pending",failed:"Failing",conflict:"Merge conflict",yellow:"Merge blocked","review-required":"Review required",integrating:"Merging",green:"All checks passing","closed-merged":"Merged","closed-abandoned":"Closed"};function ye(e){return Qn[e]}function wr(e){return e.endsWith(".salesforce.com")?e.slice(0,-15):e}function wt(e){let t=0,n=0,r=0;for(let s of e){let l=s.state.toUpperCase();l==="SUCCESS"||l==="PASS"||l==="PASSED"?t++:l==="FAILURE"||l==="FAILED"||l==="ERROR"||l==="CANCELLED"?n++:r++}return{pass:t,fail:n,pending:r}}var es={SUCCESS:"pass",PASS:"pass",PASSED:"pass",FAILURE:"fail",FAILED:"fail",ERROR:"fail",CANCELLED:"fail"};function Pr(e){return es[e.toUpperCase()]??"pending"}function za(e){return{label:ye(e),className:`prm-status-pill--${e}`}}var Ke=4,Ze=6,Ea=3,Ba=5;function Aa(e){if(!e)return"";let t=Math.max(0,Date.now()-e),n=Math.floor(t/(1e3*60));if(n<60)return`${n}m`;let r=Math.floor(n/60);return r<24?`${r}h`:`${Math.floor(r/24)}d`}function Ra(e,t){let n=t==="build"?"Build":"Review";return e==="danger"?`${n} stalled`:e==="warn"?`${n} slow`:""}function Ta(e){let t=e.name||e.login,n=t.split(/[\s._-]+/).filter(Boolean);return n.length>=2?(n[0][0]+n[1][0]).toUpperCase():t.slice(0,2).toUpperCase()}var vr="(max-width: 1024px)";function as(e){let t=window.matchMedia?.(vr);return t?.addEventListener("change",e),()=>t?.removeEventListener("change",e)}function Pt(){return Lt(as,()=>window.matchMedia?.(vr).matches??!1,()=>!1)}function kr({query:e,onQuery:t,status:n,onStatus:r,statuses:s,hosts:l,hostScope:d,onHostScope:m,sortField:b,sortDir:p,onSort:I,sortFields:C,shownCount:L}){let[g,y]=u(!1),f=n!=="all"||d.length>0;return o(te,{children:[o("div",{className:"prm-mobile-toolbar",children:[o("div",{className:"prm-search",children:[a(oa,{size:18,"aria-hidden":!0}),a("input",{type:"search",className:"prm-search-input",placeholder:"Search PRs\u2026","aria-label":"Search PRs",value:e,onChange:c=>t(c.target.value)})]}),o("button",{type:"button",className:`prm-btn${f?" is-active":""}`,"aria-haspopup":"dialog","aria-expanded":g,onClick:()=>y(!0),children:[a(nt,{size:18,"aria-hidden":!0})," Filters",f&&a("span",{className:"prm-mobile-filter-dot"})]})]}),o("div",{className:"prm-mobile-summary","aria-live":"polite",children:[o("span",{children:[L," pull request",L===1?"":"s",n!=="all"&&` \xB7 ${ye(n)}`]}),f&&a("button",{type:"button",className:"prm-text-btn",onClick:()=>{r("all"),m([])},children:"Clear filters"})]}),g&&a(pe,{title:"Filter pull requests",closeLabel:"Close PR filters",onClose:()=>y(!1),footer:a("footer",{className:"prm-modal-footer",children:o("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:()=>y(!1),children:["Show ",L," pull request",L===1?"":"s"]})}),children:o("div",{className:"prm-modal-body prm-mobile-filters",children:[o("label",{className:"prm-field",children:["Status",a(ke,{ariaLabel:"Status",className:"prm-input",value:n,options:[{value:"all",label:"All statuses"},...s.map(({id:c,count:v})=>({value:c,label:`${ye(c)} (${v})`}))],onChange:r,searchable:!1})]}),o("label",{className:"prm-field",children:["Sort by",a(ke,{ariaLabel:"Sort by",className:"prm-input",value:b,options:C.map(({id:c,label:v})=>({value:c,label:v})),onChange:c=>I(c,p),searchable:!1})]}),o("label",{className:"prm-field",children:["Order",a(ke,{ariaLabel:"Order",className:"prm-input",value:p,options:[{value:"asc",label:"Ascending"},{value:"desc",label:"Descending"}],onChange:c=>I(b,c),searchable:!1,disabled:b==="favorites"})]}),o("fieldset",{className:"prm-mobile-hosts",children:[a("legend",{children:"Git hosts"}),a("button",{type:"button",className:"prm-btn","aria-pressed":d.length===0,onClick:()=>m([]),children:"All hosts"}),l.map(c=>o("label",{children:[a("input",{type:"checkbox",checked:d.includes(c),onChange:()=>m(d.includes(c)?d.filter(v=>v!==c):[...d,c])}),c]},c))]})]})})]})}function Ar({prs:e,onOpen:t}){return a("div",{className:"prm-mobile-list",children:e.map(n=>{let r=n.lastSeenAt===0||n.lastStatusChange>(n.lastSeenAt??n.addedAt),s=za(n.status);return o("button",{type:"button",className:`prm-mobile-card${r?" is-unread":""}`,onClick:()=>t(n),children:[o("span",{className:"prm-mobile-card-repo",children:[a(et,{size:14,"aria-hidden":!0}),a("span",{children:n.repo}),o("span",{children:["#",n.number]}),n.favorite&&a(Be,{size:14,fill:"currentColor","aria-label":"Favorite"})]}),a("span",{className:"prm-mobile-card-title",children:n.title}),o("span",{className:"prm-mobile-card-meta",children:[a("span",{className:`prm-status-pill ${s.className}`,children:s.label}),n.isDraft&&a("span",{children:"Draft"}),n.author&&a("span",{className:"prm-mobile-author",children:n.author.name||n.author.login}),a("span",{className:"prm-mobile-card-time",children:Fe(n.updatedAt||n.lastChecked||n.lastStatusChange)})]}),n.syncError&&o("span",{className:"prm-mobile-sync-error",children:[a(Te,{size:14,"aria-hidden":!0}),"Sync failed \xB7 Open for details"]})]},n.url)})})}function Rr({onSave:e}){let[t,n]=u(!1),r=async()=>{n(!0);try{await e({...Da})}finally{n(!1)}};return a("div",{className:"prm-setup-gate",children:o("div",{className:"prm-setup",children:[a(Se,{size:32,"aria-hidden":!0}),a("h3",{children:"Set up PR Monitor"}),a("p",{children:"Track the pull requests you care about \u2014 in the global sidebar and on each project's PRs tab. Add PRs by URL, or turn on auto-discovery in Settings to surface the ones you author, review, or are mentioned in."}),a("div",{className:"prm-empty-actions",children:a("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:()=>{r()},disabled:t,children:t?"Saving\u2026":"Get started"})})]})})}async function Ie(e,t,n){try{let r=await e.call(t,n);if(!r?.ok)throw new Error(r?.error||"The request failed. Please try again.");Array.isArray(r.prs)&&(e.cache.set(de,r.prs),e.cache.set(De,r.prs.length),e.cache.refreshBadge())}catch(r){e.toast(`Couldn't update PR \u2014 ${r instanceof Error?r.message:String(r)}`,"error")}}var ts=new Set(["fail","failure"]),os=new Set(["pending","in_progress","queued"]);function rs(e){return(e??"").toLowerCase().trim()||"pending"}function ns(e,t){if(!t||t.length===0)return!1;let n=(e??"").toLowerCase();return t.some(r=>{let s=(r??"").toLowerCase();return s.length>0&&n.includes(s)})}function Ua(e,t={}){if(!e||e.length===0)return!1;let n=t.ignoredFailingChecks;for(let r of e){let s=rs(r.bucket||r.state);if(os.has(s)||ts.has(s)&&!ns(r.name,n))return!1}return!0}function Ga(e){let{status:t,buildHappy:n,reviewApproved:r,sfciGated:s,hasSfciJob:l,elapsedHours:d,warnHours:m,dangerHours:b}=e;if(t==="integrating"||t==="closed-merged"||t==="closed-abandoned")return"done";let p=s&&!l;return n&&r&&t==="yellow"?p?"blocked":d>=b?"merge-stall":d>=m?"warn":"ok":n?"done":p?"blocked":d>=b?"danger":d>=m?"warn":"ok"}function vt(e){let{reviewApproved:t,merged:n,elapsedDays:r,warnDays:s,dangerDays:l}=e;return t&&!n?"done":r>=l?"danger":r>=s?"warn":"ok"}function ss(e){if(typeof document>"u")return!1;let t=document.createElement("textarea");t.value=e,t.style.position="fixed",t.style.top="-9999px",t.setAttribute("readonly",""),document.body.appendChild(t);try{return t.select(),document.execCommand("copy")}catch{return!1}finally{document.body.removeChild(t)}}async function $a(e){try{if(navigator.clipboard?.writeText)return await navigator.clipboard.writeText(e),!0}catch{}return ss(e)}var kt=4,At=8,Tr=120,is=320,ls=280;function ds(e,t){let n=t.innerHeight-e.bottom-kt-At,r=e.top-kt-At,s=n<Tr&&r>n,l=Math.max(Tr,Math.min(is,s?r:n)),d=Math.max(At,Math.min(e.left,t.innerWidth-ls-At));return s?{left:d,bottom:t.innerHeight-e.top+kt,maxHeight:l}:{left:d,top:e.bottom+kt,maxHeight:l}}function Rt({projectId:e,projects:t,onAssign:n}){let r=Y(null),s=Y(null),[l,d]=u(!1),[m,b]=u(null),p=t.find(g=>g.id===e),I=!!p;$(()=>{if(!l)return;let g=r.current;g&&b(ds(g.getBoundingClientRect(),window))},[l]),$(()=>{if(!l||!m)return;let g=s.current;(g?.querySelector(".is-active")??g?.querySelector("button")??g)?.focus()},[l,m]);let C=()=>{d(!1),r.current?.focus()},L=I?`Associated with ${p.name} \u2014 change or clear the Project`:"Not associated with a project \u2014 inbox notifications disabled. Click to associate a Project.";return o(te,{children:[o("button",{ref:r,type:"button",className:`prm-project-row ${I?"prm-project-row--associated":"prm-project-row--unassociated"}`,title:L,"aria-label":L,"aria-haspopup":"menu","aria-expanded":l,onClick:g=>{g.stopPropagation(),d(y=>!y)},children:[a(Qa,{size:11,className:"prm-project-row-icon","aria-hidden":!0}),a("span",{className:"prm-project-row-name",children:I?p.name:"Not associated with a project"})]}),l&&m&&typeof document<"u"&&va(o(te,{children:[a("div",{className:"prm-project-menu-backdrop",onClick:g=>{g.stopPropagation(),C()}}),o("div",{ref:s,className:"prm-tile-menu prm-project-picker",style:{position:"fixed",...m},role:"menu","aria-label":"Associate a project",tabIndex:-1,onKeyDown:g=>{if(g.key==="Escape"||g.key==="Tab")g.preventDefault(),g.stopPropagation(),C();else if(["ArrowDown","ArrowUp","Home","End"].includes(g.key)){g.preventDefault(),g.stopPropagation();let y=Array.from(g.currentTarget.querySelectorAll("button")),f=y.indexOf(document.activeElement),c=g.key==="Home"?0:g.key==="End"?y.length-1:(f+(g.key==="ArrowDown"?1:-1)+y.length)%y.length;y[c]?.focus()}},children:[t.length===0&&a("div",{className:"prm-project-menu-empty",children:"No projects"}),I&&a("button",{type:"button",className:"prm-project-menu-item",role:"menuitem",onClick:g=>{g.stopPropagation(),n(null),C()},children:"Clear association"}),t.map(g=>a("button",{type:"button",className:`prm-project-menu-item ${g.id===e?"is-active":""}`,role:"menuitem",onClick:y=>{y.stopPropagation(),n(g.id),C()},children:g.name},g.id))]})]}),document.body)]})}function Tt({checks:e}){return e.length===0?a("div",{className:"prm-checks-empty",children:"No check runs reported."}):a("ul",{className:"prm-checks-list",role:"list",children:e.map(t=>{let n=Pr(t.state);return o("li",{className:"prm-check-row",children:[a("span",{className:`prm-check-state-pip prm-check-state-pip--${n}`,"aria-hidden":!0}),a("span",{className:"prm-check-name",children:t.name}),t.bucket&&a("span",{className:"prm-check-bucket",children:t.bucket}),a("span",{className:"prm-check-state",title:t.state,children:t.state.toLowerCase()})]},`${t.bucket??""}/${t.name}`)})})}function Mr(e){try{let t=new URL(e);return t.protocol==="http:"||t.protocol==="https:"}catch{return!1}}var us=[{state:"changes-requested",label:"Changes requested",className:"prm-reviewers--changes"},{state:"review-requested",label:"Review requested",className:"prm-reviewers--requested"},{state:"approved",label:"Approved",className:"prm-reviewers--approved"}],cs=["seen","favorite","mute","dismiss"];function Dr({pr:e,host:t,projects:n,tisWarnHours:r,tisDangerHours:s,reviewWarnDays:l,reviewDangerDays:d,sfciGated:m=!1,ignoredFailingChecks:b,workItemLocatorBase:p,selected:I,onToggleSelect:C,onDismiss:L,onProjectAssign:g}){let[y,f]=u(!1),[c,v]=u(!1),D=e.lastSeenAt===0||e.lastStatusChange>(e.lastSeenAt??e.addedAt),B=e.workItem??Pa(e.title,e.headRefName,e.body),T=yt(B,p),H=za(e.status),Z=e.status==="closed-merged"||e.status==="closed-abandoned",E=!!e.muted,q=!!e.favorite,j=!!e.syncError,w=e.checks??[],z=wt(w),X=e.reviewDecision==="APPROVED",V=e.buildHappy??Ua(w,{ignoredFailingChecks:b}),A=Ga({status:e.status,buildHappy:V,reviewApproved:X,sfciGated:m,hasSfciJob:!!e.hasSfciJob,elapsedHours:e.lastStatusChange?Math.max(0,Date.now()-e.lastStatusChange)/36e5:0,warnHours:r??Ke,dangerHours:s??Ze}),Q=Aa(e.lastStatusChange),se=A==="merge-stall"||A==="danger"?"danger":A==="warn"?"warn":"ok",F=A==="done"?"Build \u2713":A==="merge-stall"?"Merge stalled":Ra(se,"build"),me=A==="done"?"done":se,re=!e.isDraft&&!Z,M=e.status==="closed-merged",_=vt({reviewApproved:X,merged:M,elapsedDays:e.reviewClockStartedAt?Math.max(0,Date.now()-e.reviewClockStartedAt)/864e5:0,warnDays:l??Ea,dangerDays:d??Ba}),N=Aa(e.reviewClockStartedAt),ee=_==="danger"?"danger":_==="warn"?"warn":"ok",fe=_==="done"?"Review \u2713":Ra(ee,"review"),xe=_==="done"?"done":ee,P=e.reviewers??[],U={"changes-requested":P.filter(R=>R.state==="changes-requested"),"review-requested":P.filter(R=>R.state==="review-requested"),approved:P.filter(R=>R.state==="approved")},G=P.length>0,W=()=>{Mr(e.url)?t.openExternal(e.url):t.toast("Refusing to open a non-http(s) URL","error")},be=e.isDraft?ea:e.status==="closed-merged"?ca:e.status==="closed-abandoned"?fa:Se,Je=async()=>{D&&await Ie(t,"markPrAsSeen",{url:e.url})},na=async()=>{await Ie(t,D?"markPrAsSeen":"markPrAsUnseen",{url:e.url})},Ae=async()=>{await Ie(t,"setPrMuted",{url:e.url,muted:!E})},we=async()=>{await Ie(t,"setPrFavorite",{url:e.url,favorite:!q})},ie=async R=>{R.stopPropagation(),v(!0);try{await Ie(t,"retryPr",{url:e.url})}finally{v(!1)}},Re=async(R,h)=>{await $a(R)?t.toast(`${h} copied`,"info"):t.toast(`Failed to copy ${h}`,"error")},Oe=w.length>0,le=Oe?` \u2014 click to ${y?"hide":"show"} checks`:"",ge=R=>{R.stopPropagation(),f(h=>!h)},Pe=R=>{(R.key==="Enter"||R.key===" ")&&(R.preventDefault(),ge(R))},He=R=>Oe?{role:"button",tabIndex:0,"aria-expanded":y,title:R,"data-tip":R,onClick:ge,onKeyDown:Pe}:{},Fa=Oe?" prm-tip prm-checks-trigger":"",Ye=`${H.label} \u2014 overall PR status${le}`,Le=`${z.pass} passing, ${z.fail} failing, ${z.pending} running`,$e=A==="done"?"Build passing":A==="merge-stall"?"Merge stalled":A==="blocked"?"Build waiting (SFCI job not yet created)":F||"Build running",Qe=`${$e} \xB7 ${Q} in build phase \xB7 ${Le}${le}`,ga=_==="done"?"Review approved":fe||"Awaiting review",sa=`${ga} \xB7 ${N} in review${le}`,ia=`${Le}${le}`,ha={seen:{Icon:D?aa:pa,label:D?"Mark read":"Mark unread",title:D?"Mark this PR as read (seen)":"Mark this PR as unread"},favorite:{Icon:Be,label:q?"Unfavorite":"Favorite",title:q?"Unfavorite \u2014 remove this PR from favorites":"Favorite \u2014 mark this PR to find it faster",active:q},mute:{Icon:E?la:qe,label:E?"Unmute":"Mute",title:E?"Unmute \u2014 resume notifications for this PR":"Mute \u2014 silence notifications for this PR"},dismiss:{Icon:ce,label:"Dismiss",title:"Dismiss \u2014 remove this PR from the monitored list",danger:!0}},he=R=>{R==="seen"?na():R==="favorite"?we():R==="mute"?Ae():L(e.url)};return o("div",{className:`prm-tile ${D?"prm-tile--unread":""} ${Z?"prm-tile--closed":""} ${j?"prm-tile--stale":""} ${q?"prm-tile--favorite":""} ${I?"prm-tile--selected":""}`,onClick:Je,role:"button",tabIndex:0,onKeyDown:R=>{(R.key==="Enter"||R.key===" ")&&(R.preventDefault(),Je())},children:[o("div",{className:"prm-tile-line1",children:[a("input",{type:"checkbox",className:"prm-tile-select",checked:I,title:I?"Deselect this PR":"Select this PR","aria-label":I?"Deselect this PR":"Select this PR",onClick:R=>R.stopPropagation(),onChange:R=>{R.stopPropagation(),C(e.url)}}),a(be,{size:14,className:"prm-tile-state-icon","aria-hidden":!0}),o("span",{className:"prm-tile-title",children:[B&&o("span",{className:"prm-tile-workitem-inline",children:["@",B,": "]}),e.title.replace(new RegExp(`(?:^|@)${B}[:\\s]*`,"i"),"")]}),a("span",{className:`prm-status-pill ${H.className} prm-tip${Fa}`,title:Ye,"data-tip":Ye,...He(Ye),children:H.label}),Oe?o("span",{className:`prm-tis prm-tis--${me} prm-tip prm-checks-trigger`,role:"button",tabIndex:0,"aria-expanded":y,title:Qe,"data-tip":Qe,"aria-label":`${$e}, ${Q} in build phase`,onClick:ge,onKeyDown:Pe,children:[Q,F&&o("span",{className:"prm-tis-cue",children:[" ",F]})]}):o("span",{className:`prm-tis prm-tis--${me} prm-tip`,title:Qe,"data-tip":Qe,"aria-label":`${$e}, ${Q} in build phase`,children:[Q,F&&o("span",{className:"prm-tis-cue",children:[" ",F]})]}),re&&(N||fe)&&(Oe?o("span",{className:`prm-tis prm-tis--review prm-tis--${xe} prm-tip prm-checks-trigger`,role:"button",tabIndex:0,"aria-expanded":y,title:sa,"data-tip":sa,"aria-label":`${ga}, ${N} in review`,onClick:ge,onKeyDown:Pe,children:[N,fe&&o("span",{className:"prm-tis-cue",children:[" ",fe]})]}):o("span",{className:`prm-tis prm-tis--review prm-tis--${xe} prm-tip`,title:sa,"data-tip":sa,"aria-label":`${ga}, ${N} in review`,children:[N,fe&&o("span",{className:"prm-tis-cue",children:[" ",fe]})]})),w.length>0&&o("span",{className:"prm-check-pips prm-tip prm-checks-trigger","aria-label":`Checks: ${z.pass} passed, ${z.fail} failed, ${z.pending} running`,...He(ia),children:[z.pass>0&&o("span",{className:"prm-check-pip prm-check-pip--pass",children:[a(Ee,{size:9})," ",z.pass]}),z.fail>0&&o("span",{className:"prm-check-pip prm-check-pip--fail",children:[a(Xe,{size:9})," ",z.fail]}),z.pending>0&&o("span",{className:"prm-check-pip prm-check-pip--pending",children:[a(ze,{size:9})," ",z.pending]})]}),E&&a("span",{className:"prm-mute-indicator",title:"Muted \u2014 notifications silenced for this PR","aria-label":"Muted",children:a(la,{size:11})}),j&&o("span",{className:"prm-sync-error",title:`Couldn't sync this PR: ${e.syncError}. Showing last-known (stale) status.`,children:[a(Te,{size:11,className:"prm-sync-error-icon","aria-hidden":!0}),a("span",{className:"prm-sync-error-text",children:"stale"}),a("button",{type:"button",className:"prm-tile-icon-btn prm-tip",title:"Retry \u2014 re-fetch just this PR","data-tip":"Retry sync","aria-label":"Retry syncing this PR",disabled:c,onClick:R=>{ie(R)},children:a(ve,{size:10,className:c?"prm-spin":""})})]}),a("span",{className:"prm-tile-actions",children:cs.map(R=>{let h=ha[R],S=h.Icon;return a("button",{type:"button",className:`prm-tile-icon-btn prm-tip${h.danger?" prm-tile-icon-btn--danger":""}${h.active?" prm-tile-icon-btn--active":""}`,title:h.title,"data-tip":h.label,"aria-label":h.label,"aria-pressed":h.active,onClick:i=>{i.stopPropagation(),he(R)},children:a(S,{size:13,...h.active?{fill:"currentColor"}:{}})},R)})})]}),o("div",{className:"prm-tile-line2",children:[B&&(T?a("button",{type:"button",className:"prm-workitem-chip prm-workitem-chip--link",title:`Open ${B}`,onClick:R=>{R.stopPropagation(),Mr(T)&&t.openExternal(T)},children:B}):a("span",{className:"prm-workitem-chip",children:B})),a("span",{className:"prm-tile-repo",children:e.repo}),o("span",{className:"prm-tile-number",children:["#",e.number,a("button",{type:"button",className:"prm-tile-icon-btn prm-tip",title:"Open on GitHub","data-tip":"Open on GitHub","aria-label":"Open on GitHub",onClick:R=>{R.stopPropagation(),W()},children:a(Ue,{size:10})}),a("button",{type:"button",className:"prm-tile-icon-btn prm-tip",title:"Copy link","data-tip":"Copy link","aria-label":"Copy link",onClick:R=>{R.stopPropagation(),Re(e.url,"PR link")},children:a(Ve,{size:10})})]}),e.author&&o("span",{className:"prm-author",children:[a("span",{className:"prm-avatar prm-avatar--initials",children:Ta(e.author)}),a("span",{className:"prm-author-name",children:e.author.name||e.author.login})]}),e.isDraft&&a("span",{className:"prm-draft-pill",children:"Draft"})]}),(e.headRefName||e.baseRefName)&&o("div",{className:"prm-tile-line3",children:[a(je,{size:10,className:"prm-branch-icon","aria-hidden":!0}),o("span",{className:"prm-branch",children:[e.headRefName||"?"," \u2192 ",e.baseRefName||"?"]}),e.headRefName&&a("button",{type:"button",className:"prm-tile-icon-btn prm-tip",title:"Copy branch","data-tip":"Copy branch","aria-label":"Copy branch name",onClick:R=>{R.stopPropagation(),Re(e.headRefName,"Branch name")},children:a(Ve,{size:10})})]}),G&&a("div",{className:"prm-reviewers",children:us.map(({state:R,label:h,className:S})=>{let i=U[R];return i.length===0?null:o("span",{className:`prm-reviewers-group ${S}`,title:h,children:[a("span",{className:"prm-reviewers-label",children:h}),i.map(k=>a("span",{className:"prm-avatar prm-avatar--initials prm-reviewer-avatar",title:k.name||k.login,"aria-label":`${h}: ${k.name||k.login}`,children:Ta(k)},k.login))]},R)})}),e.body&&a("div",{className:"prm-desc",children:e.body}),a(Rt,{projectId:e.projectId,projects:n,onAssign:R=>g(e.url,R)}),y&&w.length>0&&a("div",{className:"prm-tile-checks",onClick:R=>R.stopPropagation(),children:a(Tt,{checks:w})})]})}function Mt(e,t,n=!1){let r=Y(null),s=Y(t);s.current=t;let[l,d]=u({top:0,left:0,maxHeight:400});return bt(()=>{let m=r.current,b=e.current;if(!m||!b)return;let p=()=>{let C=b.getBoundingClientRect(),L=Math.max(12,Math.min(C.bottom+6,window.innerHeight-160)),g=m.getBoundingClientRect().width,y=Math.max(12,Math.min(n?C.right-g:C.left,window.innerWidth-g-12));d({top:L,left:y,maxHeight:window.innerHeight-L-12})};p(),m.querySelector("button:not(:disabled)")?.focus();let I=C=>{if(!C.defaultPrevented){if(C.key==="Escape")C.preventDefault(),s.current();else if(C.key==="Tab")s.current();else if(["ArrowDown","ArrowUp","Home","End"].includes(C.key)){let L=Array.from(m.querySelectorAll("button:not(:disabled)"));if(!L.length)return;C.preventDefault();let g=L.indexOf(document.activeElement),y=C.key==="Home"?0:C.key==="End"?L.length-1:(g+(C.key==="ArrowDown"?1:-1)+L.length)%L.length;L[y].focus()}}};return window.addEventListener("resize",p),window.addEventListener("keydown",I),()=>{window.removeEventListener("resize",p),window.removeEventListener("keydown",I),b.isConnected&&b.focus({preventScroll:!0})}},[e,n]),{ref:r,position:l}}function Nr({anchorRef:e,hosts:t,selectedHosts:n,onClose:r,onToggleHost:s,onSelectAll:l,shortHost:d}){let{ref:m,position:b}=Mt(e,r,!1);if(typeof document>"u")return null;let p=n.length===0;return va(o(te,{children:[a("div",{className:"prm-project-menu-backdrop",onMouseDown:I=>{I.stopPropagation(),r()}}),o("div",{className:"prm-tile-menu prm-host-filter",ref:m,style:{position:"fixed",...b},"aria-label":"Host filter",role:"menu",children:[o("div",{className:"prm-sync-filter-header",children:[a("strong",{children:"Host"}),a("span",{className:"prm-sync-filter-desc",children:"Show PRs from specific git hosts."})]}),o("button",{type:"button",className:`prm-project-menu-item ${p?"is-active":""}`,role:"menuitemcheckbox","aria-checked":p,onClick:I=>{I.stopPropagation(),l()},title:"Show PRs from all hosts",children:[a("span",{className:"prm-sync-filter-check",children:p&&a(Ee,{size:12})}),"All hosts"]}),t.map(I=>{let C=n.includes(I);return o("button",{type:"button",className:`prm-project-menu-item ${C?"is-active":""}`,role:"menuitemcheckbox","aria-checked":C,onClick:L=>{L.stopPropagation(),s(I)},title:`Filter to ${I}`,children:[a("span",{className:"prm-sync-filter-check",children:C&&a(Ee,{size:12})}),d(I)]},I)})]})]}),document.body)}var fs='button, a, input, textarea, select, [contenteditable="true"]';function Er(e){return!e||typeof e.closest!="function"?!1:e.closest(fs)!==null}function Br(e,t,n){return{left:e.left-(t-e.x),top:e.top-(n-e.y)}}function Vt(){let e=Y(null),[t,n]=u(!1),r=ae(d=>{let m=e.current;!m||m.id!==d.pointerId||(e.current=null,n(!1),d.currentTarget.hasPointerCapture(d.pointerId)&&d.currentTarget.releasePointerCapture(d.pointerId))},[]),s=ae(d=>{d.button!==0||Er(d.target)||(e.current={id:d.pointerId,x:d.clientX,y:d.clientY,left:d.currentTarget.scrollLeft,top:d.currentTarget.scrollTop},d.currentTarget.setPointerCapture(d.pointerId),n(!0))},[]),l=ae(d=>{let m=e.current;if(!m||m.id!==d.pointerId)return;let b=Br(m,d.clientX,d.clientY);d.currentTarget.scrollLeft=b.left,d.currentTarget.scrollTop=b.top},[]);return{isPanning:t,canvasPanProps:{onPointerDown:s,onPointerMove:l,onPointerUp:r,onPointerCancel:r}}}var Wt=`.zcc-kanban {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: stretch;
  gap: 10px;
  padding: 10px;
  overflow: auto;
  cursor: grab;
  overscroll-behavior: contain;
}

.zcc-kanban.is-panning {
  cursor: grabbing;
  user-select: none;
}

.zcc-kanban-col {
  display: flex;
  flex-direction: column;
  min-width: var(--zcc-kanban-col-min, 200px);
  flex: var(--zcc-kanban-col-flex, 1 1 200px);
  width: var(--zcc-kanban-col-width, auto);
  min-height: 0;
  background: var(--bg-panel, var(--zcc-surface, #1e1e1e));
  border: 1px solid var(--border, var(--zcc-border, #2e2e2e));
  border-radius: 10px;
  overflow: hidden;
}

.zcc-kanban-col.is-collapsed {
  flex: 0 0 44px;
  width: 44px;
  min-width: 44px;
  max-width: 44px;
}

.zcc-kanban-col-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px;
  position: sticky;
  top: 0;
  z-index: 1;
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted, var(--zcc-foreground-muted, #8b949e));
  background: transparent;
  border-bottom: 1px solid var(--border, var(--zcc-border, #2e2e2e));
}

.zcc-kanban-col.is-collapsed .zcc-kanban-col-header {
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 10px 4px 12px;
  border-bottom: 0;
}

.zcc-kanban-col-icon {
  flex-shrink: 0;
  color: var(--text-dim, var(--zcc-foreground-muted, #8b949e));
}

.zcc-kanban-col-title {
  min-width: 0;
  font-size: 11px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.zcc-kanban-col.is-collapsed .zcc-kanban-col-title {
  writing-mode: vertical-rl;
  transform: rotate(180deg);
  font-size: 11px;
}

.zcc-kanban-col-count {
  margin-left: auto;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text-dim, var(--zcc-foreground-muted, #8b949e));
  background: var(--bg-elevated, var(--zcc-surface-raised, #242424));
  border-radius: 9px;
  padding: 0 7px;
  line-height: 16px;
  min-width: 16px;
  text-align: center;
}

.zcc-kanban-col.is-collapsed .zcc-kanban-col-count {
  margin-left: 0;
  writing-mode: horizontal-tb;
}

.zcc-kanban-col-badge {
  min-width: 16px;
  padding: 0 6px;
  border-radius: 8px;
  background: var(--accent-blue, var(--zcc-primary, #2f81f7));
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.zcc-kanban-col-collapse {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted, var(--zcc-foreground-muted, #8b949e));
  cursor: pointer;
}

.zcc-kanban-col.is-collapsed .zcc-kanban-col-collapse {
  margin-left: 0;
  margin-top: auto;
}

.zcc-kanban-col-collapse:hover {
  background: var(--bg-hover, var(--zcc-surface-hover, #2a2a2a));
  color: var(--text-primary, var(--zcc-foreground, #e6edf3));
}

.zcc-kanban-col-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
}

.zcc-kanban-col-body > * {
  flex-shrink: 0;
}

.zcc-kanban-col.is-collapsed .zcc-kanban-col-body {
  display: none;
}

.zcc-kanban-col-empty {
  min-height: 24px;
}
`;function ms(e){return e==null?{"--zcc-kanban-col-min":"200px","--zcc-kanban-col-flex":"1 1 200px","--zcc-kanban-col-width":"auto"}:{"--zcc-kanban-col-min":`${e}px`,"--zcc-kanban-col-flex":`0 0 ${e}px`,"--zcc-kanban-col-width":`${e}px`}}function Fr({children:e,className:t="",label:n,columnWidth:r}){let{isPanning:s,canvasPanProps:l}=Vt();return a("div",{role:"list","aria-label":n,className:["zcc-kanban",s?"is-panning":"",t].filter(Boolean).join(" "),style:ms(r),...l,children:e})}function Or({children:e,className:t="",columnId:n,label:r,count:s,icon:l,badge:d,collapsed:m=!1,onToggleCollapse:b,onContextMenu:p,onDragOver:I,onDragLeave:C,onDrop:L}){let g=m?`Expand ${r}`:`Collapse ${r}`;return o("section",{role:"listitem",className:["zcc-kanban-col",m?"is-collapsed":"",t].filter(Boolean).join(" "),"aria-label":`${r} (${s})`,"data-kanban-column":n,"data-board-column":n,"data-collapsed":m?"true":"false",onContextMenu:p,onDragOver:I,onDragLeave:C,onDrop:L,children:[o("header",{className:"zcc-kanban-col-header",children:[l?a("span",{className:"zcc-kanban-col-icon","aria-hidden":!0,children:l}):null,a("span",{className:"zcc-kanban-col-title",children:r}),a("span",{className:"zcc-kanban-col-count",children:s}),d,b?a("button",{type:"button",className:"zcc-kanban-col-collapse",title:g,"aria-label":g,"aria-expanded":!m,onClick:()=>b(n),children:m?a(ua,{size:13}):a(ya,{size:13})}):null]}),m?null:a("div",{className:"zcc-kanban-col-body",children:e})]})}var Xt=["conflict","failed","yellow","review-required","pending","integrating","green"],Hr=["closed-merged","closed-abandoned"],qr={conflict:"Conflict",failed:"Failing",yellow:"Blocked","review-required":"Review",pending:"Pending",integrating:"Merging",green:"Ready","closed-merged":"Merged","closed-abandoned":"Closed"};function Kt(e){return e==="list"||e==="board"}function gs(){return{conflict:[],failed:[],yellow:[],"review-required":[],pending:[],integrating:[],green:[],"closed-merged":[],"closed-abandoned":[]}}function Dt(e){let t=gs();for(let n of e)t[n.status].push(n);return t}function _r(e){return{conflict:e.conflict.length,failed:e.failed.length,yellow:e.yellow.length,"review-required":e["review-required"].length,pending:e.pending.length,integrating:e.integrating.length,green:e.green.length,"closed-merged":e["closed-merged"].length,"closed-abandoned":e["closed-abandoned"].length}}var zr=[...Xt,...Hr];function Ur(e){return typeof e=="string"&&zr.includes(e)}function Gr(e,t={}){let n=_r(e);return t.showEmpty?[...Xt,...Hr.filter(r=>n[r]>0)]:zr.filter(r=>n[r]>0)}function $r(e){let t=_r(e);return Xt.filter(n=>t[n]===0).length}function jr(e){let t=e.lastIndexOf("/");return t>=0?e.slice(t+1):e}function hs(e){try{let t=new URL(e);return t.protocol==="http:"||t.protocol==="https:"}catch{return!1}}function xs(e){return e.lastSeenAt===0||e.lastStatusChange>(e.lastSeenAt??e.addedAt)}function Vr({pr:e,host:t,tisWarnHours:n,tisDangerHours:r,ignoredFailingChecks:s,selected:l,selectionActive:d=!1,selectMode:m=!1,onToggleSelect:b,onDismiss:p,onOpen:I}){let[C,L]=u(!1),g=xs(e),y=e.status==="closed-merged"||e.status==="closed-abandoned",f=!!e.favorite,c=!!e.syncError,v=e.workItem??Pa(e.title,e.headRefName,e.body),D=v?e.title.replace(new RegExp(`(?:^|@)${v}[:\\s]*`,"i"),""):e.title,B=e.checks??[],T=wt(B),H=e.updatedAt||e.lastChecked||e.lastStatusChange,Z=e.buildHappy??Ua(B,{ignoredFailingChecks:s}),E=Ga({status:e.status,buildHappy:Z,reviewApproved:e.reviewDecision==="APPROVED",sfciGated:!1,hasSfciJob:!!e.hasSfciJob,elapsedHours:e.lastStatusChange?Math.max(0,Date.now()-e.lastStatusChange)/36e5:0,warnHours:n??Ke,dangerHours:r??Ze}),q=E==="merge-stall"?"Merge stalled":E==="warn"||E==="danger"?Ra(E,"build"):"",j=E==="merge-stall"||E==="danger"?"danger":E==="warn"?"warn":"",w=l||m||d,z=async()=>{g&&await Ie(t,"markPrAsSeen",{url:e.url})},X=async()=>{await Ie(t,"setPrFavorite",{url:e.url,favorite:!f})},V=()=>{hs(e.url)?t.openExternal(e.url):t.toast("Refusing to open a non-http(s) URL","error")},A=async()=>{L(!0);try{await Ie(t,"retryPr",{url:e.url})}finally{L(!1)}},Q=()=>{I(e.url),z()},se=F=>{if(F.metaKey||F.ctrlKey||m){b(e.url);return}Q()};return o("article",{className:["prm-board-card",g?"prm-board-card--unread":"",y?"prm-board-card--closed":"",f?"prm-board-card--favorite":"",l?"prm-board-card--selected":"",c?"prm-board-card--stale":"",w?"prm-board-card--selectable":"",m?"prm-board-card--select-mode":""].filter(Boolean).join(" "),onClick:se,onPointerDown:F=>F.stopPropagation(),onKeyDown:F=>{F.target===F.currentTarget&&(F.key==="Enter"||F.key===" ")&&(F.preventDefault(),m||F.metaKey||F.ctrlKey?b(e.url):Q())},role:"listitem",tabIndex:0,"aria-haspopup":"dialog","aria-label":`${e.repo} #${e.number}: ${e.title}`,children:[o("div",{className:"prm-board-card-top",children:[a("input",{type:"checkbox",className:"prm-board-card-select",checked:l,title:l?"Deselect this PR":"Select this PR","aria-label":l?"Deselect this PR":"Select this PR",onClick:F=>F.stopPropagation(),onChange:F=>{F.stopPropagation(),b(e.url)}}),o("span",{className:"prm-board-card-id",children:[o("span",{className:"prm-board-card-num",children:["#",e.number]}),a("span",{className:"prm-board-card-repo",title:e.repo,children:jr(e.repo)})]}),v&&a("span",{className:"prm-workitem-chip prm-board-card-wi",children:v}),o("span",{className:"prm-board-card-actions",children:[a("button",{type:"button",className:`prm-tile-icon-btn prm-tip${f?" prm-tile-icon-btn--active":""}`,title:f?"Unfavorite":"Favorite","data-tip":f?"Unfavorite":"Favorite","aria-label":f?"Unfavorite":"Favorite","aria-pressed":f,onClick:F=>{F.stopPropagation(),X()},children:a(Be,{size:12,...f?{fill:"currentColor"}:{}})}),a("button",{type:"button",className:"prm-tile-icon-btn prm-tip",title:"Open on GitHub","data-tip":"Open on GitHub","aria-label":"Open on GitHub",onClick:F=>{F.stopPropagation(),V()},children:a(Ue,{size:12})}),a("button",{type:"button",className:"prm-tile-icon-btn prm-tip prm-tile-icon-btn--danger",title:"Dismiss","data-tip":"Dismiss","aria-label":"Dismiss",onClick:F=>{F.stopPropagation(),p(e.url)},children:a(ce,{size:12})})]})]}),a("div",{className:"prm-board-card-title",children:D}),o("div",{className:"prm-board-card-meta",children:[e.author&&a("span",{className:"prm-avatar prm-avatar--initials",title:e.author.name||e.author.login,children:Ta(e.author)}),q?o("span",{className:`prm-tis prm-tis--${j} prm-board-card-stall`,children:[Aa(e.lastStatusChange)," ",q]}):H>0&&a("span",{className:"prm-board-card-time",children:Fe(H)}),T.fail>0&&o("span",{className:"prm-check-pip prm-check-pip--fail","aria-label":`${T.fail} checks failing`,children:[a(Xe,{size:9})," ",T.fail]}),T.pending>0&&o("span",{className:"prm-check-pip prm-check-pip--pending","aria-label":`${T.pending} checks running`,children:[a(ze,{size:9})," ",T.pending]}),e.isDraft&&o("span",{className:"prm-draft-pill prm-board-card-draft",children:[a(ea,{size:10,"aria-hidden":!0})," Draft"]}),c&&o("span",{className:"prm-sync-error",title:`Couldn't sync this PR: ${e.syncError}`,children:[a(Te,{size:11,"aria-hidden":!0}),a("button",{type:"button",className:"prm-tile-icon-btn",title:"Retry sync","aria-label":"Retry syncing this PR",disabled:C,onClick:F=>{F.stopPropagation(),A()},children:a(ve,{size:10,className:C?"prm-spin":""})})]})]})]})}var bs={conflict:rt,failed:Me,yellow:We,"review-required":Ya,pending:Xa,integrating:K,green:Ce,"closed-merged":ca,"closed-abandoned":fa};function Wr({prs:e,host:t,tisWarnHours:n,tisDangerHours:r,repositories:s,selected:l,selectMode:d=!1,showEmpty:m=!1,collapsed:b,onToggleCollapse:p,onToggleSelect:I,onDismiss:C,onOpen:L}){let g=oe(()=>Dt(e),[e]),y=oe(()=>Gr(g,{showEmpty:m}),[g,m]),f=l.size>0||d;return a(Fr,{label:"Pull requests by status",className:"prm-board",children:y.map(c=>{let v=g[c],D=bs[c],B=b.has(c),T=v.filter(H=>H.lastSeenAt===0||H.lastStatusChange>(H.lastSeenAt??H.addedAt)).length;return a(Or,{columnId:c,className:`prm-board-col--${c}`,label:qr[c],count:v.length,icon:a(D,{size:14,"aria-hidden":!0}),badge:T>0?a("span",{className:"zcc-kanban-col-badge",title:`${T} unread`,children:T}):null,collapsed:B,onToggleCollapse:H=>p(H),children:v.length===0?a("div",{className:"prm-board-col-empty",children:"No PRs"}):v.map(H=>{let Z=ct(H.repo,s,n??Ke,r??Ze),E=(s??[]).find(q=>`${q.owner}/${q.repo}`.toLowerCase()===H.repo.toLowerCase());return a(Vr,{pr:H,host:t,tisWarnHours:Z.warnHours,tisDangerHours:Z.dangerHours,ignoredFailingChecks:E?.ignoredFailingChecks,selected:l.has(H.url),selectionActive:f,selectMode:d,onToggleSelect:I,onDismiss:C,onOpen:L},H.url)})},c)})})}var Ls=[{state:"changes-requested",label:"Changes requested",className:"prm-reviewers--changes"},{state:"review-requested",label:"Review requested",className:"prm-reviewers--requested"},{state:"approved",label:"Approved",className:"prm-reviewers--approved"}];function Xr(e){try{let t=new URL(e);return t.protocol==="http:"||t.protocol==="https:"}catch{return!1}}function Is(e){return e.mergeable==="CONFLICTING"||e.mergeStateStatus==="DIRTY"?"Has merge conflicts":e.mergeStateStatus==="BLOCKED"?"Merge blocked":e.mergeStateStatus==="BEHIND"?"Branch is behind the base":e.mergeStateStatus==="UNSTABLE"?"Merge state unstable":null}function Kr({pr:e,host:t,projects:n,tisWarnHours:r,tisDangerHours:s,reviewWarnDays:l,reviewDangerDays:d,sfciGated:m=!1,ignoredFailingChecks:b,workItemLocatorBase:p,onClose:I,onDismiss:C,onProjectAssign:L}){let[g,y]=u(!1),[f,c]=u(!1),v=(e.body?.length??0)>600,D=e.lastSeenAt===0||e.lastStatusChange>(e.lastSeenAt??e.addedAt),B=e.status==="closed-merged"||e.status==="closed-abandoned",T=!!e.muted,H=!!e.favorite,Z=!!e.syncError,E=e.workItem??Pa(e.title,e.headRefName,e.body),q=yt(E,p),j=E?e.title.replace(new RegExp(`(?:^|@)${E}[:\\s]*`,"i"),""):e.title,w=za(e.status),z=e.checks??[],X=e.reviewers??[],V={"changes-requested":X.filter(ie=>ie.state==="changes-requested"),"review-requested":X.filter(ie=>ie.state==="review-requested"),approved:X.filter(ie=>ie.state==="approved")},A=Is(e),Q=e.reviewDecision==="APPROVED",se=e.buildHappy??Ua(z,{ignoredFailingChecks:b}),F=Ga({status:e.status,buildHappy:se,reviewApproved:Q,sfciGated:m,hasSfciJob:!!e.hasSfciJob,elapsedHours:e.lastStatusChange?Math.max(0,Date.now()-e.lastStatusChange)/36e5:0,warnHours:r??Ke,dangerHours:s??Ze}),me=Aa(e.lastStatusChange),re=F==="merge-stall"||F==="danger"?"danger":F==="warn"?"warn":"ok",M=F==="done"?"Build \u2713":F==="merge-stall"?"Merge stalled":Ra(re,"build"),_=F==="done"?"done":re,N=!e.isDraft&&!B,ee=vt({reviewApproved:Q,merged:e.status==="closed-merged",elapsedDays:e.reviewClockStartedAt?Math.max(0,Date.now()-e.reviewClockStartedAt)/864e5:0,warnDays:l??Ea,dangerDays:d??Ba}),fe=Aa(e.reviewClockStartedAt),xe=ee==="danger"?"danger":ee==="warn"?"warn":"ok",P=ee==="done"?"Review \u2713":Ra(xe,"review"),U=ee==="done"?"done":xe,G=e.isDraft?ea:e.status==="closed-merged"?ca:e.status==="closed-abandoned"?fa:Se,W=()=>{Xr(e.url)?t.openExternal(e.url):t.toast("Refusing to open a non-http(s) URL","error")},be=async(ie,Re)=>{await $a(ie)?t.toast(`${Re} copied`,"info"):t.toast(`Failed to copy ${Re}`,"error")},Je=async()=>{await Ie(t,D?"markPrAsSeen":"markPrAsUnseen",{url:e.url})},na=async()=>{await Ie(t,"setPrMuted",{url:e.url,muted:!T})},Ae=async()=>{await Ie(t,"setPrFavorite",{url:e.url,favorite:!H})},we=async()=>{y(!0);try{await Ie(t,"retryPr",{url:e.url})}finally{y(!1)}};return o(pe,{title:o("span",{className:"prm-detail-id",children:["#",e.number,a("span",{className:"prm-detail-repo",children:e.repo})]}),icon:a(G,{size:18}),titleId:"prm-detail-title",closeLabel:"Close PR details",backdropTestId:"prm-detail-backdrop",className:"prm-modal--detail",onClose:I,children:[o("div",{className:"prm-modal-body prm-detail-body",children:[o("div",{className:"prm-detail-heading",children:[E&&(q?a("button",{type:"button",className:"prm-workitem-chip prm-workitem-chip--link",title:`Open ${E}`,onClick:()=>{Xr(q)&&t.openExternal(q)},children:E}):a("span",{className:"prm-workitem-chip",children:E})),a("h4",{className:"prm-detail-pr-title",children:j})]}),o("div",{className:"prm-detail-status-row",children:[a("span",{className:`prm-status-pill ${w.className}`,children:w.label}),e.isDraft&&o("span",{className:"prm-draft-pill",children:[a(ea,{size:10,"aria-hidden":!0})," Draft"]}),T&&o("span",{className:"prm-mute-indicator",title:"Muted \u2014 notifications silenced",children:[a(la,{size:11,"aria-hidden":!0})," Muted"]}),me&&o("span",{className:`prm-tis prm-tis--${_}`,children:[me,M&&o("span",{className:"prm-tis-cue",children:[" ",M]})]}),N&&(fe||P)&&o("span",{className:`prm-tis prm-tis--review prm-tis--${U}`,children:[fe,P&&o("span",{className:"prm-tis-cue",children:[" ",P]})]})]}),A&&a("div",{className:"prm-detail-hint",children:A}),Z&&o("div",{className:"prm-detail-sync-error",role:"alert",children:[a(Te,{size:12,"aria-hidden":!0}),o("span",{children:["Couldn't sync this PR: ",e.syncError]}),o("button",{type:"button",className:"prm-btn prm-btn--sm",disabled:g,"aria-label":"Retry syncing this PR",onClick:()=>{we()},children:[a(ve,{size:11,className:g?"prm-spin":""})," Retry"]})]}),o("div",{className:"prm-detail-grid",children:[o("div",{className:"prm-detail-main",children:[o("div",{className:"prm-detail-section",children:[a("h4",{className:"prm-detail-label",children:"Checks"}),a(Tt,{checks:z})]}),e.body&&o("div",{className:"prm-detail-section",children:[a("h4",{className:"prm-detail-label",children:"Description preview"}),a("div",{className:"prm-detail-desc",id:"prm-description-preview",children:v&&!f?`${e.body.slice(0,600).trimEnd()}\u2026`:e.body}),v&&a("button",{type:"button",className:"prm-text-btn","aria-expanded":f,"aria-controls":"prm-description-preview",onClick:()=>c(ie=>!ie),children:f?"Collapse preview":"Expand preview"}),o("button",{type:"button",className:"prm-btn prm-btn--sm prm-detail-description-link",onClick:W,children:["Read full description on GitHub ",a(Ue,{size:12,"aria-hidden":!0})]})]})]}),o("aside",{className:"prm-detail-sidebar","aria-label":"Pull request information",children:[o("dl",{className:"prm-detail-facts",children:[e.author&&o("div",{className:"prm-detail-fact",children:[a("dt",{children:"Author"}),o("dd",{children:[a("span",{className:"prm-avatar prm-avatar--initials",children:Ta(e.author)}),e.author.name||e.author.login]})]}),e.createdAt?o("div",{className:"prm-detail-fact",children:[a("dt",{children:"Opened"}),a("dd",{children:Fe(e.createdAt)})]}):null,e.updatedAt||e.lastChecked?o("div",{className:"prm-detail-fact",children:[a("dt",{children:"Updated"}),a("dd",{children:Fe(e.updatedAt||e.lastChecked)})]}):null,e.lastChecked?o("div",{className:"prm-detail-fact",children:[a("dt",{children:"Last synced"}),a("dd",{children:Fe(e.lastChecked)})]}):null]}),(e.headRefName||e.baseRefName)&&o("div",{className:"prm-detail-section",children:[a("h4",{className:"prm-detail-label",children:"Branches"}),o("div",{className:"prm-detail-branch",children:[a(je,{size:12,"aria-hidden":!0}),o("span",{className:"prm-branch",children:[e.headRefName||"?"," \u2192 ",e.baseRefName||"?"]}),e.headRefName&&a("button",{type:"button",className:"prm-tile-icon-btn prm-tip",title:"Copy branch","data-tip":"Copy branch","aria-label":"Copy branch name",onClick:()=>{be(e.headRefName,"Branch name")},children:a(Ve,{size:10})})]})]}),X.length>0&&o("div",{className:"prm-detail-section",children:[a("h4",{className:"prm-detail-label",children:"Reviewers"}),a("div",{className:"prm-reviewers",children:Ls.map(({state:ie,label:Re,className:Oe})=>{let le=V[ie];return le.length===0?null:o("span",{className:`prm-reviewers-group ${Oe}`,title:Re,children:[a("span",{className:"prm-reviewers-label",children:Re}),le.map(ge=>a("span",{className:"prm-avatar prm-avatar--initials prm-reviewer-avatar",title:ge.name||ge.login,"aria-label":`${Re}: ${ge.name||ge.login}`,children:Ta(ge)},ge.login))]},ie)})})]}),o("div",{className:"prm-detail-section",children:[a("h4",{className:"prm-detail-label",children:"Project"}),a(Rt,{projectId:e.projectId,projects:n,onAssign:ie=>L(e.url,ie)})]})]})]})]}),o("footer",{className:"prm-modal-footer prm-detail-footer",children:[o("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:W,title:"Open on GitHub",children:[a(Ue,{size:13}),a("span",{children:"Open on GitHub"})]}),o("button",{type:"button",className:"prm-btn","aria-label":"Copy link",onClick:()=>{be(e.url,"PR link")},children:[a(Ve,{size:13}),a("span",{children:"Copy link"})]}),a("span",{className:"prm-detail-footer-spacer"}),a("button",{type:"button",className:`prm-tile-icon-btn prm-tip${H?" prm-tile-icon-btn--active":""}`,title:H?"Unfavorite":"Favorite","data-tip":H?"Unfavorite":"Favorite","aria-label":H?"Unfavorite":"Favorite","aria-pressed":H,onClick:()=>{Ae()},children:a(Be,{size:13,...H?{fill:"currentColor"}:{}})}),a("button",{type:"button",className:"prm-tile-icon-btn prm-tip",title:T?"Unmute":"Mute","data-tip":T?"Unmute":"Mute","aria-label":T?"Unmute":"Mute","aria-pressed":T,onClick:()=>{na()},children:T?a(la,{size:13}):a(qe,{size:13})}),a("button",{type:"button",className:"prm-tile-icon-btn prm-tip",title:D?"Mark this PR as read":"Mark this PR as unread","data-tip":D?"Mark read":"Mark unread","aria-label":D?"Mark read":"Mark unread",onClick:()=>{Je()},children:D?a(aa,{size:13}):a(pa,{size:13})}),a("button",{type:"button",className:"prm-tile-icon-btn prm-tip prm-tile-icon-btn--danger",title:"Dismiss","data-tip":"Dismiss","aria-label":"Dismiss",onClick:()=>C(e.url),children:a(ce,{size:13})})]})]})}var Zr=["conflict","failed","yellow","review-required","pending","integrating","green","closed-merged","closed-abandoned"],en=["closed-merged","closed-abandoned"],Jr=[{id:"updated",label:"PR Updated",title:"Sort by when the PR last changed on GitHub"},{id:"created",label:"PR Created",title:"Sort by when the PR was opened"},{id:"status",label:"Status",title:"Sort by rollup status (triage severity)"},{id:"statusUpdated",label:"Status Updated",title:"Sort by when the status last changed"},{id:"favorites",label:"Favorites first",title:"Group favorites at the top, then by when the status last changed"}];function Cs(e,t){let n=e.favorite?1:0,r=t.favorite?1:0;return n!==r?r-n:t.lastStatusChange-e.lastStatusChange}function mt(e){return e.lastSeenAt===0||e.lastStatusChange>(e.lastSeenAt??e.addedAt)}function Ss(e,t){return e.length>0&&e.every(r=>{let s=t.find(l=>l.url===r);return s?!!s.favorite:!1})?{favorite:!1,label:"Unfavorite"}:{favorite:!0,label:"Favorite"}}function ys(e){let t=e.lastIndexOf("/");return t>=0?e.slice(t+1):e}function ws(e){let t=e.workItem??Pa(e.title,e.headRefName,e.body)??"";return[e.title,`#${e.number}`,String(e.number),ye(e.status),e.headRefName??"",e.baseRefName??"",t,e.repo,ys(e.repo)].join("").toLowerCase()}var Yr="boardShowEmpty",Qr="boardCollapsed";function an({prs:e,host:t,projects:n,tisWarnHours:r,tisDangerHours:s,reviewWarnDays:l,reviewDangerDays:d,repositories:m,workItemLocatorBase:b,sortField:p,sortDir:I,onSortChange:C,hostScope:L,onHostScopeChange:g,awaitingFirstSync:y,syncing:f,autoSyncEnabled:c,onDismiss:v,onProjectAssign:D,onBulkSetSeen:B,onBulkDismiss:T,onBulkSetFavorite:H,viewMode:Z="list",onViewModeChange:E,request:q}){let j=Pt(),[w,z]=u("all"),[X,V]=u(""),[A,Q]=u(new Set),[se,F]=u(!1),[me,re]=u(Z),[M,_]=u(!1),[N,ee]=u(!1),[fe,xe]=u(()=>new Set),[P,U]=u(null),G=Y(null),W=j?"list":E?Z:me,be=i=>{i==="board"&&z("all"),i==="list"&&_(!1),E?E(i):re(i)};$(()=>{let i=!0;return t.storage.get(Yr).then(k=>{i&&typeof k=="boolean"&&ee(k)}),t.storage.get(Qr).then(k=>{!i||!Array.isArray(k)||xe(new Set(k.filter(Ur)))}),()=>{i=!1}},[t]);let Je=i=>{ee(i),t.storage.set(Yr,i)},na=i=>{xe(k=>{let O=new Set(k);return O.has(i)?O.delete(i):O.add(i),t.storage.set(Qr,[...O]),O})},Ae=oe(()=>{let i=[];for(let k of e){let O=_t(k.url);i.includes(O)||i.push(O)}return i},[e]),we=oe(()=>{if(L.length===0)return e;let i=new Set(L);return e.filter(k=>i.has(_t(k.url)))},[e,L]),ie=oe(()=>{let i=new Map;for(let k of we)i.set(k.status,(i.get(k.status)??0)+1);return i},[we]),Re=oe(()=>W==="board"||w==="all"?we:we.filter(i=>i.status===w),[we,w,W]),Oe=oe(()=>{let i=X.trim().toLowerCase();return i?Re.filter(k=>ws(k).includes(i)):Re},[Re,X]),le=oe(()=>{let i=I==="asc"?1:-1,k=[...Oe];return p==="favorites"?(k.sort(Cs),k):(k.sort((O,ne)=>{let ue=0;switch(p){case"created":ue=(O.createdAt??0)-(ne.createdAt??0);break;case"status":ue=Ut(O.status)-Ut(ne.status);break;case"statusUpdated":ue=O.lastStatusChange-ne.lastStatusChange;break;default:ue=(O.updatedAt||O.lastChecked||O.lastStatusChange)-(ne.updatedAt||ne.lastChecked||ne.lastStatusChange);break}if(ue===0){let Ne=mt(O)?1:0,gt=mt(ne)?1:0;return Ne!==gt?gt-Ne:(ne.createdAt??0)-(O.createdAt??0)}return ue*i}),k)},[Oe,p,I]),ge=oe(()=>$r(Dt(le)),[le]);$(()=>{q&&(q.query!==void 0&&V(q.query),q.revealUrl&&U(q.revealUrl))},[q]);let Pe=P?e.find(i=>i.url===P):void 0;$(()=>{P&&!Pe&&U(null)},[P,Pe]);let He=oe(()=>{if(!Pe)return null;let i=ct(Pe.repo,m,r??Ke,s??Ze),k=Ft(Pe.repo,m,l??Ea,d??Ba),O=(m??[]).find(ne=>`${ne.owner}/${ne.repo}`.toLowerCase()===Pe.repo.toLowerCase());return{tisWarnHours:i.warnHours,tisDangerHours:i.dangerHours,reviewWarnDays:k.warnDays,reviewDangerDays:k.dangerDays,sfciGated:O?.sfciGated===!0,ignoredFailingChecks:O?.ignoredFailingChecks}},[Pe,m,r,s,l,d]),Fa=oe(()=>we.filter(mt).length,[we]),Ye=oe(()=>le.map(i=>i.url),[le]),Le=oe(()=>Ye.filter(i=>A.has(i)),[Ye,A]),$e=le.length>0&&Le.length===le.length,Qe=Le.length>0&&!$e,ga=i=>{Q(k=>{let O=new Set(k);return O.has(i)?O.delete(i):O.add(i),O})},sa=()=>{Q($e||Qe?new Set:new Set(Ye))},ia=()=>Q(new Set),ha=Le.length>0?Le:Ye,he=ha.every(i=>{let k=e.find(O=>O.url===i);return k?!mt(k):!0}),R=Ss(Le,e);if(e.length===0){if(y){let i=f||c;return o("div",{className:"prm-empty",children:[i?a(K,{size:32,className:"prm-spin","aria-hidden":!0}):a(Se,{size:32,"aria-hidden":!0}),a("h3",{children:i?"Checking for your PRs\u2026":"No sync yet"}),a("p",{children:i?"PR Monitor is syncing with GitHub to find the pull requests you authored.":"Auto-sync is off. Run a sync from the header to find your pull requests."})]})}return o("div",{className:"prm-empty",children:[a(Se,{size:32,"aria-hidden":!0}),a("h3",{children:"No pull requests monitored"}),a("p",{children:"Pull a specific PR from the header, or connect a repository in Settings so a sync surfaces its PRs."})]})}let S=o("div",{className:"prm-list-toolbar",children:[o("div",{className:"prm-list-controls",children:[o("div",{className:"prm-view-toggle",role:"group","aria-label":"View",children:[o("button",{type:"button",className:"prm-view-toggle-btn","aria-pressed":W==="list",title:"List view",onClick:()=>be("list"),children:[a(tt,{size:13,"aria-hidden":!0}),a("span",{children:"List"})]}),o("button",{type:"button",className:"prm-view-toggle-btn","aria-pressed":W==="board",title:"Board view",onClick:()=>be("board"),children:[a(Ca,{size:13,"aria-hidden":!0}),a("span",{children:"Board"})]})]}),W==="list"&&a("label",{className:"prm-select-all",title:$e?"Clear selection":"Select all shown PRs",children:a("input",{type:"checkbox",checked:$e,ref:i=>{i&&(i.indeterminate=Qe)},onChange:sa,"aria-label":$e?"Clear selection":"Select all shown PRs"})}),W==="list"&&o("span",{className:"prm-shown-count","aria-live":"polite",children:[le.length," shown"]}),o("div",{className:"prm-search",children:[a(oa,{size:12,"aria-hidden":!0}),a("input",{type:"search",className:"prm-search-input",placeholder:"Search PRs\u2026",value:X,onChange:i=>V(i.target.value),"aria-label":"Search PRs"})]}),o("button",{type:"button",ref:G,className:`prm-btn prm-btn--sm ${L.length>0?"is-active":""}`,onClick:()=>F(i=>!i),title:"Filter by host","aria-expanded":se,children:[a(at,{size:12}),o("span",{children:["Host",L.length>0&&o("span",{className:"prm-unread-count",children:[" (",L.length,")"]})]}),a(da,{size:12})]}),se&&a(Nr,{anchorRef:G,hosts:Ae,selectedHosts:L,onClose:()=>F(!1),onToggleHost:i=>g(L.includes(i)?L.filter(k=>k!==i):[...L,i]),onSelectAll:()=>g([]),shortHost:wr}),W==="board"&&o(te,{children:[o("button",{type:"button",className:`prm-btn prm-btn--sm ${M?"is-active":""}`,"aria-pressed":M,title:"Select cards for bulk actions",onClick:()=>_(i=>!i),children:[a(wa,{size:12}),a("span",{children:"Select"})]}),ge>0&&o("button",{type:"button",className:`prm-btn prm-btn--sm ${N?"is-active":""}`,"aria-pressed":N,title:N?"Hide empty columns":`Show ${ge} empty column${ge===1?"":"s"}`,onClick:()=>Je(!N),children:[a(Ja,{size:12}),a("span",{children:N?"Hide empty":`Empty (${ge})`})]})]}),W==="list"&&o("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:()=>B(ha,!he),title:Le.length>0?`Mark the ${Le.length} selected PR(s) ${he?"unread":"read"}`:`Mark all shown PRs ${he?"unread":"read"}`,children:[a(aa,{size:12}),o("span",{children:[he?"Mark unread":"Mark read",Fa>0&&o("span",{className:"prm-unread-count",children:[" (",Fa,")"]})]})]}),W==="list"&&o("div",{className:"prm-sort",title:"Sort order",children:[a(ke,{ariaLabel:"Sort field",className:"prm-input prm-input--select prm-sort-select",value:p,options:Jr.map(i=>({value:i.id,label:i.label,description:i.title})),onChange:i=>C(i,I),searchable:!1}),a("button",{type:"button",className:"prm-btn prm-btn--sm prm-sort-dir",onClick:()=>C(p,I==="asc"?"desc":"asc"),disabled:p==="favorites",title:p==="favorites"?"Favorites first uses a fixed order":I==="asc"?"Ascending \u2014 click for descending":"Descending \u2014 click for ascending","aria-label":I==="asc"?"Sorted ascending":"Sorted descending",children:I==="asc"?a(Wa,{size:12}):a(Va,{size:12})})]})]}),W==="list"&&o("div",{className:"prm-segment-tabs",role:"tablist","aria-label":"Filter by status",children:[o("button",{type:"button",role:"tab","aria-selected":w==="all",className:`prm-segment-tab ${w==="all"?"active":""}`,onClick:()=>z("all"),title:"Show all monitored PRs",children:["All ",a("span",{className:"prm-segment-count",children:we.length})]}),Zr.map(i=>{let k=ie.get(i)??0;return o("button",{type:"button",role:"tab","aria-selected":w===i,className:`prm-segment-tab prm-segment-tab--${i} ${w===i?"active":""}`,onClick:()=>z(i),title:`Show PRs in "${ye(i)}"`,children:[ye(i)," ",a("span",{className:"prm-segment-count",children:k})]},i)})]}),Le.length>0&&o("div",{className:"prm-bulk-bar",children:[a("button",{type:"button",className:"prm-bulk-clear",onClick:ia,title:"Clear selection","aria-label":"Clear selection",children:a(Xe,{size:12})}),o("span",{className:"prm-bulk-count",children:[Le.length," selected"]}),o("div",{className:"prm-bulk-actions",children:[o("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:()=>B(Le,!he),title:`Mark the selected PR(s) ${he?"unread":"read"}`,children:[he?a(pa,{size:12}):a(aa,{size:12}),a("span",{children:he?"Mark unread":"Mark read"})]}),o("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:()=>H(Le,R.favorite),title:`${R.label} the selected PR(s)`,children:[a(Be,{size:12,...R.favorite?{}:{fill:"currentColor"}}),a("span",{children:R.label})]}),o("button",{type:"button",className:"prm-btn prm-btn--sm prm-btn--danger",onClick:()=>{T(Le),ia()},title:"Dismiss the selected PR(s) \u2014 removes them from the monitored list",children:[a(ce,{size:12}),a("span",{children:"Dismiss"})]})]})]})]});return o("div",{className:`prm-list${W==="board"?" prm-list--board":""}`,children:[j?a(kr,{query:X,onQuery:V,status:w,onStatus:z,statuses:Zr.map(i=>({id:i,count:ie.get(i)??0})),hosts:Ae,hostScope:L,onHostScope:g,sortField:p,sortDir:I,onSort:C,sortFields:Jr,shownCount:le.length}):S,le.length===0?o("div",{className:"prm-empty prm-empty--filtered",children:[a(oa,{size:28,"aria-hidden":!0}),a("h3",{children:"No PRs match the current filter"}),a("p",{children:X.trim()?"Clear the search to see the rest.":'No PRs in this status. Switch to the "All" tab to see the rest.'}),o("div",{className:"prm-empty-actions",children:[X.trim()&&a("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:()=>V(""),title:"Clear search",children:"Clear search"}),w!=="all"&&a("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:()=>z("all"),title:"Show all PRs",children:"Show all"})]})]}):j?a(Ar,{prs:le,onOpen:i=>{U(i.url),mt(i)&&Ie(t,"markPrAsSeen",{url:i.url})}}):W==="board"?a(Wr,{prs:le,host:t,tisWarnHours:r,tisDangerHours:s,repositories:m,selected:A,selectMode:M,showEmpty:N,collapsed:fe,onToggleCollapse:na,onToggleSelect:ga,onDismiss:v,onOpen:U}):a("div",{className:"prm-tile-list",children:le.map(i=>{let k=ct(i.repo,m,r??Ke,s??Ze),O=Ft(i.repo,m,l??Ea,d??Ba),ne=(m??[]).find(ue=>`${ue.owner}/${ue.repo}`.toLowerCase()===i.repo.toLowerCase());return a(Dr,{pr:i,host:t,projects:n,tisWarnHours:k.warnHours,tisDangerHours:k.dangerHours,reviewWarnDays:O.warnDays,reviewDangerDays:O.dangerDays,sfciGated:ne?.sfciGated===!0,ignoredFailingChecks:ne?.ignoredFailingChecks,workItemLocatorBase:b,selected:A.has(i.url),onToggleSelect:ga,onDismiss:v,onProjectAssign:D},i.url)})}),Pe&&He&&a(Kr,{pr:Pe,host:t,projects:n,tisWarnHours:He.tisWarnHours,tisDangerHours:He.tisDangerHours,reviewWarnDays:He.reviewWarnDays,reviewDangerDays:He.reviewDangerDays,sfciGated:He.sfciGated,ignoredFailingChecks:He.ignoredFailingChecks,workItemLocatorBase:b,onClose:()=>U(null),onDismiss:i=>{U(null),v(i)},onProjectAssign:D})]})}function tn({host:e,onClose:t,onPulled:n}){let[r,s]=u([]),[l,d]=u(!1),[m,b]=u(""),[p,I]=u(""),[C,L]=u(!1),[g,y]=u(null);$(()=>{let v=!0;return e.call("listRepos").then(D=>{if(!v)return;let B=(D?.repos??[]).filter(T=>T.active&&T.connection==="connected");s(B),B.length>0&&b(`${B[0].host}|${B[0].owner}/${B[0].repo}`),d(!0)}).catch(()=>{v&&d(!0)}),()=>{v=!1}},[e]);let f=oe(()=>r.find(v=>`${v.host}|${v.owner}/${v.repo}`===m),[r,m]),c=async()=>{if(C)return;y(null);let v=Number(p.trim());if(!f){y("Select a repository.");return}if(!Number.isSafeInteger(v)||v<=0){y("Enter a valid PR number.");return}L(!0);try{let D=await e.call("pullPr",{host:f.host,fullName:`${f.owner}/${f.repo}`,number:v});D?.ok&&Array.isArray(D.prs)?n(D.prs):y(D?.error||"Failed to pull PR.")}catch(D){y(D instanceof Error?D.message:String(D))}finally{L(!1)}};return o(pe,{title:"Add PR",titleId:"prm-pull-title",icon:a(Se,{size:16}),onClose:t,busy:C,children:[o("div",{className:"prm-modal-body",children:[a("p",{className:"prm-modal-desc",children:"Import a specific pull request by number."}),o("label",{className:"prm-field",children:[a("span",{className:"prm-field-label",children:"Repository"}),l&&r.length===0?a("span",{className:"prm-field-hint",children:"No connected repositories. Connect one in Settings first."}):a(ke,{ariaLabel:"Repository",className:"prm-input prm-input--select",value:m,options:r.map(v=>({value:`${v.host}|${v.owner}/${v.repo}`,label:`${v.owner}/${v.repo} (${v.shortHost})`})),onChange:b,disabled:C||!l,placeholder:l?"Choose a repository":"Loading\u2026"})]}),o("label",{className:"prm-field",children:[a("span",{className:"prm-field-label",children:"PR number"}),a("input",{type:"number",min:1,step:1,"aria-invalid":!!g,"aria-describedby":g?"prm-pull-error":void 0,value:p,placeholder:"e.g. 42",className:"prm-input",onChange:v=>{I(v.target.value),g&&y(null)},onKeyDown:v=>{v.key==="Enter"&&!C&&(v.preventDefault(),c())},disabled:C||r.length===0})]}),g&&a("div",{className:"prm-modal-error",id:"prm-pull-error",role:"alert",children:g})]}),o("footer",{className:"prm-modal-footer",children:[a("button",{type:"button",className:"prm-btn",onClick:t,disabled:C,title:"Cancel without adding",children:"Cancel"}),o("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:()=>{c()},disabled:C||r.length===0||!p.trim(),title:"Add this PR to the monitored list",children:[C?a(K,{size:13,className:"prm-spin"}):null,a("span",{children:"Add"})]})]})]})}function on({anchorRef:e,host:t,selectedRepos:n,onClose:r,onToggleRepo:s,onSelectAll:l,onSync:d}){let{ref:m,position:b}=Mt(e,r,!0),[p,I]=u([]);if($(()=>{let L=!0;return t.call("listRepos").then(g=>{L&&I((g?.repos??[]).filter(y=>y.active&&y.connection==="connected"))}).catch(()=>{}),()=>{L=!1}},[t]),typeof document>"u")return null;let C=n.length===0;return va(o(te,{children:[a("div",{className:"prm-project-menu-backdrop",onMouseDown:L=>{L.stopPropagation(),r()}}),o("div",{className:"prm-tile-menu prm-sync-filter",ref:m,style:{position:"fixed",...b},"aria-label":"Sync & Filter",role:"menu",children:[o("div",{className:"prm-sync-filter-header",children:[a("strong",{children:"Sync & Filter"}),a("span",{className:"prm-sync-filter-desc",children:"Filter the list and choose what to sync."})]}),o("button",{type:"button",className:`prm-project-menu-item ${C?"is-active":""}`,role:"menuitemcheckbox","aria-checked":C,onClick:L=>{L.stopPropagation(),l()},title:"Show and sync all repositories",children:[a("span",{className:"prm-sync-filter-check",children:C&&a(Ee,{size:12})}),"All repositories"]}),p.map(L=>{let g=`${L.owner}/${L.repo}`,y=n.includes(g);return o("button",{type:"button",className:`prm-project-menu-item ${y?"is-active":""}`,role:"menuitemcheckbox","aria-checked":y,onClick:f=>{f.stopPropagation(),s(g)},title:`Filter/sync ${g}`,children:[a("span",{className:"prm-sync-filter-check",children:y&&a(Ee,{size:12})}),g," ",o("span",{className:"prm-sync-filter-host",children:["(",L.shortHost,")"]})]},`${L.host}|${g}`)}),a("div",{className:"prm-tile-menu-divider"}),o("div",{className:"prm-sync-filter-footer",children:[a("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:r,title:"Close without changing the selection",children:"Close"}),a("button",{type:"button",className:"prm-btn prm-btn--sm prm-btn--primary",onClick:()=>{d(n),r()},title:C?"Sync all repositories now":"Sync the selected repositories now",children:C?"Sync All":`Sync ${n.length}`})]})]})]}),document.body)}function ra({title:e,subtitle:t,actions:n}){return o("header",{className:"prm-area-header",children:[o("div",{className:"prm-area-heading",children:[a("h3",{children:e}),a("p",{children:t})]}),n&&a("div",{className:"prm-area-actions",children:n})]})}function Nt({state:e}){return e==="checking"?o("span",{className:"prm-conn-pill prm-conn-pill--checking",children:[a(K,{size:11,className:"prm-spin"})," Checking"]}):e==="connected"?o("span",{className:"prm-conn-pill prm-conn-pill--connected",children:[a(Ce,{size:11})," Connected"]}):o("span",{className:"prm-conn-pill prm-conn-pill--disconnected",children:[a(Me,{size:11})," Disconnected"]})}function Et({title:e,message:t,confirmLabel:n="OK",cancelLabel:r="Cancel",danger:s,busy:l,onConfirm:d,onCancel:m}){return o(pe,{title:e,onClose:m,busy:l,children:[a("div",{className:"prm-modal-body",children:t}),o("footer",{className:"prm-modal-footer",children:[a("button",{type:"button",className:"prm-btn",onClick:m,disabled:l,children:r}),o("button",{type:"button",className:`prm-btn ${s?"prm-btn--danger":"prm-btn--primary"}`,onClick:d,disabled:l,children:[l?a(K,{size:13,className:"prm-spin"}):null,a("span",{children:n})]})]})]})}function rn({host:e}){let[t,n]=u(()=>{let c=e.cache.get(ft);return c?.ok&&Array.isArray(c.orgs)?c.orgs:null}),[r,s]=u(null),[l,d]=u(!1),[m,b]=u(null),[p,I]=u(!1),[C,L]=u(!1),g=ae(async()=>{try{let c=await e.call("listOrgs");c?.ok&&Array.isArray(c.orgs)?(n(c.orgs),s(null)):(n([]),c?.error&&s(c.error))}catch(c){n([]),s(c instanceof Error?c.message:String(c))}},[e]);$(()=>{g()},[g]);let y=async()=>{d(!0),s(null);try{let c=await e.call("rediscoverOrgs");!c?.ok&&c?.error&&s(c.error),await g()}catch(c){s(c instanceof Error?c.message:String(c))}finally{d(!1)}},f=async()=>{if(m){I(!0);try{let c=await e.call("deleteOrg",{host:m.host,login:m.login});!c?.ok&&c?.error&&e.toast(c.error,"error"),await g()}catch(c){e.toast(c instanceof Error?c.message:String(c),"error")}finally{I(!1),b(null)}}};return o("div",{className:"prm-area",children:[a(ra,{title:"Organizations",subtitle:"This list mirrors the GitHub accounts you are signed into.",actions:o(te,{children:[o("button",{type:"button",className:"prm-btn",onClick:()=>{y()},disabled:l,title:"Re-discover organizations from your gh accounts",children:[l?a(K,{size:13,className:"prm-spin"}):a(Ge,{size:13}),a("span",{children:"Re-discover"})]}),a("button",{type:"button",className:"prm-row-icon-btn",onClick:()=>L(!0),title:"How to add or remove organizations","aria-label":"How to add or remove organizations",children:a(_e,{size:16})})]})}),r&&a("div",{className:"prm-error",children:r}),t===null?o("div",{className:"prm-loading",children:[a(K,{size:14,className:"prm-spin"})," Loading organizations\u2026"]}):t.length===0?o("div",{className:"prm-area-empty",children:["No organizations found. Sign in with ",a("code",{children:"gh auth login"}),", then Re-discover."]}):a("div",{className:"prm-card-list",children:t.map(c=>o("div",{className:"prm-entity-card",children:[o("div",{className:"prm-entity-main",children:[o("div",{className:"prm-entity-title",children:[c.login," ",o("span",{className:"prm-entity-host",children:["(",c.shortHost,")"]})]}),a("div",{className:"prm-entity-sub",children:c.apiBaseUrl}),o("div",{className:"prm-entity-sub",children:["Authenticated as ",a("code",{children:c.login})]})]}),o("div",{className:"prm-entity-side",children:[a(Nt,{state:l?"checking":c.connection}),a("button",{type:"button",className:"prm-row-icon-btn prm-row-icon-btn--danger",onClick:()=>b(c),title:"Delete organization",children:a(ce,{size:15})})]})]},`${c.host}|${c.login}`))}),C&&o(pe,{title:"Adding & removing organizations",icon:a(_e,{size:16}),onClose:()=>L(!1),children:[o("div",{className:"prm-modal-body prm-help-body",children:[o("p",{children:["PR Monitor does not add organizations directly \u2014 the list mirrors the GitHub accounts the ",a("code",{children:"gh"})," CLI is signed into. To change it:"]}),o("ul",{children:[o("li",{children:[a("strong",{children:"Add"})," an account: run ",a("code",{children:"gh auth login"})," in a terminal and follow the prompts."]}),o("li",{children:[a("strong",{children:"Remove"})," an account: run ",a("code",{children:"gh auth logout"}),"."]}),o("li",{children:["Then click ",a("strong",{children:"Re-discover"})," here to refresh the list."]})]}),o("p",{children:["Deleting an organization from this screen only removes it (and its repos/PRs) from PR Monitor \u2014 your ",a("code",{children:"gh"})," credentials are left untouched."]})]}),a("footer",{className:"prm-modal-footer",children:a("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:()=>L(!1),children:a("span",{children:"Got it"})})})]}),m&&a(Et,{title:"Delete organization?",danger:!0,busy:p,message:o(te,{children:["Delete ",a("strong",{children:m.login})," (",m.shortHost,")? Its connected repositories and their monitored PRs will also be removed from PR Monitor. Your ",a("code",{children:"gh"})," credentials are left untouched."]}),confirmLabel:"Delete",onConfirm:()=>{f()},onCancel:()=>b(null)})]})}function Ps(e,t){try{let n=new URL(t);if(n.protocol!=="https:"&&n.protocol!=="http:")return;e.openExternal(t)}catch{}}function nn(e){return`https://${e.host}/${e.owner}/${e.repo}`}async function vs(e,t){await $a(t)?e.toast("Link copied","info"):e.toast("Failed to copy link","error")}function sn({host:e,onRepositoriesChanged:t}){let[n,r]=u(()=>{let w=e.cache.get(Ht);return w?.ok&&Array.isArray(w.repos)?w.repos:null}),[s,l]=u(()=>{let w=e.cache.get(ft);return w?.ok&&Array.isArray(w.orgs)?w.orgs:[]}),[d,m]=u(null),[b,p]=u(!1),[I,C]=u(!1),[L,g]=u(!1),[y,f]=u(null),[c,v]=u("general"),[D,B]=u(null),[T,H]=u(null),[Z,E]=u(!1),q=ae(async()=>{try{let[w,z]=await Promise.all([e.call("listRepos"),e.call("listOrgs")]);w?.ok&&Array.isArray(w.repos)?(r(w.repos),m(null)):(r([]),w?.error&&m(w.error)),l(z?.ok&&Array.isArray(z.orgs)?z.orgs:[])}catch(w){r([]),m(w instanceof Error?w.message:String(w))}},[e]);$(()=>{q()},[q]);let j=async()=>{if(T){E(!0);try{await e.call("deleteRepository",{host:T.host,owner:T.owner,repo:T.repo}),await q()}catch(w){e.toast(w instanceof Error?w.message:String(w),"error")}finally{E(!1),H(null)}}};return o("div",{className:"prm-area",children:[a(ra,{title:"Repositories",subtitle:"Manage your connected repositories",actions:o(te,{children:[o("button",{type:"button",className:"prm-btn",onClick:()=>C(!0),children:[a(Ge,{size:13})," ",a("span",{children:"Suggested for you"})]}),o("button",{type:"button",className:"prm-btn",onClick:()=>g(!0),children:[a(qa,{size:13})," ",a("span",{children:"Browse Repositories"})]}),o("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:()=>p(!0),children:[a(_a,{size:13})," ",a("span",{children:"Add repository manually"})]})]})}),d&&a("div",{className:"prm-error",children:d}),n===null?o("div",{className:"prm-loading",children:[a(K,{size:14,className:"prm-spin"})," Loading repositories\u2026"]}):n.length===0?o("div",{className:"prm-area-empty",children:["No repositories connected yet. Use ",a("strong",{children:"Suggested for you"}),","," ",a("strong",{children:"Browse"}),", or ",a("strong",{children:"Add repository manually"})," to get started."]}):a("div",{className:"prm-card-list",children:n.map(w=>o("div",{className:"prm-entity-card prm-repo-card",children:[o("div",{className:"prm-repo-top",children:[o("div",{className:"prm-entity-title",children:[a(je,{size:14,"aria-hidden":!0})," ",o("span",{children:[w.owner,"/",w.repo]}),a("span",{className:`prm-active-badge${w.active?"":" prm-active-badge--off"}`,children:w.active?"Active":"Inactive"}),a(Nt,{state:w.connection}),(()=>{let z=ut[w.buildTisPreset??w.tisPreset??Ct],X=dt[w.reviewTisPreset??St];return o(te,{children:[o("span",{className:"prm-tis-preset-pill",title:`Build preset \u2014 warns after ${z.warnHours}h, behind schedule after ${z.dangerHours}h`,children:[a(ze,{size:11,"aria-hidden":!0}),"Build: ",z.label]}),o("span",{className:"prm-tis-preset-pill",title:`Review preset \u2014 warns after ${X.warnDays}d, behind schedule after ${X.dangerDays}d`,children:[a(ze,{size:11,"aria-hidden":!0}),"Review: ",X.label]})]})})()]}),o("div",{className:"prm-repo-quick",children:[a("button",{type:"button",className:"prm-row-icon-btn prm-tip",title:"Open on GitHub","data-tip":"Open on GitHub","aria-label":"Open on GitHub",onClick:()=>Ps(e,nn(w)),children:a(Ue,{size:14})}),a("button",{type:"button",className:"prm-row-icon-btn prm-tip",title:"Copy link","data-tip":"Copy link","aria-label":"Copy link",onClick:()=>{vs(e,nn(w))},children:a(Ve,{size:14})})]})]}),o("div",{className:"prm-entity-sub prm-repo-meta",children:[o("span",{children:["Organization: ",w.orgLogin," (",w.shortHost,")"]}),o("span",{children:["Created ",Fe(w.createdAt)]})]}),o("div",{className:"prm-repo-actions",children:[o("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:()=>B(w),children:[a(Ma,{size:12})," ",a("span",{children:"Test Connection"})]}),o("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:()=>{v("general"),f(w)},children:[a(ta,{size:12})," ",a("span",{children:"Edit Repository"})]}),o("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:()=>{v("status"),f(w)},title:"Status Settings",children:[a(ze,{size:12})," ",a("span",{children:"Status Settings"})]}),o("button",{type:"button",className:"prm-btn prm-btn--sm",onClick:()=>{v("notifications"),f(w)},title:"Notification Settings",children:[a(qe,{size:12})," ",a("span",{children:"Notification Settings"})]}),o("button",{type:"button",className:"prm-btn prm-btn--sm prm-btn--danger-ghost",onClick:()=>H(w),children:[a(ce,{size:12})," ",a("span",{children:"Delete Repository"})]})]})]},`${w.host}|${w.owner}/${w.repo}`))}),b&&a(ks,{host:e,orgs:s,onClose:()=>p(!1),onAdded:async()=>{p(!1),await q()}}),I&&a(As,{host:e,onClose:()=>C(!1),onAdded:async()=>{await q()}}),L&&a(Rs,{host:e,onClose:()=>g(!1),onAdded:async()=>{await q()}}),y&&a(Ts,{host:e,repo:y,orgs:s,initialTab:c,onClose:()=>f(null),onSaved:async w=>{f(null),Array.isArray(w)&&(e.cache.set(de,w),e.cache.set(De,w.length),e.cache.refreshBadge()),t?.(),await q()}}),D&&a(Ms,{host:e,repo:D,onClose:()=>B(null),onResult:w=>{let z=w?"connected":"disconnected";r(X=>(X??[]).map(V=>V.host===D.host&&V.owner===D.owner&&V.repo===D.repo?{...V,connection:z}:V))}}),T&&a(Et,{title:"Delete repository?",danger:!0,busy:Z,message:"Are you sure you want to delete this repository? This will also delete all associated PRs.",confirmLabel:"Delete Repository",onConfirm:()=>{j()},onCancel:()=>H(null)})]})}function ks({host:e,orgs:t,onClose:n,onAdded:r}){let[s,l]=u(""),[d,m]=u(t[0]?`${t[0].host}|${t[0].login}`:""),[b,p]=u(null),[I,C]=u(!1),L=async()=>{let g=t.find(y=>`${y.host}|${y.login}`===d);if(!g){p("Please select an organization.");return}C(!0),p(null);try{let y=await e.call("addRepository",{ref:s.trim(),host:g.host,orgLogin:g.login});y?.ok?r():p(y?.error||"Failed to add repository.")}catch(y){p(y instanceof Error?y.message:String(y))}finally{C(!1)}};return o(pe,{title:"Add repository",icon:a(_a,{size:14}),onClose:n,busy:I,children:[o("div",{className:"prm-modal-body",children:[o("label",{className:"prm-field",children:[a("span",{className:"prm-field-label",children:"Repository"}),a("input",{type:"text",className:"prm-input",placeholder:"owner/repo (e.g. my-org/my-repo)",value:s,spellCheck:!1,onChange:g=>{l(g.target.value),b&&p(null)},onKeyDown:g=>{g.key==="Enter"&&!I&&(g.preventDefault(),L())}}),a("span",{className:"prm-field-hint",children:"Enter as owner/repo, a full GitHub URL, or an SSH clone URL."})]}),o("label",{className:"prm-field",children:[a("span",{className:"prm-field-label",children:"Organization"}),a(ke,{ariaLabel:"Organization",className:"prm-input prm-input--select",value:d,options:t.map(g=>({value:`${g.host}|${g.login}`,label:`${g.login} (${g.shortHost})`})),onChange:m,placeholder:"No organizations",disabled:!t.length})]}),b&&a("div",{className:"prm-modal-error",role:"alert",children:b})]}),o("footer",{className:"prm-modal-footer",children:[a("button",{type:"button",className:"prm-btn",onClick:n,disabled:I,children:"Cancel"}),o("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:()=>{L()},disabled:I||!s.trim(),children:[I?a(K,{size:13,className:"prm-spin"}):null,a("span",{children:"Add Repository"})]})]})]})}function As({host:e,onClose:t,onAdded:n}){let[r,s]=u(null),[l,d]=u(new Set),[m,b]=u(null),[p,I]=u(!1),C=ae(async()=>{s(null),b(null);try{let f=await e.call("suggestRepositories");f?.ok&&Array.isArray(f.repos)?(s(f.repos),d(new Set(f.repos.filter(c=>c.alreadyAdded).map(c=>c.fullName)))):(s([]),f?.error&&b(f.error))}catch(f){s([]),b(f instanceof Error?f.message:String(f))}},[e]);$(()=>{C()},[C]);let L=f=>{f.alreadyAdded||d(c=>{let v=new Set(c);return v.has(f.fullName)?v.delete(f.fullName):v.add(f.fullName),v})},g=async()=>{if(!r)return;let f=r.filter(c=>!c.alreadyAdded&&l.has(c.fullName));if(f.length!==0){I(!0);try{await e.call("addRepositories",{repos:f.map(c=>({owner:c.owner,repo:c.repo,host:c.host,orgLogin:c.orgLogin}))}),await n(),t()}catch(c){e.toast(c instanceof Error?c.message:String(c),"error")}finally{I(!1)}}},y=r?r.filter(f=>!f.alreadyAdded&&l.has(f.fullName)).length:0;return o(pe,{title:"Suggested for you",icon:a(Ge,{size:14}),onClose:t,busy:p,wide:!0,children:[o("div",{className:"prm-modal-body",children:[a("p",{className:"prm-field-hint",style:{marginBottom:"12px"},children:"Repositories where you authored or reviewed PRs in the last 90 days."}),r===null?o("div",{className:"prm-loading",children:[a(K,{size:14,className:"prm-spin"})," Looking at your activity in the last 90 days\u2026"]}):m?a("div",{className:"prm-modal-error",role:"alert",children:m}):r.length===0?o("div",{className:"prm-area-empty",children:["No repositories found in your last 90 days of activity. To monitor a repository, author or review a pull request in it, then Rescan \u2014 or close this dialog and add repositories manually via"," ",a("strong",{children:"Add repository manually"}),"."]}):a("div",{className:"prm-suggested-list",children:r.map(f=>o("label",{className:"prm-suggested-row",children:[a("input",{type:"checkbox",checked:l.has(f.fullName),disabled:f.alreadyAdded,onChange:()=>L(f)}),o("span",{className:"prm-suggested-main",children:[a("span",{className:"prm-entity-title",children:f.fullName}),o("span",{className:"prm-entity-sub",children:[f.prCount," PRs \xB7 ",Fe(f.lastActivity)]})]}),f.alreadyAdded&&o("span",{className:"prm-suggested-added",children:[a(Ce,{size:13})," Already added"]})]},f.fullName))})]}),o("footer",{className:"prm-modal-footer",children:[o("button",{type:"button",className:"prm-btn",onClick:()=>{C()},disabled:p||r===null,children:[a(Ge,{size:13})," ",a("span",{children:"Rescan"})]}),a("button",{type:"button",className:"prm-btn",onClick:t,disabled:p,children:"Cancel"}),o("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:()=>{g()},disabled:p||y===0,children:[p?a(K,{size:13,className:"prm-spin"}):null,a("span",{children:p?"Adding\u2026":y>0?`Add ${y} Selected`:"Add Selected"})]})]})]})}function Rs({host:e,onClose:t,onAdded:n}){let[r,s]=u(""),[l,d]=u(null),[m,b]=u(!0),[p,I]=u(!1),[C,L]=u(!1),[g,y]=u(1),[f,c]=u(null),[v,D]=u(new Set),[B,T]=u(new Set),[H,Z]=u(new Set),[E,q]=u(!1),j=ae(async(M,_)=>{_?I(!0):b(!0),c(null);try{let N=await e.call("listAllRepositories",{page:M}),ee=N?.ok&&Array.isArray(N.repos)?N.repos:[];L(!!N?.hasMore),Z(new Set(Array.isArray(N?.incompleteOwners)?N.incompleteOwners:[])),d(fe=>{if(!_||!fe)return ee;let xe=new Set(fe.map(P=>`${P.host}|${P.fullName}`));return[...fe,...ee.filter(P=>!xe.has(`${P.host}|${P.fullName}`))]}),N&&N.ok===!1&&N.error&&c(N.error)}catch(N){c(N instanceof Error?N.message:String(N)),_||d([])}finally{b(!1),I(!1)}},[e]);$(()=>{j(1,!1)},[j]);let w=()=>{let M=g+1;y(M),j(M,!0)},z=l??[],X=r.trim().toLowerCase(),V=X?z.filter(M=>M.fullName.toLowerCase().includes(X)):z,A=M=>{D(_=>{let N=new Set(_);return N.has(M)?N.delete(M):N.add(M),N})},Q=M=>{T(_=>{let N=new Set(_);return N.has(M)?N.delete(M):N.add(M),N})},se=M=>`${M.host}|${M.fullName}`,F=(()=>{let M=new Map;for(let _ of V){let N=M.get(_.owner)??[];N.push(_),M.set(_.owner,N)}return Array.from(M.entries())})(),me=async()=>{let M=V.filter(_=>!_.alreadyAdded&&v.has(se(_)));if(M.length!==0){q(!0);try{await e.call("addRepositories",{repos:M.map(_=>({owner:_.owner,repo:_.repo,host:_.host,orgLogin:_.owner}))}),await n(),t()}catch(_){e.toast(_ instanceof Error?_.message:String(_),"error")}finally{q(!1)}}},re=V.filter(M=>!M.alreadyAdded&&v.has(se(M))).length;return o(pe,{title:"Browse Repositories",icon:a(qa,{size:14}),onClose:t,busy:E,wide:!0,children:[o("div",{className:"prm-modal-body",children:[a("div",{className:"prm-browse-controls",children:a("input",{type:"text",className:"prm-input",placeholder:"Filter repositories across all your organizations\u2026",value:r,spellCheck:!1,autoFocus:!0,onChange:M=>s(M.target.value)})}),f&&a("div",{className:"prm-modal-error",role:"alert",children:f}),m?o("div",{className:"prm-loading",children:[a(K,{size:14,className:"prm-spin"})," Loading repositories\u2026"]}):o("div",{className:"prm-browse-list",children:[F.map(([M,_])=>{let N=!B.has(M);return o("div",{className:"prm-browse-group",children:[o("button",{type:"button",className:"prm-browse-group-header",onClick:()=>Q(M),"aria-expanded":N,children:[a(ua,{size:13,className:`prm-disclosure${N?" is-open":""}`,"aria-hidden":!0}),a("span",{className:"prm-browse-group-name",children:M}),o("span",{className:"prm-browse-group-count",title:!X&&H.has(M)?`${_.length} loaded \u2014 more available, use Load more`:void 0,children:["(",_.length,!X&&H.has(M)?"\u2026":"",")"]})]}),N&&_.map(ee=>ee.alreadyAdded?o("div",{className:"prm-checkbox-row prm-browse-repo-row prm-browse-repo-row--added",children:[o("span",{children:[a(je,{size:13,"aria-hidden":!0})," ",ee.fullName,ee.isPrivate&&a("span",{className:"prm-added-tag",children:" \xB7 private"})]}),o("span",{className:"prm-conn-pill prm-conn-pill--connected",children:[a(Ce,{size:11,"aria-hidden":!0})," Connected"]})]},se(ee)):o("label",{className:"prm-checkbox-row prm-browse-repo-row",children:[a("input",{type:"checkbox",checked:v.has(se(ee)),onChange:()=>A(se(ee))}),o("span",{children:[a(je,{size:13,"aria-hidden":!0})," ",ee.fullName,ee.isPrivate&&a("span",{className:"prm-added-tag",children:" \xB7 private"})]})]},se(ee)))]},M)}),V.length===0&&a("div",{className:"prm-area-empty",children:X?"No repositories match your filter.":"No repositories found."}),C&&!X&&o("button",{type:"button",className:"prm-btn prm-browse-load-more",onClick:w,disabled:p,children:[p?a(K,{size:13,className:"prm-spin"}):null,a("span",{children:p?"Loading\u2026":"Load more"})]})]})]}),o("footer",{className:"prm-modal-footer",children:[a("button",{type:"button",className:"prm-btn",onClick:t,disabled:E,children:"Cancel"}),o("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:()=>{me()},disabled:E||re===0,children:[E?a(K,{size:13,className:"prm-spin"}):null,a("span",{children:re>0?`Add ${re} Selected`:"Add Selected"})]})]})]})}function Ts({host:e,repo:t,orgs:n,initialTab:r="general",onClose:s,onSaved:l}){let[d,m]=u(r),[b,p]=u(`${t.owner}/${t.repo}`),[I,C]=u(t.orgLogin),[L,g]=u(t.active),[y,f]=u(t.buildTisPreset??t.tisPreset??Ct),[c,v]=u(t.reviewTisPreset??St),[D,B]=u(t.sfciGated===!0),[T,H]=u((t.ignoredFailingChecks??[]).some(A=>A.toLowerCase().includes("snyk"))),[Z,E]=u(t.notifyInApp??!0),[q,j]=u(null),[w,z]=u(!1),X=n.filter(A=>A.host===t.host),V=async()=>{z(!0),j(null);try{let A=await e.call("updateRepository",{key:{host:t.host,owner:t.owner,repo:t.repo},ref:b.trim(),orgLogin:I,active:L,buildTisPreset:y,reviewTisPreset:c,sfciGated:D,ignoredFailingChecks:T?["Snyk"]:[],notifyInApp:Z});A?.ok?l(A.prs):j(A?.error||"Failed to save settings.")}catch(A){j(A instanceof Error?A.message:String(A))}finally{z(!1)}};return o(pe,{title:o("span",{className:"prm-dialog-title",children:["Repository Settings ",o("span",{className:"prm-entity-sub",children:[t.owner,"/",t.repo]})]}),icon:a(ta,{size:14}),onClose:s,busy:w,children:[o("nav",{className:"prm-dialog-tabs","aria-label":"Repository settings sections",children:[o("button",{type:"button",className:`prm-dialog-tab${d==="general"?" active":""}`,"aria-current":d==="general"?"page":void 0,onClick:()=>m("general"),children:[a(ta,{size:12})," General"]}),o("button",{type:"button",className:`prm-dialog-tab${d==="status"?" active":""}`,"aria-current":d==="status"?"page":void 0,onClick:()=>m("status"),children:[a(ze,{size:12})," Status"]}),o("button",{type:"button",className:`prm-dialog-tab${d==="notifications"?" active":""}`,"aria-current":d==="notifications"?"page":void 0,onClick:()=>m("notifications"),children:[a(qe,{size:12})," Notifications"]})]}),o("div",{className:"prm-modal-body",children:[d==="general"?o(te,{children:[o("label",{className:"prm-checkbox-row",children:[a("input",{type:"checkbox",checked:L,onChange:A=>g(A.target.checked)}),o("span",{children:[a("strong",{children:"Repository is active"}),a("small",{children:"Inactive repositories won't surface new PRs."})]})]}),o("label",{className:"prm-field",children:[a("span",{className:"prm-field-label prm-field-label--strong",children:"Repository"}),a("span",{className:"prm-field-hint",children:"Format: owner/repo (e.g., facebook/react)"}),a("input",{type:"text",className:"prm-input",value:b,spellCheck:!1,onChange:A=>p(A.target.value)})]}),o("label",{className:"prm-field",children:[a("span",{className:"prm-field-label prm-field-label--strong",children:"Organization"}),a("span",{className:"prm-field-hint",children:"The GitHub account this repository belongs to."}),a(ke,{ariaLabel:"Organization",className:"prm-input prm-input--select",value:I,options:X.map(A=>({value:A.login,label:`${A.login} (${A.shortHost})`})),onChange:C})]})]}):d==="status"?o(te,{children:[o("label",{className:"prm-field",children:[a("span",{className:"prm-field-label prm-field-label--strong",children:"Build-phase preset"}),a("span",{className:"prm-field-hint",children:"Jenkins/CI time before the build pill is considered stalled (hours)."}),a(ke,{ariaLabel:"Build-phase preset",className:"prm-input prm-input--select",value:y,options:Object.values(ut).map(A=>({value:A.id,label:`${A.label} (${A.warnHours}h / ${A.dangerHours}h)`})),onChange:f,searchable:!1})]}),o("label",{className:"prm-field",children:[a("span",{className:"prm-field-label prm-field-label--strong",children:"Review-phase preset"}),a("span",{className:"prm-field-hint",children:"Review wait before the review pill is considered stalled (days). Drafts are excluded."}),a(ke,{ariaLabel:"Review-phase preset",className:"prm-input prm-input--select",value:c,options:Object.values(dt).map(A=>({value:A.id,label:`${A.label} (${A.warnDays}d / ${A.dangerDays}d)`})),onChange:v,searchable:!1})]}),o("label",{className:"prm-checkbox-row",children:[a("input",{type:"checkbox",checked:D,onChange:A=>B(A.target.checked)}),o("span",{children:[a("strong",{children:"SFCI Gated Repo"}),a("small",{children:"Build + merge run through the tok-gimlet SFCI job with manual action steps. A build only stalls after the SFCI-job comment appears; merge-stall reflects the pending action."})]})]}),o("label",{className:"prm-checkbox-row",children:[a("input",{type:"checkbox",checked:T,onChange:A=>H(A.target.checked)}),o("span",{children:[a("strong",{children:"Ignore Snyk failures for build status"}),a("small",{children:'A failing "Snyk" check counts as passing for build/merge status only. The status badge still shows Failing.'})]})]})]}):o("label",{className:"prm-checkbox-row",children:[a("input",{type:"checkbox",checked:Z,onChange:A=>E(A.target.checked)}),o("span",{children:[a("strong",{children:"In-app notifications"}),a("small",{children:"Show notifications for status changes on this repository."})]})]}),q&&a("div",{className:"prm-modal-error",role:"alert",children:q})]}),o("footer",{className:"prm-modal-footer",children:[a("button",{type:"button",className:"prm-btn",onClick:s,disabled:w,children:"Cancel"}),o("button",{type:"button",className:"prm-btn prm-btn--primary",onClick:()=>{V()},disabled:w,children:[w?a(K,{size:13,className:"prm-spin"}):null,a("span",{children:"Save Settings"})]})]})]})}function Ms({host:e,repo:t,onClose:n,onResult:r}){let[s,l]=u(null);return $(()=>{let d=!0;return(async()=>{try{let b=await e.call("testRepository",{host:t.host,owner:t.owner,repo:t.repo})??{ok:!1,error:"No response"};d&&(l(b),r?.(b.ok))}catch(m){d&&(l({ok:!1,error:m instanceof Error?m.message:String(m)}),r?.(!1))}})(),()=>{d=!1}},[e,t]),o(pe,{title:`Connection Test Results: ${t.owner}/${t.repo}`,icon:a(Ma,{size:14}),onClose:n,children:[a("div",{className:"prm-modal-body",children:s===null?o("div",{className:"prm-loading",children:[a(Ma,{size:14,className:"prm-spin"})," Testing connection\u2026"]}):s.ok?o("div",{className:"prm-test-result prm-test-result--ok",children:[a(Ce,{size:16})," All connection tests passed."]}):o("div",{className:"prm-test-result prm-test-result--fail",children:[a(Me,{size:16}),o("div",{children:[a("div",{children:s.error||"Connection failed."}),o("div",{className:"prm-field-hint",children:["Try ",o("code",{children:["gh auth login ",t.host]})," in a terminal, then test again."]})]})]})}),a("footer",{className:"prm-modal-footer",children:a("button",{type:"button",className:"prm-btn",onClick:n,children:"Close"})})]})}function Ds(e){let t=e.trim().split(/\s+/).filter(Boolean);return t.length===0?"?":t.length===1?t[0].slice(0,2).toUpperCase():(t[0][0]+t[t.length-1][0]).toUpperCase()}function ln({host:e}){let[t,n]=u(()=>{let p=e.cache.get(qt);return p?.ok?p.author??null:void 0}),[r,s]=u(null),[l,d]=u(!1),m=ae(async()=>{try{let p=await e.call("getAuthor");p?.ok?(n(p.author??null),s(null)):(n(null),p?.error&&s(p.error))}catch(p){n(null),s(p instanceof Error?p.message:String(p))}},[e]);$(()=>{m()},[m]);let b=t?.name||t?.login||"";return o("div",{className:"prm-area",children:[a(ra,{title:"Author",subtitle:"Monitored Author and how to identify per organization"}),r&&a("div",{className:"prm-error",children:r}),t===void 0?o("div",{className:"prm-loading",children:[a(K,{size:14,className:"prm-spin"})," Loading author\u2026"]}):t===null?o("div",{className:"prm-area-empty",children:["No authenticated author. Sign in with ",a("code",{children:"gh auth login"}),", then Re-discover from Organizations."]}):a("div",{className:"prm-card-list",children:o("div",{className:"prm-entity-card prm-author-card",children:[o("button",{type:"button",className:"prm-author-row",onClick:()=>d(p=>!p),"aria-expanded":l,children:[a("span",{className:"prm-avatar prm-avatar--initials","aria-hidden":!0,children:Ds(b)}),o("span",{className:"prm-author-id",children:[a("span",{className:"prm-entity-title",children:b}),t.email&&a("span",{className:"prm-entity-sub",children:t.email})]}),a(ua,{size:16,className:`prm-disclosure${l?" is-open":""}`,"aria-hidden":!0})]}),l&&o("div",{className:"prm-author-detail",children:[o("div",{className:"prm-kv",children:[a("span",{className:"prm-field-label",children:"Display Name"}),a("span",{children:b||"\u2014"})]}),o("div",{className:"prm-kv",children:[a("span",{className:"prm-field-label",children:"Email"}),a("span",{children:t.email||"\u2014"})]}),o("div",{className:"prm-kv",children:[a("span",{className:"prm-field-label",children:"GitHub Identities"}),a("div",{className:"prm-identity-list",children:t.identities.map(p=>o("div",{className:"prm-identity-row",children:[o("span",{children:[p.login," ",o("span",{className:"prm-entity-host",children:["(",p.shortHost,")"]})]}),p.connection==="connected"?a(Ce,{size:13,className:"prm-identity-verified","aria-label":"Verified"}):o("span",{className:"prm-identity-disconnected","aria-label":"Disconnected",children:[a(Me,{size:13})," Disconnected"]})]},`${p.host}|${p.login}`))})]})]})]})})]})}function dn({settings:e,update:t}){let n=e.notifyInApp??e.notifyOnChange;return o("div",{className:"prm-area",children:[a(ra,{title:"Notifications",subtitle:"How to be notified when pull request status changes"}),o("label",{className:"prm-checkbox-row",children:[a("input",{type:"checkbox",checked:n,onChange:r=>t({notifyInApp:r.target.checked,notifyOnChange:r.target.checked})}),o("span",{children:[a("strong",{children:"In-app notifications"}),a("small",{children:"Show a notification when a monitored PR changes status. Master switch \u2014 a repo or PR can still mute below this."})]})]}),o("label",{className:"prm-checkbox-row",children:[a("input",{type:"checkbox",checked:e.sendToInbox??!1,onChange:r=>t({sendToInbox:r.target.checked})}),o("span",{children:[a("strong",{children:"Send to Inbox"}),a("small",{children:"Also push status changes to your project Inbox. Requires the PR to be associated with a Project."})]})]}),o("section",{className:"prm-subsection",children:[a("h4",{className:"prm-subsection-title",children:"Sidebar badge"}),o("label",{className:"prm-radio-row",children:[a("input",{type:"radio",name:"prm-badge",checked:e.badgeMode==="unread",onChange:()=>t({badgeMode:"unread"})}),o("span",{children:[a("strong",{children:"Unread changes"}),a("small",{children:"Counts PRs with an unseen status change since you last viewed them."})]})]}),o("label",{className:"prm-radio-row",children:[a("input",{type:"radio",name:"prm-badge",checked:e.badgeMode==="total",onChange:()=>t({badgeMode:"total"})}),o("span",{children:[a("strong",{children:"Total count"}),a("small",{children:"Counts every monitored PR, read or unread."})]})]})]})]})}var un=[{value:15,label:"Every 15 minutes"},{value:30,label:"Every 30 minutes"},{value:60,label:"Every hour"},{value:120,label:"Every 2 hours"}],Ns=15;function cn(e){return new Date(e).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})}function Es(e,t){let n=Math.max(0,e-t),r=Math.round(n/6e4);if(r<=0)return"now";if(r<60)return`in ${r}m`;let s=Math.floor(r/60),l=r%60;return l?`in ${s}h ${l}m`:`in ${s}h`}function fn({settings:e,update:t,host:n}){let[r,s]=u(()=>n.cache.get(de)??[]),[l,d]=u(!1),[m,b]=u(()=>Date.now());$(()=>{let f=window.setInterval(()=>{let c=n.cache.get(de);c&&s(v=>v===c?v:c),b(Date.now())},1e3);return()=>window.clearInterval(f)},[n]);let p=e.autoSyncEnabled??!0,I=un.some(f=>f.value===e.pollIntervalMinutes)?e.pollIntervalMinutes:Ns,C=r.reduce((f,c)=>Math.max(f,c.lastChecked||0),0),L=p&&C?C+I*6e4:0,g=new Set(r.map(f=>f.repo)).size,y=async()=>{d(!0);try{let f=await n.call("pollAll");f?.ok&&Array.isArray(f.prs)&&(s(f.prs),n.cache.set(de,f.prs))}catch(f){n.toast(f instanceof Error?f.message:String(f),"error")}finally{d(!1)}};return o("div",{className:"prm-area",children:[a(ra,{title:"Auto-Sync Scheduling",subtitle:"Automatically sync PRs from all repositories on a schedule"}),o("label",{className:"prm-checkbox-row",children:[a("input",{type:"checkbox",checked:p,onChange:f=>t({autoSyncEnabled:f.target.checked})}),o("span",{children:[a("strong",{children:"Enable Auto-Sync"}),a("small",{children:"Automatically check all repositories for new PRs and sync statuses."})]})]}),o("div",{className:"prm-field",children:[a("label",{className:"prm-field-label",children:"Sync Interval"}),a(ke,{ariaLabel:"Sync Interval",className:"prm-input prm-input--select",value:String(I),options:un.map(f=>({value:String(f.value),label:f.label})),onChange:f=>t({pollIntervalMinutes:Number(f)}),searchable:!1}),a("span",{className:"prm-field-hint",children:"How often to check all active repositories for new pull requests."})]}),o("section",{className:"prm-subsection",children:[a("h4",{className:"prm-subsection-title",children:"Sync Status"}),o("div",{className:"prm-sync-status",children:[o("div",{className:"prm-kv",children:[a("span",{className:"prm-field-label",children:"Next sync"}),a("span",{children:L?o(te,{children:[Es(L,m)," ",o("span",{className:"prm-field-hint",children:["\xB7 ",cn(L)]})]}):"\u2014"})]}),o("div",{className:"prm-kv",children:[a("span",{className:"prm-field-label",children:"Last sync"}),a("span",{children:C?o(te,{children:[Fe(C)," ",o("span",{className:"prm-field-hint",children:["\xB7 ",cn(C)]})]}):""})]}),o("div",{className:"prm-sync-counts",children:[o("span",{className:"prm-sync-count",children:[a("strong",{children:g})," repositories checked"]}),o("span",{className:"prm-sync-count",children:[a("strong",{children:r.length})," monitored PRs"]})]})]}),o("button",{type:"button",className:"prm-btn prm-btn--primary prm-btn--inline",onClick:()=>{y()},disabled:l,children:[l?a(K,{size:13,className:"prm-spin"}):a(ve,{size:13}),a("span",{children:"Sync All Now"})]})]})]})}var Bs=[{label:"GITHUB",items:[{id:"organizations",label:"Organizations",icon:Ia},{id:"repositories",label:"Repositories",icon:La},{id:"author",label:"Author",icon:st}]},{label:"CONFIGURATION",items:[{id:"notifications",label:"Notifications",icon:qe}]},{label:"SYSTEM",items:[{id:"system",label:"System",icon:lt}]}];function pn({settings:e,onSave:t,onRepositoriesChanged:n,host:r}){let[s,l]=u(e.settingsActiveNav??Ot),d=b=>{let p={...e,...b};t(p),r.cache.set("settings",p),r.cache.refreshBadge()},m=b=>{l(b),d({settingsActiveNav:b})};return a("div",{className:"prm-settings-shell",children:o("div",{className:"prm-settings-body",children:[a("nav",{className:"prm-settings-nav","aria-label":"Settings sections",children:Bs.map(b=>o("div",{className:"prm-nav-group",children:[a("div",{className:"prm-nav-group-label",children:b.label}),b.items.map(p=>{let I=p.icon;return o("button",{type:"button",className:`prm-nav-row${s===p.id?" active":""}`,"aria-current":s===p.id,onClick:()=>m(p.id),children:[a(I,{size:15,"aria-hidden":!0}),a("span",{children:p.label})]},p.id)})]},b.label))}),o("div",{className:"prm-settings-pane",children:[s==="organizations"&&a(rn,{host:r}),s==="repositories"&&a(sn,{host:r,onRepositoriesChanged:n}),s==="author"&&a(ln,{host:r}),s==="notifications"&&a(dn,{settings:e,update:d}),s==="system"&&a(fn,{settings:e,update:d,host:r})]})]})})}function mn(e){return e.length===1?e[0]:e.length===2?`${e[0]} and ${e[1]}`:`${e.slice(0,-1).join(", ")}, and ${e[e.length-1]}`}function gn(e,t,n){return e===1?t:n}function hn(e){if(!e)return null;let t=e.disconnectedHosts??[],n=e.remoteGone??[],r=e.outageHosts??[];return t.length>0?{kind:"disconnect",subjects:t,action:"settings",message:`GitHub sign-in expired for ${mn(t)} \u2014 re-authenticate to resume syncing.`}:n.length>0?{kind:"remote-gone",subjects:n,action:"resolve",message:`${n.length} ${gn(n.length,"repository is","repositories are")} no longer reachable on GitHub.`}:r.length>0?{kind:"outage",subjects:r,action:"none",message:`GitHub ${gn(r.length,"is","is")} temporarily unreachable for ${mn(r)} \u2014 retrying automatically.`}:null}function Fs(e,t){let n=(e.repo??"").toLowerCase();if(n)return(t??[]).find(r=>`${r.owner}/${r.repo}`.toLowerCase()===n)}function xn(e,t){let n=Fs(e,t.repositories);if(!((n?n.notifyInApp!==!1:!0)&&!e.muted))return{inApp:!1,inbox:!1};let l=t.notifyInApp??t.notifyOnChange??!1,d=t.sendToInbox??!1;return{inApp:l,inbox:d&&!!e.projectId}}function bn(e){return e.replace(/[\\`*_[\]]/g,"\\$&").replace(/\r?\n/g," ").trim()}function Os(e){try{let t=new URL(e);if(t.protocol!=="http:"&&t.protocol!=="https:")return""}catch{return""}return e.replace(/[)\s]/g,encodeURIComponent)}async function In(e,t,n){for(let r of t){let s=zt(r.newStatus)>zt(r.oldStatus);if(!(r.newStatus==="failed"||r.newStatus==="conflict"||r.newStatus==="yellow"||r.newStatus==="green"||r.newStatus==="closed-merged"||r.newStatus==="closed-abandoned"||s))continue;let d=xn(r.pr,n);if(!d.inApp&&!d.inbox)continue;let m=bn(r.pr.repo),b=bn(r.pr.title),p=Os(r.pr.url),I=p?`[${b}](${p})`:b;if(d.inApp&&e.toast(`${r.pr.repo}#${r.pr.number}: ${ye(r.oldStatus)} \u2192 ${ye(r.newStatus)}`,"info"),d.inbox&&r.pr.projectId){let C=`**${m}#${r.pr.number}** \u2014 ${ye(r.oldStatus)} \u2192 **${ye(r.newStatus)}**

${I}`;try{await e.pushInbox({comments:C,projectId:r.pr.projectId,...r.newStatus==="failed"&&{offerAgentFix:!0}})}catch{e.toast(`PR Monitor: couldn't post inbox notification for ${r.pr.repo}#${r.pr.number}`,"error")}}}}var Zt="activeSubTab",Cn="listSort",Sn="hostScope",Jt="listView";function qs(e){try{let[t,n]=new URL(e).pathname.split("/").filter(Boolean);return t&&n?`${t}/${n}`:null}catch{return null}}function Yt({host:e,uiRequest:t}){let n=Pt(),[r,s]=u(!1),[l,d]=u(null),[m,b]=u(!1),[p,I]=u(()=>e.cache.get(de)??[]),[C,L]=u(!1),[g,y]=u(null),[f,c]=u("prs"),[v,D]=u(!1),[B,T]=u(null),[H,Z]=u(0),[E,q]=u(!1),[j,w]=u(!1),[z,X]=u(!1),[V,A]=u([]),[Q,se]=u("status"),[F,me]=u("asc"),[re,M]=u([]),[_,N]=u("board"),[ee,fe]=u(!1),[xe,P]=u(()=>({...br})),U=Y(null),G=Y(null),W=Y(!0);$(()=>(W.current=!0,()=>{W.current=!1}),[]),$(()=>{n||s(!1)},[n]);let[be,Je]=u(()=>e.listProjects());$(()=>{let h=!0;return T(null),D(!1),Promise.all([e.storage.get(Na),e.storage.get(Zt),e.call("listPrs"),e.storage.get(Cn),e.storage.get(Sn),e.storage.get(Jt)]).then(([S,i,k,O,ne,ue])=>{if(!h)return;O?.field&&se(O.field),O?.dir&&me(O.dir),Array.isArray(ne)&&M(ne),Kt(ue)&&N(ue);let Ne=S?{...Da,...S,relevanceModes:{...Da.relevanceModes,...S.relevanceModes}}:null;d(Ne),Ne&&(e.cache.set("settings",Ne),e.cache.refreshBadge?.()),i==="prs"||i==="settings"?c(i):(i==="board"||i==="list")&&(c("prs"),Kt(ue)||(N(i),e.storage.set(Jt,i)),e.storage.set(Zt,"prs")),Array.isArray(k)&&(I(k),e.cache.set(de,k),e.cache.set(De,k.length),e.cache.refreshBadge?.()),b(!0),D(!0),X(!0)}).catch(S=>{h&&(console.error("pr-monitor hydrate failed",S),T(S instanceof Error?S.message:String(S)),D(!0))}),()=>{h=!1}},[e,H]),$(()=>{let h=()=>{let i=e.cache.get(de);i&&I(O=>O===i?O:i);let k=e.listProjects();Je(O=>O.length===k.length&&O.every((ne,ue)=>ne.id===k[ue].id&&ne.name===k[ue].name&&ne.path===k[ue].path)?O:k)},S=window.setInterval(h,100);return()=>window.clearInterval(S)},[e]);let na=h=>{c(h),e.storage.set(Zt,h)},Ae=ae(async h=>{L(!0),y(null);try{let S=Array.isArray(h)&&h.length>0,k=S?await e.call("syncRepos",{repos:h}):await e.call("pollAll"),O=Date.now()+3e5;for(;(k.state==="running"||k.state==="queued")&&W.current&&Date.now()<O;)await new Promise(Ne=>window.setTimeout(Ne,250)),k=await e.call("syncStatus",{id:k.id});if((k.state===void 0||k.state==="succeeded")&&Array.isArray(k.prs)){let Ne=k.state==="succeeded"?await e.call("listPrs"):k.prs;if(!W.current)return;if(!Array.isArray(Ne))throw new Error("Could not refresh pull requests after syncing.");if(I(Ne),e.cache.set(de,Ne),e.cache.set(De,Ne.length),e.cache.refreshBadge?.(),Array.isArray(k.deltas)&&k.deltas.length>0){let gt=l??{...Da,...await e.storage.get(Na)};await In(e,k.deltas,gt)}}else!W.current||Date.now()>=O?y("Sync is still running. Check back shortly."):k?.error&&y(k.error);let ue=k?.health;!S&&ue&&P(ue)}catch(S){y(S instanceof Error?S.message:String(S))}finally{L(!1),fe(!0)}},[e]),we=Y(!1);$(()=>{!z||we.current||(we.current=!0,e.call("getSyncHealth").then(h=>{h?.ok&&h.health&&P(h.health)}).catch(()=>{}),Ae())},[z,Ae,e]);let ie=ae(async(h,S)=>{try{let i=await e.call("resolveRemoteGone",{repo:h,action:S});if(!i?.ok){e.toast(`Couldn't ${S} ${h} \u2014 ${i?.error??"unknown error"}`,"error");return}P(k=>({...k,remoteGone:k.remoteGone.filter(O=>O.toLowerCase()!==h.toLowerCase()),keptGone:S==="keep"?[...k.keptGone,h].filter((O,ne,ue)=>ue.indexOf(O)===ne):k.keptGone})),Ae()}catch(i){e.toast(`Couldn't ${S} ${h} \u2014 ${i instanceof Error?i.message:String(i)}`,"error")}},[e,Ae]),Re=ae(async h=>{try{let S=await e.call("removePr",h);S?.ok&&Array.isArray(S.prs)&&(I(S.prs),e.cache.set(de,S.prs),e.cache.set(De,S.prs.length),e.cache.refreshBadge?.())}catch(S){e.toast(`Couldn't remove PR \u2014 ${S instanceof Error?S.message:String(S)}`,"error")}},[e]),Oe=ae(async h=>{let S=p.find(i=>i.url===h);if(S)try{let i;S.source==="auto"?i=await e.call("dismissPr",{url:h}):i=await e.call("removePr",h),i?.ok&&Array.isArray(i.prs)&&(I(i.prs),e.cache.set(de,i.prs),e.cache.set(De,i.prs.length),e.cache.refreshBadge?.())}catch(i){e.toast(`Couldn't dismiss PR \u2014 ${i instanceof Error?i.message:String(i)}`,"error")}},[e,p]),le=ae(async h=>{d(h);let S=await e.storage.get(Na),i={...h};S&&(i.organizations=S.organizations,i.repositories=S.repositories,i.author=S.author,i.orgDiscovered=S.orgDiscovered,i.authorDiscovered=S.authorDiscovered),await e.storage.set(Na,i),e.cache.set("settings",i),e.cache.refreshBadge?.()},[e]),ge=ae(async()=>{let h=await e.storage.get(Na);h?.repositories&&d(S=>S&&{...S,repositories:h.repositories})},[e]),Pe=ae(async(h,S)=>{try{let i=await e.call("assignProject",h,S);i?.ok&&Array.isArray(i.prs)&&(I(i.prs),e.cache.set(de,i.prs))}catch(i){e.toast(`Couldn't assign project \u2014 ${i instanceof Error?i.message:String(i)}`,"error")}},[e]),He=ae((h,S)=>{se(h),me(S),e.storage.set(Cn,{field:h,dir:S})},[e]),Fa=ae(h=>{M(h),e.storage.set(Sn,h)},[e]),Ye=ae(h=>{N(h),e.storage.set(Jt,h)},[e]),Le=ae(async(h,S)=>{if(h.length!==0)try{let i=await e.call("setPrsSeen",{urls:h,seen:S});i?.ok&&Array.isArray(i.prs)&&(I(i.prs),e.cache.set(de,i.prs),e.cache.set("monitoredCount",i.prs.length),e.cache.refreshBadge?.())}catch(i){e.toast(`Couldn't update read state \u2014 ${i instanceof Error?i.message:String(i)}`,"error")}},[e]),$e=ae(async(h,S)=>{if(h.length!==0)try{let i=await e.call("setPrsFavorite",{urls:h,favorite:S});i?.ok&&Array.isArray(i.prs)&&(I(i.prs),e.cache.set(de,i.prs))}catch(i){e.toast(`Couldn't update favorites \u2014 ${i instanceof Error?i.message:String(i)}`,"error")}},[e]),Qe=ae(async h=>{if(h.length!==0)try{let S=await e.call("dismissPrs",{urls:h});S?.ok&&Array.isArray(S.prs)&&(I(S.prs),e.cache.set(de,S.prs),e.cache.set(De,S.prs.length),e.cache.refreshBadge?.())}catch(S){e.toast(`Couldn't dismiss PRs \u2014 ${S instanceof Error?S.message:String(S)}`,"error")}},[e]),[ga,sa]=u(null);$(()=>{if(!t)return;let{seq:h,action:S}=t;if(c("prs"),S.action==="filter"){A(S.repos),sa({seq:h,query:S.query});return}let i=qs(S.url)?.toLowerCase();A(k=>k.length>0&&!k.some(O=>O.toLowerCase()===i)?[]:k),sa({seq:h,revealUrl:S.url})},[t]);let ia=oe(()=>{if(V.length===0)return p;let h=new Set(V.map(S=>S.toLowerCase()));return p.filter(S=>h.has(S.repo.toLowerCase()))},[p,V]),ha=oe(()=>ia.filter(h=>en.includes(h.status)).map(h=>h.url),[ia]),he=oe(()=>hn(xe),[xe]);if(!v)return a("section",{className:"prm-panel",children:o("div",{className:"prm-loading",children:[a(K,{size:16,className:"prm-spin"})," Loading PR Monitor\u2026"]})});if(B!==null)return a("section",{className:"prm-panel",children:o("div",{className:"prm-empty",role:"alert",children:[a(We,{size:28,"aria-hidden":!0}),a("h3",{children:"Couldn't load PR Monitor"}),a("p",{children:B}),o("button",{type:"button",className:"prm-btn",onClick:()=>Z(h=>h+1),children:[a(ve,{size:13,"aria-hidden":!0})," Retry loading"]})]})});if(!l)return a("section",{className:"prm-panel",children:a(Rr,{onSave:async h=>{await le(h)}})});let R=o("div",{className:"prm-header-actions",children:[f==="prs"&&o(te,{children:[o("button",{type:"button",className:"prm-btn",onClick:()=>{s(!1),q(!0)},title:"Add a specific pull request to the monitored list",children:[a(Za,{size:13})," ",a("span",{children:"Add PR"})]}),ha.length>0&&o("button",{type:"button",className:"prm-btn",onClick:()=>{Qe(ha)},title:`Sweep \u2014 dismiss the ${ha.length} Merged/Closed PR(s) from the list`,children:[a(ce,{size:13})," ",a("span",{children:"Sweep"})]}),o("div",{className:"prm-split-btn",children:[o("button",{type:"button",className:"prm-btn prm-btn--primary prm-split-primary",onClick:()=>{Ae(V)},disabled:C,title:V.length>0?`Sync the ${V.length} selected repositor${V.length===1?"y":"ies"} now`:"Sync all monitored PRs now",children:[C?a(K,{size:13,className:"prm-spin"}):a(ve,{size:13}),a("span",{children:"Sync"})]}),a("button",{ref:G,type:"button",className:"prm-btn prm-btn--primary prm-split-caret",onClick:()=>{s(!1),w(h=>!h)},disabled:C,title:"Sync & Filter \u2014 choose which repositories to show and sync","aria-label":"Open Sync & Filter picker","aria-haspopup":"menu","aria-expanded":j,children:a(da,{size:13})})]})]}),a("button",{type:"button",className:"prm-btn prm-header-mode","aria-pressed":f==="settings",onClick:()=>{s(!1),na(f==="settings"?"prs":"settings")},title:f==="settings"?"Back to pull requests":"Settings",children:f==="settings"?o(te,{children:[a(Ha,{size:13,"aria-hidden":!0})," ",a("span",{children:"PRs"})]}):o(te,{children:[a(ot,{size:13,"aria-hidden":!0})," ",a("span",{children:"Settings"})]})})]});return o("section",{className:"prm-panel",children:[o("header",{className:"prm-header",children:[o("div",{className:"prm-header-title",children:[a(Se,{size:16,className:"prm-header-icon","aria-hidden":!0}),o("div",{className:"prm-header-heading",children:[a("h2",{children:f==="settings"?"Settings":"PR Monitor"}),a("p",{className:"prm-header-subtitle",children:f==="settings"?"Manage GitHub connections and PR monitoring preferences.":"Authored, review, and tracked pull requests"})]}),f==="prs"&&a("span",{className:"prm-count-pill",children:ia.length})]}),n?o("div",{className:"prm-mobile-header-actions",children:[f==="prs"&&a("button",{type:"button",className:"prm-btn","aria-label":"Sync pull requests",disabled:C,onClick:()=>{Ae(V)},children:C?a(K,{size:18,className:"prm-spin"}):a(ve,{size:18})}),f==="settings"&&o("button",{type:"button",className:"prm-btn",onClick:()=>na("prs"),children:[a(Ha,{size:18})," PRs"]}),a("button",{type:"button",className:"prm-btn",ref:U,"aria-label":"PR Monitor actions","aria-haspopup":"dialog","aria-expanded":r,onClick:()=>s(!0),children:a(Sa,{size:20})})]}):R]}),n&&r&&a(pe,{title:"PR Monitor actions",closeLabel:"Close PR actions",onClose:()=>s(!1),children:a("div",{className:"prm-modal-body prm-mobile-actions",children:R})}),j&&a(on,{anchorRef:n?U:G,host:e,selectedRepos:V,onClose:()=>w(!1),onToggleRepo:h=>A(S=>S.includes(h)?S.filter(i=>i!==h):[...S,h]),onSelectAll:()=>A([]),onSync:h=>{Ae(h)}}),o("div",{className:`prm-content${f==="prs"&&!n&&_==="board"?" prm-content--board":""}`,children:[g&&a("div",{className:"prm-error",children:g}),f==="prs"&&he&&o("div",{className:`prm-sync-clue prm-sync-clue--${he.kind}`,role:"status",children:[he.kind==="disconnect"&&a(it,{size:14,"aria-hidden":!0}),he.kind==="remote-gone"&&a(We,{size:14,"aria-hidden":!0}),he.kind==="outage"&&a(Ka,{size:14,"aria-hidden":!0}),a("span",{className:"prm-sync-clue-msg",children:he.message}),he.action==="settings"&&a("button",{type:"button",className:"prm-sync-clue-action",onClick:()=>na("settings"),children:"Open Settings"})]}),f==="prs"&&xe.remoteGone.map(h=>o("div",{className:"prm-sync-prompt",role:"alertdialog","aria-label":`Repository ${h} is gone`,children:[o("span",{className:"prm-sync-prompt-msg",children:[a("strong",{children:h})," can't be found on GitHub. Remove it, or keep the last-known PRs?"]}),o("div",{className:"prm-sync-prompt-actions",children:[a("button",{type:"button",className:"prm-btn",onClick:()=>{ie(h,"keep")},children:"Keep"}),a("button",{type:"button",className:"prm-btn prm-btn--danger",onClick:()=>{ie(h,"remove")},children:"Remove"})]})]},h)),f==="prs"&&a(an,{prs:ia,host:e,projects:be,tisWarnHours:l.tisWarnHours,tisDangerHours:l.tisDangerHours,reviewWarnDays:l.reviewWarnDays,reviewDangerDays:l.reviewDangerDays,repositories:l.repositories,workItemLocatorBase:l.gusLocatorBaseUrl,sortField:Q,sortDir:F,onSortChange:He,hostScope:re,onHostScopeChange:Fa,awaitingFirstSync:!ee,syncing:C,autoSyncEnabled:l.autoSyncEnabled??!0,onDismiss:h=>{Oe(h)},onProjectAssign:(h,S)=>{Pe(h,S)},onBulkSetSeen:(h,S)=>{Le(h,S)},onBulkDismiss:h=>{Qe(h)},onBulkSetFavorite:(h,S)=>{$e(h,S)},viewMode:_,onViewModeChange:Ye,request:ga}),f==="settings"&&m&&a(pn,{settings:l,onSave:h=>{le(h)},onRepositoriesChanged:()=>{ge()},host:e})]}),E&&a(tn,{host:e,onClose:()=>q(!1),onPulled:h=>{I(h),e.cache.set(de,h),e.cache.set(De,h.length),e.cache.refreshBadge?.(),q(!1)}})]})}function yn(e){if(e.length!==0)return e.length===1?e[0]:e}var Qt=new Map,wn,_s=5e3;function eo(e){wn=e}function zs(){return{get:e=>Qt.get(e),set:(e,t)=>{Qt.set(e,t)},delete:e=>{Qt.delete(e)},refreshBadge:()=>wn?.()}}function Us(e,t){globalThis.__ZCC_PLUGIN_RUNTIME__?.toast?.(e,t)}function Gs(e){try{let t=new URL(e);if(t.protocol!=="https:"&&t.protocol!=="http:"||typeof window>"u")return;window.open(t.href,"_blank","noopener,noreferrer")}catch{}}function Pn(e){let t=[],n=!1,r=0,s=async()=>{if(!(n||Date.now()<r)){n=!0;try{let l=await xa(e,"listProjects");Array.isArray(l)&&(t=l)}catch{}finally{r=Date.now()+_s,n=!1}}};return s(),{call:(l,...d)=>xa(e,l,yn(d)),storage:{get:l=>xa(e,"storageGet",l),set:async(l,d)=>{await xa(e,"storageSet",{key:l,value:d})}},cache:zs(),toast:Us,listProjects:()=>(s(),t),openExternal:Gs,pushInbox:async l=>l.projectId?await xa(e,"pushInbox",l):{id:""}}}var ao="prs-changed",vn="panel-ui";function kn(e){if(!e||typeof e!="object")return null;let t=e;return t.action==="reveal"&&typeof t.url=="string"&&t.url?{action:"reveal",url:t.url}:t.action==="filter"?{action:"filter",repos:Array.isArray(t.repos)?t.repos.filter(r=>typeof r=="string"):[],query:typeof t.query=="string"?t.query:""}:null}var to=`/*
 * PR Monitor \u2014 plugin-scoped styles. Everything here is prefixed with \`.prm-\`
 * so it can never collide with core or another plugin. The UI is a full-width
 * workbench: a kanban board (default) or a dense tile list.
 *
 * Colors are pulled from the app's CSS custom properties (\`--bg-*\`, \`--text-*\`,
 * \`--accent-*\`, \`--danger\`, \`--success\`) so both light and dark themes work
 * without a plugin-side theme switch.
 */

/* \u2500\u2500 Panel shell \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

/*
 * Root panel. The host \`.module-panel-slot\` already spans the shell content
 * columns, so this root only needs to fill the slot: full height, flex column,
 * min-height 0 so the tile list can scroll.
 */
.prm-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-panel);
  color: var(--text-primary);
  font-size: 13px;
  container-type: inline-size;
}

.prm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  border-bottom: 1px solid var(--border);
  gap: 12px;
  flex-wrap: wrap;
  flex-shrink: 0; /* Never shrink header - always visible */
}

.prm-header-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.prm-header-title h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.prm-header-icon {
  color: var(--accent-blue);
}

.prm-count-pill {
  font-size: 11px;
  color: var(--text-muted);
  background: var(--bg-elevated);
  border-radius: 10px;
  padding: 1px 8px;
  font-weight: 500;
  min-width: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.prm-header-actions {
  display: flex;
  gap: 6px;
}

.prm-content {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto; /* Vertical scroll only \u2014 content word-wraps, never scrolls sideways */
  overflow-x: hidden;
}

/* \u2500\u2500 Buttons \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  line-height: 1.2;
  padding: 7px 12px;
  min-height: 30px;
  border-radius: 6px;
  background: var(--bg-panel);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  font-size: 12px;
  font-weight: 550;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, border-color 120ms ease, box-shadow 120ms ease;
}

.prm-btn svg {
  display: block;
  flex-shrink: 0;
}

.prm-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: color-mix(in srgb, var(--accent-blue) 40%, var(--border-strong));
}

.prm-btn:focus-visible {
  outline: 2px solid var(--accent-blue);
  outline-offset: 2px;
}

.prm-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.prm-btn--primary {
  background: var(--accent-blue);
  color: white;
  border-color: var(--accent-blue);
}

/* Opt a button out of flex-column stretch so it sizes to its own text
   (e.g. "Sync All Now" inside .prm-subsection). */
.prm-btn--inline {
  align-self: flex-start;
}

.prm-btn--primary:hover:not(:disabled) {
  filter: brightness(1.08);
  background: var(--accent-blue);
}

.prm-row-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
  min-width: 28px;
  min-height: 28px;
  border-radius: 5px;
  background: transparent;
  border: 0;
  color: var(--text-muted);
  cursor: pointer;
}

.prm-row-icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

/* The lucide <svg> fills the tiny (padding:2px) icon button, so the pointer is
   always over the SVG child, never the button itself. In Electron/Chromium the
   native \`title\` tooltip is flaky when the persistent hover target is a child
   rather than the title-bearing element, so icon-only buttons showed no hover
   text. Make the icon transparent to pointer events \u2192 the button is the stable
   hover target and its \`title\` surfaces (clicks still land on the button). */
.prm-row-icon-btn svg {
  pointer-events: none;
}

.prm-row-icon-btn--danger:hover {
  color: var(--danger);
}

/* Deterministic hover tooltip for icon-only buttons. The native \`title\` tooltip
   is unreliable in Electron/Chromium for tiny icon buttons (it often never
   surfaces even with the SVG made pointer-transparent), so we render our own
   from a \`data-tip\` attribute. \`title\` stays on the element as an a11y/native
   fallback; \`data-tip\` drives the visible bubble. The host tokens keep it on
   theme. The positioned ancestor is the button itself. */
.prm-tip {
  position: relative;
}
.prm-tip::after {
  content: attr(data-tip);
  position: absolute;
  bottom: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  /* Tooltip text is plain mixed-case prose even when the element it labels is
     CSS-uppercased (e.g. a status pill). text-transform inherits into ::after
     content, so reset it here or the pill's uppercase leaks into the bubble. */
  text-transform: none;
  white-space: nowrap;
  padding: 3px 7px;
  border-radius: 4px;
  background: var(--bg-tooltip, #1f2430);
  /* \`--text-primary\` is dark in ZCC's light theme, while this surface is
     intentionally dark. Keep the tooltip foreground fixed to an inverse color
     so check summaries remain readable in both host themes. */
  color: #fff;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  font-size: 11px;
  line-height: 1.3;
  pointer-events: none;
  opacity: 0;
  z-index: 20;
  transition: opacity 0.1s ease;
}
.prm-tip:hover::after,
.prm-tip:focus-visible::after {
  opacity: 1;
}

/* \u2500\u2500 Loading / errors \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px;
  color: var(--text-muted);
  font-size: 12px;
}

.prm-spin {
  animation: prm-spin 0.9s linear infinite;
}

@keyframes prm-spin {
  to {
    transform: rotate(360deg);
  }
}

.prm-error {
  margin: 8px 14px;
  padding: 6px 10px;
  border-radius: 5px;
  background: rgba(248, 81, 73, 0.1);
  color: var(--danger);
  font-size: 12px;
  border: 1px solid rgba(248, 81, 73, 0.3);
}

/* \u2500\u2500 Sync-health clue + Remove/Keep prompt (R-REPO-013/015/016) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
 * One consolidated clue banner (AC-REPO-13.5), colored by kind, plus a per-repo
 * Remove/Keep prompt for confirmed remote-gone repos (R-REPO-016). */
.prm-sync-clue {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 14px;
  padding: 7px 10px;
  border-radius: 5px;
  font-size: 12px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-primary);
}

.prm-sync-clue--disconnect {
  background: rgba(248, 81, 73, 0.1);
  border-color: rgba(248, 81, 73, 0.3);
  color: var(--danger);
}

.prm-sync-clue--remote-gone {
  background: rgba(210, 153, 34, 0.1);
  border-color: rgba(210, 153, 34, 0.35);
  color: var(--warning, #d29922);
}

.prm-sync-clue--outage {
  background: var(--bg-elevated);
  border-color: var(--border);
  color: var(--text-muted);
}

.prm-sync-clue-msg {
  flex: 1 1 auto;
  min-width: 0;
}

.prm-sync-clue-action {
  flex: 0 0 auto;
  padding: 3px 9px;
  border-radius: 5px;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
}

.prm-sync-clue-action:hover {
  background: rgba(255, 255, 255, 0.08);
}

.prm-sync-prompt {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 8px 14px;
  padding: 8px 10px;
  border-radius: 5px;
  font-size: 12px;
  background: rgba(210, 153, 34, 0.08);
  border: 1px solid rgba(210, 153, 34, 0.3);
  color: var(--text-primary);
}

.prm-sync-prompt-msg {
  flex: 1 1 auto;
  min-width: 0;
}

.prm-sync-prompt-actions {
  flex: 0 0 auto;
  display: flex;
  gap: 6px;
}

.prm-btn--danger {
  background: var(--danger);
  color: white;
  border-color: var(--danger);
}

.prm-btn--danger:hover:not(:disabled) {
  filter: brightness(1.08);
  background: var(--danger);
}

/* Transparent full-viewport backdrop that sits just BELOW the fixed menu. It
 * catches every outside click and closes the menu structurally, so we don't
 * need a window mousedown listener (which raced with item selection across the
 * host-React boundary \u2014 see PrProjectControl). A click on a menu item
 * lands on the item (higher z-index); a click anywhere else lands here. */
.prm-project-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: transparent;
}

.prm-project-menu-item {
  display: block;
  width: 100%;
  padding: 6px 10px;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: 4px;
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.prm-project-menu-item:hover {
  background: var(--bg-hover);
}

.prm-project-menu-item.is-active {
  background: rgba(47, 129, 247, 0.15);
  color: var(--accent-blue);
  font-weight: 600;
}

.prm-project-menu-empty {
  padding: 8px 10px;
  color: var(--text-muted);
  font-size: 11px;
  font-style: italic;
}

/* \u2500\u2500 Check summary \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-check-pip {
  display: inline-block;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-muted);
  border: 1px solid var(--border);
  line-height: 1.25;
}

.prm-check-pip--pass {
  background: rgba(63, 185, 80, 0.15);
  color: var(--success);
  border-color: rgba(63, 185, 80, 0.3);
}

.prm-check-pip--fail {
  background: rgba(248, 81, 73, 0.15);
  color: var(--danger);
  border-color: rgba(248, 81, 73, 0.3);
}

.prm-check-pip--pending {
  background: rgba(212, 160, 23, 0.15);
  color: var(--accent-gold);
  border-color: rgba(212, 160, 23, 0.3);
}

.prm-checks-list {
  list-style: none;
  padding: 6px 0 0;
  margin: 6px 0 0;
  border-top: 1px solid var(--border);
  font-size: 11px;
}

.prm-checks-empty {
  padding: 6px 0;
  font-size: 11px;
  color: var(--text-muted);
  font-style: italic;
}

.prm-check-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 0;
  color: var(--text-muted);
}

.prm-check-state-pip {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-dim);
}

.prm-check-state-pip--pass {
  background: var(--success);
}

.prm-check-state-pip--fail {
  background: var(--danger);
}

.prm-check-state-pip--pending {
  background: var(--accent-gold);
}

.prm-check-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
  font-size: 11px;
}

.prm-check-bucket {
  font-size: 10px;
  color: var(--text-dim);
  padding: 0 4px;
  border-radius: 3px;
  background: var(--bg-elevated);
}

.prm-check-state {
  font-size: 10px;
  text-transform: lowercase;
  color: var(--text-dim);
}

/* \u2500\u2500 Compact list view \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-list {
  flex: 1 1 auto;
  min-height: 0; /* Allow flex shrinking */
  padding: 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

/* \u2500\u2500 Modal \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-modal-backdrop {
  padding: 24px;
  overscroll-behavior: contain;
}

.prm-modal {
  width: min(480px, 100%);
  max-height: min(800px, calc(100dvh - 48px));
  min-height: 0;
  background: var(--bg-panel);
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.5;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  display: flex;
  flex-direction: column;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.35);
  overflow: hidden;
  outline: none;
}

.prm-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  gap: 16px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border);
}

.prm-modal-header h3 {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.prm-modal-icon {
  display: inline-flex;
  flex-shrink: 0;
  color: var(--text-muted);
}

.prm-modal-body {
  padding: 20px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overflow-wrap: anywhere;
  overscroll-behavior: contain;
}

/* Help popup body \u2014 readable prose with a tidy bulleted list. */
.prm-help-body {
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-muted);
}

.prm-help-body p {
  margin: 0 0 10px;
}

.prm-help-body ul {
  margin: 0 0 10px;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.prm-help-body strong {
  color: var(--text-primary);
}

.prm-modal-footer {
  padding: 12px 20px;
  flex-shrink: 0;
  flex-wrap: wrap;
  background: var(--bg-elevated);
  border-top: 1px solid var(--border);
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.prm-modal-error {
  margin-top: 10px;
  padding: 6px 10px;
  border-radius: 5px;
  background: rgba(248, 81, 73, 0.1);
  color: var(--danger);
  font-size: 12px;
  border: 1px solid rgba(248, 81, 73, 0.3);
}

/* \u2500\u2500 Form fields \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.prm-field-label {
  font-size: 11px;
  color: var(--text-muted);
  font-weight: 500;
}

.prm-field-hint {
  font-size: 10px;
  color: var(--text-dim);
}

/* Emphasized field label \u2014 for text fields that should stand out like the
   bold checkbox labels (AC-REPO-11 readability). */
.prm-field-label--strong {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  text-transform: none;
  letter-spacing: 0;
}

.prm-input {
  padding: 7px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-base);
  color: var(--text-primary);
  font-size: 13px;
  font-family: inherit;
}

.prm-input:focus {
  outline: none;
  border-color: var(--accent-blue);
  box-shadow: 0 0 0 2px rgba(47, 129, 247, 0.2);
}

/* \u2500\u2500 Settings view \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-radio-row,
.prm-checkbox-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 5px;
  cursor: pointer;
  border: 1px solid transparent;
}

.prm-radio-row:hover,
.prm-checkbox-row:hover {
  background: var(--bg-hover);
}

.prm-radio-row input,
.prm-checkbox-row input {
  margin-top: 2px;
  flex-shrink: 0;
}

.prm-radio-row > span,
.prm-checkbox-row > span {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.prm-radio-row strong,
.prm-checkbox-row strong {
  font-size: 12px;
  font-weight: 600;
}

.prm-radio-row small,
.prm-checkbox-row small {
  font-size: 11px;
  color: var(--text-muted);
}

/* \u2500\u2500 Setup gate \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-setup-gate {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
}

.prm-setup {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: 460px;
  text-align: center;
  color: var(--text-muted);
}

.prm-setup h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.prm-setup p {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-muted);
}

/* \u2500\u2500 Empty states \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 40px 20px;
  text-align: center;
  color: var(--text-muted);
}

.prm-empty h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.prm-empty p {
  margin: 0;
  font-size: 13px;
}

/* \u2500\u2500 Tile UI (Phase 2) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-tile-list {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.prm-tile {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--bg-base);
  border: 1px solid var(--border);
  box-shadow: none;
  /* Item 6: the tile root is NOT a click target for a READ PR \u2014 a whole-row
     click only does something when unread (marks it seen). So the row shows the
     default cursor; only an unread tile (below) opts into pointer. The dead
     space right of the project / branch / Draft no longer looks clickable. */
  cursor: default;
  transition: background 0.12s, border-color 0.12s;
  position: relative;
}

.prm-tile:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

/* Favorite (R-LIST-026) \u2014 a find-faster marker: a light-yellow row tint mixed
   from the gold accent over the base surface so it reads in both themes. The
   explicit :hover rule is required \u2014 \`.prm-tile:hover\` at (0,2,0) specificity
   would otherwise override the bare \`--favorite\` class (0,1,0) and wash the tint
   away on hover. Declared BEFORE unread/selected so those stronger states win
   the cascade (same specificity): a selected or unread favorite shows the
   stronger tint, with the star + gold action icon still marking it a favorite. */
.prm-tile--favorite {
  background: color-mix(in srgb, var(--accent-gold, #d4a017) 22%, var(--bg-base));
}

.prm-tile--favorite:hover {
  background: color-mix(in srgb, var(--accent-gold, #d4a017) 30%, var(--bg-base));
}

/* Unread \u2014 inbox-style: 2px left accent bar + bold title. The rest of the
   row stays muted; no blue ring and no whole-row bold. */
.prm-tile--unread {
  border-left: 2px solid var(--accent-blue);
  /* Unread rows ARE a click target (click marks seen), so they show pointer. */
  cursor: pointer;
}

.prm-tile--unread .prm-tile-title {
  font-weight: 600;
  color: var(--text-primary);
}

.prm-tile--closed {
  opacity: 0.7;
}

/* Selected in the bulk-select model (R-LIST-006). */
.prm-tile--selected {
  background: color-mix(in srgb, var(--accent-blue) 10%, var(--bg-base));
  border-color: color-mix(in srgb, var(--accent-blue) 35%, var(--border));
}

/* Last sync errored (R-LIST-023) \u2014 subtle warning edge, retry lives inline. */
.prm-tile--stale {
  border-left: 3px solid var(--warning, var(--accent-gold, #d29922));
}

.prm-tile-line1 {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.prm-tile-state-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.prm-tile-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  color: var(--text-primary);
  line-height: 1.4;
}

.prm-tile-workitem-inline {
  color: var(--accent);
  font-weight: 600;
}

.prm-status-pill {
  display: inline-block;
  font-size: 10px;
  padding: 2px 7px;
  border-radius: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.3px;
  flex-shrink: 0;
}

.prm-status-pill--failed,
.prm-status-pill--conflict {
  background: rgba(248, 81, 73, 0.15);
  color: var(--danger);
  border: 1px solid rgba(248, 81, 73, 0.3);
}

.prm-status-pill--yellow,
.prm-status-pill--pending {
  background: rgba(212, 160, 23, 0.15);
  color: var(--accent-gold);
  border: 1px solid rgba(212, 160, 23, 0.3);
}

.prm-status-pill--review-required,
.prm-status-pill--integrating {
  background: rgba(47, 129, 247, 0.15);
  color: var(--accent-blue);
  border: 1px solid rgba(47, 129, 247, 0.3);
}

.prm-status-pill--green {
  background: rgba(63, 185, 80, 0.15);
  color: var(--success);
  border: 1px solid rgba(63, 185, 80, 0.3);
}

.prm-status-pill--closed-merged {
  background: color-mix(in srgb, var(--accent) 15%, transparent);
  color: var(--accent);
  border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
}

.prm-status-pill--closed-abandoned {
  background: var(--bg-elevated);
  color: var(--text-dim);
  border: 1px solid var(--border);
}

/* Time-in-status pill (R-LIST-013): how long the PR has sat in its current
 * rollup status, escalating ok \u2192 warn \u2192 danger. A text cue (prm-tis-cue,
 * "Slow"/"Stalled") rides alongside the color for colorblind users (AC-LIST-13.2). */
.prm-tis {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 8px;
  font-weight: 500;
  flex-shrink: 0;
}

.prm-tis--ok {
  color: var(--success);
  background: rgba(63, 185, 80, 0.1);
}

.prm-tis--warn {
  color: var(--accent-gold);
  background: rgba(212, 160, 23, 0.1);
}

.prm-tis--danger {
  color: var(--danger);
  background: rgba(248, 81, 73, 0.1);
}

/* Passive done-state (Build \u2713 / Review \u2713) \u2014 the gate finished, so the pill is a
 * calm neutral check, no alarm color (\xA73 two-pill model, extension Rule 6: a new
 * rendered modifier needs its own rule). Both pills share this treatment. */
.prm-tis--done {
  color: var(--text-muted);
  background: var(--bg-hover, rgba(127, 127, 127, 0.1));
}

/* The review pill is label-distinguished, not hue-distinguished (\xA76.4): it shares
 * the ok/warn/danger/done colors. A hair more left margin sets it apart from the
 * build pill when both sit inline. */
.prm-tis--review {
  margin-left: 1px;
}

.prm-tis-cue {
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.prm-tile-line2 {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
}

.prm-workitem-chip {
  display: inline-block;
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent) 15%, transparent);
  color: var(--accent);
  border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  flex-shrink: 0;
}

/* Work-item chip that resolves to a locator URL \u2014 rendered as a <button> that
 * opens externally, so make it read as clickable (R-LIST-011 work-item link). */
.prm-workitem-chip--link {
  cursor: pointer;
}

.prm-workitem-chip--link:hover {
  background: color-mix(in srgb, var(--accent) 28%, transparent);
  border-color: color-mix(in srgb, var(--accent) 50%, var(--border));
}

.prm-tile-repo {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.prm-tile-number {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.prm-tile-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px;
  border-radius: 3px;
  background: transparent;
  border: 0;
  color: var(--text-muted);
  cursor: pointer;
}

.prm-tile-icon-btn:hover {
  background: var(--bg-hover);
  color: var(--accent-blue);
}

.prm-author {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.prm-avatar {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  flex-shrink: 0;
}

.prm-avatar--initials {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-blue);
  color: white;
  font-size: 8px;
  font-weight: 600;
}

.prm-author-name {
  font-size: 11px;
  color: var(--text-primary);
}

/* Draft pill (item 14): solid gray fill + bold white text, so it carries the
   same visual weight as a status pill instead of reading as muted body text. */
.prm-draft-pill {
  display: inline-block;
  font-size: 10px;
  padding: 2px 7px;
  border-radius: 10px;
  background: var(--text-muted, #6e7681);
  color: #fff;
  border: 1px solid var(--text-muted, #6e7681);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.3px;
  flex-shrink: 0;
}

.prm-tile-line3 {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-muted);
}

.prm-branch-icon {
  color: var(--text-dim);
  flex-shrink: 0;
}

.prm-branch {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  color: var(--text-muted);
}

.prm-desc {
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* \u2500\u2500 Tile menu \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-tile-menu {
  position: absolute;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
  z-index: 10000;
  min-width: 180px;
  max-width: 240px;
  padding: 4px;
}

/* Project-assign picker \u2014 a prm-tile-menu positioned fixed at the trigger and
 * right-aligned (translateX(-100%)) in PrProjectControl. Only overrides sizing. */
.prm-project-picker {
  min-width: 160px;
  max-width: 280px;
  overflow-y: auto;
}

.prm-tile-menu-divider {
  height: 1px;
  background: var(--border);
  margin: 4px 0;
}

/* \u2500\u2500 Settings shell (grouped left-nav, R-SET-*) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-settings-shell {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.prm-settings-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.prm-settings-nav {
  width: 210px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  padding: 12px 8px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.prm-nav-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.prm-nav-group-label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.6px;
  text-transform: uppercase;
  color: var(--text-dim);
  padding: 0 8px 4px;
}

.prm-nav-row {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 6px 8px;
  border-radius: 6px;
  background: transparent;
  border: 0;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
  transition: background 0.12s, color 0.12s;
}

.prm-nav-row:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.prm-nav-row.active {
  background: var(--bg-hover);
  color: var(--text-primary);
  font-weight: 550;
}

.prm-nav-row.active svg {
  color: var(--text-primary);
}

.prm-settings-pane {
  flex: 1 1 auto;
  min-width: 0;
  overflow-y: auto;
  padding: 16px 20px;
}

/* \u2500\u2500 Settings area (shared shell for the five areas) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-area {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 760px;
}

.prm-area-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.prm-area-heading h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.prm-area-heading p {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.prm-area-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.prm-area-explainer {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.5;
}

.prm-area-explainer code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--bg-elevated);
}

.prm-area-empty {
  padding: 24px 16px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.6;
}

.prm-subsection {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}

.prm-subsection-title {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--text-muted);
}

/* \u2500\u2500 Entity cards (orgs / repos / author) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-card-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.prm-entity-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}

.prm-entity-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.prm-entity-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.prm-entity-host {
  color: var(--text-muted);
  font-weight: 400;
}

.prm-entity-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.prm-entity-sub code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
}

.prm-entity-side {
  display: flex;
  align-items: center;
  gap: 8px;
  align-self: flex-start;
}

/* Org card lays main+side side-by-side */
.prm-entity-card:not(.prm-repo-card):not(.prm-author-card) {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
}

/* \u2500\u2500 Connection pill (R-ORG-005) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-conn-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 10px;
  white-space: nowrap;
}

.prm-conn-pill--connected {
  background: rgba(63, 185, 80, 0.15);
  color: var(--success);
  border: 1px solid rgba(63, 185, 80, 0.3);
}

.prm-conn-pill--disconnected {
  background: rgba(248, 81, 73, 0.12);
  color: var(--danger);
  border: 1px solid rgba(248, 81, 73, 0.3);
}

.prm-conn-pill--checking {
  background: rgba(47, 129, 247, 0.12);
  color: var(--accent-blue);
  border: 1px solid rgba(47, 129, 247, 0.3);
}

/* \u2500\u2500 Repo card \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-repo-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.prm-repo-quick {
  display: flex;
  gap: 2px;
  flex-shrink: 0;
}

.prm-repo-meta {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
}

.prm-repo-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 2px;
}

.prm-active-badge {
  font-size: 9px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.3px;
  padding: 2px 7px;
  border-radius: 9px;
  background: rgba(63, 185, 80, 0.15);
  color: var(--success);
  border: 1px solid rgba(63, 185, 80, 0.3);
}

.prm-active-badge--off {
  background: var(--bg-panel);
  color: var(--text-dim);
  border-color: var(--border);
}

/* Time-in-status preset pill on the repo card, next to the connection pill
   (R-LIST/R-REPO \u2014 surface which TIS preset is selected). */
.prm-tis-preset-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 9px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.3px;
  padding: 2px 7px;
  border-radius: 9px;
  background: var(--bg-panel);
  color: var(--text-muted);
  border: 1px solid var(--border);
}

.prm-btn--sm {
  padding: 3px 8px;
  font-size: 11px;
}

.prm-btn--danger,
.prm-btn--danger:hover:not(:disabled) {
  background: var(--danger);
  border-color: var(--danger);
  color: white;
}

.prm-btn--danger:hover:not(:disabled) {
  filter: brightness(1.08);
}

.prm-btn--danger-ghost:hover:not(:disabled) {
  color: var(--danger);
  border-color: var(--danger);
}

/* \u2500\u2500 Author card \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-author-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  background: transparent;
  border: 0;
  cursor: pointer;
  padding: 0;
  color: inherit;
  text-align: left;
}

.prm-author-id {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1 1 auto;
  min-width: 0;
}

/* Author-card expand/collapse chevron (rotates when the card is open). */
.prm-disclosure {
  color: var(--text-dim);
  transition: transform 0.15s;
}

.prm-disclosure.is-open {
  transform: rotate(90deg);
}

.prm-avatar--initials {
  width: 28px;
  height: 28px;
  font-size: 11px;
}

.prm-author-detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}

.prm-kv {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 12px;
  color: var(--text-primary);
}

.prm-identity-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.prm-identity-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.prm-identity-verified {
  color: var(--success);
}

.prm-identity-disconnected {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--danger);
  font-size: 11px;
}

/* \u2500\u2500 Sync status (System area) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-sync-status {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}

.prm-sync-counts {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-muted);
  padding-top: 6px;
  border-top: 1px solid var(--border);
}

.prm-sync-count strong {
  color: var(--text-primary);
}

.prm-input--select {
  width: auto;
  min-width: 200px;
  max-width: 100%;
}

/* \u2500\u2500 Settings dialogs (Add / Suggested / Browse / Repo-settings / Test) \u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-modal--wide {
  width: min(680px, 100%);
}

.prm-dialog-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.prm-dialog-tabs {
  display: flex;
  flex-shrink: 0;
  overflow-x: auto;
  gap: 4px;
  padding: 0 14px;
  border-bottom: 1px solid var(--border);
}

.prm-dialog-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 8px 10px;
  background: transparent;
  border: 0;
  border-bottom: 2px solid transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
}

.prm-dialog-tab.active {
  color: var(--accent-blue);
  border-bottom-color: var(--accent-blue);
  font-weight: 600;
}

.prm-modal-body .prm-field {
  margin-bottom: 12px;
}

.prm-suggested-list,
.prm-browse-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 360px;
  overflow-y: auto;
}

.prm-suggested-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 6px;
  border-radius: 6px;
  cursor: pointer;
}

.prm-suggested-row:hover {
  background: var(--bg-hover);
}

.prm-suggested-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.prm-suggested-added {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--success);
  white-space: nowrap;
  flex-shrink: 0;
}

.prm-added-tag {
  color: var(--text-dim);
}

.prm-browse-controls {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.prm-browse-controls .prm-input:not(.prm-input--select) {
  flex: 1 1 auto;
}

.prm-browse-group {
  display: flex;
  flex-direction: column;
}

.prm-browse-group + .prm-browse-group {
  margin-top: 4px;
}

.prm-browse-group-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 6px;
  border: none;
  background: none;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  border-radius: 6px;
  text-align: left;
}

.prm-browse-group-header:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.prm-browse-group-name {
  color: var(--text-primary);
}

.prm-browse-group-count {
  color: var(--text-muted);
  font-weight: 400;
}

.prm-browse-repo-row {
  margin-left: 16px;
}

/* An already-monitored repo renders as a non-selectable row with a "Connected"
   pill in place of the checkbox (AC-REPO-9.3). */
.prm-browse-repo-row--added {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  cursor: default;
}

.prm-browse-load-more {
  align-self: center;
  margin-top: 8px;
}

.prm-test-result {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 6px;
  font-size: 12px;
}

.prm-test-result--ok {
  background: rgba(63, 185, 80, 0.12);
  color: var(--success);
  border: 1px solid rgba(63, 185, 80, 0.3);
}

.prm-test-result--fail {
  background: rgba(248, 81, 73, 0.1);
  color: var(--danger);
  border: 1px solid rgba(248, 81, 73, 0.3);
}

/* ==========================================================================
 * List redesign (R-LIST-*) \u2014 header heading, split sync control, segment tabs,
 * list toolbar, bulk bar, tile check-pips / mute / sync-error / reviewers,
 * project control, Sync & Filter menu, project line, filtered-empty.
 * All token-based; no shared Tickets board chrome.
 * ========================================================================== */

/* Header heading + subtitle (AC-LIST-1.1 / 1.2). */
.prm-header-heading {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.prm-header-heading h2 {
  margin: 0;
}

.prm-header-subtitle {
  margin: 0;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
}

/* Split sync control (R-LIST-002). */
.prm-split-btn {
  position: relative;
  display: inline-flex;
  align-items: stretch;
}

.prm-split-primary {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.prm-split-caret {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  border-left: 1px solid rgba(255, 255, 255, 0.25);
  padding-left: 6px;
  padding-right: 6px;
}

/* Segment tabs (R-LIST-005). Quiet cohort chips: muted until active. */
.prm-segment-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}

.prm-segment-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.prm-segment-tab:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.prm-segment-tab.active {
  background: color-mix(in srgb, var(--accent-blue) 15%, transparent);
  border-color: color-mix(in srgb, var(--accent-blue) 40%, var(--border));
  color: var(--accent-blue);
  font-weight: 600;
}

.prm-segment-count {
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  opacity: 0.8;
}

/* Status color only when the chip is the active filter. */
.prm-segment-tab--failed.active,
.prm-segment-tab--conflict.active {
  background: color-mix(in srgb, var(--danger) 15%, transparent);
  border-color: color-mix(in srgb, var(--danger) 40%, var(--border));
  color: var(--danger);
  font-weight: 600;
}

.prm-segment-tab--yellow.active,
.prm-segment-tab--pending.active {
  background: color-mix(in srgb, var(--accent-gold) 15%, transparent);
  border-color: color-mix(in srgb, var(--accent-gold) 40%, var(--border));
  color: var(--accent-gold);
  font-weight: 600;
}

.prm-segment-tab--review-required.active,
.prm-segment-tab--integrating.active {
  background: color-mix(in srgb, var(--accent-blue) 15%, transparent);
  border-color: color-mix(in srgb, var(--accent-blue) 40%, var(--border));
  color: var(--accent-blue);
  font-weight: 600;
}

.prm-segment-tab--green.active {
  background: color-mix(in srgb, var(--success) 15%, transparent);
  border-color: color-mix(in srgb, var(--success) 40%, var(--border));
  color: var(--success);
  font-weight: 600;
}

.prm-segment-tab--closed-merged.active {
  background: color-mix(in srgb, var(--accent) 15%, transparent);
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
  color: var(--accent);
  font-weight: 600;
}

.prm-segment-tab--closed-abandoned.active {
  background: var(--bg-elevated);
  border-color: var(--border);
  color: var(--text-dim);
  font-weight: 600;
}

/* List toolbar container + controls row. */
.prm-list-toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--border);
}

.prm-list-controls,
.prm-segment-tabs {
  width: 100%;
  min-width: 0;
}

.prm-list-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.prm-select-all {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}

.prm-shown-count {
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.prm-search {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 1 1 140px;
  min-width: 120px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-input, var(--bg-elevated));
  color: var(--text-muted);
}

.prm-search-input {
  flex: 1 1 auto;
  min-width: 0;
  background: transparent;
  border: 0;
  outline: none;
  color: var(--text-primary);
  font-size: 12px;
}

.prm-sort {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.prm-sort-select {
  font-size: 11px;
  padding: 3px 6px;
}

.prm-sort-dir {
  padding: 4px 6px;
}

.prm-unread-count {
  font-variant-numeric: tabular-nums;
  opacity: 0.75;
}

/* Bulk-action bar (R-LIST-006). */
.prm-bulk-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 6px;
  background: rgba(47, 129, 247, 0.1);
  border: 1px solid var(--accent-blue);
}

.prm-bulk-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  background: transparent;
  border: 0;
  border-radius: 4px;
  color: var(--text-muted);
  cursor: pointer;
}

.prm-bulk-clear:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.prm-bulk-count {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.prm-bulk-actions {
  display: inline-flex;
  gap: 6px;
  margin-left: auto;
}

/* Tile selection checkbox (R-LIST-006). */
.prm-tile-select {
  flex-shrink: 0;
  cursor: pointer;
}

/* Check-status summary pips container (R-LIST-021). */
.prm-check-pips {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

/* \u2500\u2500 Item 2: cursor discipline \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
   The tile root is itself clickable (marks seen), so it carries cursor:pointer.
   But its decorative/text children must NOT inherit the pointer \u2014 a label or a
   status word is not itself a button. These read as default text; the genuinely
   interactive surfaces (buttons, links, and the check-toggle pills below) opt
   back into pointer explicitly. */
.prm-status-pill,
.prm-tis,
.prm-check-pips,
.prm-check-pip,
.prm-mute-indicator,
.prm-sync-error-text,
.prm-sync-error-icon,
.prm-tile-state-icon,
.prm-tile-title,
.prm-tile-repo,
.prm-tile-number,
.prm-author-name,
.prm-avatar,
.prm-reviewers-label,
.prm-reviewer-avatar,
.prm-branch,
.prm-branch-icon,
.prm-desc,
.prm-workitem-chip {
  cursor: default;
}

/* \u2500\u2500 Item 6: the status pill / time-in-status pill / check pips double as the
   per-check disclosure toggle when the PR has checks. \`prm-checks-trigger\` is
   added to exactly those surfaces in that case \u2014 it restores pointer + a hover
   affordance so they read as the clickable toggle they are. Without checks the
   default cursor:default above stands. */
.prm-checks-trigger,
/* \u2026and everything inside a trigger: the check pips carry cursor:default in the
   discipline block above, which would otherwise win over the parent trigger and
   leave the pass/fail counts showing no pointer even though they toggle. */
.prm-checks-trigger * {
  cursor: pointer;
}

.prm-checks-trigger:hover {
  filter: brightness(1.12);
}

/* \u2500\u2500 Item 10: trailing row-action set + a danger variant of the shared icon
   button. \`prm-tile-actions\` groups the inline action icons and pushes them to
   the row's end; \`prm-tile-icon-btn--danger\` tints the destructive dismiss
   action on hover. */
.prm-tile-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  flex-shrink: 0;
}

.prm-tile-icon-btn--danger:hover {
  background: rgba(248, 81, 73, 0.15);
  color: var(--danger);
}

/* Active (toggled-on) row action \u2014 the favorited star reads gold + filled
   (R-LIST-026). Keeps the gold on hover so it never flips to the default blue. */
.prm-tile-icon-btn--active,
.prm-tile-icon-btn--active:hover {
  /* A bright, unambiguous yellow-gold so the filled favorite star reads as
     yellow at 13px \u2014 the darker \`--accent-gold\` (#d4a017) muddies to grey at
     this size. Declared after the base \`.prm-tile-icon-btn\` rule so it wins
     the cascade at equal specificity. */
  color: var(--accent-gold);
}

/* Mute indicator (AC-LIST-18.3). */
.prm-mute-indicator {
  display: inline-flex;
  align-items: center;
  color: var(--text-muted);
}

/* Per-PR sync-error indicator + retry (R-LIST-023). */
.prm-sync-error {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--warning, var(--accent-yellow, #d29922));
  font-size: 10px;
}

.prm-sync-error-icon {
  flex-shrink: 0;
}

.prm-sync-error-text {
  text-transform: uppercase;
  letter-spacing: 0.03em;
  font-weight: 600;
}

/* Reviewers strip grouped by state (R-LIST-016). */
.prm-reviewers {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
}

.prm-reviewers-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.prm-reviewers-label {
  font-size: 10px;
  color: var(--text-muted);
  /* Item 8: breathing room between the group label and its avatars. */
  margin-right: 4px;
}

.prm-reviewers--changes .prm-reviewer-avatar {
  background: var(--danger);
}

.prm-reviewers--requested .prm-reviewer-avatar {
  background: var(--text-muted);
}

.prm-reviewers--approved .prm-reviewer-avatar {
  background: var(--success);
}

.prm-reviewer-avatar {
  margin-left: -4px;
}

.prm-reviewer-avatar:first-of-type {
  margin-left: 0;
}

/* Project-association ROW (item 5; R-LIST-020). Always present: muted when
   unassociated (optional), primary when associated. Meaning is carried by the
   label text and hover title, never by hue alone (AC-LIST-20.2a). */
.prm-project-row {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  align-self: flex-start;
  margin-top: 4px;
  padding: 2px 6px 2px 4px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  font-size: 11px;
  max-width: 100%;
}

.prm-project-row:hover {
  background: var(--bg-hover);
  border-color: var(--border);
}

.prm-project-row-icon {
  flex-shrink: 0;
}

.prm-project-row-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.prm-project-row--associated {
  color: var(--text-primary);
}

.prm-project-row--unassociated {
  color: var(--text-muted);
}

/* Sync & Filter picker (R-LIST-002). Reuses prm-tile-menu base. */
.prm-sync-filter {
  min-width: 240px;
  max-width: 320px;
  padding: 6px;
}

.prm-sync-filter-header {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 8px 8px;
}

.prm-sync-filter-desc {
  font-size: 11px;
  color: var(--text-muted);
}

.prm-sync-filter-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  color: var(--accent-blue);
}

.prm-sync-filter-host {
  color: var(--text-dim);
  font-size: 10px;
}

.prm-sync-filter-footer {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  padding: 8px 4px 2px;
}

/* Host filter picker (R-LIST-027). Reuses prm-tile-menu + prm-sync-filter-*. */
.prm-host-filter {
  min-width: 200px;
  max-width: 280px;
  padding: 6px;
}

/* Toolbar toggle button \u2014 highlighted while the host filter narrows the list. */
.prm-btn.is-active {
  background: var(--accent-blue);
  border-color: var(--accent-blue);
  color: white;
}

.prm-tile-checks {
  margin-top: 6px;
}

/* Filtered-empty state (AC-LIST-24.2). */
.prm-empty--filtered {
  padding: 32px 16px;
}

.prm-empty-actions {
  display: flex;
  justify-content: center;
  gap: 8px;
  margin-top: 12px;
}

/* Modal description line shared by Pull PR (and others). */
.prm-modal-desc {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text-muted);
}

/* \u2500\u2500 List / Board view toggle (BB-style segmented control) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-view-toggle {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 2px;
  border-radius: 8px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  flex-shrink: 0;
}

.prm-view-toggle-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 550;
  font-family: inherit;
  cursor: pointer;
  line-height: 1.2;
}

.prm-view-toggle-btn svg {
  display: block;
  flex-shrink: 0;
}

.prm-view-toggle-btn:hover {
  color: var(--text-primary);
}

.prm-view-toggle-btn[aria-pressed='true'] {
  background: var(--bg-base);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
}

.prm-view-toggle-btn:focus-visible {
  outline: 2px solid var(--accent-blue);
  outline-offset: 1px;
}

/* \u2500\u2500 Kanban board \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-content--board {
  overflow: hidden;
}

.prm-list--board {
  overflow: hidden;
  min-height: 0;
  padding: 8px 10px 0;
}

.prm-list--board .prm-list-toolbar {
  flex-shrink: 0;
  margin-bottom: 0;
  border-bottom: 0;
  padding-bottom: 8px;
}

.prm-board {
  padding: 0 2px 12px;
}

.prm-board > .zcc-kanban-col:not(.is-collapsed) {
  min-width: 260px;
  max-width: 420px;
  flex: 1 0 260px;
  width: auto;
}

.prm-board-col-empty {
  padding: 18px 8px;
  text-align: center;
  font-size: 11px;
  color: var(--text-dim);
}

.prm-board-col--conflict .zcc-kanban-col-icon,
.prm-board-col--failed .zcc-kanban-col-icon {
  color: var(--danger);
}

.prm-board-col--yellow .zcc-kanban-col-icon,
.prm-board-col--pending .zcc-kanban-col-icon {
  color: var(--accent-gold);
}

.prm-board-col--review-required .zcc-kanban-col-icon,
.prm-board-col--integrating .zcc-kanban-col-icon {
  color: var(--accent-blue);
}

.prm-board-col--green .zcc-kanban-col-icon,
.prm-board-col--closed-merged .zcc-kanban-col-icon {
  color: var(--success);
}

.prm-board-col--closed-abandoned .zcc-kanban-col-icon {
  color: var(--text-muted);
}

.prm-board-col--conflict,
.prm-board-col--failed {
  box-shadow: inset 0 2px 0 var(--danger);
}

.prm-board-col--yellow,
.prm-board-col--pending {
  box-shadow: inset 0 2px 0 var(--accent-gold);
}

.prm-board-col--review-required,
.prm-board-col--integrating {
  box-shadow: inset 0 2px 0 var(--accent-blue);
}

.prm-board-col--green,
.prm-board-col--closed-merged {
  box-shadow: inset 0 2px 0 var(--success);
}

.prm-board-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 10px 8px;
  border-radius: 10px;
  background: var(--bg-panel, var(--bg-base));
  border: 1px solid var(--border);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s, box-shadow 0.12s;
}

.prm-board-card:hover {
  border-color: var(--border-strong);
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.08);
}

.prm-board-card:focus-visible {
  outline: 2px solid var(--accent-blue);
  outline-offset: 1px;
}

.prm-board-card--unread {
  border-left: 2px solid var(--accent-blue);
}

.prm-board-card--unread .prm-board-card-title {
  font-weight: 600;
}

.prm-board-card--favorite {
  background: color-mix(in srgb, var(--accent-gold, #d4a017) 18%, var(--bg-base));
}

.prm-board-card--favorite:hover {
  background: color-mix(in srgb, var(--accent-gold, #d4a017) 26%, var(--bg-base));
}

.prm-board-card--selected {
  background: color-mix(in srgb, var(--accent-blue) 10%, var(--bg-base));
  border-color: color-mix(in srgb, var(--accent-blue) 35%, var(--border));
}

.prm-board-card--closed {
  opacity: 0.72;
}

.prm-board-card--stale {
  border-left: 3px solid var(--warning, var(--accent-gold, #d29922));
}

.prm-board-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.prm-board-card-select {
  flex-shrink: 0;
  opacity: 0;
  pointer-events: none;
  margin: 0;
}

.prm-board-card:hover .prm-board-card-select,
.prm-board-card:focus-within .prm-board-card-select,
.prm-board-card--selected .prm-board-card-select,
.prm-board-card--select-mode .prm-board-card-select,
.prm-board-card--selectable .prm-board-card-select {
  opacity: 1;
  pointer-events: auto;
}

.prm-board-card--select-mode {
  cursor: pointer;
}

.prm-board-card-id {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  flex: 1 1 100px;
  overflow: hidden;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.prm-board-card-num {
  flex-shrink: 0;
  font-weight: 650;
}

.prm-board-card-repo {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: var(--text-muted);
}

.prm-board-card-wi {
  flex-shrink: 0;
  font-size: 9px;
  padding: 1px 5px;
}

.prm-board-card-draft {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  font-size: 9px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.prm-board-card-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  margin-left: auto;
  flex-shrink: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s;
  /* Keep the repository readable; actions share a separate row with the key. */
  order: 2;
}

.prm-board-card:hover .prm-board-card-actions,
.prm-board-card:focus-within .prm-board-card-actions,
.prm-board-card--selected .prm-board-card-actions,
.prm-board-card--favorite .prm-board-card-actions {
  opacity: 1;
  pointer-events: auto;
}

@media (hover: none) {
  .prm-board-card-actions,
  .prm-board-card-select {
    opacity: 1;
    pointer-events: auto;
  }
}

.prm-board-card-title {
  font-size: 13px;
  line-height: 1.35;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  line-clamp: 2;
  overflow: hidden;
}

.prm-board-card-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.prm-board-card-time {
  font-variant-numeric: tabular-nums;
}

.prm-board-card .prm-avatar {
  width: 18px;
  height: 18px;
  font-size: 8px;
}

@media (max-width: 640px) {
  .prm-view-toggle-btn span {
    display: none;
  }

  .prm-board > .zcc-kanban-col:not(.is-collapsed) {
    min-width: 220px;
    flex-basis: 220px;
  }
}

/* \u2500\u2500 PR detail modal (opened from a board card) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */

.prm-modal--detail {
  width: min(840px, 100%);
  outline: none;
}

.prm-modal--detail .prm-modal-header,
.prm-modal--detail .prm-modal-footer {
  flex-shrink: 0;
}

.prm-modal--detail .prm-modal-header h3 {
  min-width: 0;
}

.prm-modal--detail .prm-row-icon-btn,
.prm-detail-footer .prm-tile-icon-btn {
  min-width: 28px;
  min-height: 28px;
  flex-shrink: 0;
}

.prm-detail-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
  min-height: 0;
}

.prm-detail-id {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.prm-detail-repo {
  font-weight: 500;
  color: var(--text-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.prm-detail-heading {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}

.prm-detail-pr-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.prm-detail-status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.prm-detail-hint {
  font-size: 12px;
  color: var(--danger);
}

.prm-detail-facts {
  display: grid;
  grid-template-columns: 1fr;
  gap: 10px 16px;
  margin: 0;
}

.prm-detail-fact {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.prm-detail-fact dt {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
}

.prm-detail-fact dd {
  overflow-wrap: anywhere;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 12px;
  color: var(--text-primary);
}

.prm-detail-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.prm-detail-label {
  margin: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
}

.prm-detail-branch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.prm-detail-desc {
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.prm-detail-description-link {
  align-self: flex-start;
}

.prm-detail-sync-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(212, 160, 23, 0.12);
  color: var(--warning, var(--accent-gold));
  font-size: 12px;
}

.prm-detail-sync-error span {
  flex: 1 1 auto;
  min-width: 0;
}

.prm-detail-footer {
  align-items: center;
  justify-content: flex-start;
  flex-wrap: wrap;
}

.prm-detail-footer-spacer {
  flex: 1;
}

.prm-detail-section .prm-checks-list {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}

.prm-detail-section .prm-reviewers {
  margin-top: 0;
}

/* Keep portaled surfaces on the same typography and focus treatment as the panel. */
.prm-panel :is(button, input, select, textarea),
.prm-modal :is(button, input, select, textarea),
.prm-tile-menu :is(button, input) { font-family: inherit; }

.prm-panel :is(button, input, select, textarea):focus-visible,
.prm-modal :is(button, input, select, textarea):focus-visible,
.prm-tile-menu :is(button, input):focus-visible {
  outline: 2px solid var(--focus-ring, var(--accent-blue));
  outline-offset: 2px;
}

.prm-modal .prm-input { width: 100%; min-width: 0; min-height: 34px; }
.prm-modal .prm-row-icon-btn { flex-shrink: 0; }
.prm-modal button:disabled { cursor: not-allowed; opacity: 0.5; }
.prm-modal .prm-field:last-child { margin-bottom: 0; }
.prm-modal-desc { line-height: 1.6; }

.prm-detail-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 200px;
  gap: 24px;
  align-items: start;
}
.prm-detail-main, .prm-detail-sidebar {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}
.prm-detail-sidebar { border-left: 1px solid var(--border); padding-left: 20px; }
.prm-detail-main .prm-detail-label { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.prm-detail-main .prm-detail-section + .prm-detail-section { border-top: 1px solid var(--border); padding-top: 16px; }
.prm-detail-main .prm-check-row { padding: 8px 0; align-items: baseline; }
.prm-detail-main .prm-check-name { overflow-wrap: anywhere; white-space: normal; }
.prm-detail-sidebar .prm-branch { white-space: normal; overflow-wrap: anywhere; }
.prm-detail-sidebar .prm-reviewers-group { flex-wrap: wrap; }
.prm-detail-sidebar .prm-reviewers-label { flex-basis: 100%; }
.prm-detail-sidebar .prm-project-row { white-space: normal; text-align: left; min-height: 30px; }
.prm-detail-description-link { white-space: normal; text-align: left; }
.prm-text-btn {
  border: 0;
  background: transparent;
  color: var(--settings-link, var(--accent-blue));
  padding: 2px 0;
  align-self: flex-start;
  font-size: 12px;
  cursor: pointer;
}
.prm-text-btn:hover { text-decoration: underline; }
.prm-detail-hint { padding: 8px 12px; border-radius: 6px; background: color-mix(in srgb, var(--danger) 8%, transparent); }
.prm-detail-sync-error { flex-wrap: wrap; }
.prm-detail-sync-error span { flex-basis: 200px; overflow-wrap: anywhere; }
.prm-detail-fact .prm-avatar { flex-shrink: 0; }

.prm-settings-nav { width: 184px; background: var(--bg-base); padding: 20px 10px; }
.prm-settings-pane { padding: 24px; }
.prm-area { margin-inline: auto; gap: 20px; }
.prm-area-heading p { line-height: 1.6; margin-top: 4px; }
.prm-subsection { padding-top: 16px; gap: 12px; }
.prm-entity-title { overflow-wrap: anywhere; flex-wrap: wrap; }
.prm-entity-side { flex-wrap: wrap; }
.prm-nav-group-label { color: var(--text-muted); }
.prm-nav-row { min-height: 32px; }

@container (max-width: 640px) {
  .prm-header { padding: 12px; }
  .prm-header-actions { flex-wrap: wrap; }
  .prm-settings-body { flex-direction: column; }
  .prm-settings-nav { width: 100%; flex-direction: row; gap: 12px; padding: 8px; border-right: 0; border-bottom: 1px solid var(--border); }
  .prm-nav-group { flex-direction: row; }
  .prm-nav-group-label { display: none; }
  .prm-nav-row { white-space: nowrap; width: auto; }
  .prm-settings-pane { padding: 16px; }
  .prm-repo-top { flex-wrap: wrap; }
}

@media (max-width: 640px) {
  .prm-modal-backdrop { padding: 12px; }
  .prm-modal { max-height: calc(100dvh - 24px); }
  .prm-modal-header, .prm-modal-body { padding: 16px; }
  .prm-modal-footer { padding: 12px 16px; }
  .prm-detail-grid { grid-template-columns: minmax(0, 1fr); }
  .prm-detail-sidebar { border-left: 0; padding-left: 0; border-top: 1px solid var(--border); padding-top: 16px; }
  .prm-detail-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .prm-detail-footer-spacer { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .prm-panel *, .prm-modal *, .prm-tile-menu * { transition: none !important; }
  .prm-spin { animation: none !important; }
}

.prm-sync-filter, .prm-host-filter {
  width: 300px;
  min-width: 0;
  max-width: calc(100vw - 24px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 8px;
  font-size: 12px;
}

.prm-detail-sidebar .prm-tip::after { left: auto; right: 0; transform: none; }
.prm-detail-sync-error {
  color: color-mix(in srgb, var(--accent-gold) 70%, var(--text-primary));
  background: color-mix(in srgb, var(--accent-gold) 10%, var(--bg-panel));
}

/* Phone/tablet navigation is a list \u2192 full-page detail flow. Desktop keeps its board. */
@media (max-width: 1024px) {
  .prm-header { flex-wrap: nowrap; gap: 8px; padding: 8px 16px; }
  .prm-header-title { min-width: 0; }
  .prm-header-title h2 { font-size: 17px; }
  .prm-header-subtitle { display: none; }
  .prm-mobile-header-actions { display: flex; gap: 4px; }
  .prm-panel .prm-btn, .prm-modal .prm-btn, .prm-tile-menu .prm-btn { min-height: 44px; font-size: 14px; }
  .prm-mobile-header-actions .prm-btn { min-width: 44px; padding: 8px; }
  .prm-panel .prm-list { min-height: 0; flex: 1; overflow: hidden; gap: 0; padding: 0; }
  .prm-mobile-toolbar { display: flex; align-items: center; gap: 8px; padding: 12px 16px 0; flex-shrink: 0; }
  .prm-mobile-toolbar .prm-search { flex: 1; min-width: 0; min-height: 44px; padding: 0 10px; border-radius: 12px; }
  .prm-mobile-toolbar .prm-search-input { font-size: 16px; min-width: 0; width: 100%; }
  .prm-mobile-toolbar > .prm-btn { flex-shrink: 0; padding: 8px 10px; border-radius: 12px; }
  .prm-mobile-filter-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent-blue); }
  .prm-mobile-summary { display: flex; align-items: center; justify-content: space-between; min-height: 44px; padding: 0 18px; color: var(--text-muted); font-size: 12px; flex-shrink: 0; }
  .prm-mobile-summary .prm-text-btn { align-self: auto; min-height: 44px; }
  .prm-mobile-list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 16px max(16px, env(safe-area-inset-bottom)); }
  .prm-mobile-card { display: flex; flex-direction: column; align-items: stretch; gap: 10px; width: 100%; min-width: 0; padding: 16px 0; text-align: left; color: var(--text-primary); background: transparent; border: 0; border-bottom: 1px solid var(--border); cursor: pointer; }
  .prm-mobile-card:first-child { padding-top: 4px; }
  .prm-mobile-card:hover { background: var(--bg-hover); }
  .prm-mobile-card-repo { display: flex; align-items: center; gap: 6px; color: var(--text-muted); font-size: 12px; }
  .prm-mobile-card-repo > svg { flex-shrink: 0; }
  .prm-mobile-card-repo > span:first-of-type { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .prm-mobile-card-repo > span:last-of-type { margin-left: auto; flex-shrink: 0; font-variant-numeric: tabular-nums; }
  .prm-mobile-card-title { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; font-size: 16px; line-height: 1.45; font-weight: 500; }
  .prm-mobile-card.is-unread .prm-mobile-card-title { font-weight: 650; }
  .prm-mobile-card.is-unread .prm-mobile-card-repo > svg:first-child { color: var(--accent-blue); }
  .prm-mobile-card-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; color: var(--text-muted); font-size: 12px; }
  .prm-mobile-card-meta .prm-status-pill { font-size: 12px; padding: 4px 8px; }
  .prm-mobile-author { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40%; }
  .prm-mobile-card-time { margin-left: auto; }
  .prm-mobile-sync-error { display: flex; align-items: center; gap: 6px; color: var(--danger); font-size: 12px; }
  .prm-mobile-filters { display: flex; flex-direction: column; gap: 20px; }
  .prm-mobile-hosts { display: flex; flex-direction: column; gap: 8px; padding: 0; border: 0; margin: 0; min-width: 0; }
  .prm-mobile-hosts legend { margin-bottom: 12px; }
  .prm-mobile-hosts label { display: flex; gap: 12px; align-items: center; min-height: 44px; overflow-wrap: anywhere; }
  .prm-mobile-hosts input { width: 20px; height: 20px; flex-shrink: 0; }
  .prm-mobile-actions .prm-header-actions { flex-direction: column; gap: 12px; }
  .prm-mobile-actions .prm-header-actions > .prm-btn { justify-content: flex-start; gap: 12px; padding: 12px 16px; }
  .prm-mobile-actions .prm-split-btn { width: 100%; }
  .prm-mobile-actions .prm-split-primary { flex: 1; }
  .prm-mobile-actions .prm-split-caret { min-width: 48px; }
  .prm-modal-backdrop { padding: 0; }
  .prm-modal-backdrop .prm-modal.modal[role="dialog"] { width: 100%; max-width: none; height: 100%; max-height: 100%; margin: 0; border: 0; border-radius: 0; }
  .prm-modal-header, .prm-modal-body { padding: 16px; }
  .prm-modal-header { padding-top: max(12px, env(safe-area-inset-top)); min-height: 60px; }
  .prm-modal-header h3 { min-width: 0; font-size: 16px; overflow-wrap: anywhere; }
  .prm-modal .prm-row-icon-btn, .prm-detail-footer .prm-tile-icon-btn { min-width: 44px; min-height: 44px; }
  .prm-modal .prm-row-icon-btn svg, .prm-detail-footer .prm-tile-icon-btn svg { width: 18px; height: 18px; }
  .prm-modal-body { min-height: 0; overscroll-behavior: contain; font-size: 15px; }
  .prm-modal .prm-input { min-height: 48px; font-size: 16px; }
  .prm-modal-footer { padding: 12px 16px max(12px, env(safe-area-inset-bottom)); }
  .prm-detail-grid { grid-template-columns: minmax(0, 1fr); }
  .prm-detail-sidebar { border-left: 0; padding-left: 0; border-top: 1px solid var(--border); padding-top: 16px; }
  .prm-detail-id { flex-wrap: wrap; min-width: 0; }
  .prm-detail-repo { overflow-wrap: anywhere; }
  .prm-detail-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .prm-detail-footer-spacer { display: none; }
  .prm-modal--detail .prm-detail-footer { flex-wrap: wrap; gap: 4px; }
  .prm-detail-body .prm-text-btn, .prm-detail-body .prm-project-row { min-height: 44px; }
  .prm-detail-pr-title { font-size: 22px; }
  .prm-detail-desc { font-size: 15px; line-height: 1.6; }
  .prm-sync-filter { inset: 0 !important; width: 100%; max-width: none; max-height: 100% !important; border-radius: 0; padding: max(16px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom)); font-size: 15px; }
  .prm-sync-filter .prm-project-menu-item { min-height: 48px; }
  .prm-sync-filter-footer { flex-wrap: wrap; }
  .prm-settings-body { flex-direction: column; }
  .prm-settings-nav { width: 100%; flex-direction: row; gap: 12px; padding: 8px; border-right: 0; border-bottom: 1px solid var(--border); }
  .prm-nav-group { flex-direction: row; }
  .prm-nav-group-label { display: none; }
  .prm-nav-row { white-space: nowrap; width: auto; min-height: 44px; }
  .prm-settings-pane { padding: 16px; }
  .prm-panel .prm-input { font-size: 16px; min-height: 44px; }
}
`;var Rn="pr-monitor",An="prm-plugin-styles";function js(){return globalThis.__ZCC_PLUGIN_RUNTIME__}function Vs(){if(typeof document>"u")return;let e=document.getElementById(An);if(e instanceof HTMLStyleElement){e.textContent=`${Wt}
${to}`;return}let t=document.createElement("style");t.id=An,t.textContent=`${Wt}
${to}`,document.head.appendChild(t)}Vs();var Ws={height:"100%",minHeight:0,display:"flex",flexDirection:"column"};function Xs(){let e=oe(()=>Pn(Rn),[]);It(ao,r=>{let s=r?.prs;Array.isArray(s)&&(e.cache.set(de,s),e.cache.set(De,s.length),e.cache.refreshBadge?.())});let[t,n]=u(null);return It(vn,r=>{let s=kn(r);s&&n(l=>({seq:(l?.seq??0)+1,action:s}))}),a("div",{style:Ws,children:a(Yt,{host:e,uiRequest:t})})}function Ks(){let[e,t]=u(null),n=Y(!0),r=Y(0),s=ae(async()=>{let l=++r.current;try{let d=await xa(Rn,"badge");if(!n.current||l!==r.current)return;let m=typeof d?.count=="number"&&d.count>0?d.count:null;t(m)}catch(d){if(!n.current||l!==r.current)return;console.warn("[pr-monitor] badge refresh failed",d),t(null)}},[]);return $(()=>(n.current=!0,s(),eo(()=>{n.current&&s()}),()=>{n.current=!1,r.current++,eo(void 0)}),[s]),It(ao,l=>{(async()=>{let d=Array.isArray(l?.inAppDeltas)?l.inAppDeltas:[];if(s(),d.length===0)return;let m=js();for(let b of d)m?.toast?.(`${b.pr.repo}#${b.pr.number}: ${ye(b.oldStatus)} -> ${ye(b.newStatus)}`,"info")})().catch(d=>console.warn("[pr-monitor] notification delivery failed",d))}),e==null?null:a("span",{className:"nav-badge",children:e})}var Tg=no(e=>{e.slots.navPanel({id:"main",title:"PR Monitor",icon:"GitPullRequest",component:Xs,experimental_sidebarAccessory:Ks}),e.slots.commandPaletteAction({id:"open",title:"Open PR Monitor",run:t=>{t.toPluginPanel("main")}})});export{Tg as default,Vs as injectStyles};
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
lucide-react/dist/esm/icons/arrow-down.mjs:
lucide-react/dist/esm/icons/arrow-left.mjs:
lucide-react/dist/esm/icons/arrow-up.mjs:
lucide-react/dist/esm/icons/bell-off.mjs:
lucide-react/dist/esm/icons/bell.mjs:
lucide-react/dist/esm/icons/book-bookmark.mjs:
lucide-react/dist/esm/icons/building-complex.mjs:
lucide-react/dist/esm/icons/check.mjs:
lucide-react/dist/esm/icons/chevron-down.mjs:
lucide-react/dist/esm/icons/chevron-right.mjs:
lucide-react/dist/esm/icons/circle-alert.mjs:
lucide-react/dist/esm/icons/circle-check.mjs:
lucide-react/dist/esm/icons/circle-dashed.mjs:
lucide-react/dist/esm/icons/circle-question-mark.mjs:
lucide-react/dist/esm/icons/circle-x.mjs:
lucide-react/dist/esm/icons/clock.mjs:
lucide-react/dist/esm/icons/cloud-off.mjs:
lucide-react/dist/esm/icons/columns-3.mjs:
lucide-react/dist/esm/icons/download.mjs:
lucide-react/dist/esm/icons/ellipsis.mjs:
lucide-react/dist/esm/icons/external-link.mjs:
lucide-react/dist/esm/icons/eye-off.mjs:
lucide-react/dist/esm/icons/eye.mjs:
lucide-react/dist/esm/icons/folder-git-2.mjs:
lucide-react/dist/esm/icons/folder-search.mjs:
lucide-react/dist/esm/icons/folder.mjs:
lucide-react/dist/esm/icons/git-branch.mjs:
lucide-react/dist/esm/icons/git-merge.mjs:
lucide-react/dist/esm/icons/git-pull-request-closed.mjs:
lucide-react/dist/esm/icons/git-pull-request-draft.mjs:
lucide-react/dist/esm/icons/git-pull-request.mjs:
lucide-react/dist/esm/icons/globe.mjs:
lucide-react/dist/esm/icons/layout-list.mjs:
lucide-react/dist/esm/icons/link-2.mjs:
lucide-react/dist/esm/icons/loader-circle.mjs:
lucide-react/dist/esm/icons/mail-open.mjs:
lucide-react/dist/esm/icons/mail.mjs:
lucide-react/dist/esm/icons/panel-left-close.mjs:
lucide-react/dist/esm/icons/pen.mjs:
lucide-react/dist/esm/icons/plus.mjs:
lucide-react/dist/esm/icons/refresh-cw.mjs:
lucide-react/dist/esm/icons/search.mjs:
lucide-react/dist/esm/icons/settings.mjs:
lucide-react/dist/esm/icons/shield-alert.mjs:
lucide-react/dist/esm/icons/sliders-horizontal.mjs:
lucide-react/dist/esm/icons/sparkles.mjs:
lucide-react/dist/esm/icons/square-check-big.mjs:
lucide-react/dist/esm/icons/star.mjs:
lucide-react/dist/esm/icons/trash.mjs:
lucide-react/dist/esm/icons/triangle-alert.mjs:
lucide-react/dist/esm/icons/users.mjs:
lucide-react/dist/esm/icons/wifi-off.mjs:
lucide-react/dist/esm/icons/wifi.mjs:
lucide-react/dist/esm/icons/wrench.mjs:
lucide-react/dist/esm/icons/x.mjs:
lucide-react/dist/esm/lucide-react.mjs:
  (**
   * @license lucide-react v1.47.0 - ISC
   *
   * This source code is licensed under the ISC license.
   * See the LICENSE file in the root directory of this source tree.
   *)
*/
