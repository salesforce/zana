#!/usr/bin/env node
// A trusted consumer verifies the sender and account before passing an event.
// This command never receives a provider token or follows a destination URL.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import lockfile from 'proper-lockfile';
import { callContinuityDevice } from '../plugins/bots/src/continuity-device.ts';

const channels = {
  gmail: 'Gmail update',
  slack: 'Slack update',
  webhook: 'Webhook update',
  job: 'Child job result'
};
const LIMIT = 16 * 1024;
const digest = (...args) => createHash('sha256').update(JSON.stringify(args)).digest('hex');
const reject = () => {
  throw new Error('Event rejected.');
};
const isSourceId = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:@/+~-]{0,159}$/.test(value);
const isDigest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const sensitive =
  /\b(?:password|passwd|pwd|secret|(?:access[_-]?|refresh[_-]?|id[_-]?)token|api[_-]?key|private[_-]?key|credential|authorization)\b["']?\s*[:=]|\b(?:Bearer|Basic|Token)\s+\S{8,}|\b(?:gh[pousr]_|github_pat_|sk-|xox[abposr]-|ya29\.|eyJ)[a-zA-Z0-9_.-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|:\/\/[^/\s]+:[^/\s]+@/i;

function source(channel, accountId, subscriptionId) {
  if (
    typeof channel !== 'string' ||
    !Object.hasOwn(channels, channel) ||
    ![accountId, subscriptionId].every(isSourceId) ||
    [accountId, subscriptionId].some((v) => sensitive.test(v))
  )
    return reject();
  return { channel, accountId, subscriptionId };
}

async function oneEvent(stream) {
  let total = 0;
  const parts = [];
  for await (const part of stream) {
    const bytes = Buffer.from(part);
    if ((total += bytes.length) > LIMIT) return reject();
    parts.push(bytes);
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
  const data = JSON.parse(text);
  const names = ['channel', 'accountId', 'subscriptionId', 'eventId', 'summary'];
  if (
    !data ||
    Array.isArray(data) ||
    typeof data !== 'object' ||
    Object.keys(data).length !== names.length ||
    !names.every((name) => Object.hasOwn(data, name))
  )
    return reject();
  // Only a flat object of five strings is valid. Refuse duplicate JSON keys
  // (including different escape spellings) before accepting a sender's scope.
  if ((text.match(/"(?:[^"\\]|\\.)*"/g) ?? []).length !== 2 * names.length) return reject();
  const { eventId, summary } = data;
  if (
    !isSourceId(eventId) ||
    sensitive.test(eventId) ||
    typeof summary !== 'string' ||
    !summary.trim() ||
    summary.length > 4000 ||
    /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(summary) ||
    summary.includes('::') ||
    sensitive.test(summary)
  )
    return reject();
  return { ...source(data.channel, data.accountId, data.subscriptionId), eventId, summary };
}

async function localDevice() {
  const home = await realpath(homedir());
  const dir = join(home, '.zcc-continuity');
  const sessionId = randomUUID();
  for (const runtime of ['controller', 'standby']) {
    const base =
      runtime === 'controller'
        ? process.env.ZCC_DATA_DIR?.trim() || process.env.ZCC_CENTER_DIR?.trim() || join(home, '.zcc')
        : join(home, '.zcc-bot-owner/data');
    const dataDir = join(base, 'plugins/bots/host-data');
    const send = (op, args = {}) =>
      callContinuityDevice({ sessionId, runtime, op, ...args }, dataDir, AbortSignal.timeout(8000));
    const info = await send('inspect');
    if (info.installed && info.role === runtime) return { info, send, dir };
  }
  return reject();
}

async function readPolicy(file) {
  const entry = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (!entry) return new Set();
  try {
    const s = await entry.stat();
    if (
      !s.isFile() ||
      s.uid !== process.getuid?.() ||
      (s.mode & 0o7777) !== 0o600 ||
      s.nlink !== 1 ||
      s.size > LIMIT
    )
      return reject();
    const bytes = Buffer.alloc(LIMIT + 1);
    const { bytesRead } = await entry.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== s.size) return reject();
    const rows = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
    if (!Array.isArray(rows) || rows.length > 64 || !rows.every(isDigest)) return reject();
    return new Set(rows);
  } finally {
    await entry.close();
  }
}

async function savePolicy(path, grants) {
  if (grants.size > 64) return reject();
  const temp = path + '.' + randomUUID() + '.tmp';
  const fd = await open(temp, 'wx', 0o600);
  try {
    try {
      await fd.writeFile(JSON.stringify([...grants]));
      await fd.sync();
    } finally {
      await fd.close();
    }
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function enqueue({ info, send }, input) {
  const state = await send('status');
  if (
    !state.activated ||
    state.retired ||
    state.paused ||
    state.drainingTo ||
    !state.ownerId ||
    state.deviceId !== info.deviceId ||
    state.assistantId !== info.assistantId ||
    (info.role !== 'controller' && state.ownerId !== info.deviceId) ||
    !state.devices.some((d) => d.id === state.ownerId && d.ready && !d.revoked)
  )
    return reject();
  const { channel, accountId, subscriptionId, eventId, summary } = input;
  const id = digest('event', info.assistantId, channel, accountId, subscriptionId, eventId);
  const payload = JSON.stringify({ title: channels[channel], message: summary });
  const command = { op: 'enqueue', kind: 'event', id, payload, digest: digest(payload) };
  let stateAfter;
  try {
    stateAfter = await send('work', { epoch: state.epoch, command });
  } catch (error) {
    // Only an exact match of the original consumed id and digest gets this
    // coordinator code. Expired result text cannot authorize another run.
    if (error?.message === 'continuity: already_archived') return { id, status: 'archived' };
    throw error;
  }
  const item = stateAfter.item;
  if (
    stateAfter.assistantId !== info.assistantId ||
    stateAfter.deviceId !== info.deviceId ||
    item?.id !== id ||
    item.kind !== 'event' ||
    item.digest !== command.digest ||
    item.payload !== payload ||
    !['queued', 'claimed', 'dispatched', 'completed', 'review', 'cancelled'].includes(item.status)
  )
    return reject();
  return { id, status: item.status };
}

export async function ingress(argv, stdin = process.stdin) {
  const [action, ...args] = argv;
  let input;
  if (action === 'submit' && !args.length) input = await oneEvent(stdin);
  else if (action === 'allow' || action === 'deny') {
    const { values } = parseArgs({
      args,
      options: { channel: { type: 'string' }, account: { type: 'string' }, subscription: { type: 'string' } }
    });
    input = source(values.channel, values.account, values.subscription);
  } else return reject();
  const device = await localDevice();
  const { dir, info } = device;
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || (await realpath(dir)) !== dir)
    return reject();
  const policy = join(dir, 'event-sources.json');
  const key = digest(
    'event-source-v1',
    info.assistantId,
    info.deviceId,
    input.channel,
    input.accountId,
    input.subscriptionId
  );
  // Serialize allow, revoke and submit at the machine boundary. A concurrent
  // revoke never overlaps a send after the local policy check.
  const release = await lockfile.lock(dir, {
    realpath: false,
    lockfilePath: policy + '.lock',
    stale: 30000,
    update: 5000
  });
  try {
    const grants = await readPolicy(policy);
    if (action === 'submit') {
      if (!grants.has(key)) return reject();
      return await enqueue(device, input);
    }
    if (action === 'allow') grants.add(key);
    else grants.delete(key);
    await savePolicy(policy, grants);
    return { status: action === 'allow' ? 'allowed' : 'denied' };
  } finally {
    await release();
  }
}

export async function main(args, stdin = process.stdin) {
  try {
    console.log(JSON.stringify(await ingress(args, stdin)));
    return 0;
  } catch {
    console.error(
      'Event not confirmed. Check the approved source and active owner. Retry only with the same verified event ID and summary.'
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  process.exitCode = await main(process.argv.slice(2));
}
