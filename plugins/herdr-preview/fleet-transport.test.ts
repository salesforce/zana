// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFleetTransport, type FleetScope } from './fleet-transport';
import type { DesktopCliRecord } from './transport';

const project = 'project', plugin = 'herdr-preview', shell = { id: 'fleet', title: 'Herdr', source: 'desktop' as const };
const grid = { cols: 100, rows: 32 };
const sessions = ['one','two'].map(id => ({ projectId: project, id, title: id, profile: 'pi', status: 'running' }));
function catalog(rows: typeof sessions): FleetScope {
  return { projectId: project, desktop: rows.map(({ projectId, id, title, profile }) => ({ projectId, sessionId: id, title, profile })) };
}
function bridge(key: string, id = 'one', input: {id:number;data:string}[] = []) {
  return { key, projectId: project, sessionId: id, cols: 60, rows: 20, input };
}
const handlers = { onData: vi.fn(), onExit: vi.fn(), onReset: vi.fn(), onIncompleteHistory: vi.fn() };
const onReady = vi.fn(), onBridgeExit = vi.fn();
const backend = vi.fn();
const api = {
  list: vi.fn<() => Promise<DesktopCliRecord[]>>(), backlog: vi.fn(), resize: vi.fn(), write: vi.fn(),
  openAttachment: vi.fn(), closeAttachment: vi.fn(), onData: vi.fn(), onExit: vi.fn(),
};
const off = vi.fn();
let streamData: (id:string, text:string)=>void, streamExit: (id:string, code:number)=>void;
let scope: FleetScope, first: ReturnType<typeof bridge> | undefined;
let visible: boolean;
type Wire = (name:string,args:Record<string,any>)=>unknown;
let wire: Wire;
function defer<T>() {
  let resolve!: (value:T)=>void, reject!: (error:Error)=>void;
  const promise = new Promise<T>((yes,no) => { resolve=yes; reject=no; });
  return { promise, resolve, reject };
}
function handle(name: string, args: Record<string,any>) {
  if (name === 'start') return { viewId:'view' };
  if (name === 'read') return { text:'', cursor:args.cursor, ...(first && { bridge:first }) };
  return {ok:true};
}
const calls = (name:string) => backend.mock.calls.filter(([, id]) => id === 'desktop.fleet.' + name).map(([, , args]) => args);
const tick = (ms = 100) => vi.advanceTimersByTimeAsync(ms);
const make = () => createFleetTransport(plugin, { scope:()=>scope, visible:()=>visible, onReady, onBridgeExit });
async function open() {
  const fleet=make(), conn=fleet.connect(shell, handlers, grid);
  await conn.ready;
  await tick(0);
  return { fleet, conn };
}
beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks();
  visible = true; scope = catalog(sessions); first=undefined; wire=handle;
  api.list.mockResolvedValue(sessions); api.backlog.mockResolvedValue(''); api.resize.mockResolvedValue(undefined); api.write.mockResolvedValue(undefined);
  api.openAttachment.mockImplementation(async (_p,id) => ({id:'lease-' + id}));
  api.closeAttachment.mockResolvedValue(undefined);
  api.onData.mockImplementation(fn=>{streamData=fn; return off;}); api.onExit.mockImplementation(fn=>{streamExit=fn;return off;});
  backend.mockImplementation(async (_plugin, method, args) => wire(method.replace('desktop.fleet.', ''), args));
  vi.stubGlobal('__ZCC_PLUGIN_HOST__', { callRpc:backend }); vi.stubGlobal('cc', {terminals:api});
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('avoids discarded starts, syncs the latest catalogue during startup and closes a late view', async () => {
  const fleet=make();
  await fleet.sync(); await expect(fleet.action('splitRight')).rejects.toThrow('disconnected');
  const discarded=fleet.connect(shell,handlers,grid);
  discarded.dispose(); await discarded.ready; expect(calls('start')).toHaveLength(0);
  const pending=defer<{viewId:string}>();
  wire=(m,a)=>m==='start'?pending.promise:handle(m,a);
  const view=fleet.connect(shell,handlers,grid);
  await Promise.resolve();
  scope={...scope,searchQuery:'review',includeScheduled:false};
  await fleet.sync();
  pending.resolve({viewId:'new'}); await view.ready;
  expect(calls('start')).toEqual([{...catalog(sessions),...grid}]);
  expect(calls('sync')).toEqual([{ desktop:scope.desktop,searchQuery:'review',includeScheduled:false,viewId:'new' }]);
  expect(onReady).toHaveBeenLastCalledWith('new');
  const late=defer<{viewId:string}>(); wire=(m,a)=>m==='start'?late.promise:handle(m,a);
  const second=fleet.connect(shell,handlers,grid); await Promise.resolve(); second.dispose(); late.resolve({viewId:'late'});await second.ready;
  expect(calls('close')).toEqual([{viewId:'new'},{viewId:'late'}]);
  expect(onReady).toHaveBeenLastCalledWith();
});

