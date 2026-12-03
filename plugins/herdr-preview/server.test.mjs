import assert from 'node:assert/strict';
import { test as unixTest } from 'vitest';
import { access, chmod, mkdtemp, mkdir, readFile, readlink, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from 'node:net';
import register from './server.mjs';
import { configPaths, prepareConfig } from './workbench-config.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkbench, findExecutable, presentation } from './workbench.mjs';
import { createAttention } from './attention.mjs';
import { herdrRequest, subscribeHerdr } from './herdr-socket.mjs';
import * as toml from 'smol-toml';

// Herdr's server uses Unix-domain sockets and POSIX terminal permissions.
const test = unixTest.skipIf(process.platform === 'win32');

const a = 'c37e1a91-b73e-4bdc-b124-2d5fc631feef';
const b = 'ce43fabc-e4e5-41bf-9190-1b77d07dd39c';
const tab = 'w1:t1', pane = 'w1:p1', terminal = 'term_63700';
const rows = {
  workspaces: [{ workspace_id: 'w1', active_tab_id: tab, label: 'Project' }], tabs: [{ tab_id: tab, workspace_id: 'w1' }],
  panes: [{ pane_id: pane, workspace_id: 'w1', tab_id: tab, terminal_id: terminal, agent: 'pi' }],
  layouts: [{ tab_id: tab, focused_pane_id: pane, area: { x: 0, y: 0, width: 90, height: 30 }, panes: [
    { pane_id: pane, rect: { x: 0, y: 0, width: 43, height: 30 } }, { pane_id: 'w1:p2', rect: { x: 43, y: 0, width: 47, height: 30 } },
  ] }], agents: [], focused_workspace_id: 'w1', focused_tab_id: tab, focused_pane_id: pane,
};
function sdk(projects) {
  const store = new Map(), posts = [], warnings = [];
  return { pluginId: 'herdr-preview', posts, store, warnings, log: { warn: m => warnings.push(m) },
    sdk: { projects: { list: async () => projects }, inbox: { push: async item => { posts.push(item); return { id: 'item' }; } } },
    storage: { kv: { async get(key) { return structuredClone(store.get(key)); }, async set(key, value) { store.set(key, structuredClone(value)); } } } };
}
const options = { prepare: async() => {}, executable: async name => '/usr/bin/' + name, env: { HOME: '/dev/null', XDG_CONFIG_HOME: '/tmp' }, platform: 'darwin' };

async function existingSocket(t, socket) {
  await mkdir(dirname(socket), { recursive: true });
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  t.onTestFinished(() => new Promise(resolve => server.close(resolve)));
}

test('discovers only native agents on existing local project sockets and focuses by terminal ID', async t => {
  const root = await mkdtemp('/tmp/herdr-list-');
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const remote = '28f068bb-f511-450c-b919-ecedf246faa8';
  const absent = '64fdc626-6f06-462a-8605-356bd46d6088';
  const zcc = sdk([{ id: a, name: 'Demo', local: true, path: root }, { id: b, name: 'Project', local: true, path: root },
    { id: remote, local: false, path: root }, { id: absent, local: true, path: join(root, 'removed') }]);
  const calls = [];
  let focusedIdentity = terminal;
  const work = createWorkbench({ ...options, zcc, env: { XDG_CONFIG_HOME: root },
    trial: { socket: join(root, 'demo.sock'), terminalProjectId: a }, demoAvailable: async () => true,
    executable: () => assert.fail('Discovery must not locate or launch executables'),
    prepare: () => assert.fail('Discovery must not configure workbenches'),
    request: async (endpoint, method, params) => {
      calls.push([endpoint.id, method, params]);
      if (method === 'agent.list') return { agents: [{ terminal_id: terminal, pane_id: 'w3:p6' }] };
      if (method === 'agent.focus') return { agent: { terminal_id: focusedIdentity, pane_id: 'w3:p6' } };
      assert.equal(method, 'session.snapshot');
      const agent = { agent: 'pi', agent_status: 'idle', pane_id: pane, terminal_id: terminal, tab_id: tab, workspace_id: 'w1' };
      return { snapshot: { ...rows, panes: [{ ...rows.panes[0], label: 'Review' }, { pane_id: 'w1:p2', terminal_id: 'term_shell', label: 'Pi CLI' }],
        agents: [agent, null, { ...agent, terminal_id: 'term_replaced' }, { ...agent, pane_id: 'w9:p9' }, { ...agent, terminal_id: 'bad' }, agent] } };
    } });
  await existingSocket(t, (await work.resolveProject(a)).socket);
  await existingSocket(t, (await work.resolveProject(b)).socket);
  const [first, concurrent] = await Promise.all([work.nativeAgents(), work.nativeAgents()]);
  assert.deepEqual(first, concurrent);
  assert.deepEqual([...calls.map(call => call[0])].sort(), [a, b].sort());
  assert.deepEqual(first.agents.map(agent => agent.projectId).sort(), [a, b].sort());
  assert.equal(first.incomplete, false);
  assert.equal(first.agents.find(row => row.projectId === a).workspaceKind, 'demo');
  assert.deepEqual(first.agents.find(row => row.projectId === b),
    { projectId: b, terminalId: terminal, paneId: pane, title: 'Review', harness: 'pi', status: 'idle', workspaceLabel: 'Project', tabLabel: undefined });
  calls.length = 0;
  assert.deepEqual((await work.nativeAgents({ projectId: b })).agents.map(row => row.projectId), [b]);
  assert.deepEqual(calls.map(call => call[0]), [b]);
  assert.deepEqual(await work.nativeAgents({ projectId: remote }), { agents: [], incomplete: false });
  await assert.rejects(work.nativeAgents({ projectId: '/outside' }), /registered/);
  assert.deepEqual(await work.focusNativeAgent({ projectId: b, terminalId: terminal, paneId: 'w1:p0', socket: '/other' }),
    { projectId: b, terminalId: terminal, paneId: 'w3:p6' });
  assert.deepEqual(calls.at(-1), [b, 'agent.focus', { target: 'w3:p6' }]);
  await assert.rejects(work.focusNativeAgent({ projectId: remote, terminalId: terminal }), /local/);
  await assert.rejects(work.focusNativeAgent({ projectId: b, terminalId: 'term_other' }), /original/);
  assert.equal(calls.at(-1)[1], 'agent.list');
  focusedIdentity = 'term_replaced';
  await assert.rejects(work.focusNativeAgent({ projectId: b, terminalId: terminal }), /original/);
  await assert.rejects(work.focusNativeAgent({ projectId: b, terminalId: pane }), /existing/);
  for (const input of [{ projectId: b, workspaceKind: 'demo' }, { projectId: a, workspaceKind: '/tmp/not-registered' }, { workspaceKind: 'demo' }]) {
    await assert.rejects(work.target(input), /workspace registered/);
  }
});

test('native discovery deduplicates aliased sockets, bounds results, and distinguishes offline from unreadable', async t => {
  const root = await mkdtemp('/tmp/herdr-scan-');
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const zcc = sdk([b, a].map(id => ({ id, local: true, path: root })));
  const trial = { socket: join(root, 'demo.sock'), terminalProjectId: a };
  let scans = 0, snapshot, failure;
  const work = createWorkbench({ ...options, zcc, env: { XDG_CONFIG_HOME: root }, trial, demoAvailable: async () => true,
    request: async () => { scans++; if (failure) throw failure; return { snapshot }; } });
  const named = (await work.resolveProject(b)).socket;
  assert.deepEqual(await work.nativeAgents(), { agents: [], incomplete: false });
  assert.equal(scans, 0);
  await existingSocket(t, named);
  await symlink(named, trial.socket);
  const agents = Array.from({ length: 2050 }, (_, i) => ({ agent: 'pi', terminal_id: 'term_' + i, pane_id: 'w1:p' + i,
    workspace_id: 'w1', tab_id: tab, name: 'Investigate ' + i }));
  snapshot = { ...rows, panes: agents, agents };
  const response = await work.nativeAgents();
  assert.equal(response.incomplete, true);
  assert.equal(response.agents.length, 2048);
  assert.ok(response.agents.every(agent => agent.projectId === a && agent.workspaceKind === 'demo'));
  assert.equal(response.agents[0].title, 'Investigate 0');
  assert.equal(scans, 1);
  snapshot = { agents: [] };
  assert.deepEqual(await work.nativeAgents(), { agents: [], incomplete: true });
  failure = Object.assign(new Error('offline'), { code: 'HERDR_OFFLINE' });
  assert.deepEqual(await work.nativeAgents(), { agents: [], incomplete: false });
  failure = new Error('timeout');
  assert.deepEqual(await work.nativeAgents(), { agents: [], incomplete: true });
  const fresh = join(root, 'unused'.repeat(20));
  const offline = createWorkbench({ ...options, zcc, env: { XDG_CONFIG_HOME: fresh } });
  assert.deepEqual(await offline.nativeAgents(), { agents: [], incomplete: false });
  await assert.rejects(stat(fresh), { code: 'ENOENT' });
});

test('registered project is authoritative for cwd, local host and socket; a session id is data only', async () => {
  const projectPath = await realpath(tmpdir());
  const zcc = sdk([{ id: a, path: projectPath, name: "Project' s", local: true }, { id: b, path: projectPath, name: 'remote', local: false }]);
  const project = createWorkbench({ zcc, ...options });
  const target = await project.target({ projectId: a, cwd: '/arbitrary', socket: '/wrong' });
  assert.equal(target.terminalProjectId, a); assert.equal(target.terminalSessionId, undefined);
  assert.match(target.workbenchCommand, /--session/);
  assert.doesNotMatch(target.workbenchCommand, /arbitrary|wrong/);
  assert.equal(target.workbenchTitle, "Herdr · Project' s");
  await assert.rejects(project.target({ projectId: b }), /local/);
  await assert.rejects(project.target({ projectId: '../bad' }), /registered/);
  await assert.rejects(project.target({}), /Choose/);
  await assert.rejects(project.start({ projectId: a, preset: 'injected command' }), /starter/);
  const start = await project.start({ projectId: a, preset: 'pi-shell', command: 'false' });
  assert.equal(start.command, target.workbenchCommand);
  assert.equal(start.title, target.workbenchTitle);
  const trial = { socket: '/tmp/test.sock', config: "/demo's/config.toml", terminalProjectId: a, terminalSessionId: b };
  const demo = createWorkbench({ zcc, ...options, trial, demoAvailable: async() => true,
    prepare: () => assert.fail('A demo uses its original config') });
  const old = await demo.target();
  assert.equal(old.terminalSessionId, b); assert.match(old.workbenchCommand, /HERDR_SOCKET_PATH=\/tmp/);
  assert.match(old.workbenchCommand, /'\\''/);
  assert.equal((await demo.start({preset:'shell'})).command, old.workbenchCommand);
  const unknown = createWorkbench({ zcc: sdk([{ id: a, path: projectPath, name: 'Unattested' }]), ...options, trial });
  await assert.rejects(unknown.target(), /local/);
  await assert.rejects(createWorkbench({ ...options, zcc, platform: 'win32' }).target({ projectId: a }), /macOS or Linux/);
});

test('maps real geometry and caps or rejects malformed data and invalid targets', async () => {
  const zcc = sdk([{ id: a, path: tmpdir(), name: 'A', local: true }]);
  const calls = [], mocks = {
    'session.snapshot': { snapshot: rows }, 'pane.get': { pane: { terminal_id: terminal } }, 'pane.read': { read: { text: 'x'.repeat(70000) } },
  };
  const request = async (_, method, params) => { calls.push([method, params]); return mocks[method] || {}; };
  const w = createWorkbench({ ...options, zcc, request });
  const projectId = a;
  const overview = await w.overview({ projectId });
  assert.equal(overview.panes[0].terminalId, terminal);
  assert.equal(overview.layouts[0].panes[1].x, 43);
  assert.equal(overview.layouts[0].panes[1].width, 47);
  assert.equal(overview.workspaces[0].activeTabId, tab);
  assert.deepEqual(presentation({ ...rows, layouts: [{ tab_id: tab, area: null }] }, {}, false).layouts, []);
  const read = await w.pane({ projectId, id: pane, terminalId: terminal });
  assert.equal(read.text.length, 65536);
  assert.equal(calls.at(-1)[1].lines, 60);
  await assert.rejects(w.pane({ projectId, id: pane, terminalId: 'term_old' }), /closed/);
  await assert.rejects(w.pane({ projectId, id: '--help' }), /Choose/);
  await assert.rejects(w.action({ projectId, action: 'run' }), /supported/);
  await assert.rejects(w.action({ projectId, action: 'focus' }), /Choose/);
  await assert.rejects(w.action({ projectId, action: 'splitRight', terminalId: terminal }), /Choose/);
  for (const [action, expected] of [['splitRight','pane.split'],['splitBelow','pane.split'],['toggleZoom','pane.zoom'],['focus','pane.focus']]) {
    await w.action({ projectId, id: pane, terminalId: terminal, action, cwd: '/evil' });
    assert.equal(calls.at(-1)[0], expected); assert.equal(calls.at(-1)[1].cwd, undefined);
  }
  await w.action({ projectId, action: 'splitRight' });
  assert.deepEqual(calls.at(-1), ['pane.split', { direction: 'right', focus: true }]);
  mocks['session.snapshot'] = {};
  await assert.rejects(w.overview({ projectId }), /unsupported/);
  mocks['session.snapshot'] = { snapshot: { ...rows, layouts: 'broken' } };
  await assert.rejects(w.overview({ projectId }), /layout/);
  mocks['pane.read'] = { read: {} };
  await assert.rejects(w.pane({ projectId, id: pane }), /could not read/);
});

test('Inbox emits one exact-pane request for each blocked transition, including across reloads', async () => {
  const zcc = sdk([]);
  const data = structuredClone(rows);
  const input = { zcc, resolveProject: async id => ({ id }), snapshot: async () => data, defaultProjectId: a };
  const first = createAttention(input);
  data.panes[0].agent_status = 'idle';
  await first.tick();
  assert.equal(zcc.posts.length, 0);
  data.panes[0].agent_status = 'blocked'; data.agents = [{ pane_id: pane, state_change_seq: 11 }];
  await first.tick();
  await first.tick();
  assert.equal(zcc.posts.length, 1);
  assert.equal(zcc.posts[0].projectId, a);
  assert.ok(zcc.posts[0].comments.includes(encodeURIComponent(a + '/' + pane + '/' + terminal)));
  await first.stop();
  const restarted = createAttention(input);
  await restarted.tick(); assert.equal(zcc.posts.length, 1);
  data.panes[0].agent_status = 'working'; await restarted.tick();
  data.panes[0].agent_status = 'blocked'; data.agents[0].state_change_seq = 12;
  await restarted.tick();
  assert.equal(zcc.posts.length, 2);
  await restarted.watch(b); assert.ok(zcc.store.get('attention.projects').includes(b));
  await restarted.stop();
  await restarted.tick(); assert.equal(zcc.posts.length, 2);
});

test('resolves local executable candidates including a configured path containing spaces', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'zcc-herdr-exec-'));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'test herdr');
  await writeFile(bin, '#!/bin/sh\n', { mode: 0o700 });
  assert.equal(await findExecutable('not-installed-fixture', bin), bin);
  await chmod(bin, 0o600);
  await assert.rejects(findExecutable('not-installed-fixture', bin, { PATH: '', HOME: dir }), /Install Herdr/);
});

