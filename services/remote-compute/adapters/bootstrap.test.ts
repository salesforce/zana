import { scaleTimeout } from '../../../scripts/test-timeout-scale.mjs';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { readConnectEnrollment, readConnectHostAccess } from '../../../apps/host-daemon/src/connect-access.js';
import { bootstrapMachine, bootstrapSettings, shutdownMachine } from './bootstrap.js';
import type { MachineTransport } from './machine-transport.js';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const host = randomUUID();
  const project = randomUUID();
  const cwd = '/home/cloud/zana-projects/example/demo';
  const token = `zcde_${randomBytes(18).toString('base64url')}`;
  const credential = randomBytes(32).toString('base64url');
  const invitation = {
    hostId: host, serverId: randomUUID(), serverUrl: 'https://relay.invalid', accountUrl: 'https://account.invalid',
    code: Array(8).fill('ABCD').join('-'), enrollmentId: createHash('sha256').update(token).digest('hex'),
    expiresAt: Date.now() + 600_000, installCommand: 'never execute this'
  };
  const grant = {
    ...invitation, instanceId: randomUUID(), machineId: randomUUID(), credential, enrollToken: token
  };
  const registered = { id: project, hostId: host, path: cwd, quickAgent: false };
  const settings = { port: '9123', repository: 'example/demo', ref: 'main', agent: 'fixture', image: 'demo', relayHost: 'relay.invalid' };
  const target = { id: 'test', project: 'local', provider: 'modal', account: 'fixture', settings };
  const controller = new AbortController();
  const previous = { project, host };
  const base = 'http://127.0.0.1:9123';
  const api = `${base}/api/v1`;
  const requests: { url: string; body?: unknown }[] = [];
  const options = {
    connected: false, primary: false, archive: Buffer.from('fixture'), size: undefined as number | undefined,
    status: ['connected'], cwd, receipt: 'stopped', response: registered
  };
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error');
    expect(init.signal?.aborted).toBe(false);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, body });
    switch (url) {
      case `${base}/install/version`: return Response.json({ protocolVersion: 53 });
      case `${base}/install/zcc-host.tgz`: return new Response(new Uint8Array(options.archive), {
        headers: { 'content-length': String(options.size ?? options.archive.length) }
      });
      case `${api}/hosts/connect-code`: return Response.json(invitation);
      case 'https://account.invalid/api/connect/hosts/redeem': return Response.json(grant);
      case `${api}/hosts/enrollments/${invitation.enrollmentId}`: {
        const status = options.status.shift();
        options.connected = status === 'connected';
        return Response.json({ status });
      }
      case `${api}/hosts`: return Response.json([{ id: host, isPrimary: options.primary, status: options.connected ? 'connected' : 'disconnected' }]);
      case `${api}/projects`: return Response.json(body ? { project: options.response } : { projects: [registered] });
      default: throw new Error('Unexpected route');
    }
  });
  vi.stubGlobal('fetch', fetcher);
  const actions: string[] = [];
  const stdin: string[] = [];
  const exec = vi.fn<MachineTransport['exec']>(async (id, argv, input, signal) => {
    expect(signal.aborted).toBe(false);
    expect(id).toBe('sb-test');
    for (const secret of [token, credential, invitation.code, invitation.installCommand]) expect(argv.join(' ')).not.toContain(secret);
    const action = argv[5];
    actions.push(action);
    if (input) stdin.push(Buffer.from(input).toString());
    switch (action) {
      case 'prepare': return options.cwd;
      case 'install': return 'installed';
      case 'start': return 'started';
      case 'shutdown': return options.receipt;
      default: throw new Error('Unexpected command');
    }
  });
  const write = vi.fn<MachineTransport['write']>(async () => {});
  const transport: MachineTransport = {
    exec, write, create: vi.fn(), snapshot: vi.fn(), deleteSnapshot: vi.fn(), find: vi.fn(), inspect: vi.fn(), terminate: vi.fn(), preflight: vi.fn()
  };
  const input = { target, transport, resourceId: 'sb-test', signal: controller.signal };
  return { input, previous, cwd, exec, write, controller, actions, stdin, options, requests, invitation, grant, api };
}

