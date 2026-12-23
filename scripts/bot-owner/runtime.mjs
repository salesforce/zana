import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, dirname, basename, relative, isAbsolute, sep } from 'node:path';
import { chmod, cp, lstat, mkdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import lockfile from 'proper-lockfile';
import { standbyInstalled } from '../../plugins/bots/src/continuity-device.ts';
import { listenTurnCheck } from './turn-check.mjs';
import {
  authorizeProject,
  ownerDirectory,
  packet,
  readPacket,
  readInstallation,
  requestOwner,
  validateOwnerRequest,
  OWNER_LIMIT
} from '../../plugins/bots/src/owner-transport.ts';

export const entry = fileURLToPath(new URL('../bot-owner.mjs', import.meta.url));
const root = dirname(dirname(entry));
const dir = ownerDirectory();
const data = join(dir, 'data');
const bundle = join(dir, 'plugins');
export const providers = {
  codex: ['provider-codex', 'harness-codex'],
  'claude-code': ['provider-claude-code', 'harness-claude'],
  acp: ['provider-acp', 'harness-cursor', 'harness-opencode', 'harness-mastracode'],
  pi: ['provider-pi', 'harness-pi']
};
const exists = (path) =>
  lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
const contains = (parent, child) => {
  const p = relative(parent, child);
  return p === '' || (p !== '..' && !p.startsWith('..' + sep) && !isAbsolute(p));
};
export async function writeAtomic(path, text) {
  const next = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(next, text, { mode: 0o600, flag: 'wx' });
    await rename(next, path);
  } finally {
    await rm(next, { force: true });
  }
}

async function freePort(port = 0) {
  const server = createServer();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const selected = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return selected;
}

export async function install({ projects, selected = ['codex'], startup = 'manual' }) {
  if (
    !projects.length ||
    projects.length > 32 ||
    !selected.length ||
    selected.some((p) => !Object.hasOwn(providers, p))
  ) {
    throw new Error('Choose 1–32 absolute Project directories and a supported provider.');
  }
  if (!['manual', 'systemd', 'launchd'].includes(startup)) throw new Error('Invalid startup mode.');
  const approved = [];
  const home = await realpath(homedir());
  const privateDir = join(home, '.zcc-bot-owner');
  for (const name of projects) {
    if (!isAbsolute(name)) throw new Error('An absolute Project path is required.');
    const path = await realpath(name);
    const info = await stat(path);
    if (
      !info.isDirectory() ||
      contains(path, root) ||
      contains(root, path) ||
      contains(privateDir, path) ||
      contains(path, privateDir) ||
      contains(path, home) ||
      approved.some((p) => p.path === path)
    ) {
      throw new Error('Use a distinct Project outside the trusted installation and owner data.');
    }
    approved.push({ path, dev: info.dev, ino: info.ino });
  }
  if (Buffer.byteLength(join(dir, 'ctl')) > 102)
    throw new Error('The home directory is too long for the owner socket.');
  await mkdir(dir, { mode: 0o700, recursive: true });
  // readInstallation also checks ownership, mode, and symlinks before any writes.
  if (await readInstallation(dir))
    throw new Error('A bot owner is already installed. Existing enrollment was left intact.');
  const unlock = await lockfile.lock(dir, { realpath: false, lockfilePath: join(dir, 'install.lock') });
  try {
    if (await readInstallation(dir)) throw new Error('A bot owner is already installed.');
    const config = {
      ownerId: randomUUID(),
      startup,
      projects: approved,
      providers: [...new Set(selected)],
      port: await freePort(),
      node: await realpath(process.execPath),
      entry: await realpath(entry),
      // Only fixture launches can request this at installation time. No environment inputs can switch an installed owner.
      testOnly: Boolean(process.env.ZCC_E2E_HOME === homedir() && process.env.ZCC_FAKE_PROVIDER === '1')
    };
    const json = JSON.stringify(config);
    if (Buffer.byteLength(json) > 65536) throw new Error('Project configuration is too large.');
    await writeAtomic(join(dir, 'installation.json'), json);
    return config;
  } finally {
    await unlock();
  }
}

