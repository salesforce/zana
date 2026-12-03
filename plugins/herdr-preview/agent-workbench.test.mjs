import { test as unixTest } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdtemp, mkdir, writeFile, chmod, symlink, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readBinding, createAgentWorkbenches } from './agent-workbench.mjs';
import { herdrRequest } from './herdr-socket.mjs';
import { agentConfig, prepareConfig } from './workbench-config.mjs';
import { findExecutable } from './workbench.mjs';

// Herdr's server uses Unix-domain sockets and POSIX terminal permissions.
const test = unixTest.skipIf(process.platform === 'win32');

async function grant(root, projectId, sessionId) {
  const attachmentId = randomUUID(), directory = join(root, createHash('sha256').update(attachmentId).digest('hex').slice(0, 32));
  await mkdir(directory, { mode: 0o700 });
  const binding = { projectId, sessionId, cwd: root, title: 'Agent shell' };
  await writeFile(join(directory, 'binding.json'), JSON.stringify(binding), { mode: 0o600 });
  const events = [], peers = new Set();
  const server = createServer(socket => {
    peers.add(socket);
    socket.once('close', () => peers.delete(socket));
    socket.on('error', () => {});
    let authenticated = false;
    socket.setEncoding('utf8');
    let pending = '';
    socket.on('data', data => {
      pending += data;
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const value = JSON.parse(pending.slice(0,end)); pending = pending.slice(end+1);
        if (!authenticated) {
          if (value.attach !== attachmentId) return socket.destroy();
          authenticated = true;
          socket.write('\r\nExisting process ready\r\n');
          continue;
        }
        events.push(value);
        if (value.input) socket.write('\r\nAgent received ' + value.input + '\r\n');
      }
    });
  });
  await new Promise((done, fail) => server.once('error', fail).listen(join(directory, 'pty.sock'), done));
  await chmod(join(directory, 'pty.sock'), 0o600);
  async function close() {
    for (const socket of peers) socket.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
  return { input: { projectId, sessionId, attachmentId }, directory, close, events };
}
test('host lease binding verifies ownership, directory type, scope and bounded regular metadata', async t => {
  const root = await mkdtemp('/tmp/herdr-grant-');
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const lease = await grant(root, randomUUID(), randomUUID());
  t.onTestFinished(lease.close);
  const { input, directory } = lease;
  const record = join(directory, 'binding.json');
  assert.deepEqual(await readBinding(input,root), { socket: join(directory, 'pty.sock'), cwd: root, title: 'Agent shell' });
  await assert.rejects(readBinding({ ...input, sessionId: randomUUID() },root));
  await assert.rejects(readBinding({ ...input, attachmentId: '../abc' },root));
  await writeFile(record, JSON.stringify(input));
  await assert.rejects(readBinding(input,root), /attachment has ended/);
  const socket = join(directory, 'pty.sock');
  await writeFile(record, JSON.stringify({ ...input, cwd:root }));
  await chmod(socket, 0o666);
  await assert.rejects(readBinding(input,root), /attachment has ended/);
  await chmod(socket, 0o600);
  await writeFile(record, JSON.stringify({ ...input, cwd:'relative', title:'Agent' }));
  await assert.rejects(readBinding(input,root));
  await writeFile(record, JSON.stringify({ ...input, cwd:root, title:null }));
  assert.equal((await readBinding(input,root)).title,'Agent');
  await writeFile(record, JSON.stringify({ ...input, cwd:root, title:'\n\r' }));
  assert.equal((await readBinding(input,root)).title,'Agent');
  await chmod(directory, 0o755);
  await assert.rejects(readBinding(input,root));
  await chmod(directory, 0o700);
  await chmod(record, 0o644);
  await assert.rejects(readBinding(input,root));
  await chmod(record, 0o600);
  await writeFile(record, 'x'.repeat(8192));
  await assert.rejects(readBinding(input,root));
  await rm(record);
  await symlink('/dev/null',record);
  await assert.rejects(readBinding(input,root));
});