it('reads the original desktop backlog and live bytes, forwards resize then input in order and acknowledges each successful id once', async () => {
  const large='large output: '+ '🤖'.repeat(20000);
  api.backlog.mockResolvedValue(large);
  first=bridge('focus','one',[{id:1,data:'a'},{id:2,data:'b'}]);
  const {conn}=await open();
  expect(api.openAttachment).toHaveBeenCalledExactlyOnceWith(project,'one');
  expect(calls('output').map(a=>a.data).join('')).toBe(large);
  expect(calls('output').every(a=>Buffer.byteLength(a.data)<=32768)).toBe(true);
  expect(api.resize.mock.calls).toEqual([['one',60,20]]);
  expect(api.resize.mock.invocationCallOrder[0]).toBeLessThan(api.write.mock.invocationCallOrder[0]);
  expect(api.write.mock.calls).toEqual([['one','a'],['one','b']]);
  streamData('two','private');streamData('one','new output');
  first={...first, rows:22,input:[{id:2,data:'b'},{id:3,data:'c'}]}; await tick();
  expect(calls('output').at(-1)?.data).toBe('new output');
  expect(api.write.mock.calls).toEqual([['one','a'],['one','b'],['one','c']]);
  expect(api.resize.mock.calls.at(-1)).toEqual(['one',60,22]);
  expect(calls('read').some(a=>a.ack?.key==='focus' && a.ack.id===3)).toBe(true);
  conn.dispose(); expect(api.closeAttachment).toHaveBeenCalledExactlyOnceWith('lease-one');
  expect(off).toHaveBeenCalledTimes(2);
});

it('drops output and delayed grants from previous focus, even when two rows share a project', async () => {
  const awaiting = defer<{id:string}>();
  api.openAttachment.mockReturnValueOnce(awaiting.promise);
  first=bridge('a','one',[{id:1,data:'must never be written'}]);
  const {conn}=await open();
  first=bridge('b','two',[{id:1,data:'two only'}]); await tick();
  awaiting.resolve({id:'stale'}); await tick();
  expect(api.closeAttachment).toHaveBeenCalledWith('stale');
  expect(api.backlog.mock.calls).toEqual([['two']]); expect(api.write.mock.calls).toEqual([['two','two only']]);
  const staleListener=streamData;
  first=undefined; await tick(); staleListener('two','old frame'); await tick();
  expect(calls('output')).toHaveLength(0);
  expect(api.closeAttachment).toHaveBeenCalledWith('lease-two');
  conn.dispose();
});

it('rejects wrong scope, shell or a refused local grant and permits a fresh focus after release', async () => {
  first={...bridge('outside'),projectId:'other-project'};
  const {conn}=await open(); expect(api.openAttachment).not.toHaveBeenCalled();
  api.list.mockResolvedValueOnce([{...sessions[0],profile:'shell'}]);
  first=bridge('wrong-kind'); await tick();
  expect(calls('output').at(-1)?.data).toContain('no longer available'); expect(api.backlog).not.toHaveBeenCalled();
  api.openAttachment.mockRejectedValueOnce(Error('denied'));
  first=bridge('denied','one',[{id:12,data:'ignored'}]); await tick(210);
  expect(api.openAttachment).toHaveBeenCalledTimes(1);
  expect(calls('output').at(-1)?.data).toContain('Unable to attach'); expect(api.write).not.toHaveBeenCalled();
  first=bridge('fresh','one',[{id:1,data:'accepted'}]); await tick();
  expect(api.write.mock.calls).toEqual([['one','accepted']]);
  streamExit('one',0); await tick(); expect(onBridgeExit).toHaveBeenLastCalledWith(project,'one');
  expect(calls('output').at(-1)?.data).toContain('disconnected'); conn.dispose();
});

