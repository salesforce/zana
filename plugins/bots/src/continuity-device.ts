// The device grant belongs to this installation. Only this host entry and
// the operator's installer ever read its key, credential or endpoint.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

type Role = 'controller' | 'standby';
type Grant = {
  version: 1;
  url: string;
  assistantId: string;
  deviceId: string;
  role: Role;
  token: string;
  key: string;
};
type Location = { path: string; dev: number; ino: number };
type Device = Grant & { daemon: Location; project?: Location; ownerId?: string };
type Row = Record<string, unknown>;
const bodyLimit = 2 * 1024 * 1024;
const replyLimit = 6 * 1024 * 1024;
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const uuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const secret = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[A-Za-z0-9_-]{43}$/.test(v) &&
  Buffer.from(v, 'base64url').toString('base64url') === v;
const workId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const invalid = (): never => {
  throw new Error('Invalid continuity device or request.');
};
function object(v: unknown): Row {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return invalid();
  return v as Row;
}
function keys(v: Row, allowed: readonly string[]) {
  if (Object.keys(v).some((k) => !allowed.includes(k))) invalid();
}
const contains = (a: string, b: string) => {
  const path = relative(a, b);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
};
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

function grant(raw: unknown, installed = false): Grant {
  const v = object(raw);
  keys(v, [
    'version',
    'url',
    'assistantId',
    'deviceId',
    'role',
    'token',
    'key',
    ...(installed ? ['daemon', 'project', 'ownerId'] : [])
  ]);
  if (
    v.version !== 1 ||
    !uuid(v.assistantId) ||
    !uuid(v.deviceId) ||
    !secret(v.key) ||
    !secret(v.token) ||
    v.key === v.token ||
    !['controller', 'standby'].includes(String(v.role)) ||
    typeof v.role !== 'string' ||
    typeof v.url !== 'string' ||
    v.url.length > 2048
  )
    return invalid();
  const endpoint = new URL(v.url);
  if (
    endpoint.username ||
    endpoint.password ||
    !endpoint.hostname ||
    endpoint.pathname !== '/v1/continuity' ||
    endpoint.href !== v.url ||
    endpoint.search ||
    endpoint.hash ||
    /[?#]/.test(v.url) ||
    (endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(endpoint.hostname)))
  )
    return invalid();
  return v as Grant;
}

/** Bound reads even if a writer changes the file between stat and read. */
async function readFileChecked(path: string, max: number, isPrivate: boolean): Promise<string> {
  if (!isAbsolute(path) || (await realpath(path)) !== path) return invalid();
  const file = await open(path, flags);
  try {
    const before = await file.stat();
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      before.size > max ||
      (isPrivate && (before.uid !== process.getuid?.() || (before.mode & 0o7777) !== 0o600))
    )
      return invalid();
    const bytes = Buffer.alloc(max + 1);
    let length = 0;
    while (length <= max) {
      const chunk = await file.read(bytes, length, bytes.length - length, length);
      if (!chunk.bytesRead) break;
      length += chunk.bytesRead;
    }
    const after = await lstat(path);
    if (
      length !== before.size ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      after.nlink !== 1 ||
      after.ctimeMs !== before.ctimeMs ||
      (await realpath(path)) !== path
    )
      return invalid();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
  } finally {
    await file.close();
  }
}

async function directory(path: string, mode: 'private' | 'daemon' | 'project'): Promise<Location> {
  if (!isAbsolute(path) || (await realpath(path)) !== path) return invalid();
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    (mode !== 'project' && (stat.uid !== process.getuid?.() || stat.mode & (mode === 'private' ? 0o077 : 0o022)))
  )
    return invalid();
  return { path, ino: stat.ino, dev: stat.dev };
}

async function verifyLocation(value: unknown, mode: 'daemon' | 'project') {
  const loc = object(value);
  if (typeof loc.path !== 'string') return invalid();
  const current = await directory(loc.path, mode);
  if (current.dev !== loc.dev || current.ino !== loc.ino) return invalid();
  return current;
}

