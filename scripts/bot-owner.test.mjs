import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { listenTurnCheck } from './bot-owner/turn-check.mjs';
import { once } from 'node:events';
import {
  authorizeProject,
  callOwner,
  OWNER_LIMIT,
  packet,
  readInstallation,
  requestOwner,
  validateOwnerRequest
} from '../plugins/bots/src/owner-transport.ts';
import host from '../plugins/bots/host.ts';
import {
  claimOwner,
  entry,
  fetchProduct,
  install,
  listenBroker,
  ownerBroker,
  ownerEnvironment,
  registerProjects,
  stagePlugins,
  writeAtomic
} from './bot-owner/runtime.mjs';
import { checkManager, manage, startupFile } from './bot-owner/startup.mjs';

const execute = promisify(execFile);
const command = { action: 'sync', ownerId: 'owner', linkId: 'link', generation: '6', botInstanceId: 'bot' };
const empty = { ownerId: 'owner', startup: 'manual', node: process.execPath, entry, port: 10103 };
const roots = [];
const disposable = async () => {
  const root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'zbo-')));
  roots.push(root);
  const project = join(root, 'project');
  await mkdir(project);
  const { dev, ino } = await stat(project);
  return {
    root,
    project,
    dir: join(root, '.zcc-bot-owner'),
    config: { ...empty, projects: [{ path: project, dev, ino }] }
  };
};
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 3 })));
});

it('registers the two fixed host operations with strict envelopes and no caller-supplied authority', async () => {
  expect(host.experimental_apiVersion).toBe(1);
  expect(Object.keys(host.handlers)).toEqual(['owner', 'continuity']);
  const schema = host.contract.owner.input['~standard'];
  expect(schema.validate(command)).toEqual({ value: command });
  for (const action of ['enable', 'configure', 'disable', 'sync', 'task', 'run', 'threads', 'thread']) {
    expect(validateOwnerRequest({ ...command, action }).action).toBe(action);
  }
  for (const action of ['relaunch', 'status']) expect(validateOwnerRequest({ action }).action).toBe(action);
  for (const value of [
    null,
    [],
    123,
    {},
    { action: 'quit' },
    { action: 'stop' },
    { action: 'run' },
    { action: 'status', ownerId: 2 },
    { ...command, authority: 'invented' },
    { ...command, projectRoot: '/tmp' },
    { ...command, linkId: '../../bad' },
    { ...command, botInstanceId: null },
    { ...command, generation: '-1' },
    { ...command, generation: 1 },
    { ...command, ownerId: undefined }
  ]) {
    expect(schema.validate(value).issues).toBeTruthy();
  }
  expect(host.contract.owner.output['~standard'].validate(1)).toEqual({ value: 1 });
  await expect(
    host.handlers.owner({ action: 'status' }, { experimental_paths: { projectRoot: null } })
  ).rejects.toThrow('registered Project');
  expect(() => packet('x'.repeat(OWNER_LIMIT))).toThrow('too large');
});