test('native project and demo sessions keep agent focus, reads, and starters on the selected socket', { timeout: 60000 }, async t => {
  const fixture = JSON.parse(await readFile(new URL('./trial.json', import.meta.url), 'utf8').catch(() => '{}'));
  const binary = process.env.HERDR_E2E_BIN || fixture.binary;
  if (!binary || !(await access(binary).then(() => true, () => false))) { t.skip('Set HERDR_E2E_BIN to run the live Herdr socket test'); return; }
  const base = await mkdtemp('/tmp/herdr-workbench-');
  const safePi = join(base, 'pi-fixture');
  await writeFile(safePi, '#!/bin/sh\nprintf "Pi starter ready\\n"\nexec /bin/sh\n', { mode: 0o700 });
  const env = { HOME: base, XDG_CONFIG_HOME: join(base, 'cfg'), XDG_DATA_HOME: join(base, 'data'), XDG_STATE_HOME: join(base, 'state'), XDG_RUNTIME_DIR: base, PATH: '/usr/bin:/bin', SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TERM: 'xterm-256color' };
  const dirs = [join(base,'one'),join(base,'two')]; await Promise.all(dirs.map(p => mkdir(p)));
  // Named sessions use user Herdr config, just as they do in the installed app.
  await mkdir(join(env.XDG_CONFIG_HOME,'herdr'), {recursive:true});
  await writeFile(join(env.XDG_CONFIG_HOME,'herdr','config.toml'), 'onboarding = false\n[terminal]\ndefault_shell = "/bin/sh"\nshell_mode = "non_login"\n[update]\nversion_check = false\nmanifest_check = false\n[remote]\nmanage_ssh_config = false\n');
  const handles = [];
  t.onTestFinished(async () => {
    for (const child of handles) child.kill();
    await Promise.all(handles.map(c => c.exitCode === null && c.signalCode === null ? new Promise(r => c.once('exit',r)) : null));
    await rm(base,{recursive:true,force:true});
  });
  const zcc = sdk([a,b].map((id,i) => ({ id, path: dirs[i], name: i ? 'Two' : 'One', local: true })));
  const work = createWorkbench({ zcc, env, trial: { binary }, executable: async n => n === 'pi' ? safePi : binary });
  for (const id of [a,b]) {
    const e = await work.resolveProject(id);
    await work.start({projectId:id, preset:'shell'});
    const managedEnv = {...env, HERDR_CONFIG_PATH:configPaths(env).target};
    const check = spawnSync(binary, ['config','check'], {env:managedEnv, encoding:'utf8', timeout:3000});
    assert.equal(check.status,0,check.stdout + check.stderr);
    handles.push(spawn(binary, ['--session',e.name,'server'], { cwd:e.cwd, env:managedEnv, stdio:'ignore' }));
    await work.finish({ projectId:id, preset:'shell', sessionId:a });
  }
  const first = await work.overview({projectId:a}), second = await work.overview({projectId:b});
  assert.equal(first.panes.length, 1); assert.equal(second.panes.length,1);
  assert.notEqual(first.panes[0].cwd, second.panes[0].cwd);
  assert.equal((await work.target({projectId:a})).terminalSessionId,undefined);
  await work.action({projectId:a, action:'splitRight'});
  await work.action({projectId:a, action:'splitBelow'});
  const layout = await work.overview({projectId:a});
  assert.equal(layout.layouts[0].panes.length,3);
  await work.action({projectId:a,id:first.panes[0].id,terminalId:first.panes[0].terminalId,action:'focus'});
  assert.equal((await work.overview({projectId:a})).panes.find(x => x.focused)?.id,first.panes[0].id);
  await work.action({projectId:a, action:'toggleZoom'});
  assert.equal((await work.overview({projectId:a})).layouts[0].zoomed,true);
  assert.equal((await work.overview({projectId:b})).panes.length,1);
  await Promise.all([work.finish({projectId:a,preset:'pi-shell'}), work.finish({projectId:a,preset:'pi-shell'})]);
  const started = await work.overview({projectId:a});
  assert.equal(started.tabs.filter(x => x.label === 'SF Pi + shell').length,1);
  assert.equal(started.panes.length,5);
  const pi = started.panes.find(p => p.label === 'SF Pi');
  let output = '';
  for (let i=0; i<200 && !output.includes('Pi starter ready'); ++i) {
    output = (await work.pane({projectId:a,id:pi.id,terminalId:pi.terminalId})).text; await delay(40);
  }
  assert.match(output,/Pi starter ready/);
  zcc.store.clear();
  await work.finish({projectId:a,preset:'pi-shell'});
  assert.equal((await work.overview({projectId:a})).tabs.length,started.tabs.length);
  assert.equal((await work.overview({projectId:b})).panes.length,1);
  const endpoint = await work.resolveProject(a);
  const attention = createAttention({ zcc,resolveProject:work.resolveProject,snapshot:work.snapshot,subscribe:subscribeHerdr,defaultProjectId:a,period:3600000 });
  await attention.tick();
  await herdrRequest(endpoint,'pane.report_agent',{pane_id:pi.id,source:'integration-test',agent:'pi',state:'blocked'});
  await herdrRequest(endpoint,'pane.report_agent',{pane_id:pi.id,source:'integration-test',agent:'pi',state:'working'});
  for (let i=0; i<50 && !zcc.posts.length; ++i) await delay(30);
  await attention.stop();
  assert.equal(zcc.posts.length,1);
  assert.ok(zcc.posts[0].comments.includes(encodeURIComponent([a,pi.id,pi.terminalId].join('/'))));
  const demo = createWorkbench({ zcc, env, trial: { socket: endpoint.socket, terminalProjectId: a } });
  const roster = await demo.nativeAgents({ projectId: a });
  assert.equal(roster.incomplete, false);
  assert.deepEqual(roster.agents.map(agent => [agent.projectId, agent.paneId, agent.terminalId]), [[a, pi.id, pi.terminalId]]);
  const shell = started.panes.find(pane => pane.tabId === pi.tabId && pane.id !== pi.id);
  await demo.action({ projectId: a, id: shell.id, terminalId: shell.terminalId, action: 'focus' });
  const focusedTerminal = async () => {
    const { snapshot } = await herdrRequest(endpoint, 'session.snapshot');
    return snapshot.panes.find(pane => pane.pane_id === snapshot.focused_pane_id)?.terminal_id;
  };
  assert.equal(await focusedTerminal(), shell.terminalId);
  assert.deepEqual(await demo.focusNativeAgent({ projectId: a, terminalId: pi.terminalId }), {
    projectId: a, paneId: pi.id, terminalId: pi.terminalId,
  });
  assert.equal(await focusedTerminal(), pi.terminalId);

  // The configured demo can be a different, independently live socket from
  // the named workspace of the same project. Both have a w1:p1, so addressing
  // a workspace by the public pane ID or the project ID alone is ambiguous.
  const secondEndpoint = await work.resolveProject(b);
  const demoAgent = second.panes[0];
  await work.action({ projectId: b, action: 'splitRight' });
  await herdrRequest(secondEndpoint, 'pane.report_agent', { pane_id: demoAgent.id, source: 'integration-test', agent: 'pi', state: 'working' });
  const combined = createWorkbench({ zcc: sdk([{ id: a, local: true, path: dirs[0], name: 'One' }]), env,
    trial: { binary, socket: secondEndpoint.socket, terminalProjectId: a, terminalSessionId: b } });
  const demoSource = { projectId: a, workspaceKind: 'demo' };
  const namedSource = { projectId: a, workspaceKind: 'named' };
  const both = await combined.nativeAgents();
  assert.equal(both.incomplete, false);
  assert.deepEqual(both.agents.map(row => [row.projectId, row.workspaceKind, row.terminalId]).sort(),
    [[a, 'demo', demoAgent.terminalId], [a, 'named', pi.terminalId]]);
  await assert.rejects(combined.focusNativeAgent({ ...demoSource, terminalId: pi.terminalId }), /original/);
  assert.equal((await combined.target(demoSource)).terminalSessionId, b);
  assert.equal((await combined.target(namedSource)).terminalSessionId, undefined);
  assert.match((await combined.start({ ...namedSource, preset: 'shell' })).command, /--session/);
  assert.match((await combined.start({ ...demoSource, preset: 'shell' })).command, /HERDR_SOCKET_PATH=/);
  await combined.finish({ ...namedSource, preset: 'shell' });
  await combined.finish({ ...demoSource, preset: 'shell' });
  await combined.action({ ...namedSource, id: shell.id, terminalId: shell.terminalId, action: 'focus' });
  await combined.focusNativeAgent({ ...demoSource, terminalId: demoAgent.terminalId });
  assert.equal((await combined.overview(demoSource)).panes.find(p => p.focused).terminalId, demoAgent.terminalId);
  assert.equal(await focusedTerminal(), shell.terminalId);
  await combined.focusNativeAgent({ ...namedSource, terminalId: pi.terminalId });
  assert.equal(await focusedTerminal(), pi.terminalId);
  assert.match((await combined.pane({ ...namedSource, id: pi.id, terminalId: pi.terminalId })).text, /Pi starter ready/);
  assert.equal((await combined.overview(demoSource)).panes.find(p => p.focused).terminalId, demoAgent.terminalId);
  const closedDemo = new Promise(resolve => handles[1].once('exit', resolve));
  handles[1].kill();
  await closedDemo;
  await assert.rejects(combined.target(demoSource), error => error.code === 'HERDR_OFFLINE');
  assert.match((await combined.target({ projectId: a })).workbenchCommand, /--session/);
  assert.deepEqual((await combined.nativeAgents()).agents.map(row => row.workspaceKind), ['named']);
});