it('uses native desktop IPC on signed hosts and direct-only sessions, enforcing Scheduled before attach', async () => {
  vi.stubGlobal('cc',{terminals:{...api,openAttachment:undefined,closeAttachment:undefined}});
  first=bridge('signed','one',[{id:4,data:'signed'}]);
  const {fleet,conn}=await open();
  expect(api.write).toHaveBeenCalledWith('one','signed');
  vi.stubGlobal('cc',{terminals:api}); api.list.mockResolvedValue([{...sessions[1],scheduled:true}]);
  scope={...scope,includeScheduled:false}; await fleet.sync();
  first=bridge('hidden','two',[{id:4,data:'scheduled'}]); await tick();
  expect(api.write).toHaveBeenCalledTimes(1);
  scope={...scope,includeScheduled:true};
  await fleet.sync(); first=bridge('allowed','two',[{id:4,data:'scheduled'}]); await tick();
  expect(api.openAttachment).not.toHaveBeenCalled(); expect(api.write).toHaveBeenLastCalledWith('two','scheduled');
  conn.dispose();
});

it('keeps typing and native splits chronological and coalesces bursts across RPC waits', async () => {
  const hold=defer<void>();
  wire=(m,a)=>m==='action'?hold.promise:handle(m,a);
  const {fleet,conn}=await open();
  const opening=conn.write('a'.repeat(4095)+'🙂b');
  const split=fleet.action('splitRight'), resized=conn.resize(120,40);
  const paste=Array.from({length:80},()=>conn.write('b'));
  await opening;
  expect(calls('send').map(a=>a.data).join('')).toBe('a'.repeat(4095)+'🙂b');
  expect(calls('action')).toEqual([{viewId:'view',action:'splitRight'}]);
  hold.resolve(); await Promise.all([split,resized,...paste]);
  expect(calls('send').slice(-2)).toEqual([{viewId:'view',cols:120,rows:40},{viewId:'view',data:'b'.repeat(80)}]);
  await expect(conn.write('a'.repeat(262145))).rejects.toThrow('buffer is full');
  conn.dispose();
});

it('retires an interrupted original write without acknowledgement or replay and rejects identity reuse', async () => {
  api.write.mockRejectedValueOnce(Error('unknown delivery'));
  first=bridge('key','one',[{id:1,data:'command'}]);
  const {conn}=await open(); await tick();
  expect(api.write).toHaveBeenCalledTimes(1);
  expect(calls('read').every(a=>!a.ack)).toBe(true);
  first=bridge('key','two'); await tick();
  expect(handlers.onExit).toHaveBeenCalledExactlyOnceWith('The terminal bridge identity changed.');
  expect(api.closeAttachment).toHaveBeenCalledTimes(1);conn.dispose();
});

it('reconciles a replaced catalogue during a delayed read and handles terminal resets and invalid cursors', async () => {
  const read=defer<unknown>();
  wire=(m,a)=>m==='read'?read.promise:handle(m,a);
  const {fleet,conn}=await open();
  scope=catalog([sessions[1]]); await fleet.sync(); wire=handle;
  read.resolve({text:'hello',reset:true,cursor:5,bridge:bridge('stale')}); await tick();
  expect(handlers.onReset).toHaveBeenCalledOnce();expect(handlers.onIncompleteHistory).toHaveBeenCalledOnce();expect(handlers.onData).toHaveBeenCalledExactlyOnceWith('hello');
  expect(api.openAttachment).not.toHaveBeenCalled();
  visible=false; wire=(m,a)=>m==='read'?{text:'',cursor:-1}:handle(m,a); await tick();
  expect(handlers.onExit).toHaveBeenCalledOnce();conn.dispose();
});