describe.skipIf(process.platform === 'win32')('private owner', () => {
  it('requires private regular installation files, refuses symlinked identities and validates physical checkout identity', async () => {
    const { root, dir, config, project } = await disposable();
    vi.stubEnv('HOME', root);
    expect(await callOwner(project, { action: 'status' })).toMatchObject({ status: 'uninstalled' });
    await expect(callOwner(project, command)).rejects.toThrow('unavailable');
    await mkdir(dir, { mode: 0o700 });
    expect(await readInstallation(dir)).toBeNull();
    const file = join(dir, 'installation.json');
    await writeAtomic(file, JSON.stringify(config));
    expect(await readInstallation(dir)).toEqual(config);
    await expect(callOwner(project, { action: 'relaunch', ownerId: 'other' })).rejects.toThrow('changed');
    await expect(callOwner(project, command)).rejects.toThrow('unavailable');
    expect(await callOwner(project, { action: 'status' })).toMatchObject({ ownerId: 'owner', status: 'stopped' });
    await expect(authorizeProject(config, dir)).rejects.toThrow('authorized');
    await rename(project, project + '-old');
    await mkdir(project);
    await expect(authorizeProject(config, project)).rejects.toThrow('authorized');
    await rm(project, { recursive: true });
    await symlink(project + '-old', project);
    await expect(authorizeProject(config, project)).rejects.toThrow('authorized');
    await chmod(file, 0o644);
    await expect(readInstallation(dir)).rejects.toThrow('unavailable');
    await rm(file);
    await symlink('/dev/null', file);
    await expect(readInstallation(dir)).rejects.toThrow('unavailable');
    await rm(file);
    await writeAtomic(file, '{}');
    await expect(readInstallation(dir)).rejects.toThrow('unavailable');
    await writeAtomic(file, JSON.stringify({ ...config, entry: '/tmp/unknown.mjs' }));
    await expect(readInstallation(dir)).rejects.toThrow('unavailable');
    await chmod(dir, 0o755);
    await expect(readInstallation(dir)).rejects.toThrow('unavailable');
  });

  it('binds registered Projects on the primary and refuses changes before dispatch, even when disabling', async () => {
    const { root, project, config } = await disposable();
    const projectFile = join(root, 'projects.json');
    const row = { id: 'owner-project', path: project, hostId: 'machine' };
    let projects = [];
    const api = vi.fn(async (path, args) => {
      if (path === 'projects' && args) {
        projects = [row];
        return { project: row };
      }
      if (path === 'projects') return { projects };
      if (path === 'hosts') return [{ id: 'machine', isPrimary: true, status: 'connected' }];
      if (args.method === 'list') return { value: [] };
      if (args.method === 'catalog') return { value: { providers: [{ id: 'codex' }, { id: 'bad/id' }] } };
      return { value: { version: 3 } };
    });
    const registered = await registerProjects(config, api, 'machine', projectFile);
    const broker = ownerBroker({ config, api, registered, authority: 'secret-fixture', hostId: 'machine' });
    expect(await broker({ projectRoot: project, input: { ...command, action: 'status' } })).toMatchObject({
      status: 'ready',
      ownerId: 'owner',
      providerIds: ['codex']
    });
    for (const action of ['enable', 'configure']) {
      const change = (payload) => broker({ projectRoot: project, input: { ...command, action, payload } });
      await expect(change({ checkout: root, routines: [] })).rejects.toThrow('checkout');
      await expect(change({ routines: [{ topicId: 't', kind: 'agent' }] })).rejects.toThrow('topic checkout');
      await expect(
        change({ routines: [{ topicId: 't', execution: { checkout: root, providerId: 'codex' } }] })
      ).rejects.toThrow('topic checkout');
      await expect(
        change({ routines: [{ topicId: 't', execution: { checkout: project, providerId: 'offline' } }] })
      ).rejects.toThrow('provider');
      await expect(change({ providerId: 'absent', routines: [] })).rejects.toThrow('provider');
      await expect(
        change({
          checkout: project,
          providerId: 'codex',
          routines: [
            { topicId: 't', execution: { checkout: project, providerId: 'codex' } },
            { topicId: 't2', kind: 'reminder' }
          ]
        })
      ).resolves.toEqual({ version: 3 });
    }
    expect(api.mock.calls.filter(([, args]) => args?.method === 'catalog')).toHaveLength(1);
    expect(await broker({ projectRoot: project, input: command })).toEqual({ version: 3 });
    expect(api).toHaveBeenLastCalledWith('plugin-apps/bots/rpc', {
      method: 'ownerCommand',
      args: { ...command, authority: 'secret-fixture', projectId: row.id }
    });
    await expect(broker({ projectRoot: project, input: { ...command, ownerId: 'wrong' } })).rejects.toThrow('Stale');
    await expect(broker({ projectRoot: root, input: command })).rejects.toThrow('authorized');
    for (const replacement of [
      { ...row, hostId: 'foreign' },
      { ...row, id: 'replaced' },
      { ...row, path: root },
      { ...row, remote: { host: 'remote' } }
    ]) {
      projects = [replacement];
      await expect(broker({ projectRoot: project, input: { ...command, action: 'disable' } })).rejects.toThrow(
        'changed'
      );
      await expect(registerProjects(config, api, 'machine', projectFile)).rejects.toThrow();
    }
    projects = [row];
    const fake = async (path) => (path === 'projects' ? { projects } : { value: 'secret-fixture' });
    const unsafe = ownerBroker({ config, api: fake, registered, authority: 'secret-fixture', hostId: 'machine' });
    await expect(unsafe({ projectRoot: project, input: command })).rejects.toThrow('Invalid owner response');
    await expect(unsafe({ projectRoot: project, input: { ...command, action: 'status' } })).rejects.toThrow();
  });

  it('serializes startup, recovers abandoned leases, caps socket messages and never trusts caller paths', async () => {
    const { root, config, project, dir } = await disposable();
    vi.stubEnv('HOME', root);
    await mkdir(dir, { mode: 0o700 });
    await writeAtomic(join(dir, 'installation.json'), JSON.stringify(config));
    const lease = join(dir, 'running.lock');
    await mkdir(lease);
    await utimes(lease, 1, 1);
    const unlock = await claimOwner(dir);
    const path = join(dir, 'ctl');
    await writeFile(path, 'other');
    await expect(listenBroker(path, vi.fn(), vi.fn(), config)).rejects.toThrow('Unexpected');
    await rm(path);
    const handler = vi.fn(async ({ input }) => {
      if (input.action === 'thread') throw Error('internal secret');
      return { count: 1 };
    });
    const stopped = vi.fn();
    const close = await listenBroker(path, handler, stopped, config);
    try {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      await expect(claimOwner(dir)).rejects.toMatchObject({ code: 'ELOCKED' });
      expect(await host.handlers.owner(command, { experimental_paths: { projectRoot: project } })).toEqual({
        count: 1
      });
      expect(handler).toHaveBeenCalledWith({ projectRoot: project, input: command });
      expect(await callOwner(project, { action: 'relaunch' })).toEqual({ count: 1 });
      await expect(callOwner(project, { ...command, action: 'thread' })).rejects.toThrow('declined');
      await expect(callOwner(project, { ...command, payload: 'z'.repeat(OWNER_LIMIT) })).rejects.toThrow('too large');
      await expect(requestOwner(dir, {}, AbortSignal.abort())).rejects.toThrow();
      expect(await requestOwner(dir, { operator: 'stop' }, AbortSignal.timeout(1500))).toMatchObject({
        status: 'stopped'
      });
      await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce());
    } finally {
      await close();
      await unlock();
    }
  });

  it('rejects malformed, oversized and stalled socket replies', async () => {
    const { dir } = await disposable();
    await mkdir(dir);
    for (const answer of ['invalid\n', 'x'.repeat(OWNER_LIMIT + 1), '']) {
      const server = createServer((socket) => {
        socket.on('error', () => {});
        socket.resume();
        if (answer) socket.write(answer);
      });
      server.listen(join(dir, 'ctl'));
      await once(server, 'listening');
      try {
        await expect(requestOwner(dir, { operator: 'status' }, AbortSignal.timeout(400))).rejects.toThrow(
          'unavailable'
        );
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    }
  });

  it('uses bounded, no-redirect HTTP and keeps the supervisor separate from any desktop', async () => {
    const env = ownerEnvironment({ ...empty, testOnly: false });
    expect(env.ZCC_SERVER_URL).toBe('http://127.0.0.1:10103');
    expect(env).not.toHaveProperty('ZCC_SESSION_TOKEN');
    expect(env).not.toHaveProperty('ZCC_PRIVATE_PRODUCT_TOKEN');
    expect(env).not.toHaveProperty('ZCC_FAKE_PROVIDER');
    expect(ownerEnvironment({ ...empty, testOnly: true }).ZCC_FAKE_PROVIDER).toBe('1');
    await expect(stagePlugins({ providers: ['unsupported'] }, 'test')).rejects.toThrow('provider');
    const mock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(new Response(null, { status: 302 }))
      .mockResolvedValueOnce(new Response('x'.repeat(OWNER_LIMIT + 1)));
    vi.stubGlobal('fetch', mock);
    expect(await fetchProduct(10000, 'health', undefined, 'server-test-token')).toEqual({ ok: true });
    expect(mock).toHaveBeenCalledWith(
      'http://127.0.0.1:10000/api/v1/health',
      expect.objectContaining({
        redirect: 'error',
        headers: expect.objectContaining({ 'x-zcc-private-token': 'server-test-token' })
      })
    );
    await expect(fetchProduct(10000, 'projects', {})).rejects.toThrow('could not complete');
    await expect(fetchProduct(10000, 'projects')).rejects.toThrow('too large');
  });

  it('refuses untrusted install roots before touching any user data', async () => {
    for (const projects of [[], ['relative'], ['/'], [dirname(entry)], [process.env.HOME]]) {
      await expect(install({ projects })).rejects.toThrow();
    }
    await expect(install({ projects: ['/missing'], selected: ['unknown'] })).rejects.toThrow('supported');
    await expect(install({ projects: ['/missing'], startup: 'cron' })).rejects.toThrow('startup');
  });

  it('renders opt-in managers with literal paths and controls them without reinstalling', async () => {
    const { root } = await disposable();
    const linux = { ...empty, entry: '/home/user/Sales %x $Y "quoted"/scripts/bot-owner.mjs', startup: 'systemd' };
    const mac = { ...empty, entry: '/Users/Dev/Work & <ships>/scripts/bot-owner.mjs', startup: 'launchd' };
    expect(startupFile(linux, root).text).toContain('Sales %%x $$Y \\"quoted\\"');
    expect(startupFile(mac, root).text).toContain('Work &amp; &lt;ships&gt;');
    expect(() => startupFile({ ...linux, entry: 'bad\npath' })).toThrow();
    expect(() => startupFile({ ...linux, startup: 'other' })).toThrow();
    vi.stubEnv('HOME', root);
    const exec = vi.fn(async () => ({ stdout: '' }));
    await expect(checkManager(linux, vi.fn().mockRejectedValue(Error()), root)).rejects.toThrow('unavailable');
    for (const c of [linux, mac]) {
      await expect(manage(c, '--version', exec, root)).rejects.toThrow('Unsupported service operation');
      await checkManager(c, exec, root);
      await manage(c, 'install', exec, root);
      await expect(checkManager(c, exec, root)).rejects.toThrow('already exists');
      await expect(manage(c, 'install', exec, root)).rejects.toThrow('already exists');
      await manage(c, 'start', exec, root);
      await manage(c, 'stop', exec, root);
      expect(await readFile(startupFile(c, root).path, 'utf8')).toContain('serve');
    }
    for (const [executable, args, options] of exec.mock.calls) {
      expect(['/usr/bin/systemctl', '/bin/launchctl']).toContain(executable);
      expect(Array.isArray(args)).toBe(true);
      expect(options.shell).toBe(false);
    }
    expect(exec.mock.calls.map(([, args]) => args.join(' ')).join('\n')).toContain('--user enable --now');
    expect(exec.mock.calls.map(([, args]) => args.join(' ')).join('\n')).toContain('kickstart gui/');
    await manage(mac, 'start', vi.fn().mockRejectedValueOnce(Error()).mockResolvedValueOnce({}), root);
    await writeFile(startupFile(mac, root).path, 'replacement');
    await expect(manage(mac, 'start', exec, root)).rejects.toThrow('changed');
  });

  it('starts an isolated real owner, rejects unauthorized Projects and relaunches against the same state', async () => {
    const { root, dir, project } = await disposable();
    const env = { HOME: root, ZCC_E2E_HOME: root, ZCC_FAKE_PROVIDER: '1', PATH: process.env.PATH, LANG: 'en_US.UTF-8' };
    const cli = async (...args) =>
      JSON.parse((await execute(process.execPath, [entry, ...args], { env, timeout: 125000 })).stdout);
    vi.stubEnv('HOME', root);
    expect(await cli('status')).toMatchObject({ status: 'uninstalled' });
    const initial = await cli('install', '--project', project);
    expect(initial).toMatchObject({ status: 'stopped', startup: 'manual' });
    await expect(cli('install', '--project', project)).rejects.toThrow('already installed');
    try {
      const ready = await cli('start');
      expect(ready).toEqual({ ...initial, status: 'ready' });
      const installed = await readInstallation(dir);
      const endpoint = 'http://127.0.0.1:' + installed.port + '/api/v1/';
      expect((await fetch(endpoint + 'projects')).status).toBe(403);
      expect(
        (
          await fetch(endpoint + 'plugin-apps/bots/rpc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ method: 'list', args: {} })
          })
        ).status
      ).toBe(403);
      expect(await cli('relaunch')).toEqual(ready);
      expect(await callOwner(project, { action: 'status' })).toMatchObject({
        ...ready,
        providerIds: expect.arrayContaining(['fake'])
      });
      await expect(callOwner(root, { action: 'status' })).rejects.toThrow('authorized');
      const link = { ownerId: ready.ownerId, botInstanceId: randomUUID(), generation: '1', linkId: randomUUID() };
      const use = (action, payload = {}) => callOwner(project, { ...link, action, payload });
      const configuration = {
        name: 'Remote Scout',
        revision: 1,
        providerId: 'fake',
        personality: 'Monitor releases.',
        routines: []
      };
      const binding = await use('enable', configuration);
      expect(binding).toMatchObject({ ownerId: ready.ownerId, active: true, botInstanceId: link.botInstanceId });
      await expect(callOwner(project, { ...link, action: 'sync', linkId: randomUUID() })).rejects.toThrow('declined');
      await expect(callOwner(project, { ...link, action: 'sync', generation: '2' })).rejects.toThrow('declined');
      const before = await readFile(join(dir, 'projects.json'), 'utf8');
      await cli('stop');
      expect(await cli('status')).toEqual(initial);
      expect(await callOwner(project, { action: 'relaunch', ownerId: ready.ownerId })).toMatchObject(ready);
      expect(await readFile(join(dir, 'projects.json'), 'utf8')).toBe(before);
      expect(await use('sync')).toEqual(binding);
      const post = { requestId: randomUUID(), message: 'Test the private service after restart' };
      const task = await use('task', post);
      expect(await use('task', post)).toEqual(task);
      await vi.waitFor(
        async () => {
          const history = await use('threads', { limit: 10 });
          expect(history.rows.filter((row) => row.threadId === task.threadId)).toMatchObject([
            { kind: 'topic', status: 'idle' }
          ]);
        },
        { timeout: 20000, interval: 250 }
      );
      expect(await use('configure', { ...configuration, revision: 2 })).toMatchObject({ active: true, revision: 2 });
      expect(await use('disable')).toMatchObject({ active: false });
      await expect(use('sync')).rejects.toThrow('declined');
      expect(await stat(join(dir, 'data', 'zcc.sqlite'))).toBeTruthy();
    } finally {
      await cli('stop');
      expect(await stat(join(dir, 'plugins', 'bots', 'src', 'owner-authority.ts')).catch(() => null)).toBeNull();
    }
  }, 180000);
});

