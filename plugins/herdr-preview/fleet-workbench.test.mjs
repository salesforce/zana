import assert from 'node:assert/strict';
import { test as unixTest } from 'vitest';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import xterm from '@xterm/xterm';
import { herdrRequest } from './herdr-socket.mjs';
import { createFleetWorkbenches } from './fleet-workbench.mjs';
import { findExecutable } from './workbench.mjs';

// Herdr's server uses Unix-domain sockets and POSIX terminal permissions.
const test = unixTest.skipIf(process.platform === 'win32');

async function until(check) {
  const deadline=Date.now()+10000;
  let value;
  do {value=await check();if(value)return value;await delay(55);} while(Date.now()<deadline);
  throw Error('Timed out waiting for Herdr: '+JSON.stringify(value));
}

async function fixture(t, transientControl=false) {
  let binary;
  try {binary=await findExecutable('herdr',process.env.HERDR_E2E_BIN);} catch {t.skip('Set HERDR_E2E_BIN to exercise the native fleet.');return;}
  const home=await mkdtemp('/tmp/herdr-fleet-test-');
  const privateEnv={HOME:home,PATH:'/usr/bin:/bin',SHELL:'/bin/sh',TERM:'xterm-256color'};
  const projects=[{id:'a',name:'Accounting',local:true,path:home},{id:'b',name:'Cloud',local:false,path:'/private/no-remote-checkout'},
    {id:'c',name:'Local',local:true,path:join(home,'gone')}];
  let native=[],incomplete=false,source,failure=false;
  const workbench={nativeAgents:async input=>{if(failure)throw Error('Native inventory temporarily unavailable');return {agents:native.filter(r=>!input?.projectId||input.projectId===r.projectId),incomplete};},
    resolveProject:async (id,readOnly,kind)=>{assert.equal(id,'a');assert.equal(readOnly,true);assert.equal(kind,'named');return source;}};
  const endpoints=[],calls=[];
  let fleetBinary=binary;
  if(transientControl) {
    fleetBinary=join(home,'herdr');
    const q=s=>"'"+s.replaceAll("'","'\\''")+"'";
    await writeFile(fleetBinary,'#!/bin/sh\nif [ "$1" = terminal ] && [ ! -e '+q(join(home,'transient'))+' ]; then\n touch '+q(join(home,'transient'))+'\n echo \'{"type":"terminal.closed","reason":"terminal has a read in progress; retry"}\'\n exit 0\nfi\nexec '+q(binary)+' "$@"\n',{mode:0o700});
  }
  const api=createFleetWorkbenches({zcc:{sdk:{projects:{list:async()=>projects}}},trial:{binary:fleetBinary},env:privateEnv,workbench,idleMs:1200,
    request:async(e,method,params,opts)=>{calls.push({e,method,params});if(e!==source&&!endpoints.includes(e))endpoints.push(e);try{return await herdrRequest(e,method,params,opts);}catch(err){err.message=method+' '+JSON.stringify(params)+' '+err.message;throw err;}}});
  t.onTestFinished(async()=>{await api.stop();await rm(home,{recursive:true,force:true});});
  return {api,projects,home,binary,privateEnv,endpoints,calls,setNative:(rows,endpoint)=>{native=rows;source=endpoint;},partial:flag=>{incomplete=flag;},fail:flag=>{failure=flag;}};
}

const desktop=[
  {projectId:'a',sessionId:'original-a',profile:'codex',title:'Review invoices'},
  {projectId:'b',sessionId:'original-b',profile:'pi',title:'Check forecast',scheduled:true},
];
const input={cols:100,rows:32,desktop};
const inspect=async e=>(await herdrRequest(e,'session.snapshot')).snapshot;
const readPane=async(e,p)=>(await herdrRequest(e,'pane.read',{pane_id:p,source:'visible',format:'text',strip_ansi:true})).read.text;

test('native space filtering preserves workspace drag order and unrelated protocol frames',{skip:process.platform==='win32'},async t=>{
  const python=await findExecutable('python3').catch(()=>undefined);
  if(!python) {t.skip('Python 3 is required for the native display protocol.');return;}
  const suite=fileURLToPath(new URL('./scripts/test_fleet_display.py',import.meta.url));
  execFileSync(python,['-I','-B',suite],{stdio:'pipe',timeout:10000});
});

