import { constants } from 'node:fs';
import { access, lstat, mkdir, readlink, realpath, stat, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { herdrRequest } from './herdr-socket.mjs';
import { configPaths, prepareConfig } from './workbench-config.mjs';

const projectPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const panePattern = /^w\d{1,12}:p\d{1,12}$/;
const workspacePattern = /^w\d{1,12}$/;
const tabPattern = /^w\d{1,12}:t\d{1,12}$/;
const terminalPattern = /^term_[a-zA-Z0-9_-]{1,128}$/;
const valid = (pattern, value) => typeof value === 'string' && pattern.test(value);
const text = s => typeof s === 'string' ? s.slice(0, 512) : undefined;
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
const optionalId = (pattern, value) => valid(pattern, value) ? value : undefined;

function display(value) {
  return typeof value === 'string' ? stripVTControlCharacters(value).replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 160) : undefined;
}

export function nativeAgentRows(data) {
  if (![data?.agents, data?.panes, data?.workspaces, data?.tabs].every(Array.isArray)) {
    throw new Error('Herdr returned an unsupported agent snapshot.');
  }
  // Native snapshots are byte-bounded by the socket reader. Join on the immutable
  // terminal identity: a shell's label or a reused pane number is not an agent.
  const panes = new Map(data.panes.filter(Boolean).map(p => [p.terminal_id, p]));
  const workspaces = new Map(data.workspaces.filter(Boolean).map(w => [w.workspace_id, display(w.label)]));
  const tabs = new Map(data.tabs.filter(Boolean).map(t => [t.tab_id, display(t.label)]));
  const rows = new Map();
  for (const agent of data.agents) {
    if (!valid(terminalPattern, agent?.terminal_id) || !valid(panePattern, agent.pane_id)) continue;
    const pane = panes.get(agent.terminal_id);
    const harness = display(agent.agent) || display(agent.display_agent);
    if (pane?.pane_id !== agent.pane_id || !harness) continue;
    const title = display(agent.name) || display(pane.label) || display(agent.title) || display(agent.terminal_title_stripped) || harness;
    rows.set(agent.terminal_id, { paneId: agent.pane_id, terminalId: agent.terminal_id, title, harness,
      status: display(agent.agent_status), workspaceLabel: workspaces.get(agent.workspace_id), tabLabel: tabs.get(agent.tab_id) });
  }
  return [...rows.values()];
}

function bounded(rows, descr) {
  if (!Array.isArray(rows)) throw new Error('Herdr returned an unsupported ' + descr + '.');
  return rows.slice(0, 200).filter(item => item && typeof item === 'object');
}

function rect(row) {
  if (!row || !['x', 'y', 'width', 'height'].every(key => Number.isInteger(row[key]) && row[key] >= 0 && row[key] <= 65535)) return;
  if (row.width && row.height) return { x: row.x, y: row.y, width: row.width, height: row.height };
}

export function presentation(data, target, demo) {
  return {
    demo, ...target,
    workspaces: data.workspaces.filter(w => valid(workspacePattern, w.workspace_id)).map(w => ({
      id: w.workspace_id, label: text(w.label), focused: w.workspace_id === data.focused_workspace_id, activeTabId: optionalId(tabPattern, w.active_tab_id),
    })),
    tabs: data.tabs.filter(t => valid(tabPattern, t.tab_id)).map(t => ({
      id: t.tab_id, workspaceId: optionalId(workspacePattern, t.workspace_id), label: text(t.label), focused: t.tab_id === data.focused_tab_id,
    })),
    panes: data.panes.filter(p => valid(panePattern, p.pane_id)).map(p => ({
      id: p.pane_id, terminalId: optionalId(terminalPattern, p.terminal_id), workspaceId: optionalId(workspacePattern, p.workspace_id),
      tabId: optionalId(tabPattern, p.tab_id), label: text(p.label) || text(p.title) || text(p.terminal_title_stripped) || text(p.agent),
      owner: text(p.display_agent) || text(p.agent), status: text(p.agent_status), cwd: text(p.cwd), focused: p.pane_id === data.focused_pane_id,
    })),
    layouts: data.layouts.flatMap(layout => {
      const area = rect(layout.area);
      if (!area || !valid(tabPattern, layout.tab_id)) return [];
      return [{
        tabId: layout.tab_id, focusedPaneId: optionalId(panePattern, layout.focused_pane_id), zoomed: layout.zoomed === true, area,
        panes: bounded(layout.panes, 'layout').flatMap(p => {
          const cell = rect(p.rect);
          return valid(panePattern, p.pane_id) && cell ? [{ id: p.pane_id, ...cell }] : [];
        }),
      }];
    }),
  };
}