it('a dropped supervisor IPC stops the child and escalates only after the grace period', async () => {
  const { watchParent } = await import('./bot-owner/watch-parent.mjs');
  const child = { pid: 55, send: vi.fn(), once: vi.fn(), kill: vi.fn(), exit: vi.fn() };
  vi.useFakeTimers();
  try {
    watchParent({});
    watchParent(child);
    expect(child.once).toHaveBeenCalledWith('disconnect', expect.any(Function));
    child.once.mock.calls[0][1]();
    expect(child.kill).toHaveBeenCalledWith(55, 'SIGTERM');
    expect(child.exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10000);
    expect(child.exit).toHaveBeenCalledWith(1);
  } finally {
    vi.useRealTimers();
  }
});

it.skipIf(process.platform === 'win32')(
  'controls the supervisor in a fresh HOME, blocks duplicate starts and keeps all capabilities private',
  async () => {
    const { root, dir, project } = await disposable();
    vi.stubEnv('HOME', root);
    vi.stubEnv('ZCC_E2E_HOME', root);
    vi.stubEnv('ZCC_FAKE_PROVIDER', '1');
    vi.resetModules();
    const { ownerDirectory } = await import('../plugins/bots/src/owner-transport.ts');
    expect(ownerDirectory()).toBe(dir);
    const { main } = await import('./bot-owner.mjs');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const last = () => JSON.parse(log.mock.calls.at(-1)[0]);
    let serving;
    try {
      await expect(main(['invalid'])).rejects.toThrow('Usage');
      await expect(main(['install', '--project', project, '--startup', 'cron'])).rejects.toThrow('service manager');
      await expect(main(['start'])).rejects.toThrow('install');
      await main(['status']);
      expect(last().status).toBe('uninstalled');
      await main(['install', '--project', project]);
      const id = last().ownerId;
      await expect(main(['install', '--project', project])).rejects.toThrow('already installed');
      await main(['status']);
      expect(last().status).toBe('stopped');
      serving = main(['serve']);
      const waitForReady = async () => {
        await vi.waitFor(
          async () => {
            await main(['status']);
            expect(last().status).toBe('ready');
          },
          { timeout: 90000, interval: 300 }
        );
      };
      await Promise.race([
        waitForReady(),
        serving.then(() => {
          throw Error('Stopped during launch');
        })
      ]);
      const staged = join(dir, 'plugins', 'bots', 'src', 'owner-authority.ts');
      expect((await stat(staged)).mode & 0o777).toBe(0o600);
      expect(await readFile(staged, 'utf8')).toContain('ownerCheckUrl: string | undefined = "http://127.0.0.1:');
      const authority = (await readFile(staged, 'utf8')).match(/"([a-f0-9]{64})"/)?.[1];
      expect(authority).toBeTruthy();
      expect(JSON.stringify(log.mock.calls)).not.toContain(authority);
      await expect(main(['serve'])).rejects.toMatchObject({ code: 'ELOCKED' });
      await main(['relaunch']);
      expect(last().ownerId).toBe(id);
      await main(['stop']);
      await serving;
      expect(last().status).toBe('stopped');
      expect(await readFile(join(dir, 'last-stop.json'), 'utf8')).not.toContain(authority);
      expect(await readFile(join(dir, 'projects.json'), 'utf8')).toContain(project);
      expect(await stat(join(root, '.zcc')).catch(() => null)).toBeNull();
      serving = undefined;
      await main(['start']);
      expect(last()).toMatchObject({ ownerId: id, status: 'ready' });
      expect(await readFile(staged, 'utf8')).not.toContain(authority);
    } finally {
      await main(['stop']).catch(() => {});
      await serving?.catch(() => {});
      log.mockRestore();
    }
  },
  210000
);