it('installs the matching loopback bundle and uses only a host-scoped Connect grant on the machine', async () => {
  const test = fixture();
  test.options.status.unshift('enrolled');
  expect(await bootstrapMachine(test.input)).toEqual({ ...test.previous, cwd: test.cwd });
  expect(test.actions).toEqual(['prepare', 'install', 'start']);
  expect(test.write).toHaveBeenCalledWith('sb-test', '/dev/shm/zana-remote-host/host.tgz', new Uint8Array(test.options.archive), expect.anything());
  expect(test.exec.mock.calls[1][1].slice(-2)).toEqual([createHash('sha256').update(test.options.archive).digest('hex'), '53']);
  expect(test.stdin).toHaveLength(1);
  expect(JSON.parse(test.stdin[0])).toMatchObject({ credential: test.grant.credential, enrollToken: test.grant.enrollToken });
  expect(test.stdin[0]).not.toContain(test.invitation.code);
  expect(test.stdin[0]).not.toContain(test.invitation.accountUrl);
  expect(test.stdin[0]).not.toContain('127.0.0.1');
  expect(test.requests[2]).toEqual({ url: `${test.api}/hosts/connect-code`, body: { name: 'Cloud test' } });
  expect(test.requests[3].body).toEqual({ code: test.invitation.code, attemptSecret: expect.stringMatching(/^[\w-]{43}$/) });
  expect(test.requests.at(-1)).toEqual({ url: `${test.api}/projects`, body: { path: test.cwd, hostId: test.previous.host } });
});

it('repairs only the registered disconnected host and reuses the Project', async () => {
  const test = fixture();
  expect(await bootstrapMachine({ ...test.input, previous: test.previous, sourceToken: 'never-send-on-restore' })).toEqual({ ...test.previous, cwd: test.cwd });
  expect(test.exec.mock.calls[0][2]).toBeUndefined();
  expect(test.exec.mock.calls[0][1].at(-1)).toBe('resume');
  expect(test.requests.find(row => row.url.endsWith('/connect-code'))?.body).toEqual({ name: 'Cloud test', hostId: test.previous.host });
});

it.each(['connected', 'primary', 'different project'])('refuses repair before issuing a code: %s', async reason => {
  const test = fixture();
  test.options.connected = reason === 'connected';
  test.options.primary = reason === 'primary';
  if (reason === 'different project') test.previous.project = randomUUID();
  await expect(bootstrapMachine({ ...test.input, previous: test.previous })).rejects.toThrow('previous machine binding');
  expect(test.actions).toEqual(['prepare', 'shutdown']);
  expect(test.requests.some(row => row.url.endsWith('/connect-code'))).toBe(false);
});

it.each(['wrong host', 'wrong grant', 'expired', 'unsafe origin', 'offline', 'replaced grant relay', 'replaced invitation relay'])('refuses invalid enrollment: %s', async reason => {
  const test = fixture();
  if (reason === 'wrong host') test.grant.hostId = randomUUID();
  if (reason === 'wrong grant') test.grant.enrollToken = 'zcde_' + 'x'.repeat(24);
  if (reason === 'expired') test.invitation.expiresAt = Date.now() - 1;
  if (reason === 'unsafe origin') test.invitation.accountUrl = 'https://attacker.invalid@account.invalid';
  if (reason === 'offline') test.invitation.accountUrl = 'https://offline.invalid';
  if (reason === 'replaced grant relay') test.grant.serverUrl = 'https://wrong.invalid';
  if (reason === 'replaced invitation relay') test.invitation.serverUrl = test.grant.serverUrl = 'https://wrong.invalid';
  await expect(bootstrapMachine(test.input)).rejects.toThrow('Connect enrollment');
  expect(test.actions).toEqual(['prepare', 'install', 'shutdown']);
  expect(test.stdin).toHaveLength(0);
});

it.each([0, 1, 45, 33 * 1024 * 1024])('rejects an invalid or truncated bundle of declared size %d', async size => {
  const test = fixture();
  test.options.size = size;
  await expect(bootstrapMachine(test.input)).rejects.toThrow('daemon installation');
  expect(test.write).not.toHaveBeenCalled();
  expect(test.actions).toEqual(['prepare', 'shutdown']);
});

it.each(['expired', 'primary', 'other path', 'other host', 'other project'])('does not return an unsafe binding: %s', async reason => {
  const test = fixture();
  if (reason === 'expired') test.options.status = ['expired'];
  if (reason === 'primary') test.options.primary = true;
  if (reason === 'other path') test.options.response.path = '/other';
  if (reason === 'other host') test.options.response.hostId = randomUUID();
  if (reason === 'other project') test.options.response = { ...test.options.response, id: randomUUID() };
  await expect(bootstrapMachine({ ...test.input, previous: reason === 'other project' ? test.previous : undefined }))
    .rejects.toThrow(/daemon connection|Project registration/);
  expect(test.actions.at(-1)).toBe('shutdown');
});

it('cleans up with an independent deadline after cancellation and fails closed without shutdown proof', async () => {
  const test = fixture();
  test.write.mockImplementationOnce(async () => { test.controller.abort(); });
  await expect(bootstrapMachine(test.input)).rejects.toMatchObject({ name: 'AbortError' });
  expect(test.actions).toEqual(['prepare', 'shutdown']);
  test.options.receipt = '';
  await expect(shutdownMachine({ ...test.input, signal: AbortSignal.timeout(2000) })).rejects.toThrow('do not snapshot');
});