export async function findExecutable(name, configured, env = process.env) {
  const home = env.HOME || homedir();
  const directories = [...new Set([...(env.PATH || '').split(delimiter), join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].filter(isAbsolute))];
  for (const path of [configured, ...directories.map(dir => join(dir, name))]) {
    if (typeof path !== 'string' || !isAbsolute(path)) continue;
    try {
      const file = await realpath(path);
      if (!(await stat(file)).isFile()) continue;
      await access(file, constants.X_OK);
      return path;
    } catch { /* Try the next locally installed executable. */ }
  }
  throw new Error(name === 'pi' ? 'Install SF Pi on the Zana host to use the SF Pi + shell starter.' : 'Install Herdr on the Zana host to start a workbench.');
}

// Herdr derives both its API and client sockets from XDG_CONFIG_HOME for
// named sessions. On long home paths use a private, short alias to the same
// durable directory. Only the symlink lives in the temporary directory.
async function shortConfigRoot(root, readOnly) {
  const uid = process.getuid();
  const dir = '/tmp/zcc-herdr-' + uid;
  if (!readOnly) {
    try { await mkdir(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const owner = await lstat(dir);
  if (!owner.isDirectory() || owner.uid !== uid || (owner.mode & 0o077)) throw new Error('Herdr could not access its private socket directory.');
  if (!readOnly) await mkdir(root, { recursive: true, mode: 0o700 });
  const real = await realpath(root);
  const alias = join(dir, createHash('sha256').update(real).digest('hex').slice(0, 12));
  if (!readOnly) {
    try { await symlink(real, alias); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  if (await readlink(alias) !== real) throw new Error('Herdr could not verify its private socket directory.');
  return alias;
}

function layoutLeaves(root) {
  const pending = [root], leaves = [];
  while (pending.length && leaves.length < 200) {
    const node = pending.pop();
    if (node?.type === 'pane') leaves.push(node);
    else if (node?.type === 'split') pending.push(node.second, node.first);
  }
  return leaves;
}

export function createWorkbench({ zcc, trial = {}, request = herdrRequest, executable = findExecutable, env = process.env, platform = process.platform, retryDelay = 180, demoAvailable = null, prepare = prepareConfig }) {
  const pending = new Map();
  let attention;
  let writingConfig = Promise.resolve();
  const paths = configPaths(env);
  let demoProbe;
  let lastProbe = 0;
  function probeDemo() {
    if (demoAvailable) return demoAvailable();
    if (!demoProbe || Date.now() - lastProbe > 2500) {
      lastProbe = Date.now();
      // A stale UNIX socket can survive its process. An empty, valid snapshot
      // still proves the original session is accepting requests.
      demoProbe = request({ socket: trial.socket, demo: true }, 'session.snapshot', {}).then(() => true, error => {
        if (error.code === 'HERDR_OFFLINE') return false;
        throw error;
      });
    }
    return demoProbe;
  }
  const configRoot = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(env.HOME || homedir(), '.config');
  const demoId = trial.socket && isAbsolute(trial.socket) ? optionalId(projectPattern, trial.terminalProjectId) : undefined;

  async function projectEndpoint(row, readOnly, workspaceKind) {
    if (platform === 'win32' || !row || row.local !== true || !row.path || !isAbsolute(row.path)) {
      const error = new Error('Herdr workbenches require a registered local macOS or Linux project.');
      error.code = 'UNAVAILABLE_PROJECT';
      throw error;
    }
    // Cwd and local-host identity are supplied by the host registry. RPC inputs
    // never supply a path, command, socket, config file, host or environment.
    const id = row.id;
    const cwd = await realpath(row.path);
    const demo = id === demoId && (workspaceKind === 'demo' || (workspaceKind === undefined && await probeDemo()));
    const name = 'zcc-' + createHash('sha256').update(id + '\0' + cwd).digest('hex').slice(0, 16);
    let runtimeConfig = configRoot;
    if (!demo && Buffer.byteLength(join(configRoot, 'herdr', 'sessions', name, 'herdr-client.sock')) > 103) runtimeConfig = await shortConfigRoot(configRoot, readOnly);
    const socket = demo ? trial.socket : join(runtimeConfig, 'herdr', 'sessions', name, 'herdr.sock');
    return { id, name, cwd, demo, workspaceKind, socket, runtimeConfig, label: text(row.name) || 'Project', sessionId: demo ? optionalId(projectPattern, trial.terminalSessionId) : undefined };
  }

  async function resolveProject(rawId, readOnly = false, workspaceKind) {
    const id = rawId === undefined ? demoId : rawId;
    if (!valid(projectPattern, id)) throw new Error('Choose a registered Zana project to open a Herdr workbench.');
    if (workspaceKind !== undefined && (rawId !== demoId || !['demo', 'named'].includes(workspaceKind))) {
      throw new Error('Choose a workspace registered for this project.');
    }
    return projectEndpoint((await zcc.sdk.projects.list()).find(row => row.id === id), readOnly || workspaceKind !== undefined, workspaceKind);
  }

  const inputEndpoint = (input, readOnly) => resolveProject(input?.projectId, readOnly, input?.workspaceKind);

  async function launchEndpoint(input) {
    const endpoint = await inputEndpoint(input);
    // A native selection pins an existing socket. Never generate a launch plan
    // against a missing socket or redirect this selection to the default workspace.
    if (endpoint.workspaceKind) await request(endpoint, 'agent.list', {}, { timeout: 1200 });
    return endpoint;
  }

  const discovery = new Map();
  async function nativeAgents(input) {
    const projectId = input?.projectId;
    if (projectId !== undefined && !valid(projectPattern, projectId)) throw new Error('Choose a registered project.');
    const existing = discovery.get(projectId);
    if (existing) return existing;
    if (discovery.size >= 4) throw new Error('Herdr discovery is busy. Try again shortly.');
    const run = scanProjects(projectId);
    discovery.set(projectId, run);
    try { return await run; } finally { discovery.delete(projectId); }
  }

  async function scanProjects(projectId) {
    const bySocket = new Map();
    let incomplete = false;
    if (platform === 'win32') return { agents: [], incomplete };
    const registered = await zcc.sdk.projects.list();
    const projects = new Map();
    for (const row of registered) {
      if (row.local === true && valid(projectPattern, row.id) && (!projectId || projectId === row.id)) projects.set(row.id, row);
    }
    function* candidates() {
      for (const row of projects.values()) {
        if (row.id === demoId) {
          yield { row, workspaceKind: 'demo' };
          yield { row, workspaceKind: 'named' };
        } else yield { row };
      }
    }
    const queue = candidates();
    const deadline = Date.now() + 5000;
    let remaining = 2048;
    async function scan() {
      for (const { row, workspaceKind } of queue) {
        if (Date.now() > deadline || !remaining) { incomplete = true; return; }
        try {
          const endpoint = await projectEndpoint(row, true, workspaceKind);
          const file = await stat(endpoint.socket, { bigint: true });
          if (!file.isSocket()) { incomplete = true; continue; }
          // Aliases for the same socket (including a configured demo) describe a
          // single workspace. Prefer its explicit project binding for the group.
          const key = file.dev + '/' + file.ino;
          const prior = bySocket.get(key);
          if (prior) {
            if (endpoint.demo) prior.source = { projectId: row.id, workspaceKind };
            continue;
          }
          const entry = { source: { projectId: row.id, ...(workspaceKind && { workspaceKind }) }, rows: [] };
          bySocket.set(key, entry);
          const { snapshot: data } = await request(endpoint, 'session.snapshot', {}, { timeout: 1200 });
          const rows = nativeAgentRows(data);
          if (rows.length > remaining) incomplete = true;
          entry.rows = rows.slice(0, remaining);
          remaining -= entry.rows.length;
        } catch (error) {
          if (!['HERDR_OFFLINE', 'ENOENT', 'ENOTDIR'].includes(error.code)) incomplete = true;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(projects.size + Number(projects.has(demoId)), 4) }, scan));
    return { agents: [...bySocket.values()].flatMap(entry => entry.rows.map(agent => ({ ...agent, ...entry.source }))), incomplete };
  }

  async function terminalTarget(endpoint) {
    const target = { terminalProjectId: endpoint.id, workbenchTitle: endpoint.demo ? 'Herdr demo' : 'Herdr · ' + endpoint.label };
    if (endpoint.sessionId) target.terminalSessionId = endpoint.sessionId;
    const binary = await executable('herdr', trial.binary, env);
    const argv = ['/usr/bin/env', '-u', 'HERDR_PANE_ID', '-u', 'HERDR_SOCKET_PATH', '-u', 'HERDR_CONFIG_PATH'];
    if (endpoint.demo) {
      argv.push('HERDR_SOCKET_PATH=' + endpoint.socket);
      if (trial.config && isAbsolute(trial.config)) argv.push('HERDR_CONFIG_PATH=' + trial.config);
      argv.push(binary);
    } else {
      argv.push('XDG_CONFIG_HOME=' + endpoint.runtimeConfig, 'HERDR_CONFIG_PATH=' + paths.target, binary, '--session', endpoint.name);
    }
    target.workbenchCommand = argv.map(quote).join(' ');
    return target;
  }

  async function snapshot(endpoint) {
    const data = (await request(endpoint, 'session.snapshot', {})).snapshot;
    if (!data) throw new Error('Herdr returned an unsupported workspace snapshot.');
    return { ...data, panes: bounded(data.panes, 'pane list'), tabs: bounded(data.tabs, 'tab list'), workspaces: bounded(data.workspaces, 'workspace list'),
      layouts: bounded(data.layouts, 'layout list'), agents: bounded(data.agents, 'agent list') };
  }

  function paneId(input, required = true) {
    if (!required && input?.id === undefined) return undefined;
    if (!valid(panePattern, input?.id)) throw new Error('Choose a pane from the workspace list.');
    return input.id;
  }

  async function checkIdentity(endpoint, id, identity) {
    if (identity === undefined) return;
    if (!valid(terminalPattern, identity) || (await request(endpoint, 'pane.get', { pane_id: id })).pane?.terminal_id !== identity) {
      throw new Error('The original pane has closed.');
    }
  }

  function preset(input) {
    if (!['shell', 'pi-shell'].includes(input?.preset)) throw new Error('Choose a project workbench starter.');
    return input.preset;
  }

  async function ready(endpoint) {
    for (let count = 0; ; ++count) {
      try { return await snapshot(endpoint); } catch (error) {
        if (error.code !== 'HERDR_OFFLINE' || count === 29) throw error;
        await delay(retryDelay);
      }
    }
  }

  // The public pane ID can be reused. The terminal ID survives pane moves and
  // renames. Older records only stored the shell, so also inspect launch argv.
  async function findStarter(endpoint, data, workspaceId, saved, pi) {
    const savedTab = data.tabs.find(tab => tab.tab_id === saved?.tabId);
    const candidates = data.tabs.filter(tab => tab !== savedTab && tab.workspace_id === workspaceId && tab.label === 'SF Pi + shell').slice(0, 8);
    if (savedTab) candidates.unshift(savedTab);
    for (const tab of candidates) {
      const panes = data.panes.filter(pane => pane.tab_id === tab.tab_id);
      const record = tab === savedTab ? saved : undefined;
      let piPane = panes.find(pane => pane.terminal_id && pane.terminal_id === record?.piTerminalId);
      let shellPane = panes.find(pane => pane.terminal_id && pane.terminal_id === record?.terminalId);
      if (!piPane || !shellPane) {
        const { layout } = await request(endpoint, 'layout.export', { tab_id: tab.tab_id });
        const leaves = layoutLeaves(layout?.root);
        const launchedPi = leaves.find(leaf => leaf.command?.length === 1 && leaf.command[0] === pi && leaf.label === 'SF Pi');
        const launchedShell = leaves.find(leaf => !leaf.command?.length && leaf.label === 'Shell');
        piPane ??= panes.find(pane => pane.pane_id === launchedPi?.pane_id);
        // A title and a shell label alone cannot authenticate an unrelated tab.
        if (piPane) shellPane ??= panes.find(pane => pane.pane_id === launchedShell?.pane_id);
      }
      if (piPane || shellPane) return { tab, piPane, shellPane };
    }
  }

  async function repairStarter(endpoint, data, starter, missing) {
    const survivor = starter.piPane ?? starter.shellPane;
    const workspaceId = starter.tab.workspace_id;
    const tabId = starter.tab.tab_id;
    const suffix = createHash('sha256').update(survivor.terminal_id).digest('hex').slice(0, 16);
    const temporaryLabel = 'Restore ' + missing.label + ' · ' + suffix;
    const temporary = data.tabs.find(tab => tab.workspace_id === workspaceId && tab.label === temporaryLabel);
    // Herdr 0.9.5 has no argv option for pane.split. Launch a single new pane
    // with argv, then move it into place. Both steps can be reconciled on retry.
    const result = temporary
      ? await request(endpoint, 'layout.export', { tab_id: temporary.tab_id })
      : await request(endpoint, 'layout.apply', { workspace_id: workspaceId, tab_label: temporaryLabel, focus: false, root: missing });
    const pane = result.layout?.root;
    if (pane?.type !== 'pane' || !valid(panePattern, pane.pane_id) || pane.label !== missing.label ||
        JSON.stringify(pane.command ?? []) !== JSON.stringify(missing.command ?? [])) {
      throw new Error('The recovery tab was changed. Move or rename it before starting the workbench again.');
    }
    if (data.layouts.some(layout => layout.tab_id === tabId && layout.zoomed)) {
      await request(endpoint, 'pane.zoom', { pane_id: survivor.pane_id, mode: 'off' });
    }
    const { move_result: move } = await request(endpoint, 'pane.move', {
      pane_id: pane.pane_id, destination: { type: 'tab', tab_id: tabId, target_pane_id: survivor.pane_id, split: 'right' }, focus: false,
    });
    if (!move?.changed || move.pane?.tab_id !== tabId || !valid(terminalPattern, move.pane?.terminal_id)) {
      throw new Error('Herdr could not move the new pane into the starter. Try the starter again.');
    }
    return move.pane;
  }

  async function openPiStarter(endpoint, data, workspaceId) {
    const legacyKey = 'starter.' + endpoint.id;
    const recordKey = endpoint.id === demoId ? legacyKey + (endpoint.demo ? '.demo' : '.named') : legacyKey;
    const record = await zcc.storage.kv.get(recordKey);
    const saved = record ?? (recordKey !== legacyKey ? await zcc.storage.kv.get(legacyKey) : undefined);
    const pi = await executable('pi', undefined, env);
    const searchPath = [...new Set([dirname(pi), ...(env.PATH || '').split(delimiter), join(env.HOME || homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(isAbsolute))].join(delimiter);
    const piConfig = { type: 'pane', label: 'SF Pi', cwd: endpoint.cwd, command: [pi], env: { PATH: searchPath } };
    const shellConfig = { type: 'pane', label: 'Shell', cwd: endpoint.cwd };
    let starter = await findStarter(endpoint, data, workspaceId, saved, pi);
    if (!starter) {
      const result = await request(endpoint, 'layout.apply', { workspace_id: workspaceId, tab_label: 'SF Pi + shell', focus: true,
        root: { type: 'split', direction: 'right', ratio: 0.5, first: piConfig, second: shellConfig } });
      const tabId = result.layout?.tab_id;
      if (!valid(tabPattern, tabId)) throw new Error('Herdr did not return the new tab.');
      const next = await snapshot(endpoint);
      const rows = next.panes.filter(pane => pane.tab_id === tabId);
      starter = { tab: { tab_id: tabId }, piPane: rows.find(pane => pane.pane_id === result.layout.root?.first?.pane_id),
        shellPane: rows.find(pane => pane.pane_id === result.layout.root?.second?.pane_id) };
    } else {
      if (!starter.piPane) starter.piPane = await repairStarter(endpoint, data, starter, piConfig);
      else if (!starter.shellPane) starter.shellPane = await repairStarter(endpoint, data, starter, shellConfig);
      await request(endpoint, 'tab.focus', { tab_id: starter.tab.tab_id });
    }
    const piTerminalId = starter.piPane?.terminal_id, terminalId = starter.shellPane?.terminal_id;
    if (!valid(terminalPattern, piTerminalId) || !valid(terminalPattern, terminalId)) throw new Error('Herdr could not identify the two starter panes. Try the starter again.');
    if (record?.tabId !== starter.tab.tab_id || record?.piTerminalId !== piTerminalId || record?.terminalId !== terminalId) {
      await zcc.storage.kv.set(recordKey, { tabId: starter.tab.tab_id, piTerminalId, terminalId });
    }
  }

  async function initialize(endpoint, kind) {
    const data = await ready(endpoint);
    let workspaceId = data.focused_workspace_id || data.workspaces[0]?.workspace_id;
    if (!workspaceId && !endpoint.workspaceKind) {
      workspaceId = (await request(endpoint, 'workspace.create', { cwd: endpoint.cwd, label: endpoint.label, focus: true })).workspace?.workspace_id;
    }
    if (!valid(workspacePattern, workspaceId)) throw new Error('Herdr could not open the project workspace.');
    if (kind === 'pi-shell') await openPiStarter(endpoint, data, workspaceId);
    await attention?.watch(endpoint.id);
    // A submitted renderer session ID is never stored or used as authority.
    return { terminalProjectId: endpoint.id, ...(endpoint.sessionId && { terminalSessionId: endpoint.sessionId }) };
  }

  return {
    resolveProject, snapshot, defaultProjectId: demoId, setAttention(value) { attention = value; },
    nativeAgents,
    async focusNativeAgent(input) {
      if (!valid(projectPattern, input?.projectId) || !valid(terminalPattern, input?.terminalId)) throw new Error('Choose an existing Herdr CLI agent.');
      const endpoint = await inputEndpoint(input, true);
      // Herdr 0.9.5 accepts a current pane id or a name for agent.focus. Resolve
      // the stable terminal identity again after moves, then verify the focus reply.
      const { agents } = await request(endpoint, 'agent.list', {});
      const current = Array.isArray(agents) && agents.find(agent => agent?.terminal_id === input.terminalId);
      if (!valid(panePattern, current?.pane_id)) throw new Error('The original Herdr agent is no longer available.');
      const { agent } = await request(endpoint, 'agent.focus', { target: current.pane_id });
      if (agent?.terminal_id !== input.terminalId || !valid(panePattern, agent.pane_id)) throw new Error('The original Herdr agent is no longer available.');
      return { projectId: endpoint.id, paneId: agent.pane_id, terminalId: agent.terminal_id };
    },
    async target(input) { return terminalTarget(await launchEndpoint(input)); },
    async overview(input) {
      const e = await inputEndpoint(input);
      const [data, target] = await Promise.all([snapshot(e), terminalTarget(e)]);
      await attention?.watch(e.id);
      // The Inbox stream and its deep links follow the default project workspace.
      if (e.workspaceKind !== 'named') await attention?.observe(e, data);
      return presentation(data, target, e.demo);
    },
    async pane(input) {
      const id = paneId(input), e = await inputEndpoint(input);
      await checkIdentity(e, id, input.terminalId);
      const result = await request(e, 'pane.read', { pane_id: id, source: 'recent_unwrapped', format: 'text', strip_ansi: true, lines: 60 });
      if (typeof result.read?.text !== 'string') throw new Error('Herdr could not read this pane.');
      return { text: result.read.text.slice(-65536) };
    },
    async action(input) {
      if (!['focus', 'splitRight', 'splitBelow', 'toggleZoom'].includes(input?.action)) throw new Error('Choose a supported pane action.');
      const id = paneId(input, input.action === 'focus'), e = await inputEndpoint(input);
      if (input.terminalId !== undefined && !id) throw new Error('Choose a pane from the workspace list.');
      await checkIdentity(e, id, input.terminalId);
      if (input.action === 'focus') await request(e, 'pane.focus', { pane_id: id });
      else if (input.action === 'toggleZoom') await request(e, 'pane.zoom', { ...(id && { pane_id: id }), mode: 'toggle' });
      else await request(e, 'pane.split', { ...(id && { target_pane_id: id }), direction: input.action === 'splitRight' ? 'right' : 'down', focus: true });
      return { ok: true };
    },
    async start(input) {
      const kind = preset(input);
      const e = await launchEndpoint(input);
      if (kind === 'pi-shell') await executable('pi', undefined, env);
      const target = await terminalTarget(e);
      if (!e.demo) {
        writingConfig = writingConfig.catch(() => {}).then(() => prepare(paths));
        await writingConfig;
      }
      return { ...target, command: target.workbenchCommand, title: target.workbenchTitle };
    },
    async finish(input) {
      const kind = preset(input), e = await inputEndpoint(input);
      // Each project serializes launches across renderer windows.
      const previous = pending.get(e.socket) || Promise.resolve();
      const run = previous.catch(() => {}).then(() => initialize(e, kind));
      pending.set(e.socket, run);
      try { return await run; }
      finally { if (pending.get(e.socket) === run) pending.delete(e.socket); }
    },
  };
}