async function ownerAt(home: string, project?: Location) {
  if (!project) return invalid();
  const root = join(home, '.zcc-bot-owner');
  await directory(root, 'private');
  const granted = object(JSON.parse(await readFileChecked(join(root, 'installation.json'), 65536, true)));
  if (
    !uuid(granted.ownerId) ||
    !Array.isArray(granted.projects) ||
    !granted.projects.some((p) => p.path === project.path && p.ino === project.ino && p.dev === project.dev)
  )
    return invalid();
  return granted.ownerId;
}

/** A single unix user explicitly chooses one credential and one daemon. No CLI replacement by default. */
export async function installContinuityDevice(source: string, projectRoot?: string) {
  if (process.platform !== 'linux' && process.platform !== 'darwin') return invalid();
  const home = await realpath(homedir());
  const dir = join(home, '.zcc-continuity');
  const cred = grant(JSON.parse(await readFileChecked(source, 8192, true)));
  if (projectRoot && !isAbsolute(projectRoot)) return invalid();
  const project = projectRoot ? await directory(resolve(projectRoot), 'project') : undefined;
  const owner = join(home, '.zcc-bot-owner');
  const standby = cred.role === 'standby';
  const ownerId = standby ? await ownerAt(home, project) : undefined;
  const data = standby
    ? join(owner, 'data')
    : process.env.ZCC_DATA_DIR?.trim() || process.env.ZCC_CENTER_DIR?.trim() || join(home, '.zcc');
  if (
    !isAbsolute(data) ||
    (!standby && (contains(owner, data) || contains(data, owner))) ||
    contains(dir, data) ||
    contains(data, dir) ||
    contains(data, home)
  )
    return invalid();
  if (
    project &&
    (contains(project.path, home) ||
      contains(project.path, source) ||
      [dir, owner, data].some(
        (protectedPath) => contains(project.path, protectedPath) || contains(protectedPath, project.path)
      ))
  )
    return invalid();
  // The owner creates its persistent data directory at first boot. Pin it
  // beforehand so an enrollment never follows a later directory replacement.
  if ((await realpath(dirname(data))) !== dirname(data)) return invalid();
  await mkdir(data, { recursive: true, mode: 0o700 });
  const daemon = await directory(data, 'daemon');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await directory(dir, 'private');
  const device: Device = { ...cred, daemon, project, ownerId };
  await readActivation(dir, device);
  return publishDevice(dir, device);
}

/** After an operator-confirmed coordinator restore, refresh only this controller's bearer grant.
 * The old profile, installation identity, Project and encryption key must still match. */
export async function rotateControllerToken(source: string) {
  const home = await realpath(homedir());
  const device = await readDevice(home);
  const next = grant(JSON.parse(await readFileChecked(source, 8192, true)));
  if (
    !device ||
    device.role !== 'controller' ||
    next.role !== 'controller' ||
    device.assistantId !== next.assistantId ||
    device.key !== next.key ||
    device.url !== next.url ||
    device.deviceId !== next.deviceId ||
    device.token === next.token ||
    (device.project && contains(device.project.path, source))
  )
    return invalid();
  return publishDevice(join(home, '.zcc-continuity'), { ...device, token: next.token }, device.token);
}

async function publishDevice(dir: string, device: Device, previousToken?: string) {
  const tmp = join(dir, randomUUID() + '.tmp');
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(device));
      await handle.sync();
    } finally {
      await handle.close();
    }
    const target = join(dir, 'device.json');
    if (previousToken) {
      const lock = join(dir, 'rotation.lock');
      const exclusive = await open(lock, 'wx', 0o600);
      try {
        const current = grant(JSON.parse(await readFileChecked(target, 16384, true)), true);
        if (current.token !== previousToken) return invalid();
        await rename(tmp, target);
      } finally {
        await exclusive.close();
        await unlink(lock);
      }
    } else {
      // A concurrent install cannot overwrite an existing grant.
      await link(tmp, target);
    }
  } finally {
    await unlink(tmp).catch((e) => {
      if (!isMissing(e)) throw e;
    });
  }
  await syncDirectory(dir);
  return describe(device);
}