test('registers trusted desktop mutations and releases its background timer', async () => {
  const zcc = sdk([]);
  const methods = new Map();
  let stop;
  zcc.rpc = { method(name, fn) { methods.set(name,fn); } };
  zcc.background = { service(_name, start) { stop = start(); } };
  await register(zcc);
  assert.deepEqual([...methods.keys()], ['terminalTarget','overview','pane','nativeAgents','desktop.focusNativeAgent','desktop.paneAction','desktop.startWorkbench','desktop.finishWorkbench',
    ...['start','read','send','action','close'].map(name => 'desktop.agent.' + name),
    ...['start','sync','read','send','output','action','close'].map(name => 'desktop.fleet.' + name)]);
  await stop();
});

test('a long XDG path aliases only the sockets into a private short path', async t => {
  const base = await mkdtemp('/tmp/herdr-long-');
  t.onTestFinished(() => rm(base, {recursive:true, force:true}));
  const long = join(base,'a'.repeat(85),'config');
  const zcc = sdk([{ id:a, path:base, name:'Long',local:true }]);
  const work = createWorkbench({ ...options, zcc, env: { ...options.env, XDG_CONFIG_HOME: long } });
  const endpoint = await work.resolveProject(a);
  assert.ok(Buffer.byteLength(endpoint.socket) <= 103);
  assert.equal(await readlink(endpoint.runtimeConfig), await realpath(long));
  assert.equal((await work.resolveProject(a)).runtimeConfig,endpoint.runtimeConfig);
  t.onTestFinished(() => unlink(endpoint.runtimeConfig));
});