export async function stagePlugins(config, authority, checkUrl) {
  if (!Array.isArray(config.providers) || config.providers.some((p) => !Object.hasOwn(providers, p)))
    throw new Error('Invalid provider selection.');
  const selected = ['bots', 'memory', ...(config.testOnly ? [] : config.providers.flatMap((p) => providers[p]))];
  const stage = join(dir, 'staging');
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { mode: 0o700 });
  for (const id of new Set(selected)) {
    const src = join(root, 'plugins', id),
      dest = join(stage, id);
    if ((await realpath(src)) !== src) throw new Error('A bundled plugin is not part of the trusted installation.');
    await cp(src, dest, {
      recursive: true,
      filter: (path) =>
        !['.git', 'node_modules', '.cache', 'coverage'].includes(basename(path)) &&
        !(id === 'bots' && ['server.mjs', 'server.meta.json', 'owner-authority.ts'].includes(basename(path)))
    });
    const modules = join(src, 'node_modules');
    if (await exists(modules)) await symlink(modules, join(dest, 'node_modules'), 'dir');
  }
  // Only an explicitly enrolled standby needs its own local daemon broker.
  // Ordinary remote bots still work without a compiled Bots host artifact.
  const manifest = join(stage, 'bots', 'package.json');
  const pkg = JSON.parse(await readFile(manifest, 'utf8'));
  if (!(await standbyInstalled())) delete pkg.zcc.host;
  await writeAtomic(manifest, JSON.stringify(pkg));
  await writeAtomic(
    join(stage, 'bots', 'src', 'owner-authority.ts'),
    'export const ownerAuthority: string | undefined = ' +
      JSON.stringify(authority) +
      ';\n' +
      'export const ownerCheckUrl: string | undefined = ' +
      JSON.stringify(checkUrl) +
      ';\n'
  );
  await rm(bundle, { recursive: true, force: true });
  await rename(stage, bundle);
  return selected;
}