async function syncDirectory(dir: string) {
  const folder = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}

const describe = (device: Device, projectId?: string) => ({
  installed: true as const,
  assistantId: device.assistantId,
  deviceId: device.deviceId,
  role: device.role,
  project: Boolean(device.project),
  ...(projectId && { projectId })
});

async function readDevice(home: string): Promise<Device | undefined> {
  const dir = join(home, '.zcc-continuity');
  if (
    !(await lstat(dir).catch((e) => {
      if (!isMissing(e)) throw e;
    }))
  )
    return;
  await directory(dir, 'private');
  const path = join(dir, 'device.json');
  if (
    !(await lstat(path).catch((e) => {
      if (!isMissing(e)) throw e;
    }))
  )
    return;
  const value = grant(JSON.parse(await readFileChecked(path, 16384, true)), true) as Device;
  await verifyLocation(value.daemon, 'daemon');
  if (value.role === 'standby') {
    if (
      value.daemon.path !== join(home, '.zcc-bot-owner', 'data') ||
      value.ownerId !== (await ownerAt(home, value.project))
    )
      return invalid();
  } else if (value.ownerId !== undefined || contains(join(home, '.zcc-bot-owner'), value.daemon.path))
    return invalid();
  return value;
}

const activationPath = (dir: string) => join(dir, 'activation.json');

// This marker intentionally outlives both the active plugin KV and coordinator
// retirement. Only a confirmed local cutback can authorize the legacy timer.
async function readActivation(dir: string, device?: Device): Promise<boolean> {
  const path = activationPath(dir);
  if (
    !(await lstat(path).catch((error) => {
      if (!isMissing(error)) throw error;
    }))
  )
    return false;
  if (device?.role !== 'controller') return invalid();
  const marker = object(JSON.parse(await readFileChecked(path, 512, true)));
  keys(marker, ['version', 'assistantId', 'deviceId']);
  if (marker.version !== 1 || marker.assistantId !== device.assistantId || marker.deviceId !== device.deviceId)
    return invalid();
  return true;
}