async function until(check) {
  const deadline = Date.now() + 8000;
  do { const value = await check(); if (value) return value; await delay(40); } while (Date.now() < deadline);
  assert.fail('Timed out waiting for the live workbench.');
}
test('native Herdr relays existing PTY input and resize, preserves splits, revokes handles, cleans up', { timeout: 30000 }, async t => {
  const binary = await findExecutable('herdr', process.env.HERDR_E2E_BIN).catch(() => undefined);
  if (!binary || process.platform === 'win32') return t.skip('Herdr is unavailable.');
  const root = await mkdtemp('/tmp/herdr-live-agent-');
  const projectId = randomUUID(), sessionId = randomUUID();
  const first = await grant(root, projectId, sessionId);
  const second = await grant(root, projectId, sessionId);
  const projectPath = join(root, 'registered');
  await mkdir(projectPath);
  let registered = true, lag = true, endpoint;
  const configHome = join(root, '.config', 'herdr');
  await mkdir(configHome, {recursive:true});
  await writeFile(join(configHome, 'config.toml'), 'onboarding = false\n[keys]\nprefix = "ctrl+a"\nsplit_horizontal = "prefix+d"\n');
  const env = { HOME: root, PATH: '/usr/bin:/bin', SHELL: '/bin/sh', LANG: 'en_US.UTF-8' };
  const api = createAgentWorkbenches({ zcc: { sdk: { projects: { list: async () => registered ? [{ id: projectId, name: 'Local project', path: projectPath, local: true }] : [] } } },
    request: async (e, name, fields) => {
      endpoint = e;
      if (name === 'pane.process_info' && lag) { lag = false; throw Error('This pane has closed.'); }
      return herdrRequest(e,name,fields);
    },
    trial: { binary }, binding: input => readBinding(input,root), env });
  t.onTestFinished(async () => { await api.stop(); await first.close(); await second.close(); await rm(root, { recursive: true, force: true }); });
  await assert.rejects(api.start({ ...first.input, cols: 1, rows: 5000 }));
  await assert.rejects(api.start({ ...first.input, projectId: randomUUID(), cols: 80, rows: 24 }));
  registered = false;
  await assert.rejects(api.start({ ...first.input, cols: 80, rows: 24 }), /registered local/);
  registered = true;
  const { viewId } = await api.start({ ...first.input, cols: 100, rows: 30 });
  let cursor = 0, rendered = '';
  await until(async () => {
    const part = await api.read({ viewId, cursor });
    rendered += part.text; cursor = part.cursor;
    return first.events.some(e => e.size) && rendered.includes('Existing');
  });
  await api.send({ viewId, data: 'original-session' });
  await until(() => first.events.map(e => e.input || '').join('').includes('original-session'));
  const sizeCount = first.events.filter(e => e.size).length;
  await api.send({ viewId, cols: 118, rows: 40 });
  await until(() => first.events.filter(e => e.size).slice(sizeCount).some(e => e.size[1] > 30));
  await api.send({viewId, data: 'old-pane-marker'});
  await api.action({ viewId, action: 'splitRight' });
  await api.send({ viewId, data: 'pwd\r' });
  const split = (await herdrRequest(endpoint, 'session.snapshot', {})).snapshot.focused_pane_id;
  let shellText = '';
  await until(async () => {
    const { read } = await herdrRequest(endpoint, 'pane.read', {pane_id:split,source:'recent_unwrapped',format:'text',strip_ansi:true,lines:10});
    shellText = read.text;
    return shellText.includes(root);
  }).catch(error => { throw new Error('Isolated shell: ' + JSON.stringify(shellText) + '; isolated agent: ' + JSON.stringify(first.events.map(e=>e.input||'').join('')), {cause:error}); });
  const oldInput = first.events.map(e => e.input ?? '').join('');
  assert.ok(oldInput.endsWith('old-pane-marker'), 'Only the pre-split typing reached the agent');
  await api.action({ viewId, action: 'toggleZoom' });
  await api.action({ viewId, action: 'toggleZoom' });
  await api.action({ viewId, action: 'splitBelow' });
  await assert.rejects(api.action({ viewId, action: 'arbitrary' }));
  await assert.rejects(api.send({ viewId, cols: -1, rows: 3 }));
  await assert.rejects(api.read({ viewId, cursor: -5 }));
  assert.equal((await api.read({ viewId, cursor: 99999999 })).reset, true);
  await first.close();
  await assert.rejects(api.send({ viewId, data: 'old' }));
  await assert.rejects(api.read({ viewId, cursor: 0 }));
  const again = await api.start({ ...second.input, cols: 110, rows: 32 });
  await until(() => second.events.some(e => e.size));
  assert.equal(api.close({ viewId: again.viewId }).ok, true);
  await assert.rejects(api.read({ viewId: again.viewId, cursor: 0 }));
  await api.stop();
  await assert.rejects(api.start({ ...second.input, cols: 80, rows: 24 }));
});