it('requests a full TUI repaint after truncated history and stops forwarding when the server retires a focus', async () => {
  api.backlog.mockResolvedValue('x'.repeat(256*1024));
  first=bridge('repaint');
  const {conn}=await open();
  expect(api.resize.mock.calls).toEqual([['one',60,19],['one',60,20]]);
  wire=(name,args)=>name==='output'?{ok:false}:handle(name,args);
  streamData('one','last frame'); await tick();
  streamData('one','ignore after invalidation'); await tick();
  expect(calls('output').at(-1)?.data).toBe('last frame');
  expect(api.closeAttachment).toHaveBeenCalledExactlyOnceWith('lease-one');
  expect(api.write).not.toHaveBeenCalled();conn.dispose();
});

it('bounds pending desktop output and shows failure without closing unrelated native terminal navigation', async () => {
  const stalled=defer<{ok:boolean}>();
  wire=(name,args)=>name==='output' && args.data==='in flight'?stalled.promise:handle(name,args);
  first=bridge('busy'); const {conn}=await open();
  streamData('one','in flight'); streamData('one','a'.repeat(1024*1024+1)); await tick();
  expect(calls('output').at(-1)?.data).toContain('more output');
  stalled.resolve({ok:true});await tick();
  expect(handlers.onExit).not.toHaveBeenCalled();
  expect(api.closeAttachment).toHaveBeenCalledWith('lease-one');
  expect(onBridgeExit).toHaveBeenLastCalledWith(project,'one'); conn.dispose();
});

it('reports partial native discovery on start and only the latest sync response while the view is mounted', async () => {
  const onDiscovery=vi.fn();
  const old=defer<{incomplete:boolean}>(), removed=defer<{incomplete:boolean}>();
  const fleet=createFleetTransport(plugin,{scope:()=>scope,onDiscovery});
  wire=(name,a)=>name==='start'?{viewId:'view',incomplete:true}:name==='sync'?(a.searchQuery==='first'?old.promise:a.searchQuery==='last'?removed.promise:{incomplete:false}):handle(name,a);
  const conn=fleet.connect(shell,handlers,grid);await conn.ready;
  expect(onDiscovery.mock.calls).toEqual([[true]]);
  scope={...scope,searchQuery:'first'};const sync=fleet.sync();await Promise.resolve();
  scope={...scope,searchQuery:'second'};void fleet.sync();
  old.resolve({incomplete:true});await sync;
  expect(onDiscovery.mock.calls).toEqual([[true],[false]]);
  scope={...scope,searchQuery:'last'};const late=fleet.sync();await Promise.resolve();conn.dispose();
  removed.resolve({incomplete:true});await late;
  expect(onDiscovery.mock.calls).toEqual([[true],[false]]);
});

it.each(['native','desktop'])('repaints the first populated %s pane once, restoring its real grid on native geometry acknowledgement', async kind => {
  const message = 'Pending local preview';
  api.backlog.mockResolvedValue(message);
  let width=74, populated=false, text='';
  wire=(name,args)=>{
    if (name!=='read') return handle(name,args);
    const delta=text; text='';
    const source=kind==='desktop' ? {bridge: {...bridge('first'),cols:width}}
      : populated ? {sourceReady:'native-first',sourceCols:width} : {};
    return {text:delta,cursor:args.cursor+delta.length,...source};
  };
  const {conn}=await open();
  expect(calls('send')).toEqual([]);
  populated=true; text='first native frame';await tick(100);
  expect(calls('send')).toEqual([{viewId:'view',cols:grid.cols-4,rows:grid.rows}]);
  width-=4;text='narrow native frame';await tick(100);
  expect(calls('send')).toEqual([{viewId:'view',cols:grid.cols-4,rows:grid.rows},{viewId:'view',...grid}]);
  width+=4;text='layout restored';await tick(200);
  expect(calls('send')).toHaveLength(2);
  expect(api.write).not.toHaveBeenCalled();
  if(kind==='desktop') expect(calls('output').map(a=>a.data).join('')).toBe(message);
  conn.dispose();
});

it('restores the actual display width before accepting keyboard input during first paint', async () => {
  let text='source frame';
  wire=(m,a)=>{
    if(m!=='read')return handle(m,a);
    const frame={text,cursor:a.cursor+text.length,sourceReady:'n',sourceCols:68};
    text=''; return frame;
  };
  const {conn}=await open();
  await conn.write('original draft');
  expect(calls('send')).toEqual([{viewId:'view',cols:grid.cols-4,rows:grid.rows},{viewId:'view',...grid},{viewId:'view',data:'original draft'}]);
  conn.dispose();
});
