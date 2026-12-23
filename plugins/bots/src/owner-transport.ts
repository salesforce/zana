import type { OwnerRequest } from './owner-request.js';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export type { OwnerRequest } from './owner-request.js';
export const OWNER_LIMIT = 2 * 1024 * 1024;
export interface OwnerProject {
  path: string;
  dev: number;
  ino: number;
}
export interface Installation {
  ownerId: string;
  node: string;
  entry: string;
  port: number;
  startup: 'manual' | 'systemd' | 'launchd';
  projects: OwnerProject[];
}
const notAvailable = () => new Error('Bot service unavailable. Check the remote installation.');
const invalid = () => new Error('Invalid bot service request.');
const isId = (x: unknown): x is string => typeof x === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(x);

export function validateOwnerRequest(value: unknown): OwnerRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const input = value as OwnerRequest;
  const { action, ownerId, linkId, generation, botInstanceId } = input;
  if (
    Object.keys(value).some(
      (k) => !['action', 'ownerId', 'linkId', 'generation', 'botInstanceId', 'payload'].includes(k)
    )
  )
    throw invalid();
  if (ownerId !== undefined && !isId(ownerId)) throw invalid();
  if (action === 'status' || action === 'relaunch') return { action, ownerId };
  if (
    !['enable', 'configure', 'disable', 'sync', 'run', 'task', 'threads', 'thread'].includes(action) ||
    !isId(ownerId) ||
    !isId(linkId) ||
    !isId(botInstanceId) ||
    typeof generation !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(generation)
  )
    throw invalid();
  return { action, ownerId, linkId, generation, botInstanceId, payload: input.payload };
}

export function ownerDirectory() {
  return join(homedir(), '.zcc-bot-owner');
}

export async function readInstallation(dir: string): Promise<Installation | null> {
  const folder = await lstat(dir).catch((error) => {
    if (error.code !== 'ENOENT') throw notAvailable();
    return null;
  });
  if (!folder) return null;
  if (!folder.isDirectory() || folder.uid !== process.getuid?.() || folder.mode & 0o077) throw notAvailable();
  const file = await open(
    join(dir, 'installation.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch((error) => {
    if (error.code !== 'ENOENT') throw notAvailable();
    return null;
  });
  if (!file) return null;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== folder.uid || info.mode & 0o077 || info.size > 65536) throw notAvailable();
    const c = JSON.parse(await file.readFile('utf8')) as Installation;
    if (
      !isId(c.ownerId) ||
      !isAbsolute(c.entry) ||
      !c.entry.endsWith('/scripts/bot-owner.mjs') ||
      !isAbsolute(c.node) ||
      !Number.isInteger(c.port) ||
      c.port < 1024 ||
      c.port > 65535 ||
      !['manual', 'systemd', 'launchd'].includes(c.startup) ||
      !Array.isArray(c.projects) ||
      !c.projects.length ||
      c.projects.length > 32
    )
      throw notAvailable();
    return c;
  } catch {
    throw notAvailable();
  } finally {
    await file.close();
  }
}

/** Revalidate the operator's physical checkout. A reused path must not silently expand a grant. */
export async function authorizeProject(c: Installation, root: string | null) {
  const allowed = c.projects.find((p) => p.path === root);
  if (root && allowed && isAbsolute(root) && (await realpath(root).catch(() => null)) === root) {
    const actual = await stat(root);
    if (actual.isDirectory() && actual.dev === allowed.dev && actual.ino === allowed.ino) return;
  }
  throw new Error('This checkout is not authorized by the installed bot service.');
}

export function readPacket(socket: Socket, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const buffers: Buffer[] = [];
    let bytes = 0;
    const abort = () => socket.destroy(notAvailable());
    const release = () => signal.removeEventListener('abort', abort);
    socket.once('error', reject);
    socket.once('close', () => {
      release();
      reject(notAvailable());
    });
    socket.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > OWNER_LIMIT) return abort();
      const end = chunk.indexOf(10);
      buffers.push(end < 0 ? chunk : chunk.subarray(0, end));
      if (end < 0) return;
      socket.pause();
      release();
      try {
        resolve(JSON.parse(Buffer.concat(buffers).toString('utf8')));
      } catch {
        reject(invalid());
      }
    });
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

export function packet(value: unknown) {
  const line = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(line) > OWNER_LIMIT) throw new Error('Bot service message too large. Request a smaller page.');
  return line;
}

/** Only a connection refused before any bytes are sent can mean "stopped". */
export async function requestOwner(dir: string, body: unknown, signal: AbortSignal) {
  signal.throwIfAborted();
  const line = packet(body);
  const socket = createConnection(join(dir, 'ctl'));
  let sent = false;
  socket.once('connect', () => {
    sent = true;
    socket.write(line);
  });
  let reply: { ok: boolean; value?: unknown };
  try {
    reply = (await readPacket(socket, signal)) as typeof reply;
  } catch (error) {
    if (!sent && ['ECONNREFUSED', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw notAvailable();
  } finally {
    socket.destroy();
  }
  if (reply?.ok !== true || !Object.hasOwn(reply, 'value'))
    throw new Error('The bot service declined the request. Check the owner and Project.');
  return reply.value;
}

async function startInstalled(config: Installation) {
  for (const path of [config.entry, config.node]) {
    if ((await realpath(path)) !== path || !(await stat(path)).isFile()) throw notAvailable();
  }
  // Only an operator-installed command may run. Do not inherit worker tokens,
  // Node loader switches, shell commands, or a Project-supplied executable.
  const child = spawn(config.node, [config.entry, 'start'], {
    windowsHide: true,
    env: {
      HOME: homedir(),
      PATH: dirname(config.node) + ':/usr/bin:/bin:/usr/sbin:/sbin',
      LANG: 'en_US.UTF-8',
      ...(config.startup === 'systemd' && { XDG_RUNTIME_DIR: '/run/user/' + process.getuid?.() })
    },
    cwd: dirname(dirname(config.entry)),
    stdio: 'ignore',
    detached: true
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', () => reject(notAvailable()));
  });
  child.unref();
}

/** The Project comes exclusively from the daemon's authorized RPC context. */
export async function callOwner(projectRoot: string | null, raw: unknown, signal = AbortSignal.timeout(85000)) {
  const input = validateOwnerRequest(raw);
  if (!projectRoot || !isAbsolute(projectRoot)) throw new Error('A registered Project is required.');
  const dir = ownerDirectory();
  const config = await readInstallation(dir);
  if (!config) {
    if (input.action === 'status') return { ownerId: '', startup: 'manual', status: 'uninstalled' };
    throw notAvailable();
  }
  if (input.ownerId && input.ownerId !== config.ownerId)
    throw new Error('The installed bot owner changed. Check the binding.');
  await authorizeProject(config, projectRoot);
  const ownerId = config.ownerId;
  const body = { projectRoot, input: { ...input, ownerId } };
  const send = () => requestOwner(dir, body, AbortSignal.any([signal, AbortSignal.timeout(25000)]));
  const result = await send();
  if (result !== undefined) return result;
  if (input.action === 'status') return { ownerId, startup: config.startup, status: 'stopped' };
  if (input.action !== 'relaunch') throw notAvailable();
  await startInstalled(config);
  const deadline = Date.now() + 80000;
  while (Date.now() < deadline) {
    await sleep(400, undefined, { signal });
    const started = await send();
    if (started !== undefined) return started;
  }
  throw notAvailable();
}