async function freezeController(dir: string, device: Device) {
  if (!(await readActivation(dir, device))) {
    const tmp = join(dir, randomUUID() + '.tmp');
    const file = await open(tmp, 'wx', 0o600);
    try {
      try {
        await file.writeFile(
          JSON.stringify({ version: 1, assistantId: device.assistantId, deviceId: device.deviceId })
        );
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(tmp, activationPath(dir));
    } finally {
      await unlink(tmp).catch((error) => {
        if (!isMissing(error)) throw error;
      });
    }
  }
  await syncDirectory(dir);
}

// Serialize activation and final local release, including their network
// confirmations. Normal heartbeats and reads remain independent.
let barrier = Promise.resolve();
async function updateBarrier(home: string, device: Device, input: Row, signal: AbortSignal) {
  const run = barrier.then(async () => {
    const dir = join(home, '.zcc-continuity');
    const current = async () => {
      signal.throwIfAborted();
      const grant = await readDevice(home);
      if (
        grant?.role !== 'controller' ||
        grant.assistantId !== device.assistantId ||
        grant.deviceId !== device.deviceId ||
        grant.token !== device.token ||
        grant.key !== device.key ||
        grant.url !== device.url
      )
        return invalid();
    };
    await current();
    if (input.op === 'activate') {
      await freezeController(dir, device);
      signal.throwIfAborted();
      return proxy(device, input, signal);
    }
    const confirmed: Row = await proxy(device, { op: 'status', sessionId: input.sessionId }, signal);
    if (
      confirmed.retired !== true ||
      confirmed.activated !== false ||
      confirmed.active !== false ||
      confirmed.ownerId !== null ||
      confirmed.epoch !== input.epoch ||
      confirmed.revision !== input.revision
    )
      return invalid();
    await current();
    if (await readActivation(dir, device)) {
      signal.throwIfAborted();
      await unlink(activationPath(dir));
    }
    await syncDirectory(dir);
    return { released: true as const };
  });
  barrier = run.then(
    () => {},
    () => {}
  );
  return run;
}

export async function standbyInstalled() {
  try {
    const home = await realpath(homedir());
    const device = await readDevice(home);
    return device?.role === 'standby';
  } catch {
    throw new Error('Cannot verify the installed continuity device.');
  }
}

// Paths are relative to the one checked-out Project the operator selected.
// No dot components, links, arbitrary extensions or credential stores.
async function readProject(device: Device, path: unknown) {
  if (
    !device.project ||
    typeof path !== 'string' ||
    path.length > 512 ||
    !/\.(txt|md|json|log)$/i.test(path) ||
    !path.split('/').every((part) => /^[a-z0-9_-][a-z0-9 _.\-]*$/i.test(part)) ||
    /(?:^|[\W_])(?:secrets?|credentials?|auth|passwords?|passwd|tokens?|vault|keys?|config|keychain|private|env|session|cookies?|identity|id_rsa|id_ed25519)(?:$|[\W_])/i.test(
      path
    )
  )
    return invalid();
  const root = await verifyLocation(device.project, 'project');
  const text = await readFileChecked(join(root.path, path), 16384, false);
  await verifyLocation(root, 'project');
  if (
    /\0|-----BEGIN [^\n]*PRIVATE KEY-----|\bBearer\s+\S+|(?:password|secret|token|authorization|api[_-]?key|credential)["']?\s*[:=]|\b(?:sk-|ghp_|xox[baprs]-)[a-zA-Z0-9_-]{8,}/i.test(
      text
    ) ||
    text.includes(device.key) ||
    text.includes(device.token)
  )
    return invalid();
  return { text };
}

const operations: Record<string, readonly string[]> = {
  inspect: [],
  read: ['path'],
  status: [],
  beat: ['ready', 'revision'],
  activate: ['snapshot'],
  profile: ['snapshot', 'revision', 'epoch'],
  checkpoint: ['snapshot', 'revision', 'epoch'],
  work: ['command', 'epoch'],
  ack: ['ids', 'epoch'],
  pause: ['epoch'],
  resume: ['epoch'],
  transfer: ['targetId', 'epoch'],
  policy: ['returnMode', 'epoch'],
  revoke: ['targetId', 'epoch'],
  release: ['revision', 'epoch'],
  retire: ['revision', 'epoch'],
  releaseLocal: ['revision', 'epoch']
};

export function validateDeviceInput(raw: unknown): Row {
  const v = object(raw);
  if (
    !uuid(v.sessionId) ||
    typeof v.op !== 'string' ||
    !Object.hasOwn(operations, v.op) ||
    (v.runtime !== 'standby' && v.runtime !== 'controller')
  )
    return invalid();
  const required = operations[v.op]!;
  keys(v, ['op', 'runtime', 'sessionId', ...required]);
  if (
    required.some((key) => !Object.hasOwn(v, key)) ||
    ['revision', 'epoch'].some(
      (key) => required.includes(key) && (!Number.isSafeInteger(v[key]) || Number(v[key]) < 0)
    ) ||
    (required.includes('targetId') && !uuid(v.targetId)) ||
    (required.includes('snapshot') && typeof v.snapshot !== 'string') ||
    (v.op === 'policy' && v.returnMode !== 'automatic' && v.returnMode !== 'manual') ||
    (v.op === 'beat' && typeof v.ready !== 'boolean') ||
    (v.op === 'ack' && (!Array.isArray(v.ids) || !v.ids.length || v.ids.length > 64 || !v.ids.every(workId)))
  )
    return invalid();
  if (v.op === 'work') {
    const command = object(v.command);
    if (!workId(command.id) || typeof command.op !== 'string') return invalid();
    keys(command, ['op', 'id', 'kind', 'digest', 'payload', 'result', 'receipt', 'reason']);
  }
  if (Buffer.byteLength(JSON.stringify(v)) > bodyLimit) return invalid();
  return v;
}

function aad(device: Device, field: string, id: string) {
  return Buffer.from(JSON.stringify(['continuity-v1', device.assistantId, field, id]));
}

function encrypt(device: Device, field: string, id: string, value: unknown) {
  if (typeof value !== 'string' || !value.length) return invalid();
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(device.key, 'base64url'), nonce, { authTagLength: 16 });
  cipher.setAAD(aad(device, field, id));
  const data = Buffer.concat([nonce, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  const sealed = 'v1.' + data.toString('base64url');
  if (sealed.length > (field === 'snapshot' ? 1024 * 1024 : 65536)) return invalid();
  return sealed;
}

function decrypt(device: Device, field: string, id: string, value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > (field === 'snapshot' ? 1024 * 1024 : 65536) ||
    !/^v1\.[A-Za-z0-9_-]+$/.test(value)
  )
    return invalid();
  const b = Buffer.from(value.slice(3), 'base64url');
  if (b.length <= 28 || b.toString('base64url') !== value.slice(3)) return invalid();
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(device.key, 'base64url'), b.subarray(0, 12), { authTagLength: 16 });
  cipher.setAAD(aad(device, field, id));
  cipher.setAuthTag(b.subarray(-16));
  return Buffer.concat([cipher.update(b.subarray(12, -16)), cipher.final()]).toString('utf8');
}