test('socket enforces response identity, deadlines, size, malformed and error frames', async t => {
  const dir = await mkdtemp('/tmp/herdr-frames-');
  const path = join(dir,'fixture.sock');
  const server = createServer(socket => {
    socket.on('error',() => {});
    socket.once('data',msg => {
      const {id,method} = JSON.parse(msg);
      if (method === 'stall') return;
      if (method === 'large') return socket.end('x'.repeat(1024*1024+1) + '\n');
      if (method === 'bad') return socket.end('bad\n');
      if (method === 'closed') return socket.end();
      if (method === 'missing') return socket.end(JSON.stringify({id,error:{code:'pane_not_found'}})+'\n');
      if (method === 'wrong') return socket.end(JSON.stringify({id:'unrelated',result:{}})+'\n');
      if (method === 'invalid') return socket.end(JSON.stringify({id,error:{code:'wrong_operation'}})+'\n');
      socket.write('{"id":' + JSON.stringify(id));
      setTimeout(() => socket.end(',"result":{"ok":true}}\n'),2);
    });
  });
  await new Promise(resolve => server.listen(path,resolve));
  t.onTestFinished(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir,{recursive:true,force:true}); });
  const endpoint = { socket:path };
  for (const [method,error] of [['stall',/in time/],['large',/too much/],['bad',/unsupported/],['closed',/closed/],['missing',/pane has closed/],['wrong',/unsupported/],['invalid',/action/]]) {
    await assert.rejects(herdrRequest(endpoint,method,{}, {timeout:method==='stall'?20:1000}),error);
  }
  assert.deepEqual(await herdrRequest(endpoint,'ok'),{ok:true});
  await assert.rejects(herdrRequest({socket:join(dir,'missing')},'none'),err=>err.code==='HERDR_OFFLINE');
});