test('an empty fleet keeps a stable output cursor and never opens a terminal client', { skip: process.platform === 'win32' }, async () => {
  const home = await mkdtemp('/tmp/herdr-empty-fleet-');
  // Record each requested subprocess role and keep its pipe open until the view closes.
  const subprocess = join(home, 'record-role');
  await writeFile(subprocess, '#!/bin/sh\necho "$4" >> "$HOME/roles"\nexec /bin/cat > /dev/null\n', { mode: 0o700 });
  const api = createFleetWorkbenches({
    zcc: { sdk: { projects: { list: async () => [{ id: 'empty', name: 'Empty project' }] } } },
    env: { HOME: home, PATH: '/usr/bin:/bin' },
    executable: async () => subprocess,
    workbench: { nativeAgents: async () => ({ agents: [], incomplete: false }) },
    request: async (_endpoint, method) => {
      assert.equal(method, 'session.snapshot');
      return { snapshot: { workspaces: [], tabs: [], panes: [], agents: [] } };
    },
  });
  try {
    const view = await api.start({ cols: 100, rows: 32, desktop: [] });
    const first = await api.read({ ...view, cursor: 0 });
    assert.match(first.text, /No running CLI agents/);
    await api.sync({ ...view, desktop: [] });
    await api.send({ ...view, data: 'x' });
    await api.send({ ...view, cols: 140, rows: 50 });
    await assert.rejects(api.action({ ...view, action: 'splitRight' }), /No running CLI agents/);
    const next = await api.read({ ...view, cursor: first.cursor });
    assert.deepEqual(next, { text: '', cursor: first.cursor, reset: false });
    await api.stop();
    assert.equal(await readFile(join(home, 'roles'), 'utf8'), 'server\n');
  } finally {
    await api.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test('spaces follow the first and last agent through empty inventories',{timeout:20000}, async t=>{
  const f=await fixture(t);if(!f)return;
  const {api}=f;
  const ignored=[{...desktop[0],projectId:'c',profile:'shell'},{...desktop[0],projectId:'unregistered'}];
  const session=await api.start({...input,desktop:ignored}), e=f.endpoints[0];
  const read=(cursor=0)=>api.read({...session,cursor});
  const sync=rows=>api.sync({...session,desktop:[...ignored,...rows]});
  await until(async()=>(await read()).text.includes('No running CLI agents'));
  assert.deepEqual((await inspect(e)).workspaces,[]);
  await api.send({...session,cols:220,rows:100});
  const sibling={...desktop[0],sessionId:'second-a',title:'Second review'};
  await sync([desktop[0],sibling]);
  // Herdr reserves cells for its sidebar and controls. This pane fits the
  // empty-view resize and exceeds both dimensions of the original 100x32 grid.
  await until(async()=>{
    const {bridge}=await read();
    return bridge?.cols>=180 && bridge.rows>=90;
  });
  const both=await inspect(e);
  assert.deepEqual(both.workspaces.map(w=>w.label),['Accounting']);
  assert.equal(both.agents.length,2);
  await sync([sibling]);
  const remaining=await inspect(e);
  assert.equal(remaining.workspaces.length,1);
  assert.equal(remaining.workspaces[0].workspace_id,both.workspaces[0].workspace_id);
  assert.equal(remaining.agents.length,1);
  assert.equal((await read()).bridge?.sessionId,sibling.sessionId);
  await sync([desktop[0]]);
  const replacement=await inspect(e);
  assert.deepEqual(replacement.workspaces.map(w=>w.workspace_id),[both.workspaces[0].workspace_id]);
  assert.equal((await read()).bridge?.sessionId,desktop[0].sessionId);
  const {cursor}=await read();
  await sync([]);
  await until(async()=>(await read(cursor)).text.includes('No running CLI agents'));
  assert.deepEqual((await inspect(e)).workspaces,[]);
  assert.equal((await read()).bridge,undefined);
  await sync([desktop[0]]);
  assert.deepEqual((await inspect(e)).workspaces.map(w=>w.label),['Accounting']);
  assert.equal((await read()).bridge?.sessionId,desktop[0].sessionId);
});

test('a space with only a companion shell leaves the sidebar and returns with its next agent',{timeout:30000},async t=>{
  const f=await fixture(t);if(!f)return;
  const {api}=f;
  const session=await api.start({...input,includeScheduled:true}), e=f.endpoints[0];
  const terminal=new xterm.Terminal({cols:input.cols,rows:input.rows});
  t.onTestFinished(()=>terminal.dispose());
  let cursor=0;
  async function spaces() {
    const frame=await api.read({...session,cursor});
    cursor=frame.cursor;
    if(frame.reset) terminal.reset();
    if(frame.text) await new Promise(done=>terminal.write(frame.text,done));
    const buffer=terminal.buffer.active;
    const lines=Array.from({length:terminal.rows},(_,i)=>buffer.getLine(buffer.viewportY+i)?.translateToString(true)??'');
    const footer=lines.findIndex(line=>/^\s*new\s+menu\b/.test(line));
    if(footer<0) return '';
    const width=lines[footer].indexOf('menu')+'menu'.length;
    return lines.slice(1,footer).map(line=>line.slice(0,width)).join('\n');
  }
  await until(async()=>{
    const labels=await spaces();return labels.includes('Accounting')&&labels.includes('Cloud');
  });
  const initial=await inspect(e);
  const accounting=initial.agents.find(agent=>agent.agent==='codex');
  const cloud=initial.agents.find(agent=>agent.agent==='pi');
  const {pane:shell}=await herdrRequest(e,'pane.split',{target_pane_id:accounting.pane_id,direction:'right',focus:true});
  const shellPid=async()=>(await herdrRequest(e,'pane.process_info',{pane_id:shell.pane_id})).process_info.shell_pid;
  const pid=await until(shellPid);
  await herdrRequest(e,'pane.send_input',{pane_id:shell.pane_id,text:"printf 'companion-%s\\n' ready",keys:['Enter']});
  await until(async()=>(await readPane(e,shell.pane_id)).includes('companion-ready'));
  assert.equal((await inspect(e)).focused_pane_id,shell.pane_id);

  await api.sync({...session,desktop:[desktop[1]],includeScheduled:true});
  await until(async()=>{
    const labels=await spaces();return labels.includes('Cloud')&&!labels.includes('Accounting');
  });
  const hidden=await inspect(e);
  assert.equal(hidden.focused_pane_id,cloud.pane_id);
  assert.ok(hidden.panes.some(p=>p.terminal_id===shell.terminal_id));
  assert.equal(await shellPid(),pid);

  await api.sync({...session,desktop:[{...desktop[0],sessionId:'new-review'},desktop[1]],includeScheduled:true});
  await until(async()=>{
    const labels=await spaces();return labels.includes('Accounting')&&labels.includes('Cloud');
  });
  assert.ok((await inspect(e)).panes.some(p=>p.terminal_id===shell.terminal_id));
  assert.equal(await shellPid(),pid);
  assert.ok((await readPane(e,shell.pane_id)).includes('companion-ready'));

  const report={pane_id:shell.pane_id,source:'fleet-companion-test',agent:'pi'};
  await herdrRequest(e,'pane.report_agent',{...report,state:'working'});
  await api.sync({...session,desktop:[],includeScheduled:true});
  await until(async()=>{
    const labels=await spaces();return labels.includes('Accounting')&&!labels.includes('Cloud');
  });
  const local=await inspect(e);
  assert.deepEqual(local.agents.map(agent=>agent.terminal_id),[shell.terminal_id]);
  assert.equal(local.focused_pane_id,shell.pane_id);

  await herdrRequest(e,'pane.release_agent',report);
  await api.sync({...session,desktop:[],includeScheduled:true});
  await until(async()=>(await api.read({...session,cursor})).text.includes('No running CLI agents'));
  assert.equal((await inspect(e)).agents.length,0);
  assert.equal(await shellPid(),pid);
  assert.ok((await readPane(e,shell.pane_id)).includes('companion-ready'));
});

test('actual native spaces own original CLI bridges, filters, splits, search, scoped views, and graceful re-entry', {timeout:60000}, async t=>{
  const f=await fixture(t);if(!f)return;
  const {api}=f;
  await assert.rejects(api.start({...input,projectId:'unregistered'}),/registered/);
  await assert.rejects(api.start({...input,cols:0}),/unavailable/);
  const {viewId}=await api.start(input), e=f.endpoints[0];
  const read=()=>api.read({viewId,cursor:0});
  await until(async()=>(await read()).text.includes('spaces'));
  let state=await inspect(e);
  assert.deepEqual(state.workspaces.map(w=>w.label),['Accounting','Cloud']);
  assert.equal(state.panes.length,2);
  assert.deepEqual(state.agents.map(a=>a.agent).sort(),['codex','pi']);
  const first=await until(async()=>(await read()).bridge);
  assert.equal(first.sessionId,'original-a');
  await assert.rejects(api.read({viewId,cursor:-1}),/cursor/);
  await assert.rejects(api.send({viewId,data:'x'.repeat(40000)}),/input/);
  assert.throws(()=>api.output({viewId,key:first.key,data:'x'.repeat(132000)}),/output/);
  await api.send({viewId,cols:115,rows:40});
  assert.equal(api.output({viewId,key:first.key,data:'ORIGINAL-A\r\n'}).ok,true);
  const a=state.agents.find(x=>x.agent==='codex'), b=state.agents.find(x=>x.agent==='pi');
  await until(async()=>(await readPane(e,a.pane_id)).includes('ORIGINAL-A'));
  await api.send({viewId,data:'original keys'});
  const keys=await until(async()=>{const entries=(await read()).bridge?.input;return entries?.map(i=>i.data).join('').includes('original keys')&&entries;});
  const after=await api.read({viewId,cursor:0,ack:{key:first.key,id:keys.at(-1).id}});
  assert.deepEqual(after.bridge.input,[]);
  await api.sync({viewId,desktop,searchQuery:'forecast',includeScheduled:true});
  const set=f.calls.findLast(c=>c.method==='agent.view.set');
  assert.deepEqual(set.params.filter.values,[b.pane_id]);
  assert.equal((await inspect(e)).focused_pane_id,a.pane_id);
  await api.sync({viewId,desktop,searchQuery:'missing',includeScheduled:true});
  assert.equal(f.calls.findLast(c=>c.method==='agent.view.set').params.filter.value,'w0:p0');
  await api.sync({viewId,desktop,includeScheduled:true});
  assert.equal(f.calls.findLast(c=>c.method.startsWith('agent.view.')).method,'agent.view.clear');
  await herdrRequest(e,'pane.focus',{pane_id:b.pane_id});
  const second=await until(async()=>{const r=await read();return r.bridge?.sessionId==='original-b'&&r.bridge;});
  assert.notEqual(second.key,first.key);
  assert.equal(api.output({viewId,key:first.key,data:'stale'}).ok,false);
  await herdrRequest(e,'pane.focus',{pane_id:a.pane_id});
  assert.notEqual((await read()).bridge.key,first.key);
  await herdrRequest(e,'pane.focus',{pane_id:b.pane_id});
  await herdrRequest(e,'pane.send_text',{pane_id:b.pane_id,text:'stale keys'});
  await delay(80);
  await herdrRequest(e,'pane.focus',{pane_id:a.pane_id});
  await read();
  await herdrRequest(e,'pane.focus',{pane_id:b.pane_id});
  assert.deepEqual((await read()).bridge.input,[]);
  await herdrRequest(e,'pane.focus',{pane_id:a.pane_id});
  await read();
  await herdrRequest(e,'pane.split',{target_pane_id:a.pane_id,direction:'right',focus:true});
  let split=(await inspect(e)).focused_pane_id;
  assert.equal((await read()).bridge,undefined);
  await api.sync({viewId,desktop:[{...desktop[0],title:'Audit invoices'},desktop[1]]});
  assert.equal((await inspect(e)).tabs.find(tab=>tab.tab_id===a.tab_id).label,'Audit invoices');
  const scoped=await api.start({...input,projectId:'b'});
  assert.equal((await inspect(f.endpoints[1])).workspaces.length,1);
  assert.deepEqual((await inspect(f.endpoints[1])).agents.map(row=>row.agent),['pi']);
  api.close({viewId});
  await assert.rejects(read(),/closed/);
  const again=await api.start({...input,includeScheduled:true});
  assert.notEqual(again.viewId,viewId);
  assert.equal(f.endpoints.length,2);
  state=await inspect(e);
  assert.equal(state.focused_pane_id,split);
  assert.equal(state.panes.length,3);
  await api.sync({viewId:again.viewId,desktop:[],incomplete:true});
  state=await inspect(e);
  assert.deepEqual(state.workspaces.map(w=>w.label),['Accounting','Cloud']);
  assert.equal(state.agents.length,2);
  await api.sync({viewId:again.viewId,desktop:[]});
  state=await inspect(e);
  assert.ok(!state.workspaces.some(w=>w.label==='Cloud'));
  assert.equal(state.agents.length,0);
  assert.ok(state.panes.some(p=>p.pane_id===split));
  assert.equal((await inspect(f.endpoints[1])).agents.length,1);
  await assert.rejects(api.action({viewId:again.viewId,action:'arbitrary'}),/Unsupported/);
  api.close(again);api.close(scoped);
  await until(()=>access(dirname(f.endpoints[1].socket)).then(()=>false,()=>true));
  assert.ok((await inspect(e)).panes.some(p=>p.pane_id===split));
  f.fail(true);
  await assert.rejects(api.start(input),/temporarily unavailable/);
  await delay(1400);
  assert.ok((await inspect(e)).panes.some(p=>p.pane_id===split));
  f.fail(false);

  const restored=await api.start(input);
  let projection=await inspect(e);
  const freshA=projection.agents.find(p=>p.agent==='codex');
  await herdrRequest(e,'pane.close',{pane_id:freshA.pane_id});
  const cloud=projection.workspaces.find(w=>w.label==='Cloud');
  await herdrRequest(e,'workspace.close',{workspace_id:cloud.workspace_id});
  await api.sync({...restored,desktop});
  projection=await inspect(e);
  assert.deepEqual(projection.agents.map(a=>a.agent).sort(),['codex','pi']);
  assert.ok(projection.panes.some(p=>p.pane_id===split));
  const newB=projection.agents.find(p=>p.agent==='pi');
  const {pane:remoteSplit}=await herdrRequest(e,'pane.split',{target_pane_id:newB.pane_id,direction:'right',focus:true});
  await until(async()=>(await readPane(e,remoteSplit.pane_id)).includes('No local shell'));
  await herdrRequest(e,'pane.close',{pane_id:remoteSplit.pane_id});
  await herdrRequest(e,'pane.close',{pane_id:split});
  api.close(restored);
  await until(()=>access(dirname(e.socket)).then(()=>false,()=>true));
});

test('a real native source terminal retries busy attachment and stays live after closing the aggregate mirror',{timeout:35000},async t=>{
  const f=await fixture(t,true);if(!f)return;
  const sourceDir=join(f.home,'source');
  await mkdir(sourceDir);
  const config=join(sourceDir,'config.toml');
  await writeFile(config,'onboarding=false\n[terminal]\ndefault_shell="/bin/sh"\nshell_mode="non_login"\n[update]\nversion_check=false\nmanifest_check=false\n[remote]\nmanage_ssh_config=false\n');
  const source={socket:join(sourceDir,'src.sock')};
  const child=spawn(f.binary,['server'],{cwd:sourceDir,env:{...f.privateEnv,HERDR_CONFIG_PATH:config,HERDR_SOCKET_PATH:source.socket,
    XDG_CONFIG_HOME:sourceDir,XDG_STATE_HOME:sourceDir,XDG_DATA_HOME:sourceDir,XDG_RUNTIME_DIR:sourceDir},stdio:'ignore'});
  t.onTestFinished(async()=>{if(child.exitCode===null&&!child.signalCode){const closed=once(child,'exit');child.kill();await closed;}});
  await until(()=>inspect(source).catch(()=>false));
  const {workspace}=await herdrRequest(source,'workspace.create',{cwd:sourceDir,label:'Source',focus:true});
  const {layout}=await herdrRequest(source,'layout.apply',{tab_id:workspace.active_tab_id,tab_label:'Batch review',focus:true,
    root:{type:'pane',label:'Review',cwd:sourceDir,command:['/bin/sh','-c','echo ready-for-native; while IFS= read -r msg; do echo done-$msg; done']}});
  const original=(await herdrRequest(source,'pane.get',{pane_id:layout.root.pane_id})).pane;
  await herdrRequest(source,'pane.report_agent',{pane_id:original.pane_id,source:'fleet-test',agent:'pi',state:'working'});
  await herdrRequest(source,'pane.split',{target_pane_id:original.pane_id,direction:'right',focus:true});
  const originalFocus=(await inspect(source)).focused_pane_id;
  const native={projectId:'a',workspaceKind:'named',paneId:original.pane_id,terminalId:original.terminal_id,harness:'pi',title:'Native review',status:'working'};
  f.setNative([native],source);
  const session=await f.api.start({...input,desktop:[],projectId:'a'}),e=f.endpoints[0];
  const read=()=>f.api.read({...session,cursor:0});
  await until(async()=>(await read()).text.includes('spaces'));
  const pane=(await inspect(e)).focused_pane_id;
  await until(async()=>{await read();return (await readPane(e,pane)).includes('ready-for-native');});
  await access(join(f.home,'transient'));
  await f.api.send({...session,data:'verified\r'});
  await until(async()=>(await readPane(source,original.pane_id)).includes('done-verified'));
  assert.equal((await inspect(source)).focused_pane_id,originalFocus);
  f.partial(true);f.setNative([],source);
  await f.api.sync({...session,desktop:[]});
  const partial=await inspect(e);
  assert.equal(partial.agents.length,1);
  assert.deepEqual(partial.workspaces.map(w=>w.label),['Accounting']);
  f.partial(false);await f.api.sync({...session,desktop:[]});
  const empty=await inspect(e);
  assert.equal(empty.agents.length,0);
  assert.deepEqual(empty.workspaces,[]);
  await herdrRequest(source,'pane.send_input',{pane_id:original.pane_id,text:'after-close',keys:['Enter']});
  await until(async()=>(await readPane(source,original.pane_id)).includes('done-after-close'));
});

test('only occupied projects use space capacity while colliding agent titles retain their origins',{timeout:40000},async t=>{
  const f=await fixture(t);if(!f)return;
  const {api,projects}=f;
  const notDir=join(f.home,'former-checkout');
  await writeFile(notDir,'moved');
  for(let i=0;i<513;i++)projects.push({id:'extra-'+i,name:'Extra '+i,path:notDir,local:true});
  const source={projectId:'a',paneId:'w1:p1',terminalId:'term_same',title:'Invoice work',harness:'pi',status:'idle'};
  f.setNative([{...source,workspaceKind:'named'},{...source,workspaceKind:'demo'}],undefined);
  f.partial(true);
  const names=[{...desktop[0],title:'Invoice work'},{...desktop[0],sessionId:'unique-2',title:'Invoice work',profile:'grok'}];
  const session=await api.start({...input,desktop:names});
  assert.equal(session.incomplete,true);
  const e=f.endpoints[0];
  const state=await inspect(e);
  assert.deepEqual(state.workspaces.map(w=>w.label),['Accounting']);
  assert.equal(state.agents.length,4);
  const labels=state.tabs.map(t=>t.label).filter(l=>l.startsWith('Invoice work'));
  assert.equal(new Set(labels).size,4);
  for(const suffix of ['named','demo','codex','grok']) assert.ok(labels.some(l=>l.includes(suffix)),suffix);
  assert.equal(source.title,'Invoice work');
  await until(async()=>(await api.read({...session,cursor:0})).text.includes('spaces'));
  const known=new Set((await inspect(e)).panes.map(p=>p.terminal_id));
  await api.action({...session,action:'splitBelow'});
  const next=await inspect(e);
  assert.ok(!known.has(next.panes.find(p=>p.pane_id===next.focused_pane_id).terminal_id));
  await api.action({...session,action:'toggleZoom'});
  assert.equal((await inspect(e)).layouts.find(l=>l.tab_id===next.focused_tab_id).zoomed,true);
  await api.action({...session,action:'toggleZoom'});
  const moved={...desktop[0],projectId:'extra-0'};
  await api.sync({...session,desktop:[...names,moved]});
  const added=await inspect(e);
  assert.deepEqual(added.workspaces.map(w=>w.label),['Accounting','Extra 0']);
  const extra=added.workspaces.find(w=>w.label==='Extra 0');
  const original=added.panes.find(p=>p.workspace_id===extra.workspace_id);
  const {pane:split}=await herdrRequest(e,'pane.split',{target_pane_id:original.pane_id,direction:'right',focus:true});
  await until(async()=>(await readPane(e,split.pane_id)).includes('No local shell'));
  projects[0].name='Accounts';
  assert.equal((await api.sync({...session,desktop:[...names,moved],searchQuery:'invoice'})).incomplete,true);
  assert.ok((await inspect(e)).workspaces.some(w=>w.label==='Accounts'));
  await api.stop();
  await assert.rejects(api.start(input),/unavailable/);
});