it.each(['fresh', 'never enrolled', 'restore'])('cleans up a failed Connect bootstrap conservatively: %s', async mode => {
  const test = fixture();
  const { host } = test.previous;
  const original = fetch;
  const deletions: string[] = [];
  const cleanup: string[] = [];
  test.options.status = ['expired', 'connected', mode === 'never enrolled' ? 'expired' : 'enrolled'];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (test.actions.at(-1) !== 'shutdown') return original(url, init);
    cleanup.push(url);
    if (init.method === 'DELETE') {
      deletions.push(url);
      return Response.json({ ok: true });
    }
    switch (url) {
      case `${test.api}/system/instance`: return Response.json({
        instanceId: test.grant.instanceId, connectMachines: true, sharedProductServices: false, projectSources: true
      });
      case `${test.api}/projects`: return Response.json({ projects: [] });
      case `${test.api}/hosts/${host}`: return Response.json({
        id: host, type: 'persistent', isPrimary: false, status: 'disconnected', homeDir: '/home/cloud', canRepairViaSsh: false
      });
      case `${test.api}/scheduler`: return Response.json({ tasks: [] });
      case `${test.api}/threads/history?archived=active&offset=0`: return Response.json({ rows: [] });
      case `${test.api}/hosts/${host}/performance`: return Response.json({
        hostId: host, connected: false, workload: { activeThreads: 0, terminals: 0, truncated: false }
      });
      default: return original(url, init);
    }
  });
  const failure = bootstrapMachine({ ...test.input, previous: mode === 'restore' ? test.previous : undefined });
  await expect(failure).rejects.toThrow(mode === 'never enrolled'
    ? `check Connect for unrevoked machine ${host}` : /failed during daemon connection$/);
  expect(test.actions.at(-1)).toBe('shutdown');
  expect(deletions).toEqual(mode === 'fresh' ? [`${test.api}/hosts/${host}`] : []);
  if (mode === 'restore') expect(cleanup).toEqual([]);
});

it('rejects invalid settings and noncanonical remote paths', async () => {
  const test = fixture();
  const schema = z.object(bootstrapSettings);
  for (const invalid of [{ port: '99999' }, { repository: 'https://evil.invalid/owner/repo' }, { ref: '--upload-pack' }, { ref: 'a/../b' }]) {
    expect(schema.safeParse({ ...test.input.target.settings, ...invalid }).success).toBe(false);
  }
  test.options.cwd = '/home/../elsewhere/zana-projects/example/demo';
  await expect(bootstrapMachine(test.input)).rejects.toThrow('Git checkout');
  expect(test.requests).toHaveLength(0);
});

it('sends a Git token only on prepare, clears the buffer, and never echoes failures', async () => {
  const test = fixture();
  const sourceToken = randomBytes(32).toString('hex');
  await bootstrapMachine({ ...test.input, sourceToken });
  expect(test.stdin[0]).toBe(sourceToken);
  expect(test.stdin.slice(1).join('')).not.toContain(sourceToken);
  expect(test.exec.mock.calls[0][2]?.every(byte => byte === 0)).toBe(true);
  expect(JSON.stringify([test.requests, test.exec.mock.calls, test.write.mock.calls])).not.toContain(sourceToken);
  test.exec.mockRejectedValueOnce(new Error(sourceToken));
  await expect(bootstrapMachine({ ...test.input, sourceToken })).rejects.toThrow(/^Cloud machine bootstrap failed during Git checkout$/);
  await expect(bootstrapMachine({ ...test.input, sourceToken: 'bad\ninput' })).rejects.toThrow('Git checkout');
});