it.skipIf(process.platform === 'win32')(
  'gates each scheduled turn on the exact authorized physical checkout, daemon and readiness',
  async () => {
    const { project, config } = await disposable();
    const owner = { authority: 'owner-check-fixture', projectId: 'registered', hostId: 'primary' };
    const hosts = [{ id: 'primary', status: 'connected', isPrimary: true }];
    const projects = [{ id: owner.projectId, hostId: owner.hostId, path: project }];
    const api = vi.fn(async (path) => (path === 'projects' ? { projects } : hosts));
    const gate = await listenTurnCheck(config, owner.authority, api);
    const send = async (body, method = 'POST', url = gate.url) => {
      const r = await fetch(url, {
        method,
        body: method === 'GET' ? undefined : JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' }
      });
      expect(await r.text()).toBe('');
      return r.status;
    };
    try {
      expect(await send(owner)).toBe(403);
      gate.ready(new Map([[project, owner.projectId]]), owner.hostId);
      for (const value of [
        null,
        'bad',
        {},
        { ...owner, projectRoot: project },
        { ...owner, authority: 'bad' },
        { ...owner, hostId: 'wrong' },
        { ...owner, projectId: 'other' },
        { ...owner, authority: 'x'.repeat(2000) }
      ]) {
        expect(await send(value)).toBe(403);
      }
      expect(await send(owner, 'GET')).toBe(403);
      expect(await send(owner, 'POST', gate.url + '?unexpected')).toBe(403);
      expect(api).not.toHaveBeenCalled();
      expect(await send(owner)).toBe(204);
      hosts[0].status = 'disconnected';
      expect(await send(owner)).toBe(403);
      hosts[0].status = 'connected';
      projects[0].hostId = 'other';
      expect(await send(owner)).toBe(403);
      projects[0].hostId = owner.hostId;
      api.mockRejectedValueOnce(Error('not connected'));
      expect(await send(owner)).toBe(403);
      await rename(project, project + '-retired');
      await mkdir(project);
      expect(await send(owner)).toBe(403);
    } finally {
      await gate.close();
    }
    await expect(send(owner)).rejects.toThrow();
  }
);

