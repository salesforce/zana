import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { herdrRequest } from './herdr-socket.mjs';
import { findExecutable, nativeAgentRows } from './workbench.mjs';
import { configPaths, prepareConfig, agentConfig } from './workbench-config.mjs';
import * as toml from 'smol-toml';

const supervisor = fileURLToPath(new URL('./fleet-host.py', import.meta.url));
const terminal = fileURLToPath(new URL('./agent-pty.py', import.meta.url));
const bufferLimit = 256 * 1024;
const maxAgents = 512;
const grid = (cols, rows) => Number.isInteger(cols) && cols >= 1 && cols <= 2000 && Number.isInteger(rows) && rows >= 1 && rows <= 1000;
const safeId = s => typeof s === 'string' && s.length > 0 && s.length <= 160 && !/[\x00-\x1f\x7f]/.test(s);
const label = (s, fallback) => (typeof s === 'string' && stripVTControlCharacters(s).replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120)) || fallback;
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
const reset = '\x1bc';
const demoKind = r => r.workspaceKind ?? '';
const agentKey = r => JSON.stringify([r.native ? 'native' : 'desktop', r.projectId, demoKind(r), r.native ? r.terminalId : r.sessionId]);

function processFor(bin, args, env, cwd) {
  const p = spawn(bin, args, { env, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  p.on('error', () => {});
  p.stdin.on('error', () => {});
  return p;
}
function write(child, msg) {
  if (!child?.stdin.writable || child.stdin.writableLength > bufferLimit) throw Error('The terminal connection is unavailable.');
  child.stdin.write(JSON.stringify(msg) + '\n');
}
function lines(child, max, onFrame) {
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      if (end > max) { child.kill(); return; }
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      try { onFrame(JSON.parse(line)); } catch { /* Stale or unsupported child frame. */ }
    }
    if (pending.length > max) child.kill();
  });
}
function enqueue(state, task) {
  const next = state.pending.catch(() => {}).then(task);
  state.pending = next;
  return next;
}
function availableProjects(rows, projectId) {
  if (projectId != null && (!safeId(projectId) || !rows.some(r => r.id === projectId))) throw Error('Choose a registered Zana project.');
  const valid = rows.filter(r => safeId(r?.id) && (!projectId || r.id === projectId));
  return new Map(valid.map(r => [r.id, r]));
}
function nativeFilter(ids) {
  if (!ids.length) return { op: 'eq', field: 'pane_id', value: 'w0:p0' };
  const groups = [];
  for (let i = 0; i < ids.length; i += 32) groups.push({ op: 'in', field: 'pane_id', values: ids.slice(i, i + 32) });
  return groups.length === 1 ? groups[0] : { op: 'any', filters: groups };
}
function distinguishTitles(rows) {
  const groups=new Map();
  for(const r of rows) {
    const key=JSON.stringify([r.projectId,r.title.toLocaleLowerCase()]);
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(r);
  }
  for(const group of groups.values()) if(group.length>1) {
    for(const r of group) {
      const context=['tabLabel','workspaceLabel','profile'].find(field=>{
        const word=r[field];
        return word && word!==r.title && group.filter(other=>other[field]===word).length===1;
      });
      const id=r.native?r.terminalId:r.sessionId;
      const suffix=context?r[context]:[r.workspaceKind || (r.native?'Herdr':'CLI'),id.slice(-10)].join(' ');
      r.title=r.title.slice(0,88)+' · '+suffix.slice(0,30);
    }
  }
}