const isolatedLinux = String.raw`
import fs from 'node:fs';
import subprocess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
const execute = subprocess.execFileSync;
subprocess.execFileSync = (bin, argv, options) => {
  if (bin === 'git' && argv.includes('fetch')) {
    const prefix = argv.slice(0, argv.indexOf('fetch'));
    if (!prefix.includes('http.followRedirects=false')) throw new Error();
    const credentials = execute('git', [...prefix, 'credential', 'fill'], {
      ...options, stdio: 'pipe', input: 'url=https://github.com/example/demo.git\n\n'
    });
    const password = credentials.match(/^password=(.+)$/m)?.[1];
    if (!password || createHash('sha256').update(password).digest('hex') !== process.env.DIGEST) throw new Error();
    if (JSON.stringify([argv, options.env]).includes(password)) throw new Error();
    argv = argv.map(arg => arg === 'origin' ? process.env.SOURCE : arg);
    options.env.GIT_ALLOW_PROTOCOL = 'file';
  }
  return execute(bin, argv, options);
};
fs.statfsSync = () => ({ type: 0x01021994 });
const read = fs.readFileSync;
let alive = true;
fs.readFileSync = (file, ...params) => {
  if (file === '/proc/424242/stat') return '424242 (node) ' + (alive ? 'S' : 'Z') + ' 0'.repeat(18) + ' 123';
  if (file === '/proc/424242/cmdline') return ['node', entry, 'join'].join('\0');
  return read(file, ...params);
};
process.kill = (pid, signal) => {
  if (pid !== 424242 || signal !== 'SIGTERM') throw new Error();
  alive = false;
};
subprocess.spawn = (bin, argv, options) => {
  if (bin !== process.execPath || argv[0] !== entry || argv[1] !== 'join' || argv.includes('--join-code') ||
      !options.detached || options.stdio !== 'ignore' || options.env.ZCC_DATA_DIR !== state) throw new Error();
  const child = Object.assign(new EventEmitter(), { pid: 424242, unref() {} });
  queueMicrotask(() => child.emit('spawn'));
  return child;
};
syncBuiltinESMExports();
`;

it.skipIf(process.platform === 'win32')('runs the helper with real Git, credential-cache, and tar, preserving a dirty checkout across shutdown', async () => {
  const test = fixture();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'zcb-')));
  const state = join(root, 'run');
  const source = join(root, 'source');
  const cwd = join(root, 'zana-projects/example/demo');
  const sourceToken = randomBytes(32).toString('hex');
  const env = {
    HOME: root, PATH: process.env.PATH, SOURCE: source, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    DIGEST: createHash('sha256').update(sourceToken).digest('hex')
  };
  try {
    mkdirSync(source);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: source, env, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(source, 'notes'), 'seed');
    git('add', 'notes');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial');
    test.input.target.settings.ref = git('rev-parse', 'HEAD');
    const files = ['package.json', 'join.mjs', 'zcc-provider-bridge-worker.mjs', 'zcc-pi-bridge.mjs', 'zcc-plugin-host-worker.mjs'];
    for (const file of files) writeFileSync(join(root, file), file === 'join.mjs'
      ? `process.exit(process.argv.slice(2).join(' ') === '--check-protocol 53' ? 0 : 1)` : '{}');
    test.options.archive = execFileSync('tar', ['-czf', '-', ...files], { cwd: root, env });
    test.options.response.path = cwd;
    test.write.mockImplementation(async (_id, _path, bytes) => { writeFileSync(join(state, 'host.tgz'), bytes); });
    test.exec.mockImplementation(async (_id, argv, input) => {
      const script = isolatedLinux + argv[3].replaceAll('/dev/shm/zana-remote-host', state);
      return execFileSync(process.execPath, [...argv.slice(1, 3), script, '--', argv[5], state, ...argv.slice(7)], {
        cwd: root, env, input, stdio: 'pipe', timeout: scaleTimeout(5000, process.env.ZANA_TEST_TIMEOUT_SCALE), encoding: 'utf8'
      });
    });
    const previous = await bootstrapMachine({ ...test.input, sourceToken });
    expect(previous.cwd).toBe(cwd);
    expect(readFileSync(join(cwd, 'notes'), 'utf8')).toBe('seed');
    expect(readFileSync(join(cwd, '.git/config'), 'utf8')).not.toContain(sourceToken);
    expect(existsSync(join(state, 'git.sock'))).toBe(false);
    expect(statSync(join(state, 'connect-access.json')).mode & 0o777).toBe(0o600);
    expect(readConnectHostAccess(state, test.grant.serverUrl)?.credential).toBe(test.grant.credential);
    expect(readConnectEnrollment(state, previous.host)).toBe(test.grant.enrollToken);
    writeFileSync(join(cwd, 'notes'), 'local changes');
    await shutdownMachine(test.input);
    expect(existsSync(state)).toBe(false);
    await shutdownMachine(test.input);
    await expect(bootstrapMachine(test.input)).rejects.toThrow('Git checkout');
    expect(existsSync(state)).toBe(false);
    await expect(bootstrapMachine({ ...test.input, previous, target: {
      ...test.input.target, settings: { ...test.input.target.settings, ref: 'unrelated' }
    } })).rejects.toThrow('Git checkout');
    test.options.connected = false;
    test.options.status.push('connected');
    expect(await bootstrapMachine({ ...test.input, previous, sourceToken })).toEqual(previous);
    expect(readFileSync(join(cwd, 'notes'), 'utf8')).toBe('local changes');
    writeFileSync(join(state, 'owner.json'), JSON.stringify({ pid: 424242, started: 'wrong' }));
    await expect(shutdownMachine(test.input)).rejects.toThrow('do not snapshot');
    expect(existsSync(state)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
