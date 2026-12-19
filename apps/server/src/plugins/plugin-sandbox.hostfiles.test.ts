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

it('declares a real grant, not an exception', () => {
  expect(declared.exception).toBeUndefined();
  expect(declared).toMatchObject({ net: true, hostFiles: [{ name: 'desktop-bridge', keys: ['port', 'token'] }] });
  expect(declared.fs).toBeUndefined();
});

it(`the connector grant cannot read the Zana data directory but can reach the loopback bridge (${backend})`, async (context) => {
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
  const listener = createServer((socket) => socket.end('ok')).listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => listener.once('listening', resolve));
  const port = (listener.address() as { port: number }).port;
  const entry = join(pluginRoot, 'worker.js');
  writeFileSync(entry, `const fs=require('fs');const net=require('net');let read='allowed';try{fs.readFileSync(${JSON.stringify(secret)},'utf8')}catch(e){read=e.code}
const c=net.connect(${port},'127.0.0.1');c.on('data',()=>{console.log(JSON.stringify({read,net:'ok'}));c.destroy()});c.on('error',e=>console.log(JSON.stringify({read,net:e.code})))`);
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
    expect(result.net).toBe('ok');
    expect(['EPERM', 'ENOENT', 'EACCES']).toContain(result.read);
  } finally { listener.close(); }
}, 60000);