test('bounded output recovers at a code point boundary and revoked views release their resources', async t => {
  const root = await mkdtemp('/tmp/herdr-output-');
  const projectId = 'registered-project', sessionId = 'native-agent', attachmentId = randomUUID();
  const input = {projectId, sessionId, attachmentId, cols: 1, rows: 1};
  let client, allow = true, invalidPid = false;
  const makeChild = (_bin, args) => {
    const proc = new EventEmitter();
    Object.assign(proc, { pid: 100, exitCode: null, signalCode: null, stdout: new PassThrough(),
      stdin: new Writable({ write(chunk, _enc, done) {
        const row = JSON.parse(chunk);
        if (row.nonce) proc.stdout.write(JSON.stringify({ nonce:row.nonce,ok:true }) + '\n');
        done();
      } }) });
    proc.stdin.once('finish', () => { proc.exitCode = 0; proc.emit('close'); });
    if (args.includes('client')) client = proc;
    return proc;
  };
  const api = createAgentWorkbenches({
    zcc: { sdk: { projects: { list: async () => [{id: projectId, path:root, local:true}] } } },
    binding: async () => { if (!allow) throw Error('Revoked'); return { socket:'/fixed', title:'Agent', cwd:root }; },
    spawnChild: makeChild, executable: async name => '/usr/bin/' + name, prepare: prepareConfig,
    request: async (_e, op) => ({
      'session.snapshot': {}, 'workspace.create':{workspace:{ workspace_id:'w1',active_tab_id:'w1:t1' }},
      'layout.apply':{layout:{ root:{ pane_id:'w1:p1' } }},
      'pane.process_info':{process_info:{ shell_pid:invalidPid ? 101 : 100 }},
    })[op],
    env: {HOME:root}, idleMs: 20,
  });
  t.onTestFinished(async () => { await api.stop(); await rm(root,{recursive:true,force:true}); });
  const {viewId} = await api.start(input);
  client.stdout.write('x'.repeat(32767) + '😀done');
  const first = await api.read({viewId,cursor:0});
  assert.equal(first.text,'x'.repeat(32767));
  assert.equal((await api.read({viewId,cursor:first.cursor})).text,'😀done');
  // Trim between the two UTF-16 code units of this emoji.
  client.stdout.write('😀' + 'y'.repeat(262143));
  const clipped = await api.read({viewId,cursor:0});
  assert.equal(clipped.reset,true);
  assert.equal(clipped.text,'y'.repeat(32768));
  invalidPid = true;
  await assert.rejects(api.start(input), /ended/);
  allow = false;
  await assert.rejects(api.read({viewId,cursor:0}),/Revoked/);
  assert.equal(api.close({viewId}).ok, true);
  await delay(40);
});

test.each([
  ['server exited', /could not start its server/],
  ['snapshot refused', /permission denied/],
  ['missing workspace', /could not create the agent workspace/],
  ['missing pane', /could not create the agent pane/],
  ['no shell PID', /could not identify the agent relay process/],
  ['process lookup failed', /could not start the agent relay pane: lookup failed/],
])('rejects and cleans up agent startup when %s', async (failure, message) => {
  const root = await mkdtemp('/tmp/herdr-startup-');
  const input = { projectId: 'project', sessionId: 'agent', attachmentId: randomUUID(), cols: 80, rows: 24 };
  const children = [];
  let directory;
  let processLookups = 0;
  const api = createAgentWorkbenches({
    zcc: { sdk: { projects: { list: async () => [{ id: input.projectId, path: root, local: true }] } } },
    env: { HOME: root },
    binding: async () => ({ cwd: root, title: 'CLI agent', socket: join(root, 'pty.sock') }),
    executable: async name => name,
    spawnChild(_binary, args) {
      const server = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), pid: 123,
        exitCode: failure === 'server exited' ? 1 : null, signalCode: null,
      });
      server.stdin.once('finish', () => {
        server.exitCode = 0;
        server.stdout.end();
        server.emit('close');
      });
      children.push(args[3]);
      directory = args.at(-1);
      return server;
    },
    async request(_endpoint, method, params) {
      if (method === 'session.snapshot') {
        if (failure === 'snapshot refused') throw Error('permission denied');
        return {};
      }
      if (method === 'workspace.create') return failure === 'missing workspace' ? {} : { workspace: { workspace_id: 'w1' } };
      if (method === 'layout.apply') {
        assert.equal(params.workspace_id, 'w1');
        return failure === 'missing pane' ? {} : { layout: { root: { pane_id: 'w1:p1' } } };
      }
      assert.equal(method, 'pane.process_info');
      processLookups++;
      if (failure === 'process lookup failed') throw Error('lookup failed');
      return { process_info: {} };
    }
  });
  try {
    await assert.rejects(api.start(input), message);
    assert.deepEqual(children, ['server']);
    if (failure === 'no shell PID' || failure === 'process lookup failed') assert.equal(processLookups, 10);
    await assert.rejects(access(directory), { code: 'ENOENT' });
  } finally {
    await api.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('the agent config preserves native remaps and gives unbound buttons a private shortcut', async t => {
  const root = await mkdtemp('/tmp/herdr-native-keys-');
  t.onTestFinished(() => rm(root,{recursive:true,force:true}));
  const source = join(root,'user.toml'), target = join(root,'agent.toml');
  const original = '[keys]\nprefix = "f12"\nsplit_vertical = ""\nsplit_horizontal = "alt+e"\n';
  await writeFile(source,original);
  assert.deepEqual(await agentConfig(source,target), {splitRight:'\x1b[23;8~',splitBelow:'\x1be',toggleZoom:'\x1b[24~z'});
  assert.equal(await readFile(source,'utf8'),original);
  assert.match(await readFile(target,'utf8'),/ctrl\+alt\+shift\+f11/);
});