test('attention failures do not repeat ambiguous pushes or suppress other panes', async () => {
  const zcc = sdk([]), warnings = zcc.warnings;
  const blocked = { ...rows.panes[0],agent_status:'blocked' };
  const second = { ...blocked,pane_id:'w1:p2',terminal_id:'term_beef' };
  const data = { ...rows,panes:[blocked,second] };
  zcc.sdk.inbox.push = async entry => { zcc.posts.push(entry); if (zcc.posts.length === 1) throw Error('lost response'); };
  const attention = createAttention({ zcc,resolveProject:async () => ({}),snapshot:async () => data,defaultProjectId:a,period:10 });
  attention.start(); await delay(30); await attention.stop();
  assert.equal(zcc.posts.length,2);
  assert.deepEqual(warnings,['Herdr could not confirm delivery of an Inbox request.']);
});

test('generated local config inherits valid TOML, disables onboarding and leaves the source untouched', async t => {
  const base = await mkdtemp('/tmp/herdr-user-config-');
  t.onTestFinished(() => rm(base,{recursive:true,force:true}));
  const env = {HOME:base,XDG_CONFIG_HOME:join(base,'cfg'),XDG_STATE_HOME:join(base,'state')};
  const paths = configPaths(env);
  await prepareConfig(paths);
  assert.equal(toml.parse(await readFile(paths.target,'utf8')).theme.name, 'terminal');
  assert.equal((await stat(paths.target)).mode & 0o777,0o600);
  await mkdir(join(env.XDG_CONFIG_HOME,'herdr'),{recursive:true});
  const pref = 'onboarding = true\n[terminal]\ndefault_shell = "/bin/sh"\n';
  await writeFile(paths.source,pref);
  await prepareConfig(paths); await prepareConfig(paths);
  const generated = await readFile(paths.target,'utf8');
  assert.match(generated,/onboarding = false/); assert.match(generated,/default_shell = "\/bin\/sh"/);
  assert.equal(await readFile(paths.source,'utf8'),pref);
  await writeFile(paths.source,'onboarding = false\n# personal comment\n');
  await prepareConfig(paths);
  assert.ok((await readFile(paths.target,'utf8')).startsWith(await readFile(paths.source,'utf8')));
  await writeFile(paths.source,'broken = [');
  await assert.rejects(prepareConfig(paths),/config check/);
  await writeFile(paths.source,'x'.repeat(520*1024));
  await assert.rejects(prepareConfig(paths),/512 KiB/);
  assert.equal(configPaths({...env, HERDR_CONFIG_PATH:join(base,'custom.toml')}).source,join(base,'custom.toml'));
});