function decodeItem(device: Device, input: unknown) {
  const row = object(input);
  if (!workId(row.id)) return invalid();
  keys(row, [
    'id',
    'kind',
    'digest',
    'payload',
    'status',
    'createdAt',
    'updatedAt',
    'epoch',
    'receipt',
    'result',
    'reason'
  ]);
  return {
    ...row,
    payload: decrypt(device, 'payload', row.id, row.payload),
    ...(row.result !== undefined && { result: decrypt(device, 'result', row.id, row.result) })
  };
}

function decodeReply(device: Device, input: unknown) {
  const v = object(input);
  keys(v, [
    'assistantId',
    'deviceId',
    'now',
    'ownerId',
    'epoch',
    'expiresAt',
    'active',
    'activated',
    'retired',
    'paused',
    'returnMode',
    'drainingTo',
    'devices',
    'revision',
    'snapshot',
    'items',
    'events',
    'item'
  ]);
  if (
    v.assistantId !== device.assistantId ||
    v.deviceId !== device.deviceId ||
    !Array.isArray(v.items) ||
    v.items.length > 256 ||
    !Array.isArray(v.devices) ||
    v.devices.length > 3 ||
    !Array.isArray(v.events) ||
    v.events.length > 512
  )
    return invalid();
  const result = {
    ...v,
    snapshot: v.snapshot === null ? null : decrypt(device, 'snapshot', '', v.snapshot),
    items: v.items.map((item) => decodeItem(device, item)),
    ...(v.item != null && { item: decodeItem(device, v.item) })
  };
  const serialized = JSON.stringify(result);
  if (
    serialized.includes(device.key) ||
    serialized.includes(device.token) ||
    Buffer.byteLength(serialized) > 7 * 1024 * 1024
  )
    return invalid();
  return result;
}