it('consumes the supervisor marker on boot without passing it on to grandchildren', async () => {
  vi.resetModules();
  vi.stubEnv('ZCC_BOT_OWNER_CHILD', '1');
  const onDisconnect = vi.spyOn(process, 'once');
  try {
    await import('./bot-owner/watch-parent.mjs');
    expect(process.env.ZCC_BOT_OWNER_CHILD).toBeUndefined();
    if (process.send) expect(onDisconnect).toHaveBeenCalledWith('disconnect', expect.any(Function));
  } finally {
    for (const [event, listener] of onDisconnect.mock.calls) {
      if (event === 'disconnect') process.off(event, listener);
    }
    onDisconnect.mockRestore();
  }
});

it.skipIf(!['darwin', 'linux'].includes(process.platform))(
  'preflights the requested startup manager and uses that manager for install, relaunch and stop',
  async () => {
    const { root, dir, project } = await disposable();
    vi.stubEnv('HOME', root);
    vi.stubEnv('ZCC_E2E_HOME', root);
    vi.resetModules();
    const startup = process.platform === 'linux' ? 'systemd' : 'launchd';
    const check = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(undefined);
    let ready;
    const manage = vi.fn(async (config, op) => {
      ready = op === 'stop' ? undefined : { ownerId: config.ownerId, status: 'ready', startup };
    });
    vi.doMock('./bot-owner/startup.mjs', () => ({ manage, checkManager: check }));
    vi.doMock('../plugins/bots/src/owner-transport.ts', async (original) => ({
      ...(await original()),
      requestOwner: async () => ready
    }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { main } = await import('./bot-owner.mjs');
      const args = ['install', '--project', project, '--startup', startup];
      await expect(main(args)).rejects.toThrow('unavailable');
      expect(await readInstallation(dir)).toBeNull();
      await main(args);
      const installed = await readInstallation(dir);
      expect(ready).toMatchObject({ ownerId: installed.ownerId, startup });
      await main(['stop']);
      await main(['relaunch']);
      expect(manage.mock.calls.map(([, action]) => action)).toEqual(['install', 'stop', 'start']);
      ready = { ...ready, ownerId: randomUUID() };
      await expect(main(['start'])).rejects.toThrow('identity changed');
    } finally {
      log.mockRestore();
      vi.doUnmock('./bot-owner/startup.mjs');
      vi.doUnmock('../plugins/bots/src/owner-transport.ts');
      vi.resetModules();
    }
  }
);