export function createFleetWorkbenches({ zcc, trial = {}, workbench, env = process.env, request = herdrRequest,
  executable = findExecutable, idleMs = 60000 }) {
  const states = new Set(), views = new Map();
  let stopped = false, starting = 0;
  function view(input) {
    const s = views.get(input?.viewId);
    if (!s || s.closed) throw Error('This Herdr view has closed.');
    clearTimeout(s.expiry);
    s.expiry = setTimeout(() => detach(s), 120000);
    s.expiry.unref();
    return s;
  }
  const rpc = (s, method, params) => request(s.endpoint, method, params);
  const snapshot = async s => (await rpc(s, 'session.snapshot', {})).snapshot;
  function display(s, cell, data) {
    if (cell && s.byPid.get(cell.pid)===cell && data && !s.closed && !s.host.stdin.destroyed) write(s.host, { pid: cell.pid, output: data });
  }
  function release(s) {
    const old = s.active;
    s.active = undefined;
    if (old?.control) {
      const p = old.control;
      p.stdin.end('{"type":"terminal.release"}\n');
      const timeout = setTimeout(() => p.kill(), 1000);
      timeout.unref();
      p.once('close', () => clearTimeout(timeout));
    }
    if (old) old.cell.queued = [];
  }
  function detach(s) {
    if (!s.viewId) return;
    views.delete(s.viewId);
    s.viewId = undefined;
    clearTimeout(s.expiry);
    release(s);
    stopClient(s);
    s.timer = setTimeout(() => void considerIdle(s), idleMs);
    s.timer.unref();
  }
  async function disposable(s) {
    if(s.viewId || s.opening || s.closed) return false;
    const owned=new Set([...s.agents.values()].map(c=>c.identity));
    for(const space of s.spaces.values()) owned.add(space.initialIdentity);
    try {const snap=await snapshot(s);return !s.viewId && !s.opening && !s.closed && snap.panes.every(p=>owned.has(p.terminal_id));}
    catch {return false;}
  }
  async function considerIdle(s) {
    if(await disposable(s)) { await destroy(s);return; }
    if(!s.viewId && !s.opening && !s.closed) {
      s.timer=setTimeout(()=>void considerIdle(s),Math.max(5000,idleMs));s.timer.unref();
    }
  }
  async function destroy(s) {
    if (s.destroying) return s.destroying;
    s.closed = true;
    detach(s);
    clearTimeout(s.timer);
    states.delete(s);
    const p = s.host;
    s.destroying = (async () => {
      if (p && p.exitCode === null && !p.signalCode) {
        const close = new Promise(done => p.once('close', done));
        p.stdin.end();
        await Promise.race([close, delay(3000, undefined, { ref: false })]);
      }
      if (s.dir) await rm(s.dir, { recursive: true, force: true }).catch(() => {});
    })();
    return s.destroying;
  }
  function forward(s, pid, event) {
    if (!Number.isInteger(pid) || !event || s.closed) return;
    const cell = s.byPid.get(pid);
    if(event.closed===true) {
      s.byPid.delete(pid);s.sizes.delete(pid);
      if(cell && s.active?.cell===cell) release(s);
      return;
    }
    if (grid(event.size?.[0], event.size?.[1])) {
      if (s.sizes.size < maxAgents || s.sizes.has(pid)) s.sizes.set(pid, event.size);
      if (cell && s.active?.cell === cell && s.active.control) {
        write(s.active.control, { type: 'terminal.resize', cols: event.size[0], rows: event.size[1] });
      }
    }
    if (!cell || !s.viewId || !event.input || typeof event.input !== 'string' || Buffer.byteLength(event.input) > 32768) return;
    if (s.active?.cell === cell && s.active.connected) write(s.active.control, { type: 'terminal.input', text: event.input });
    else if (cell.queued.length < 128 && cell.queued.reduce((n, a) => n + a.data.length, 0) + event.input.length <= 65536) {
      cell.queued.push({ id: ++s.seq, data: event.input });
    }
  }
  async function create(scope) {
    const [binary, python] = await Promise.all([executable('herdr', trial.binary, env), executable('python3', undefined, env)]);
    const dir = await realpath(await mkdtemp('/tmp/zcc-herdr-fleet-'));
    const s = { dir, scope, binary, python, spaces: new Map(), agents: new Map(), byPid: new Map(), sizes: new Map(), pending: Promise.resolve(), seq: 0 };
    states.add(s);
    try {
      const paths = configPaths(env), config = join(dir, 'fleet.toml');
      await prepareConfig({ ...paths, target: join(dir, 'base.toml') });
      s.controls = await agentConfig(join(dir, 'base.toml'), config);
      const settings = toml.parse(await readFile(config, 'utf8'));
      const ui=settings.ui??={};
      ui.agent_panel_sort??='spaces';
      ((ui.sidebar??={}).agents??={}).rows??=[['state_icon','tab'],['workspace','agent']];
      const shell = settings.terminal?.default_shell || env.SHELL || '/bin/sh';
      const wrapper = join(dir, 'shell');
      const wrapperScript = '#!/bin/sh\nif [ "${ZANA_HERDR_EMPTY:-}" = 1 ]; then printf "No running CLI agents\\r\\n"; exec /bin/sleep 2147483647; fi\ncase "$(pwd -P)/" in ' + quote(dir) + '/*) printf "No local shell is available for this project.\\r\\n"; exec /bin/sleep 2147483647;; esac\nexec ' + quote(shell) + ' "$@"\n';
      await writeFile(wrapper, wrapperScript, { mode: 0o700 });
      (settings.terminal ??= {}).default_shell = wrapper;
      (settings.update ??= {}).version_check = false;
      settings.update.manifest_check = false;
      (settings.remote ??= {}).manage_ssh_config = false;
      await writeFile(config, toml.stringify(settings), { mode: 0o600 });
      s.endpoint = { socket: join(dir, 'herdr.sock') };
      const allowed = ['HOME','PATH','SHELL','USER','LOGNAME','LANG','LC_CTYPE','LC_ALL','SSH_AUTH_SOCK','TMPDIR'];
      s.env = { ...Object.fromEntries(allowed.filter(x => env[x]).map(x => [x, env[x]])),
        HERDR_CONFIG_PATH: config, HERDR_SOCKET_PATH: s.endpoint.socket, XDG_CONFIG_HOME:dir, XDG_STATE_HOME:dir,
        XDG_DATA_HOME:dir, XDG_RUNTIME_DIR:dir, TERM:'xterm-256color', COLORTERM:'truecolor' };
      s.channel = join(dir, 'transport.sock');
      if(stopped || s.closed) throw Error('This Herdr view has closed.');
      s.host = processFor(python, ['-I','-u',supervisor,'server',binary,s.channel], s.env, dir);
      lines(s.host, 131072, ({pid,event}) => forward(s,pid,event));
      s.host.once('close', () => void destroy(s));
      for (let i = 0; ; i++) {
        if (stopped || s.closed) throw Error('Herdr could not start its Agents workspace.');
        try { await snapshot(s); break; }
        catch (e) { if (e.code !== 'HERDR_OFFLINE' || i > 120) throw e; await delay(80); }
      }
      return s;
    } catch (e) { await destroy(s); throw e; }
  }
  async function addSpace(s, p) {
    let cwd = s.dir;
    if (p.local === true && isAbsolute(p.path ?? '')) {
      try {const path=await realpath(p.path);if((await stat(path)).isDirectory())cwd=path;} catch { /* A moved checkout still owns a space. */ }
    }
    const name = label(p.name, 'Project');
    const { workspace } = await rpc(s, 'workspace.create', { cwd, label:name, focus:false, env:{ZANA_HERDR_EMPTY:'1'} });
    const space = { id:workspace.workspace_id, projectId:p.id, name, cwd, initialTab:workspace.active_tab_id };
    if (space.initialTab) {
      const {panes}=await rpc(s,'pane.list',{workspace_id:space.id});
      space.initialIdentity=panes.find(pane=>pane.tab_id===space.initialTab)?.terminal_id;
    }
    s.spaces.set(p.id, space);
    return space;
  }
  async function addAgent(s, row, space) {
    // Add first. Replacing a tab could destroy a split created after discovery.
    const command = [s.python,'-I','-u',supervisor,'pane',s.channel,String(s.host.pid)];
    const {layout} = await rpc(s,'layout.apply',{workspace_id:space.id,tab_label:row.title,focus:false,root:{type:'pane',label:row.title,cwd:space.cwd,command}});
    if(space.initialIdentity) {
      const {panes}=await rpc(s,'pane.list',{workspace_id:space.id});
      const old=panes.find(p=>p.terminal_id===space.initialIdentity && p.tab_id===space.initialTab);
      if(old && (await rpc(s,'pane.get',{pane_id:old.pane_id})).pane?.terminal_id===space.initialIdentity) {
        await rpc(s,'pane.close',{pane_id:old.pane_id});
      }
    }
    space.initialTab = undefined;
    space.initialIdentity = undefined;
    const pane = (await rpc(s,'pane.get',{pane_id:layout.root.pane_id})).pane;
    const cell = { row, pane:pane.pane_id, tab:pane.tab_id, workspace:pane.workspace_id, identity:pane.terminal_id, queued:[], pid:undefined };
    const key = agentKey(row);
    s.agents.set(key,cell);
    for (let i=0; i<20; i++) {
      const p = await rpc(s,'pane.process_info',{pane_id:cell.pane}).catch(()=>undefined);
      if (Number.isInteger(p?.process_info?.shell_pid)) { cell.pid = p.process_info.shell_pid; break; }
      await delay(30);
    }
    if (!cell.pid) throw Error('Herdr could not connect the agent pane.');
    s.byPid.set(cell.pid,cell);
    await report(s,cell);
  }
  function report(s,cell) {
    const r=cell.row, state=['idle','working','blocked'].includes(r.status)?r.status:'idle';
    return rpc(s,'pane.report_agent',{pane_id:cell.pane,source:'zana-agents',agent:r.profile,state});
  }
  async function reconcile(s,input) {
    const projects=availableProjects(await zcc.sdk.projects.list(),s.scope);
    if (!Array.isArray(input.desktop) || input.desktop.length > maxAgents) throw Error('The Herdr Agents list is too large or unavailable.');
    const native = await workbench.nativeAgents(s.scope ? {projectId:s.scope} : {});
    const desired = new Map();
    for (const a of input.desktop) {
      if (!projects.has(a?.projectId) || !safeId(a.sessionId) || !safeId(a.profile) || a.profile === 'shell') continue;
      const row={projectId:a.projectId,sessionId:a.sessionId,title:label(a.title,a.profile),profile:label(a.profile,'Agent'),scheduled:a.scheduled===true};
      desired.set(agentKey(row),row);
    }
    for (const a of native.agents) {
      if (!projects.has(a.projectId)) continue;
      const row={...a,native:true,title:label(a.title,a.harness),profile:label(a.harness,'Agent')};
      desired.set(agentKey(row),row);
    }
    if (desired.size > maxAgents) throw Error('Open one project to see its running agents.');
    distinguishTitles(desired.values());
    const snap=await snapshot(s);
    const liveSpaces=new Set(snap.workspaces.map(w=>w.workspace_id));
    for(const [id,space] of s.spaces) if(!liveSpaces.has(space.id)) s.spaces.delete(id);
    const panesByIdentity = new Map(snap.panes.map(pane => [pane.terminal_id, pane]));
    const unregisteredSpaces = new Set([...s.spaces].filter(([id]) => !projects.has(id)).map(([, space]) => space.id));
    const mirrors = new Set([...s.agents.values()].map(cell => cell.identity));
    // A companion shell can itself start a CLI. Its terminal already belongs to this workbench.
    const localAgents = nativeAgentRows({...snap, agents: snap.agents.filter(a => !mirrors.has(a.terminal_id) && !unregisteredSpaces.has(a.workspace_id))})
      .map(row => ({pane: row.paneId, workspace: panesByIdentity.get(row.terminalId).workspace_id, row: {...row, profile: row.harness}}));
    const retiring = [];
    for (const [key, cell] of s.agents) {
      const actual = panesByIdentity.get(cell.identity);
      const wanted = desired.get(key);
      if (!actual) {
        if (s.active?.cell === cell) release(s);
        s.agents.delete(key); s.byPid.delete(cell.pid); s.sizes.delete(cell.pid);
        continue;
      }
      cell.pane = actual.pane_id;
      cell.tab = actual.tab_id;
      cell.workspace = actual.workspace_id;
      if (!projects.has(cell.row.projectId) || (!wanted && !(cell.row.native ? native.incomplete : input.incomplete))) {
        retiring.push([key, cell]);
        continue;
      }
      if (!wanted) continue;
      if(wanted.title!==cell.row.title) {
        await rpc(s,'tab.rename',{tab_id:cell.tab,label:wanted.title});
        await rpc(s,'pane.rename',{pane_id:cell.pane,label:wanted.title});
      }
      const changed=wanted.profile!==cell.row.profile || wanted.status!==cell.row.status;
      cell.row=wanted;
      if(changed) await report(s,cell);
    }
    const incoming = [...desired.values()].filter(row => !s.agents.has(agentKey(row)));
    const peak = s.agents.size + incoming.length;
    if (peak - retiring.length > maxAgents) throw Error('Open one project to see its running agents.');
    const occupied = new Set([...desired.values()].map(row => row.projectId));
    const sorted = [...occupied].map(id => projects.get(id)).sort((a, b) => label(a.name, '').localeCompare(label(b.name, '')));
    for (const project of sorted) {
      const space = s.spaces.get(project.id);
      const name = label(project.name, 'Project');
      if (!space) await addSpace(s, project);
      else if (space.name !== name) {
        await rpc(s, 'workspace.rename', {workspace_id: space.id, label: name});
        space.name = name;
      }
    }
    async function addIncoming() {
      for (const row of incoming) await addAgent(s, row, s.spaces.get(row.projectId));
    }
    if (peak <= maxAgents) {
      await addIncoming();
    } else {
      // Retire old mirrors first to stay within the supervisor's connection limit.
      // Herdr closes a workspace with its last pane, so keep replacement targets alive.
      const departing = new Set(retiring.map(([, cell]) => cell.identity));
      const surviving = new Set(snap.panes.filter(pane => !departing.has(pane.terminal_id)).map(pane => pane.workspace_id));
      for (const id of new Set(incoming.map(row => row.projectId))) {
        const space = s.spaces.get(id);
        if (!liveSpaces.has(space.id) || surviving.has(space.id)) continue;
        const {root_pane: pane} = await rpc(s, 'tab.create', {
          workspace_id: space.id, cwd: space.cwd, focus: false, env: {ZANA_HERDR_EMPTY: '1'}
        });
        space.initialTab = pane.tab_id;
        space.initialIdentity = pane.terminal_id;
      }
    }
    // A connected native client creates a default shell when the last pane closes.
    if (!localAgents.length && !incoming.length && s.agents.size === retiring.length) await stopClient(s);
    for (const [id, space] of s.spaces) {
      if (!unregisteredSpaces.has(space.id)) continue;
      await rpc(s, 'workspace.close', {workspace_id: space.id});
      s.spaces.delete(id);
    }
    for (const [key, cell] of retiring) {
      if (s.active?.cell === cell) release(s);
      if (!unregisteredSpaces.has(cell.workspace)) await rpc(s, 'pane.close', {pane_id: cell.pane});
      s.agents.delete(key); s.byPid.delete(cell.pid); s.sizes.delete(cell.pid);
    }
    if (peak > maxAgents) await addIncoming();
    const query=label(input.searchQuery,'').toLocaleLowerCase();
    const all=[...s.agents.values(), ...localAgents];
    const ids=all.filter(({row})=>(input.includeScheduled || !row.scheduled) && (!query ||
      [row.title,row.profile,row.workspaceLabel,row.tabLabel,s.spaces.get(row.projectId)?.name].some(v=>v?.toLocaleLowerCase().includes(query)))).map(c=>c.pane);
    const set=ids.length<all.length, signature=set?JSON.stringify(ids):'';
    if((s.filter??'')!==signature) {
      await rpc(s,set?'agent.view.set':'agent.view.clear',{source:'zana-agents',...(set&&{filter:nativeFilter(ids)})});
      s.filter=signature;
    }
    if (all.length && (!s.hasAgents || !all.some(cell => cell.workspace === snap.focused_workspace_id))) {
      await rpc(s, 'pane.focus', {pane_id: all[0].pane});
    }
    s.hasAgents = all.length > 0;
    s.initialized=true;
    if (s.viewId) updateClient(s);
    return {ok:true,incomplete:native.incomplete};
  }
  async function connectNative(s,a,attempt=0) {
    const r=a.cell.row;
    const source=await workbench.resolveProject(r.projectId,true,r.workspaceKind);
    const {agents}=await request(source,'agent.list',{});
    if(!agents?.some(e=>e.terminal_id===r.terminalId)) throw Error('The original Herdr agent has closed.');
    if(s.active!==a || !s.viewId) return;
    const [cols,rows]=s.sizes.get(a.cell.pid)??[80,24];
    const p=processFor(s.binary,['terminal','session','control',r.terminalId,'--cols',String(cols),'--rows',String(rows)],
      {...s.env,HERDR_SOCKET_PATH:source.socket},s.dir);
    a.control=p;
    let retry=false;
    lines(p,4*1024*1024,msg=>{
      if(s.active!==a) return;
      if(msg.type==='terminal.frame' && typeof msg.bytes==='string') {
        if(!a.connected) {
          a.connected=true;
          for(const entry of a.cell.queued.splice(0)) write(p,{type:'terminal.input',text:entry.data});
        }
        const output=Buffer.from(msg.bytes,'base64').toString('utf8');
        for(let i=0;i<output.length;) {
          let end=Math.min(i+32768,output.length);
          if(end<output.length && /[\uD800-\uDBFF]/.test(output[end-1])) end--;
          display(s,a.cell,output.slice(i,end)); i=end;
        }
      } else if(msg.type==='terminal.closed') {
        retry=!a.connected && attempt<8 && /has a read in progress; retry/.test(msg.reason??'');
        if(!retry) {
          a.ended=true;
          display(s,a.cell,reset+label(msg.reason,'This native terminal connection has closed.')+'\r\n');
        }
      }
    });
    p.once('close',async()=>{
      if(s.active!==a)return;
      a.control=undefined;
      a.connected=false;
      if(retry) {
        await delay(Math.min(500,80*(attempt+1)));
        if(s.active===a) void connectNative(s,a,attempt+1).catch(err=>{if(s.active===a)display(s,a.cell,reset+label(err.message,'Native terminal unavailable.')+'\r\n');});
      } else if(!a.ended) display(s,a.cell,reset+'The original native terminal connection has closed.\r\n');
    });
  }
  async function selection(s) {
    let pane;
    if(s.agents.size) pane=(await rpc(s,'pane.current',{})).pane;
    if(!s.viewId || s.closed) return;
    const cell=pane && [...s.agents.values()].find(c=>c.identity===pane.terminal_id && s.byPid.get(c.pid)===c);
    for(const other of s.agents.values()) if(other!==cell && other.queued.length) other.queued=[];
    if(cell===s.active?.cell) return;
    release(s);
    if(!cell) return;
    const a={key:randomUUID(),cell};
    s.active=a;
    display(s,cell,reset);
    if(cell.row.native) void connectNative(s,a).catch(err=>{
      if(s.active===a) display(s,cell,reset+label(err.message,'The original Herdr agent is unavailable.')+'\r\n');
    });
  }
  function stopClient(s) {
    if (s.client) {
      const child = s.client;
      s.client = undefined;
      child.stdin.end();
    }
    return s.clientClosed;
  }
  function updateClient(s) {
    if (s.client) return;
    const empty = reset + 'No running CLI agents\r\n';
    if (!s.hasAgents && s.output === empty) return;
    s.offset += s.output.length;
    s.output = s.hasAgents ? reset : empty;
    if (!s.hasAgents) return;
    const clientEnv = {...s.env, HERDR_SOCKET_PATH: join(s.dir, 'display.sock')};
    const child=processFor(s.python,['-I','-u',terminal,'client',s.binary,String(s.cols),String(s.rows)],clientEnv,s.dir);
    s.client=child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',data=>{
      if(s.client!==child) return;
      s.output+=data;
      if(s.output.length>bufferLimit) {
        let n=s.output.length-bufferLimit;
        if(/[\uD800-\uDBFF]/.test(s.output[n-1])) n++;
        s.offset+=n;s.output=s.output.slice(n);
      }
    });
    s.clientClosed = new Promise(done => child.once('close', () => {
      if (s.client === child) detach(s);
      done();
    }));
  }
  function mount(s,input) {
    clearTimeout(s.timer);
    const id=randomUUID();
    s.viewId=id;
    views.set(id,s);
    s.output='';s.offset=0;
    s.cols=input.cols;s.rows=input.rows;
    updateClient(s);
    view({viewId:id});
    return {viewId:id};
  }
  return {
    async start(input) {
      if(stopped || !grid(input?.cols,input?.rows)) throw Error('The native Agents terminal is unavailable.');
      const scope=input.projectId??undefined;
      availableProjects(await zcc.sdk.projects.list(),scope);
      let s=[...states].find(item=>!item.closed && !item.viewId && !item.opening && item.scope===scope && item.initialized);
      const reusing=!!s;
      if(!s && states.size+starting>=4) {
        let spare;
        for(const item of states) if(item.initialized && await disposable(item)) {spare=item;break;}
        if(!spare) throw Error('All native Agents views are in use.');
        await destroy(spare);
      }
      ++starting;
      try {
        if(!s) s=await create(scope);
        s.opening=true;
        clearTimeout(s.timer);
        const result=await enqueue(s,()=>reconcile(s,input));
        if(stopped || s.closed) throw Error('This Herdr view has closed.');
        return {...mount(s,input),incomplete:result.incomplete};
      } catch(err){
        if(s && reusing && !s.closed) {
          s.timer=setTimeout(()=>void considerIdle(s),idleMs);s.timer.unref();
        } else if(s) await destroy(s);
        throw err;
      }
      finally { if(s) s.opening=false;--starting; }
    },
    sync(input) {
      const s=view(input);
      return enqueue(s,()=>{if(s.viewId!==input.viewId) throw Error('This Herdr view has closed.');return reconcile(s,input);});
    },
    async read(input) {
      const s=view(input);
      if(!Number.isSafeInteger(input.cursor) || input.cursor<0) throw Error('Invalid terminal cursor.');
      if(!s.observing) s.observing=enqueue(s,()=>selection(s)).finally(()=>{s.observing=undefined;});
      await s.observing;
      if(s.viewId!==input.viewId) throw Error('This Herdr view has closed.');
      const a=s.active;
      let bridge;
      if(a && !a.cell.row.native) {
        if(input.ack?.key===a.key && Number.isSafeInteger(input.ack.id)) a.cell.queued=a.cell.queued.filter(e=>e.id>input.ack.id);
        const [cols,rows]=s.sizes.get(a.cell.pid)??[80,24];
        bridge={key:a.key,projectId:a.cell.row.projectId,sessionId:a.cell.row.sessionId,cols,rows,input:a.cell.queued.slice(0,32)};
      }
      const resetOutput=input.cursor<s.offset || input.cursor>s.offset+s.output.length;
      const start=resetOutput?0:input.cursor-s.offset;
      let end=Math.min(start+32768,s.output.length);
      if(end<s.output.length && /[\uD800-\uDBFF]/.test(s.output[end-1])) end--;
      return {text:s.output.slice(start,end),cursor:s.offset+end,reset:resetOutput,...(bridge&&{bridge}),
        ...(a?.connected && a.cell.row.native && {sourceReady:a.key,sourceCols:s.sizes.get(a.cell.pid)?.[0]})};
    },
    async send(input) {
      const s=view(input);
      if(typeof input.data==='string' && Buffer.byteLength(input.data)<=32768) {
        if(s.client) write(s.client,{input:input.data});
      } else if(grid(input.cols,input.rows)) {
        s.cols=input.cols;s.rows=input.rows;
        if(s.client) write(s.client,{size:[s.cols,s.rows]});
      }
      else throw Error('Invalid native terminal input.');
      return {ok:true};
    },
    output(input) {
      const s=view(input), a=s.active;
      if(!a || a.cell.row.native || a.key!==input.key) return {ok:false};
      if(typeof input.data!=='string' || Buffer.byteLength(input.data)>131072) throw Error('Invalid original terminal output.');
      display(s,a.cell,input.data);
      return {ok:true};
    },
    async action(input) {
      const s=view(input);
      if(!Object.hasOwn(s.controls,input.action)) throw Error('Unsupported Herdr pane action.');
      if(!s.client) throw Error('No running CLI agents.');
      const before=await snapshot(s), tab=before.focused_tab_id;
      const known=new Set(before.panes.map(p=>p.terminal_id));
      const zoomed=before.layouts.find(l=>l.tab_id===tab)?.zoomed;
      write(s.client,{input:s.controls[input.action]});
      let firstSeen;
      for(let i=0;i<100;i++) {
        if(s.viewId!==input.viewId) throw Error('This Herdr view has closed.');
        const now=await snapshot(s);
        if(input.action==='toggleZoom') {
          if(now.layouts.find(l=>l.tab_id===tab)?.zoomed!==zoomed)return {ok:true};
        } else {
          const current=now.panes.find(p=>p.pane_id===now.focused_pane_id && p.tab_id===tab && !known.has(p.terminal_id));
          if(current) {
            const {process_info}=await rpc(s,'pane.process_info',{pane_id:current.pane_id}).catch(()=>({}));
            if(process_info?.shell_pid) {
              firstSeen??=Date.now();
              const {read}=await rpc(s,'pane.read',{pane_id:current.pane_id,source:'visible',format:'text',strip_ansi:true});
              if(read?.text.trim() || Date.now()-firstSeen>400) return {ok:true};
            }
          }
        }
        await delay(40);
      }
      throw Error('Herdr did not confirm the pane change.');
    },
    close(input){const s=views.get(input?.viewId);if(s)detach(s);return {ok:true};},
    async stop(){stopped=true;await Promise.allSettled([...states].map(destroy));},
  };
}
