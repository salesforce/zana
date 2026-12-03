import assert from 'node:assert/strict';
import { test as unixTest } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkbench, findExecutable } from './workbench.mjs';
import { herdrRequest } from './herdr-socket.mjs';

// Herdr's server uses Unix-domain sockets and POSIX terminal permissions.
const test = unixTest.skipIf(process.platform === 'win32');

test('repairs partial SF Pi starters without replacing surviving processes, including ambiguous replies', { timeout: 25_000 }, async t => {
  const privateTrial = JSON.parse(await readFile(new URL('./trial.json', import.meta.url), 'utf8').catch(() => '{}'));
  let binary;
  try { binary = await findExecutable('herdr', process.env.HERDR_E2E_BIN || privateTrial.binary); }
  catch { t.skip('Set HERDR_E2E_BIN to verify recovery against a native Herdr server.'); return; }

  const base = await mkdtemp('/tmp/herdr-recovery-');
  t.onTestFinished(() => rm(base, { recursive: true, force: true }));
  const env = { HOME: base, XDG_CONFIG_HOME: join(base, 'cfg'), XDG_DATA_HOME: join(base, 'data'),
    XDG_STATE_HOME: join(base, 'state'), XDG_RUNTIME_DIR: base, PATH: '/usr/bin:/bin', SHELL: '/bin/sh', TERM: 'xterm-256color' };
  await mkdir(join(env.XDG_CONFIG_HOME, 'herdr'), { recursive: true });
  await writeFile(join(env.XDG_CONFIG_HOME, 'herdr/config.toml'),
    'onboarding=false\n[terminal]\ndefault_shell="/bin/sh"\nshell_mode="non_login"\n[update]\nversion_check=false\nmanifest_check=false\n[remote]\nmanage_ssh_config=false\n');
  const executable = join(base, 'pi fixture');
  await writeFile(executable, '#!/bin/sh\nprintf "started\\n" >> "$HOME/pi-starts"\nexec /bin/sh\n', { mode: 0o700 });
  const projectId = randomUUID();
  const records = new Map();
  const zcc = { sdk: { projects: { list: async () => [{ id: projectId, path: base, name: 'Recovery project', local: true }] } },
    storage: { kv: { get: async key => records.get(key), set: async (key, value) => records.set(key, value) } } };
  let loseReply;
  const work = createWorkbench({ zcc, env, executable: async name => name === 'pi' ? executable : binary, retryDelay: 25,
    request: async (endpoint, method, params) => {
      const result = await herdrRequest(endpoint, method, params);
      if (method === loseReply) { loseReply = undefined; throw new Error('The native action completed but its reply was lost.'); }
      return result;
    } });
  const endpoint = await work.resolveProject(projectId);
  const proc = spawn(binary, ['--session', endpoint.name, 'server'], { cwd: base, env, stdio: 'ignore' });
  const stopped = once(proc, 'exit');
  t.onTestFinished(async () => { if (proc.exitCode === null && proc.signalCode === null) proc.kill(); await stopped; });
  const finish = preset => work.finish({ projectId, preset });
  const list = () => work.overview({ projectId });
  const native = (method, params) => herdrRequest(endpoint, method, params);
  const key = 'starter.' + projectId;

  async function expectStarts(expected) {
    const file = join(base, 'pi-starts');
    let count = 0;
    for (let i = 0; i < 100; i++) {
      const log = await readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      count = log.split('\n').filter(Boolean).length;
      if (count >= expected) break;
      await delay(30);
    }
    assert.equal(count, expected);
  }

  await finish('pi-shell');
  await expectStarts(1);
  const original = await list();
  const pi = original.panes.find(p => p.label === 'SF Pi');
  const shell = original.panes.find(p => p.label === 'Shell');
  const tabId = pi.tabId;
  assert.deepEqual(records.get(key), { tabId, piTerminalId: pi.terminalId, terminalId: shell.terminalId });

  records.set(key, { tabId, terminalId: shell.terminalId }); // Older plugin record.
  await native('pane.rename', { pane_id: shell.id, label: 'My running shell' });
  const { pane: extra } = await native('pane.split', { target_pane_id: shell.id, direction: 'down', focus: true });
  await native('pane.close', { pane_id: pi.id });
  await finish('shell'); // Visiting or attaching to a workbench must respect closed panes.
  assert.equal((await list()).panes.some(p => p.label === 'SF Pi'), false);

  loseReply = 'layout.apply';
  await assert.rejects(finish('pi-shell'), /reply was lost/);
  const staged = (await list()).panes.filter(p => p.label === 'SF Pi');
  assert.equal(staged.length, 1);
  await native('pane.rename', { pane_id: staged[0].id, label: 'User changed this tab' });
  await assert.rejects(finish('pi-shell'), /recovery tab was changed/);
  await native('pane.rename', { pane_id: staged[0].id, label: 'SF Pi' });
  await native('pane.zoom', { pane_id: shell.id, mode: 'on' });
  loseReply = 'pane.move';
  await assert.rejects(finish('pi-shell'), /reply was lost/);
  await Promise.all([finish('pi-shell'), finish('pi-shell')]);
  const repaired = await list();
  assert.equal(repaired.tabs.length, original.tabs.length);
  assert.equal(repaired.panes.find(p => p.label === 'SF Pi')?.terminalId, staged[0].terminalId);
  assert.equal(repaired.panes.find(p => p.id === shell.id)?.label, 'My running shell');
  assert.equal(repaired.panes.find(p => p.id === extra.pane_id)?.terminalId, extra.terminal_id);
  assert.deepEqual(records.get(key), { tabId, piTerminalId: staged[0].terminalId, terminalId: shell.terminalId });

  await native('pane.rename', { pane_id: staged[0].id, label: 'My agent' });
  await native('pane.close', { pane_id: shell.id });
  await finish('pi-shell');
  const second = await list();
  const secondShell = second.panes.find(p => p.label === 'Shell' && p.tabId === tabId);
  assert.ok(secondShell);
  assert.notEqual(secondShell.terminalId, shell.terminalId);
  assert.equal(second.panes.find(p => p.label === 'My agent')?.terminalId, staged[0].terminalId);
  assert.equal(second.panes.find(p => p.id === extra.pane_id)?.terminalId, extra.terminal_id);
  assert.equal(second.tabs.length, original.tabs.length);

  // The new Pi process writes its own marker from an argv-launched executable
  // with a space in its path. Repeated repairs must never launch an extra copy.
  await expectStarts(2);
});
