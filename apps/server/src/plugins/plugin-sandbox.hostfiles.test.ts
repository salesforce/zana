import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { planPluginWorkerLaunch, probeBwrap, resolveSandboxGrants, SANDBOX_EXEC, SECCOMP_FD, workerRuntimeReadRoots } from './plugin-sandbox.js';

// zana-google-connector's real declaration, run under the real backend: Seatbelt on macOS, bubblewrap on Linux with usable user namespaces.
const declared = JSON.parse(readFileSync(new URL('../../../../plugins/zana-google-connector/package.json', import.meta.url), 'utf8')).zcc.sandbox;
const backend = process.platform === 'darwin' && existsSync(SANDBOX_EXEC) ? 'seatbelt' : process.platform === 'linux' && probeBwrap().ok ? 'bwrap' : null;
const roots: string[] = [];
afterAll(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// On macOS CI (and Linux CI that sets ZCC_REQUIRE_PLUGIN_SANDBOX=1) a missing backend is a failure, never a skip.
const required = Boolean(process.env.CI) && (process.platform === 'darwin' || process.env.ZCC_REQUIRE_PLUGIN_SANDBOX === '1');

it('declares a real grant, not an exception, with no net and a host service for the loopback call', () => {
  expect(declared.exception).toBeUndefined();
  expect(declared.net).toBeUndefined();
  expect(declared.netHosts).toBeUndefined();
  expect(declared.hostFiles).toEqual([{ name: 'desktop-bridge', file: 'google-calendar-desktop.json', keys: ['port', 'token'] }]);
  expect(declared.hostServices).toMatchObject([{ name: 'calendar', hostFile: 'desktop-bridge', portKey: 'port', tokenKey: 'token' }]);
  expect(declared.fs).toBeUndefined();
});

it('has a sandbox backend where CI requires one', () => {
  if (required) expect(backend, 'no usable Seatbelt or bubblewrap backend').not.toBeNull();
});

it(`the connector worker cannot reach the loopback bridge or read the token file (${backend})`, async (context) => {
  if (!backend) return context.skip();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hostfiles-sandbox-'))); roots.push(root);
  const home = join(root, 'home'); const zcc = join(home, '.zcc'); const hostDir = join(zcc, 'plugin-host-files');
  const pluginRoot = join(root, 'plugin'); const dataDir = join(root, 'data');
  for (const dir of [hostDir, pluginRoot, dataDir]) mkdirSync(dir, { recursive: true });
  const secret = join(hostDir, 'google-calendar-desktop.json');
  writeFileSync(secret, JSON.stringify({ port: 1, token: 'x'.repeat(43) }));
  const grants = resolveSandboxGrants(declared, { homeDir: home, denyReadRoots: [zcc] });
  expect(grants.dropped).toEqual([]);
  expect(grants.readRoots.filter((entry) => entry.startsWith(zcc))).toEqual([]);
  let connections = 0;
  const listener = createServer((socket) => { connections += 1; socket.end('ok'); }).listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => listener.once('listening', resolve));
  const port = (listener.address() as { port: number }).port;
  const entry = join(pluginRoot, 'worker.js');
  writeFileSync(entry, `const fs=require('fs');const net=require('net');let read='allowed';try{fs.readFileSync(${JSON.stringify(secret)},'utf8')}catch(e){read=e.code}
const c=net.connect(${port},'127.0.0.1');c.on('data',()=>{console.log(JSON.stringify({read,net:'ok'}));c.destroy()});c.on('error',e=>console.log(JSON.stringify({read,net:e.code||'error'})));setTimeout(()=>{console.log(JSON.stringify({read,net:'timeout'}));process.exit(0)},5000)`);
  try {
    const plan = planPluginWorkerLaunch({
      enforce: true, execPath: process.execPath, execArgv: [], entry, entryArgs: [],
      spec: { pluginRoot, dataDir, homeDir: home, denyReadRoots: [zcc], grants },
      resolveReadRoots: () => workerRuntimeReadRoots(entry, [])
    });
    const stdio: Array<'ignore' | 'pipe' | number> = ['ignore', 'pipe', 'pipe'];
    if (plan.seccomp) {
      const file = join(root, 'seccomp.bpf');
      writeFileSync(file, plan.seccomp);
      while (stdio.length < SECCOMP_FD) stdio.push('ignore');
      stdio[SECCOMP_FD] = openSync(file, 'r');
    }
    // Async: the loopback listener lives in this process, so a blocking spawn would starve it.
    const run = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(plan.command, plan.args, { stdio: stdio as never, timeout: 30_000 });
      let stdout = '', stderr = '';
      child.stdout!.on('data', (chunk) => { stdout += chunk; });
      child.stderr!.on('data', (chunk) => { stderr += chunk; });
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout.trim().split('\n').at(-1)!);
    expect(result.net).not.toBe('ok');
    expect(connections).toBe(0);
    expect(['EPERM', 'ENOENT', 'EACCES']).toContain(result.read);
  } finally { listener.close(); }
}, 60000);
