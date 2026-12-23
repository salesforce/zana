import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { installDevice, main } from './continuity-device.mjs';
import {
  callContinuityDevice,
  installContinuityDevice,
  standbyInstalled
} from '../plugins/bots/src/continuity-device.ts';
import host from '../plugins/bots/host.ts';

const cleanup = [];
const signal = () => AbortSignal.timeout(12000);
const secret = () => randomBytes(32).toString('base64url');
const hex = () => randomBytes(32).toString('hex');
const execute = promisify(execFile);
const sourceMode = { mode: 0o600 };
const controller = { op: 'inspect', sessionId: randomUUID(), runtime: 'controller' };
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function fixture(role = 'controller', url = 'https://coordinator.invalid/v1/continuity') {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'zcc-continuity-')));
  cleanup.push(() => rm(home, { force: true, recursive: true, maxRetries: 3 }));
  const owner = join(home, '.zcc-bot-owner');
  const daemon = role === 'controller' ? join(home, '.zcc') : join(owner, 'data');
  const project = join(home, 'checkout'),
    source = join(home, 'grant.json'),
    dir = join(home, '.zcc-continuity');
  const hostDir = join(daemon, 'plugins/bots/host-data');
  const device = {
    version: 1,
    url,
    assistantId: randomUUID(),
    deviceId: randomUUID(),
    role,
    key: secret(),
    token: secret()
  };
  const storage = join(dir, 'device.json');
  await mkdir(project);
  await writeFile(source, JSON.stringify(device), sourceMode);
  vi.stubEnv('HOME', home);
  vi.stubEnv('ZCC_DATA_DIR', join(home, '.zcc'));
  const install = async (p = project) => {
    const result = await installContinuityDevice(source, p);
    await mkdir(hostDir, { recursive: true, mode: 0o700 });
    return result;
  };
  const send = (body, cancel = signal()) =>
    callContinuityDevice({ ...controller, runtime: role, ...body }, hostDir, cancel);
  return { device, source, dir, storage, daemon, hostDir, home, project, install, send, owner };
}

async function service() {
  const calls = [];
  let handler = (req) => ({
    assistantId: req.assistantId,
    deviceId: req.deviceId,
    items: [],
    events: [],
    devices: [],
    snapshot: req.snapshot ?? null
  });
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    calls.push({ body, headers: req.headers, path: req.url });
    const answer = handler(body, res, calls);
    if (answer !== undefined) res.end(JSON.stringify(answer));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/v1/continuity';
  return {
    url,
    calls,
    respond: (fn) => {
      handler = fn;
    }
  };
}

