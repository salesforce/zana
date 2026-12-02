import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { findExecutable } from './workbench.mjs';
import { agentConfig, configPaths, prepareConfig } from './workbench-config.mjs';
import { herdrRequest } from './herdr-socket.mjs';

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const helper = fileURLToPath(new URL('./agent-pty.py', import.meta.url));
const capacity = 16;
const outputLimit = 256 * 1024;

function validId(value) { return typeof value === 'string' && uuid.test(value); }
function grid(cols, rows) { return Number.isInteger(cols) && cols >= 1 && cols <= 2000 && Number.isInteger(rows) && rows >= 1 && rows <= 1000; }
function ended() { return new Error('The terminal attachment has ended.'); }
function owned(stat, uid) { return stat.uid === uid && !(stat.mode & 0o077); }

export async function readBinding({ attachmentId, sessionId, projectId }, root = '/tmp/zcc-pty-' + process.getuid()) {
  if (!validId(attachmentId) || ![projectId, sessionId].every(id => typeof id === 'string' && id.length > 0 && id.length <= 160)) throw ended();
  const dir = join(root, createHash('sha256').update(attachmentId).digest('hex').slice(0, 32)), uid = process.getuid();
  for (const path of [root, dir]) {
    const stat = await lstat(path);
    if (!stat.isDirectory() || !owned(stat, uid)) throw ended();
  }
  const file = await open(join(dir, 'binding.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !owned(stat, uid) || stat.size > 4096) throw ended();
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4097), 0, 4097, 0);
    if (bytesRead > 4096) throw ended();
    const value = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
    if (value.sessionId !== sessionId || value.projectId !== projectId || !isAbsolute(value.cwd ?? '')) throw ended();
    const socket = join(dir, 'pty.sock');
    const socketStat = await lstat(socket);
    if (!socketStat.isSocket() || !owned(socketStat, uid)) throw ended();
    return { socket, cwd: value.cwd, title: typeof value.title === 'string' ? value.title.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 80).trim() || 'Agent' : 'Agent' };
  } finally { await file.close(); }
}

function child(binary, args, options) {
  const proc = spawn(binary, args, { ...options, windowsHide: true });
  proc.on('error', () => {});
  proc.stdin?.on('error', () => {});
  return proc;
}

function privateEnvironment(env, directory, config) {
  const keep = ['HOME', 'PATH', 'SHELL', 'LANG', 'USER', 'LOGNAME', 'TMPDIR', 'LC_CTYPE', 'LC_ALL', 'SSH_AUTH_SOCK', 'XDG_RUNTIME_DIR'];
  return { ...Object.fromEntries(keep.filter(key => env[key]).map(key => [key, env[key]])),
    TERM: 'xterm-256color', COLORTERM: 'truecolor', HERDR_SOCKET_PATH: join(directory, 'herdr.sock'),
    HERDR_CONFIG_PATH: config, XDG_CONFIG_HOME: join(directory, 'config'), XDG_DATA_HOME: join(directory, 'data'),
    XDG_STATE_HOME: join(directory, 'state') };
}