export function ownerEnvironment(config) {
  const home = homedir();
  return {
    HOME: home,
    USERPROFILE: home,
    LANG: 'en_US.UTF-8',
    SHELL: process.env.SHELL || '/bin/sh',
    PATH: [
      dirname(config.node),
      join(home, '.local/bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin'
    ].join(':'),
    ZCC_DATA_DIR: data,
    ZCC_CENTER_DIR: data,
    ZCC_EXTENSIONS_DIR: join(data, 'extensions'),
    ZCC_SERVER_PORT: String(config.port),
    ZCC_SERVER_URL: 'http://127.0.0.1:' + config.port,
    ZCC_SKIP_DESKTOP: '1',
    ZCC_BUNDLED_PLUGINS_DIR: bundle,
    ZCC_OFFICIAL_MARKETPLACE_URL: 'off',
    ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off',
    ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off',
    ZCC_SKIP_PLUGIN_NPM: '1',
    npm_config_offline: 'true',
    GIT_TERMINAL_PROMPT: '0',
    BROWSER: 'none',
    ...(config.testOnly && {
      ZCC_FAKE_PROVIDER: '1',
      ZCC_FAKE_PERMISSION_MODES: 'all',
      ZCC_E2E: '1',
      ZCC_E2E_HOME: home
    })
  };
}

export async function fetchProduct(port, path, body, productToken, signal) {
  const response = await fetch('http://127.0.0.1:' + port + '/api/v1/' + path, {
    signal: signal ?? AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', 'x-zcc-private-token': productToken },
    redirect: 'error',
    ...(body !== undefined && {
      method: 'POST',
      body: JSON.stringify(body)
    })
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('The bot owner could not complete the requested operation.');
  }
  const chunks = [];
  let n = 0;
  for await (const bytes of response.body) {
    if ((n += bytes.length) > OWNER_LIMIT) throw new Error('Owner response too large.');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function eventually(check, failed, timeout = 60000) {
  const end = Date.now() + timeout;
  do {
    if (failed()) throw new Error('A bot service process stopped during startup.');
    try {
      const ok = await check();
      if (ok) return ok;
    } catch {
      /* startup race */
    }
    await sleep(250);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for the remote Bots API.');
}

export function status(config, state = 'ready') {
  return { ownerId: config.ownerId, status: state, startup: config.startup };
}

const projectFile = join(dir, 'projects.json');
export async function registerProjects(config, api, hostId, path = projectFile) {
  const saved = (await exists(path)) ? JSON.parse(await readFile(path, 'utf8')) : {};
  const registered = new Map();
  for (const project of config.projects) {
    await authorizeProject(config, project.path);
    const rows = (await api('projects')).projects;
    const current = rows.find((p) => p.path === project.path);
    if (saved[project.path] && saved[project.path] !== current?.id)
      throw new Error('The installed Project identity changed.');
    const target = current ?? (await api('projects', { path: project.path })).project;
    if (!target?.id || target.path !== project.path || target.remote || (target.hostId && target.hostId !== hostId)) {
      throw new Error('The owner has an invalid Project binding.');
    }
    registered.set(project.path, target.id);
  }
  await writeAtomic(path, JSON.stringify(Object.fromEntries(registered)));
  return registered;
}

export function ownerBroker({ config, api, authority, registered, hostId }) {
  // Native provider probes can be expensive. Coalesce calls per authorized
  // checkout, but never cache failed probes or skip a fresh ownership check.
  const catalogs = new Map();
  async function availableProviders(projectId) {
    const previous = catalogs.get(projectId);
    if (previous && previous.expires > Date.now()) return previous.ids;
    const ids = api('plugin-apps/bots/rpc', { method: 'catalog', args: { projectId } }).then(({ value }) => {
      if (!Array.isArray(value?.providers)) throw new Error('The bot provider catalogue is unavailable.');
      return value.providers
        .map((row) => row.id)
        .filter((id) => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(id))
        .slice(0, 64);
    });
    catalogs.set(projectId, { ids, expires: Date.now() + 30000 });
    try {
      return await ids;
    } catch (error) {
      if (catalogs.get(projectId)?.ids === ids) catalogs.delete(projectId);
      throw error;
    }
  }
  return async ({ projectRoot, input }) => {
    const command = validateOwnerRequest(input);
    if (command.ownerId !== config.ownerId) throw new Error('Stale bot owner.');
    await authorizeProject(config, projectRoot);
    const projectId = registered.get(projectRoot);
    const project = (await api('projects')).projects.find((p) => p.id === projectId);
    if (
      !projectId ||
      !project ||
      project.path !== projectRoot ||
      project.remote ||
      (project.hostId && project.hostId !== hostId)
    ) {
      throw new Error('The registered Project changed.');
    }
    if (command.action === 'status' || command.action === 'relaunch') {
      if (!(await api('hosts')).some((h) => h.id === hostId && h.isPrimary && h.status === 'connected'))
        throw new Error('Daemon unavailable.');
      if (!Array.isArray((await api('plugin-apps/bots/rpc', { method: 'list', args: {} })).value))
        throw new Error('Bot RPC unavailable.');
      return { ...status(config), providerIds: await availableProviders(projectId) };
    }
    if (command.action === 'enable' || command.action === 'configure') {
      const settings = command.payload;
      if (!Array.isArray(settings?.routines) || (settings.checkout !== undefined && settings.checkout !== projectRoot))
        throw new Error('Invalid bot checkout.');
      const requested = new Set(settings.providerId === undefined ? [] : [settings.providerId]);
      for (const routine of settings.routines) {
        if (routine?.topicId !== undefined && (routine.kind === undefined || routine.kind === 'agent')) {
          if (routine.execution?.checkout !== projectRoot) throw new Error('Invalid topic checkout.');
          requested.add(routine.execution.providerId);
        }
      }
      if (requested.size) {
        const available = await availableProviders(projectId);
        if ([...requested].some((id) => !available.includes(id)))
          throw new Error('The selected bot provider is unavailable.');
      }
    }
    const result = await api('plugin-apps/bots/rpc', {
      method: 'ownerCommand',
      args: { ...command, projectId, ownerId: config.ownerId, authority }
    });
    if (!Object.hasOwn(result, 'value') || JSON.stringify(result.value).includes(authority))
      throw new Error('Invalid owner response.');
    return result.value;
  };
}

export async function listenBroker(path, broker, onStop, config) {
  const clients = new Set();
  const server = createServer((socket) => {
    if (clients.size >= 24) return socket.destroy();
    clients.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => clients.delete(socket));
    socket.setTimeout(30000, () => socket.destroy());
    void readPacket(socket, AbortSignal.timeout(10000))
      .then(async (req) => {
        const stopping = req.operator === 'stop';
        const value =
          stopping || req.operator === 'status' ? status(config, stopping ? 'stopped' : 'ready') : await broker(req);
        socket.end(packet({ ok: true, value }), stopping ? onStop : undefined);
      })
      .catch(() => socket.end(packet({ ok: false })));
  });
  const previous = await exists(path);
  if (previous) {
    if (!previous.isSocket() || previous.uid !== process.getuid()) throw new Error('Unexpected owner control file.');
    await rm(path);
  }
  server.listen(path);
  await once(server, 'listening');
  await chmod(path, 0o600);
  return async () => {
    for (const socket of clients) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  };
}

async function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const close = once(child, 'exit').catch(() => {});
  child.kill('SIGTERM');
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }, 9000);
  try {
    await close;
  } finally {
    clearTimeout(timer);
  }
}

export async function claimOwner(directory) {
  // An ungraceful exit leaves a stale directory lease. Wait out its TTL once,
  // but never evict a live process or use a PID file as ownership evidence.
  // A long machine sleep can age the filesystem lease while its owner is
  // still live. Check the private endpoint before touching the lock.
  const active = () => requestOwner(directory, { operator: 'status' }, AbortSignal.timeout(1500));
  if (await active()) throw Object.assign(new Error('The bot service is already running.'), { code: 'ELOCKED' });
  const end = Date.now() + 33000;
  while (true) {
    try {
      return await lockfile.lock(directory, {
        realpath: false,
        lockfilePath: join(directory, 'running.lock'),
        stale: 30000,
        update: 7000
      });
    } catch (error) {
      if (error.code !== 'ELOCKED' || Date.now() >= end || (await active())) throw error;
      await sleep(500);
    }
  }
}

export async function serve(config) {
  const unlock = await claimOwner(dir);
  let closeBroker, turnCheck;
  let staged = false;
  const children = [];
  const notes = [];
  const finish = Promise.withResolvers();
  let stopping = false;
  const requestStop = () => {
    stopping = true;
    finish.resolve('stopped');
  };
  const failed = () => stopping || children.some((p) => p.exitCode !== null || p.signalCode !== null);
  process.once('SIGTERM', requestStop);
  process.once('SIGINT', requestStop);
  const ownerSecret = randomBytes(32).toString('hex');
  const productToken = randomBytes(32).toString('hex');
  const api = (path, body, signal) => fetchProduct(config.port, path, body, productToken, signal);
  const launch = (name, script, extra) => {
    const watch = pathToFileURL(join(root, 'scripts/bot-owner/watch-parent.mjs')).href;
    const p = spawn(config.node, ['--conditions=source', '--import', 'tsx', '--import', watch, script], {
      windowsHide: true,
      cwd: root,
      env: { ...ownerEnvironment(config), ...extra, ZCC_BOT_OWNER_CHILD: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    });
    children.push(p);
    // Never retain prompts, environment, keys or tool output in supervisor diagnostics.
    p.stdout.resume();
    p.stderr.resume();
    p.once('error', () => finish.resolve('failed'));
    p.once('exit', (code, signal) => {
      notes.push({ at: Date.now(), process: name, code, signal });
      finish.resolve('failed');
    });
  };
  try {
    if ((await readInstallation(dir))?.ownerId !== config.ownerId) throw new Error('Owner installation changed.');
    const currentData = await exists(data);
    if (
      currentData &&
      (!currentData.isDirectory() || currentData.uid !== process.getuid() || currentData.mode & 0o077)
    ) {
      throw new Error('Unsafe owner data directory.');
    }
    for (const project of config.projects) await authorizeProject(config, project.path);
    await freePort(config.port);
    turnCheck = await listenTurnCheck(config, ownerSecret, api);
    const selected = await stagePlugins(config, ownerSecret, turnCheck.url);
    staged = true;
    const token = randomBytes(32).toString('hex');
    launch('server', 'apps/server/src/http/listen.ts', {
      ZCC_HOST_ENROLL_TOKEN: token,
      ZCC_PRIVATE_PRODUCT_TOKEN: productToken,
      ZCC_PRODUCT_SERVER_CREDENTIAL: randomBytes(32).toString('hex')
    });
    await eventually(async () => (await api('health')).ok, failed);
    launch('daemon', 'apps/host-daemon/src/enroll-entry.ts', { ZCC_HOST_ENROLL_TOKEN: token });
    const host = await eventually(
      async () => (await api('hosts')).find((h) => h.isPrimary && h.status === 'connected'),
      failed
    );
    await eventually(
      async () => Array.isArray((await api('plugin-apps/bots/rpc', { method: 'list', args: {} })).value),
      failed
    );
    await eventually(async () => {
      const catalog = await api('plugins');
      return selected.every((id) => (catalog.plugins ?? catalog).some((p) => p.id === id && p.status === 'running'));
    }, failed);
    const registered = await registerProjects(config, api, host.id);
    closeBroker = await listenBroker(
      join(dir, 'ctl'),
      ownerBroker({ config, api, authority: ownerSecret, registered, hostId: host.id }),
      requestStop,
      config
    );
    turnCheck.ready(registered, host.id);
    console.log(JSON.stringify(status(config)));
    if ((await finish.promise) === 'failed')
      throw new Error('A bot owner process exited. Inspect the local service diagnostics.');
  } finally {
    process.removeListener('SIGTERM', requestStop);
    process.removeListener('SIGINT', requestStop);
    try {
      await turnCheck?.close();
      await closeBroker?.();
      for (const child of children.reverse()) await stop(child);
      await writeAtomic(join(dir, 'last-stop.json'), JSON.stringify(notes));
      if (staged) await rm(join(bundle, 'bots', 'src', 'owner-authority.ts'), { force: true });
    } finally {
      await unlock();
    }
  }
}