describe.skipIf(!['darwin', 'linux'].includes(process.platform))('continuity device grants', () => {
  it('registers a single authenticated primary-only schema and rejects untrusted routing', async () => {
    const { install, send, hostDir, device, dir, storage } = await fixture();
    expect(await send({})).toEqual({ installed: false });
    await expect(send({ op: 'status' })).rejects.toThrow('could not confirm');
    const schema = host.contract.continuity.input['~standard'];
    expect(schema.validate(controller)).toEqual({ value: controller });
    for (const raw of [
      false,
      {},
      [],
      { ...controller, runtime: 'evil' },
      { ...controller, sessionId: 'bad' },
      { ...controller, op: 'constructor' },
      { ...controller, op: 'work', command: { op: 'claim', id: 'not-a-digest' } },
      { ...controller, op: 'work', command: { op: 'claim', id: hex(), extra: true } },
      ...['path', 'url', 'method', 'key', 'ownerId', 'deviceId', 'token', 'hostId', 'assistantId'].map((k) => ({
        ...controller,
        [k]: 'no'
      }))
    ]) {
      expect(schema.validate(raw).issues).toBeTruthy();
    }
    const descriptor = await install();
    expect(descriptor).toEqual({
      installed: true,
      role: 'controller',
      assistantId: device.assistantId,
      deviceId: device.deviceId,
      project: true
    });
    expect((await lstat(dir)).mode & 0o777).toBe(0o700);
    expect((await lstat(storage)).mode & 0o777).toBe(0o600);
    expect(await send({})).toEqual(descriptor);
    expect(await standbyInstalled()).toBe(false);
    expect(await send({ runtime: 'standby' })).toEqual({ installed: false });
    await expect(send({ runtime: 'standby', op: 'status' })).rejects.toThrow();
    const call = (dataDir, projectRoot = null) =>
      host.handlers.continuity(controller, {
        signal: signal(),
        experimental_paths: { projectRoot, dataDir, threadStorageRoot: 'irrelevant' }
      });
    expect(await call(hostDir)).toEqual(descriptor);
    expect(() => call(hostDir, '/other')).toThrow('primary');
    await expect(call(hostDir + '-replaced')).rejects.toThrow();
    await expect(send({}, AbortSignal.abort())).rejects.toThrow('could not confirm');
  });
  it('validates endpoint, source and protected installation directories without writing on a rejected grant', async () => {
    const { device, home, dir, source, project, install, send, storage } = await fixture();
    await expect(installDevice(['bad'])).rejects.toThrow('Usage');
    await expect(install('relative')).rejects.toThrow();
    await expect(install(home)).rejects.toThrow();
    for (const denied of [
      { assistantId: 'bad' },
      { deviceId: 'bad' },
      { role: 'other' },
      { version: 0 },
      { token: device.key },
      { token: 'bad' },
      { key: 'bad' },
      { extra: 'x' },
      ...[
        'ftp://unsafe/v1/continuity',
        'http://external.example/v1/continuity',
        'http://localhost/v1/continuity',
        'https://invalid/#x',
        'https://user:pass@host/v1/continuity',
        'https://host/v1/continuity?leak',
        'https://host/other'
      ].map((url) => ({ url }))
    ]) {
      await writeFile(source, JSON.stringify({ ...device, ...denied }), sourceMode);
      await expect(install()).rejects.toThrow();
    }
    await writeFile(source, JSON.stringify(device), sourceMode);
    await chmod(source, 0o644);
    await expect(install()).rejects.toThrow();
    await chmod(source, 0o600);
    const alias = join(home, 'alias');
    await symlink(source, alias);
    await expect(installContinuityDevice(alias)).rejects.toThrow();
    await symlink(project, dir);
    await expect(install()).rejects.toThrow();
    await rm(dir);
    await mkdir(dir, { mode: 0o755 });
    await chmod(dir, 0o755);
    await expect(install()).rejects.toThrow();
    await chmod(dir, 0o700);
    const winners = await Promise.allSettled([install(), install()]);
    expect(winners.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const prev = await readFile(storage);
    await expect(install()).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(storage)).toEqual(prev);
    await chmod(storage, 0o644);
    await expect(standbyInstalled()).rejects.toThrow('verify');
    await expect(send({})).rejects.toThrow('could not confirm');
    await chmod(storage, 0o600);
    await link(storage, join(home, 'hardlink'));
    await expect(send({})).rejects.toThrow();
  });
  it('checks out a single selected text file and refuses replaced, linked, sensitive or unbounded content', async () => {
    const { install, send, project, home } = await fixture();
    await install();
    await mkdir(join(project, 'reports'));
    const file = join(project, 'reports/Build 1.txt');
    await writeFile(file, 'Checked.');
    const get = (path) => send({ op: 'read', path });
    expect(await get('reports/Build 1.txt')).toEqual({ text: 'Checked.' });
    await symlink(file, join(project, 'linked.md'));
    await symlink(join(project, 'reports'), join(project, 'alias'));
    await writeFile(join(project, 'oversize.log'), '🙂'.repeat(4097));
    await writeFile(join(project, 'binary.json'), Buffer.from([0xff, 0xff]));
    await writeFile(join(project, 'unsafe.md'), 'sensitive password: not-a-real-password');
    await writeFile(join(project, 'private-key.json'), 'demo');
    await writeFile(join(project, '.config.json'), 'hidden');
    await writeFile(join(project, 'file.js'), 'test');
    await writeFile(join(project, 'zero.txt'), 'a\0b');
    await link(join(home, 'grant.json'), join(project, 'linked.json'));
    for (const raw of [
      null,
      12,
      {},
      'alias/Build 1.txt',
      'linked.md',
      'linked.json',
      '../grant.json',
      '/etc/passwd',
      '.config.json',
      'file.js',
      'oversize.log',
      'binary.json',
      'unsafe.md',
      'private-key.json',
      'zero.txt',
      'reports/../x.txt',
      'a\\b.txt'
    ]) {
      await expect(get(raw)).rejects.toThrow('could not confirm');
    }
    await rename(project, project + '-old');
    await mkdir(project);
    await writeFile(join(project, 'report.md'), 'incorrect');
    await expect(get('report.md')).rejects.toThrow();
    await expect(send({ op: 'beat', ready: true, revision: 0 })).rejects.toThrow();
  });
  it('routes only its configured standby owner and rejects the wrong Project and changed owner', async () => {
    const { owner, install, send, project, daemon } = await fixture('standby');
    await expect(install()).rejects.toThrow();
    await mkdir(owner, { mode: 0o700 });
    const { dev, ino } = await lstat(project);
    const installed = { ownerId: randomUUID(), projects: [{ path: project, dev, ino }] };
    await writeFile(join(owner, 'installation.json'), JSON.stringify(installed), sourceMode);
    const other = join(owner, 'other');
    await mkdir(other);
    await expect(install(other)).rejects.toThrow();
    expect(await install()).toMatchObject({ role: 'standby', project: true });
    expect(await standbyInstalled()).toBe(true);
    await expect(send({})).rejects.toThrow();
    await writeFile(join(owner, 'projects.json'), JSON.stringify({ [project]: 'authorized' }), sourceMode);
    expect(await send({})).toMatchObject({ projectId: 'authorized' });
    await expect(send({ op: 'activate', snapshot: 'no' })).rejects.toThrow();
    await expect(send({ op: 'releaseLocal', epoch: 2, revision: 1 })).rejects.toThrow();
    await writeFile(
      join(owner, 'installation.json'),
      JSON.stringify({ ...installed, ownerId: randomUUID() }),
      sourceMode
    );
    await expect(send({})).rejects.toThrow();
    await rename(daemon, daemon + '-old');
    await mkdir(daemon);
    await expect(standbyInstalled()).rejects.toThrow();
  });
  it('rotates only a matching controller token and retains its prior identity, Project and file security', async () => {
    const { source, device, project, storage, send, hostDir } = await fixture();
    const info = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const install = ['install', '--file', source, '--project', project];
      expect(await main(install)).toBe(0);
      await mkdir(hostDir, { recursive: true, mode: 0o700 });
      expect(await main(install)).toBe(1);
      const rotate = ['rotate', '--file', source];
      expect(await main(rotate)).toBe(1);
      const token = secret();
      for (const invalid of [
        { key: secret() },
        { role: 'standby' },
        { assistantId: randomUUID() },
        { deviceId: randomUUID() },
        { url: 'https://elsewhere.invalid/v1/continuity' }
      ]) {
        await writeFile(source, JSON.stringify({ ...device, token, ...invalid }));
        await expect(installDevice(rotate)).rejects.toThrow();
      }
      expect(JSON.parse(await readFile(storage, 'utf8')).token).toBe(device.token);
      await writeFile(source, JSON.stringify({ ...device, token }));
      expect(await main(rotate)).toBe(0);
      expect(JSON.parse(await readFile(storage, 'utf8'))).toMatchObject({ token, project: { path: project } });
      expect((await lstat(storage)).mode & 0o777).toBe(0o600);
      expect(await send({})).toMatchObject({ installed: true, project: true });
      expect(JSON.stringify([info.mock.calls, err.mock.calls])).not.toContain(token);
    } finally {
      info.mockRestore();
      err.mockRestore();
    }
  });
  it('runs the operator installer with isolated HOME and prints no secret or absolute path', async () => {
    const { home, source, device } = await fixture();
    const env = { HOME: home, PATH: process.env.PATH, LANG: 'en_US.UTF-8' };
    const start = () =>
      execute(process.execPath, [resolve('scripts/continuity-device.mjs'), 'install', '--file', source], { env });
    const out = await start();
    expect(JSON.parse(out.stdout)).toMatchObject({ installed: true, project: false });
    for (const fragment of [device.token, device.key, device.url, home])
      expect(out.stdout).not.toContain(fragment);
    await expect(start()).rejects.toThrow('left unchanged');
    await expect(installDevice(['install', '--file', source, '--project', ''])).rejects.toThrow();
  });
  it('persists the freeze before dispatch, survives a lost acknowledgement and rotation, and verifies retirement before local release', async () => {
    const api = await service();
    const { device, install, send, dir, source, hostDir } = await fixture('controller', api.url);
    await install();
    const path = join(dir, 'activation.json');
    let observed;
    api.respond((req, res) => {
      // Check at HTTP admission, before the client sees a response.
      observed = JSON.parse(readFileSync(path, 'utf8'));
      res.destroy();
    });
    await expect(send({ op: 'activate', snapshot: 'private checkpoint' })).rejects.toThrow('could not confirm');
    expect(observed).toEqual({ version: 1, assistantId: device.assistantId, deviceId: device.deviceId });
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    expect(await send({})).toMatchObject({ installed: true, frozen: true });
    vi.resetModules();
    const restored = await import('../plugins/bots/src/continuity-device.ts');
    expect(await restored.callContinuityDevice(controller, hostDir, signal())).toMatchObject({ frozen: true });
    await writeFile(source, JSON.stringify({ ...device, token: secret() }));
    await installDevice(['rotate', '--file', source]);
    expect(await send({})).toMatchObject({ frozen: true });
    const retired = {
      assistantId: device.assistantId,
      deviceId: device.deviceId,
      devices: [],
      events: [],
      items: [],
      snapshot: null,
      activated: false,
      active: false,
      ownerId: null,
      epoch: 8,
      revision: 2,
      retired: true
    };
    const release = { op: 'releaseLocal', epoch: 8, revision: 2 };
    api.respond(() => retired);
    await send({ op: 'retire', epoch: 7, revision: 2 });
    expect(await send({})).toMatchObject({ frozen: true });
    for (const patch of [
      { retired: false },
      { activated: true },
      { active: true },
      { ownerId: randomUUID() },
      { assistantId: randomUUID() },
      { deviceId: randomUUID() },
      { epoch: 9 },
      { revision: 1 }
    ]) {
      api.respond(() => ({ ...retired, ...patch }));
      await expect(send(release)).rejects.toThrow();
      expect(await send({})).toMatchObject({ frozen: true });
    }
    api.respond(() => retired);
    await expect(send({ ...release, revision: -1 })).rejects.toThrow();
    expect(await send(release)).toEqual({ released: true });
    await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await send(release)).toEqual({ released: true });
    expect((await send({})).frozen).toBeUndefined();
    expect(api.calls.slice(2).every((c) => c.body.op === 'status')).toBe(true);
  });
  it('never reports an orphaned, replaced or unsafe activation marker as an unfrozen device', async () => {
    const api = await service();
    const { device, source, dir, storage, send, install } = await fixture('controller', api.url);
    await install();
    await send({ op: 'activate', snapshot: 'ready' });
    await send({ op: 'activate', snapshot: 'retry' });
    const marker = join(dir, 'activation.json');
    await chmod(marker, 0o644);
    await expect(send({})).rejects.toThrow();
    await chmod(marker, 0o600);
    await writeFile(marker, JSON.stringify({ version: 1, assistantId: randomUUID(), deviceId: device.deviceId }));
    await expect(send({})).rejects.toThrow();
    await expect(send({ op: 'activate', snapshot: 'another' })).rejects.toThrow();
    expect(api.calls).toHaveLength(2);
    await rm(marker);
    await symlink(source, marker);
    await expect(send({})).rejects.toThrow();
    await rm(marker);
    await send({ op: 'activate', snapshot: 'again' });
    await rm(storage);
    await expect(send({})).rejects.toThrow();
    await writeFile(source, JSON.stringify({ ...device, deviceId: randomUUID() }));
    await expect(install()).rejects.toThrow();
    await expect(lstat(storage)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('encrypts every payload with unique randomness and rejects swapped fields, ids, and modified ciphertext', async () => {
    const api = await service();
    const { device, send, install } = await fixture('controller', api.url);
    await install();
    const snapshot = '{"history":"private transcript"}';
    for (const op of ['activate', 'checkpoint', 'profile']) {
      const reply = await send(op === 'activate' ? { op, snapshot } : { op, epoch: 1, revision: 1, snapshot });
      expect(reply.snapshot).toBe(snapshot);
    }
    expect(new Set(api.calls.map((r) => r.body.snapshot)).size).toBe(3);
    await send({ op: 'ack', epoch: 1, ids: [hex()] });
    await expect(send({ op: 'ack', epoch: 1, ids: ['invalid'] })).rejects.toThrow();
    await expect(send({ op: 'ack', epoch: 1, ids: Array(65).fill(hex()) })).rejects.toThrow();
    const item = { op: 'enqueue', kind: 'message', id: hex(), digest: hex(), payload: 'private message' };
    const response = (req, field = {}) => ({
      assistantId: req.assistantId,
      deviceId: req.deviceId,
      snapshot: null,
      items: [],
      events: [],
      devices: [],
      ...field
    });
    let captured;
    api.respond((req) => {
      if (req.command.op === 'enqueue') {
        const { op, ...row } = req.command;
        captured = row;
      } else captured = { ...captured, result: req.command.result };
      return response(req, { items: [captured], item: captured });
    });
    const queued = await send({ op: 'work', epoch: 1, command: item });
    expect(queued.item.payload).toBe('private message');
    const finished = await send({
      op: 'work',
      epoch: 1,
      command: { op: 'complete', id: item.id, receipt: 'done', result: 'private result' }
    });
    expect(finished.items[0]).toMatchObject({ payload: 'private message', result: 'private result' });
    for (const call of api.calls) {
      expect(call.path).toBe('/v1/continuity');
      expect(call.headers.authorization).toBe('Bearer ' + device.token);
      expect(call.body).toMatchObject({ assistantId: device.assistantId, deviceId: device.deviceId });
      expect(call.body.runtime).toBeUndefined();
      const wire = JSON.stringify(call.body);
      for (const value of [device.key, device.token, 'private transcript', 'private message', 'private result'])
        expect(wire).not.toContain(value);
    }
    for (const patch of [
      { id: hex() },
      { extra: 'dropped' },
      { payload: captured.result },
      { payload: 'plaintext' },
      { payload: 'v1.abc' },
      { payload: 'v1.' + Buffer.from(captured.payload.slice(3), 'base64url').subarray(0, -1).toString('base64url') },
      { payload: captured.payload.slice(0, 7) + 'ffff' + captured.payload.slice(11) }
    ]) {
      api.respond((req) => response(req, { items: [{ ...captured, ...patch }] }));
      await expect(send({ op: 'status' })).rejects.toThrow('could not confirm');
    }
    for (const patch of [
      { events: [device.token] },
      { snapshot: captured.result },
      { items: [{}] },
      { assistantId: randomUUID() },
      { devices: Array(4) },
      { unknown: true }
    ]) {
      api.respond((req) => response(req, patch));
      await expect(send({ op: 'status' })).rejects.toThrow('could not confirm');
    }
    await expect(send({ op: 'activate', snapshot: 'x'.repeat(810000) })).rejects.toThrow();
    await expect(
      send({ op: 'work', epoch: 1, command: { ...item, payload: 'x'.repeat(50000) } })
    ).rejects.toThrow();
  });
  it('does not follow redirects or echo server text and exposes only whitelisted conflict codes', async () => {
    const api = await service();
    const { install, send, device } = await fixture('controller', api.url);
    await install();
    api.respond((_, res) => {
      res.writeHead(302, { Location: '/other' }).end();
    });
    await expect(send({ op: 'status' })).rejects.toThrow('could not confirm');
    expect(api.calls).toHaveLength(1);
    for (const status of [401, 403, 409, 500]) {
      api.respond((_, res) => {
        res.statusCode = status;
        return { error: 'caller ' + device.token };
      });
      await expect(send({ op: 'status' })).rejects.toThrow('could not confirm');
    }
    api.respond((_, res) => {
      res.statusCode = 409;
      return { error: 'work_rejected' };
    });
    await expect(send({ op: 'status' })).rejects.toThrow('continuity: work_rejected');
    api.respond((_, res) => {
      res.statusCode = 409;
      return { error: 'x'.repeat(2000) };
    });
    await expect(send({ op: 'status' })).rejects.toThrow('could not confirm');
    api.respond((_, res) => {
      res.statusCode = 409;
      res.write('x'.repeat(2000));
      res.end();
    });
    await expect(send({ op: 'status' })).rejects.toThrow('could not confirm');
  });
});