test('managed themes follow the terminal only when personal theme preferences are empty', async t => {
  const base = await mkdtemp('/tmp/herdr-managed-theme-');
  t.onTestFinished(() => rm(base, { recursive: true, force: true }));
  const paths = {source: join(base, 'personal.toml'), target: join(base, 'managed.toml')};
  // A copy made before workbenches had a default theme is refreshed on start.
  await writeFile(paths.target, 'onboarding = false\n');
  for (const theme of ['', '[theme]\n# name = "catppuccin"', 'theme = {}', '["theme"]']) {
    const source = 'onboarding = false\n' + theme;
    await writeFile(paths.source, source);
    await prepareConfig(paths);
    const generated = toml.parse(await readFile(paths.target, 'utf8'));
    assert.equal(generated.onboarding, false);
    assert.equal(generated.theme.name, 'terminal');
    assert.equal(await readFile(paths.source, 'utf8'), source);
    const before = await stat(paths.target);
    await prepareConfig(paths);
    assert.equal((await stat(paths.target)).ino, before.ino);
  }
  for (const theme of [
    '[theme]\nname = "dracula"',
    'theme = { auto_switch = false }',
    '[theme]\nauto_switch = true\nlight_name = "catppuccin-latte"\ndark_name = "nord"',
    'theme.light_name = "one-light"',
    '[theme.custom]\naccent = "#123456"',
    '[theme.custom.light]\ntext = "#123456"',
    '[theme]\nname = "unrecognized-personal-preset"',
  ]) {
    const source = 'onboarding = false\n# personal formatting\n' + theme;
    await writeFile(paths.source, source);
    await prepareConfig(paths);
    assert.equal(await readFile(paths.target, 'utf8'), source);
    assert.equal(await readFile(paths.source, 'utf8'), source);
  }
  const lastGood = await readFile(paths.target, 'utf8');
  for (const value of ['"nord"', '[]', '1979-05-27']) {
    const invalid = 'theme = ' + value;
    await writeFile(paths.source, invalid);
    await assert.rejects(prepareConfig(paths), /TOML table/);
    assert.equal(await readFile(paths.source, 'utf8'), invalid);
    assert.equal(await readFile(paths.target, 'utf8'), lastGood);
  }
});