const conflictCodes = new Set([
  'clock_unavailable',
  'epoch_exhausted',
  'session_in_use',
  'controller_required',
  'not_owner',
  'stale_revision',
  'retired',
  'stale_epoch',
  'not_activated',
  'already_activated',
  'revision_exhausted',
  'work_rejected',
  'ack_rejected',
  'archive_limit',
  'already_archived',
  'reconciliation_required',
  'paused',
  'not_ready',
  'draining',
  'not_paused',
  'target_unavailable',
  'work_in_flight',
  'cannot_revoke',
  'pause_required',
  'pending_work',
  'state_limit'
]);
class Conflict extends Error {}

async function proxy(device: Device, input: Row, signal: AbortSignal) {
  const { runtime: _, ...message } = input;
  if (message.snapshot !== undefined) message.snapshot = encrypt(device, 'snapshot', '', message.snapshot);
  if (message.command !== undefined) {
    const c = { ...object(message.command) };
    for (const field of ['payload', 'result']) {
      if (c[field] !== undefined) c[field] = encrypt(device, field, c.id as string, c[field]);
    }
    message.command = c;
  }
  const body = JSON.stringify({ ...message, assistantId: device.assistantId, deviceId: device.deviceId });
  if (Buffer.byteLength(body) > bodyLimit) return invalid();
  const answer = await fetch(device.url, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { authorization: 'Bearer ' + device.token, 'content-type': 'application/json' },
    body
  });
  const limit = answer.status === 409 ? 1024 : replyLimit;
  if (
    ![200, 409].includes(answer.status) ||
    Number(answer.headers.get('content-length')) > limit ||
    !answer.body
  ) {
    await answer.body?.cancel();
    return invalid();
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of answer.body) {
    if ((bytes += chunk.length) > limit) return invalid();
    chunks.push(chunk);
  }
  const reply = object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (answer.status === 409) {
    if (typeof reply.error === 'string' && conflictCodes.has(reply.error))
      throw new Conflict('continuity: ' + reply.error);
    return invalid();
  }
  return decodeReply(device, reply);
}

export async function callContinuityDevice(raw: unknown, dataDir: string, cancellation: AbortSignal) {
  try {
    const signal = AbortSignal.any([cancellation, AbortSignal.timeout(7000)]);
    signal.throwIfAborted();
    const input = validateDeviceInput(raw);
    const home = await realpath(homedir());
    const device = await readDevice(home);
    const frozen = input.op === 'inspect' && (await readActivation(join(home, '.zcc-continuity'), device));
    if (!device || device.role !== input.runtime) {
      if (frozen) return invalid();
      if (input.op === 'inspect') return { installed: false };
      return invalid();
    }
    // A remotely routed call must not obtain another daemon's authority.
    if (
      dataDir !== join(device.daemon.path, 'plugins', 'bots', 'host-data') ||
      (await realpath(dataDir)) !== dataDir
    )
      return invalid();
    let projectId: string | undefined;
    if (device.role === 'standby') {
      const map = object(
        JSON.parse(await readFileChecked(join(home, '.zcc-bot-owner', 'projects.json'), 256 * 1024, true))
      );
      const id = map[device.project!.path];
      if (typeof id !== 'string' || !id.length || id.length > 128) return invalid();
      projectId = id;
    }
    if (input.op === 'inspect') return { ...describe(device, projectId), ...(frozen && { frozen: true }) };
    if (
      device.role === 'standby' &&
      !(
        input.op === 'read' ||
        input.op === 'status' ||
        input.op === 'beat' ||
        input.op === 'checkpoint' ||
        input.op === 'work' ||
        input.op === 'release'
      )
    )
      return invalid();
    if (input.op === 'activate' || input.op === 'releaseLocal')
      return await updateBarrier(home, device, input, signal);
    if (input.op === 'read') return await readProject(device, input.path);
    if (input.op === 'beat' && input.ready === true && device.project)
      await verifyLocation(device.project, 'project');
    signal.throwIfAborted();
    return await proxy(device, input, signal);
  } catch (error) {
    if (error instanceof Conflict) throw error;
    throw new Error(
      'The continuity device could not confirm this request. Check its installation and coordinator.'
    );
  }
}