export function createAgentWorkbenches({ zcc, trial = {}, env = process.env, binding = readBinding,
  executable = findExecutable, request = herdrRequest, spawnChild = child, prepare = prepareConfig, idleMs = 5 * 60_000 }) {
  const groups = new Map(), views = new Map(), pending = new Map();
  let starting = 0, stopped = false;
  async function stopGroup(group) {
    if (groups.get(group.key) === group) groups.delete(group.key);
    clearTimeout(group.idle);
    const server = group.server;
    if (server && server.exitCode === null && !server.signalCode) {
      // The supervisor sees this same EOF after an abrupt plugin-host shutdown.
      const exit = new Promise(resolve => server.once('close', resolve));
      server.stdin.end();
      await Promise.race([exit, delay(1500, undefined, { ref: false })]);
    }
    if (group.directory) return rm(group.directory, { recursive: true, force: true }).catch(() => {});
  }
  function closeView(view) {
    if (!views.delete(view.id)) return;
    clearTimeout(view.expiry);
    view.child.stdin.end();
    if (view.group.view === view) {
      view.group.view = undefined;
      view.group.idle = setTimeout(() => void stopGroup(view.group), idleMs);
      view.group.idle.unref?.();
    }
  }
  function touch(view) {
    clearTimeout(view.expiry);
    view.expiry = setTimeout(() => closeView(view), 120_000);
    view.expiry.unref?.();
  }
  async function init(key, cwd, proof, dimensions) {
    const [binary, python] = await Promise.all([executable('herdr', trial.binary, env), executable('python3', undefined, env).catch(() => { throw new Error('Install Python 3 to use Herdr agent terminals.'); })]);
    const paths = configPaths(env);
    await prepare(paths);
    const directory = await mkdtemp('/tmp/zcc-herdr-agent-');
    const group = { key, directory, binary, python, cwd, env: privateEnvironment(env, directory, join(directory, 'agent.toml')), endpoint: { socket: join(directory, 'herdr.sock') } };
    try {
      group.controls = await agentConfig(paths.target, group.env.HERDR_CONFIG_PATH);
      group.server = spawnChild(python, ['-I', '-u', helper, 'server', binary, directory], { cwd, env: group.env, stdio: ['pipe', 'pipe', 'ignore'] });
      const replies = createInterface({ input: group.server.stdout });
      replies.on('line', line => {
        try { group.reply?.(JSON.parse(line)); } catch { /* Only accept matching supervisor acknowledgements. */ }
      });
      for (let attempt = 0; ; ++attempt) {
        if (stopped || group.server.exitCode !== null || group.server.signalCode) throw new Error('Herdr could not start its server.');
        try { await request(group.endpoint, 'session.snapshot', {}); break; }
        catch (error) { if (error.code !== 'HERDR_OFFLINE' || attempt === 124) throw error; await delay(80); }
      }
      const { workspace } = await request(group.endpoint, 'workspace.create', { cwd, label: dimensions.label, focus: true });
      if (!/^w\d+$/.test(workspace?.workspace_id ?? '')) throw new Error('Herdr could not create the agent workspace.');
      const { layout } = await request(group.endpoint, 'layout.apply', { ...(workspace.active_tab_id ? { tab_id: workspace.active_tab_id } : { workspace_id: workspace.workspace_id }), tab_label: proof.title, focus: true,
        root: { type: 'pane', cwd, label: proof.title, command: [python, '-I', '-u', helper, 'pane', directory, String(group.server.pid)] } });
      if (!/^w\d+:p\d+$/.test(layout?.root?.pane_id ?? '')) throw new Error('Herdr could not create the agent pane.');
      group.paneId = layout.root.pane_id;
      // Headless Herdr has not yet had a TTY to size this pane. Its process
      // table can lag behind the successful layout response.
      for (let attempt = 0; ; ++attempt) {
        try {
          const info = await request(group.endpoint, 'pane.process_info', { pane_id: group.paneId });
          if (Number.isInteger(info.process_info?.shell_pid)) {
            group.pid = info.process_info.shell_pid;
            break;
          }
        } catch (error) {
          if (attempt === 9) throw new Error('Herdr could not start the agent relay pane: ' + error.message);
        }
        if (attempt === 9) throw new Error('Herdr could not identify the agent relay process.');
        await delay(60);
      }
      if (stopped) throw ended();
      groups.set(key, group);
      return group;
    } catch (error) { await stopGroup(group); throw error; }
  }

  async function start(input) {
    if (!grid(input?.cols, input?.rows)) throw new Error('The terminal dimensions are unavailable.');
    if (stopped || process.platform === 'win32' || starting >= capacity) throw ended();
    ++starting;
    try {
      const proof = await binding(input);
      const project = (await zcc.sdk.projects.list()).find(row => row.id === input.projectId && row.local === true && isAbsolute(row.path ?? ''));
      if (!project) throw new Error('Herdr requires a registered local project.');
      const cwd = await realpath(proof.cwd), key = JSON.stringify([input.projectId, input.sessionId]);
      if (pending.has(key)) throw new Error('The agent workbench is already connecting.');
      const run = attach();
      pending.set(key, run);
      try { return await run; } finally { pending.delete(key); }

      async function attach() {
        if (stopped) throw ended();
        let group = groups.get(key);
        if (!group && groups.size + pending.size >= capacity) throw new Error('All Herdr workbenches are in use.');
        if (group) {
          const current = await request(group.endpoint, 'pane.process_info', { pane_id: group.paneId });
          if (current.process_info?.shell_pid !== group.pid) throw ended();
        } else {
          group = await init(key, cwd, proof, { label: project.name || 'Project' });
        }
        clearTimeout(group.idle);
        if (group.view) closeView(group.view);
        clearTimeout(group.idle);
        try {
          // Recheck after asynchronous startup, before authorizing any new client.
          await binding(input);
          // Deliver the bearer over the private supervisor's inherited pipe. The
          // supervisor verifies the Herdr pane's peer PID before transmitting it.
          const pid = group.pid;
          const nonce = randomUUID();
          const grant = { pid, nonce, attach: input.attachmentId, socket: proof.socket };
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => finish(new Error('The agent pane did not respond.')), 5500);
            function finish(error) {
              clearTimeout(timer);
              group.reply = undefined;
              if (error) reject(error); else resolve();
            }
            group.reply = row => {
              if (row.nonce === nonce) finish(row.ok === true ? undefined : new Error('The agent pane could not attach (' + row.reason + ').'));
            };
            group.server.stdin.write(JSON.stringify(grant) + '\n', error => { if (error) finish(error); });
          });
          if (stopped) throw ended();
          const outer = spawnChild(group.python, ['-I', '-u', helper, 'client', group.binary, String(input.cols), String(input.rows)],
            { cwd, env: group.env, stdio: ['pipe','pipe','ignore'] });
          const view = { id: randomUUID(), group, child: outer, output: '', offset: 0, binding: { attachmentId: input.attachmentId, projectId: input.projectId, sessionId: input.sessionId } };
          group.view = view;
          views.set(view.id, view);
          outer.stdout.setEncoding('utf8');
          outer.stdout.on('data', chunk => {
            view.output += chunk;
            if (view.output.length > outputLimit) {
              let n = view.output.length - outputLimit;
              if ((view.output.charCodeAt(n) & 0xfc00) === 0xdc00) n++;
              view.output = view.output.slice(n);
              view.offset += n;
            }
          });
          outer.once('close', () => closeView(view));
          outer.once('error', () => closeView(view));
          touch(view);
          return { viewId: view.id };
        } catch (error) {
          group.idle = setTimeout(() => void stopGroup(group), idleMs);
          group.idle.unref?.();
          throw error;
        }
      }
    } finally { --starting; }
  }
  async function live(input) {
    const view = views.get(input?.viewId);
    if (!view) throw ended();
    try { await binding(view.binding); } catch (error) { closeView(view); throw error; }
    if (!views.has(view.id)) throw ended();
    touch(view);
    return view;
  }
  return {
    start,
    async read(input) {
      const view = await live(input), cursor = input.cursor;
      if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('Invalid terminal cursor.');
      const reset = cursor < view.offset || cursor > view.offset + view.output.length;
      const from = reset ? 0 : cursor - view.offset;
      let end = from + 32768;
      if ((view.output.charCodeAt(end) & 0xfc00) === 0xdc00) end--;
      const text = view.output.slice(from, end);
      return { text, cursor: view.offset + from + text.length, reset };
    },
    async send(input) {
      const view = await live(input);
      const data = typeof input.data === 'string' && Buffer.byteLength(input.data) <= 32 * 1024 ? { input: input.data }
        : grid(input.cols, input.rows) ? { size: [input.cols, input.rows] } : undefined;
      if (!data || view.child.stdin.destroyed || view.child.stdin.writableLength > outputLimit) throw new Error('Terminal input is unavailable.');
      await new Promise((done, fail) => view.child.stdin.write(JSON.stringify(data) + '\n', err => err ? fail(err) : done()));
      return { ok: true };
    },
    async action(input) {
      const view = await live(input), { group } = view;
      const action = input.action;
      if (!Object.hasOwn(group.controls, action)) throw new Error('Unsupported Herdr pane action.');
      // Emit the actual native binding into the same PTY as the preceding
      // keys. An out-of-band split RPC can change server focus while the
      // connected Herdr client continues routing keys to the old pane.
      const snapshot = async () => (await request(group.endpoint, 'session.snapshot', {})).snapshot;
      const before = await snapshot(), tab = before.focused_tab_id;
      const known = new Set(before.panes.map(pane => pane.pane_id));
      const zoomed = before.layouts.find(layout => layout.tab_id === tab)?.zoomed;
      await new Promise((done, fail) => view.child.stdin.write(JSON.stringify({ input: group.controls[action] }) + '\n', error => error ? fail(error) : done()));
      for (let count = 0; ; count++) {
        if (!views.has(view.id)) throw ended();
        const now = await snapshot();
        if (action === 'toggleZoom') {
          if (now.layouts.find(layout => layout.tab_id === tab)?.zoomed !== zoomed) break;
        } else if (now.panes.some(p => p.tab_id === tab && p.pane_id === now.focused_pane_id && !known.has(p.pane_id))) break;
        if (count >= 75) throw new Error('Herdr did not confirm the pane change.');
        await delay(40);
      }
      return { ok: true };
    },
    close(input) { const view = views.get(input?.viewId); if (view) closeView(view); return { ok: true }; },
    async stop() {
      stopped = true;
      for (const view of views.values()) closeView(view);
      await Promise.allSettled([...pending.values()]);
      await Promise.allSettled([...groups.values()].map(stopGroup));
    },
  };
}