test('missing or refused demo socket recovers to its registered project and no historical PTY', async () => {
  const zcc = sdk([{ id:a,path:tmpdir(),name:'Restored',local:true }]);
  const demo = createWorkbench({ ...options,zcc,trial:{socket:'/tmp/missing-herdr-'+process.pid,terminalProjectId:a,terminalSessionId:b} });
  const target = await demo.target({});
  assert.equal(target.terminalProjectId,a);
  assert.equal(target.terminalSessionId,undefined);
  assert.equal(target.workbenchTitle,'Herdr · Restored');
  assert.match(target.workbenchCommand,/--session/);
  assert.equal((await demo.start({preset:'shell'})).command,target.workbenchCommand);
});

test('background checks quietly skip unavailable projects and report unexpected transport failures', async () => {
  const zcc = sdk([]);
  zcc.store.set('attention.projects',[a,b]);
  const attention = createAttention({zcc,resolveProject: async id => {
    if (id === a) throw Object.assign(new Error('offline'),{code:'HERDR_OFFLINE'});
    throw new Error('malformed workspace');
  },snapshot: async () => rows});
  await attention.tick(); await attention.stop();
  assert.deepEqual(zcc.warnings,['Herdr Inbox monitor: malformed workspace']);
});

test('active subscriptions follow newly created panes and dispose the oldest at the project cap', async () => {
  const zcc = sdk([]), opened = [], closed = [];
  const data = structuredClone(rows);
  const subscribe = (endpoint, ids, event, onClosed) => {
    const sub = { id:endpoint.id, ids, event, ready:Promise.resolve(true), close() { closed.push(endpoint.id); onClosed(); } };
    opened.push(sub); return sub;
  };
  const resolveProject = async id => ({id,socket:'/tmp/attention-test-'+id});
  const attention = createAttention({zcc, resolveProject, snapshot:async () => data, subscribe, defaultProjectId:a});
  await attention.tick();
  assert.deepEqual(opened[0].ids,[pane]);
  data.panes.push({...data.panes[0],pane_id:'w1:p2',terminal_id:'term_abc'});
  opened[0].event({event:'pane.created',data:{}});
  for (let i=0;i<10 && opened.length<2;++i) await delay(5);
  assert.deepEqual(opened[1].ids,[pane,'w1:p2']);
  opened[0].event({event:'pane.agent_status_changed',data:{pane_id:pane,agent_status:'blocked'}});
  opened[1].event({event:'pane.agent_status_changed',data:{pane_id:'w1:p2',agent_status:'blocked'}});
  for (let i=0;i<10 && !zcc.posts.length;++i) await delay(5);
  assert.equal(zcc.posts.length,1);
  for(let i=0;i<41;++i) await attention.watch('watched-'+i);
  assert.equal(zcc.store.get('attention.projects').length,40);
  assert.ok(!zcc.store.get('attention.projects').includes(a));
  assert.equal(closed.filter(id=>id===a).length,2);
  await attention.stop();
});
