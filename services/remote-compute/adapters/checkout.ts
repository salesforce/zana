import { posix } from 'node:path';
import type { MachineTransport } from './machine-transport.js';

const limit = 2_000_000;
const maxOutput = String(limit).length + 1 + 4 * Math.ceil(limit / 3);
const gitOptions = ['--no-replace-objects', '--git-dir=.git', '--work-tree=.', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

function validateCheckout(cwd: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!posix.isAbsolute(cwd) || posix.normalize(cwd) !== cwd || /[\x00-\x1f]/.test(cwd)) throw new Error('Invalid checkout path');
}

const checkout = String.raw`
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [, cwd, kind, pin, maxBytes, ...options] = process.argv;
process.chdir(cwd);
if (realpathSync('.') !== cwd) throw new Error('Unexpected checkout');
const limit = Number(maxBytes);
const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
const git = (...args) => execFileSync('git', [...options, ...args], {
  env, maxBuffer: limit, timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore']
});
`;

const extract = checkout + String.raw`
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

function preview() {
  const file = openSync('index.html', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error('Invalid preview');
    const bytes = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(file, bytes, size, bytes.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size !== stat.size) throw new Error('Preview changed');
    return bytes.subarray(0, size);
  } finally { closeSync(file); }
}

function patch() {
  const temp = mkdtempSync(join(tmpdir(), 'zana-index-'));
  try {
    env.GIT_INDEX_FILE = join(temp, 'index');
    const head = git('rev-parse', '--verify', 'HEAD^{commit}').toString().trim();
    const base = pin === 'HEAD' ? head : pin;
    if (base !== head && git('cat-file', '-t', base).toString().trim() !== 'commit') throw new Error('Invalid baseline');
    git('read-tree', head);
    git('add', '-A', '--', '.');
    return git('diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv', '--no-color',
      '--src-prefix=a/', '--dst-prefix=b/', base, '--');
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

const bytes = kind === 'patch' ? patch() : preview();
process.stdout.write(bytes.length + ':' + bytes.toString('base64'));
`;

export async function checkoutArtifact(transport: Pick<MachineTransport, 'exec'>, resourceId: string, cwd: string,
  kind: 'patch' | 'preview', signal: AbortSignal, baseline?: string): Promise<Uint8Array> {
  validateCheckout(cwd, signal);
  if (baseline !== undefined && (typeof baseline !== 'string' || !/^[0-9a-f]{40}$/.test(baseline))) throw new Error('Invalid baseline');
  const argv = ['node', '--input-type=module', '-e', extract, '--', cwd, kind, baseline ?? 'HEAD', String(limit), ...gitOptions];
  const output = await transport.exec(resourceId, argv, undefined, signal);
  if (output.length > maxOutput) throw new Error('Invalid artifact size');
  const bytes = Buffer.from(output.slice(output.indexOf(':') + 1), 'base64');
  if (bytes.length > limit || output !== `${bytes.length}:${bytes.toString('base64')}`) throw new Error('Invalid artifact');
  return bytes;
}

const hook = checkout + String.raw`
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';

const file = '.zana-remote-' + kind + '.sh';
const entry = git('ls-tree', 'HEAD', '--', file).toString();
const blob = /^100(?:644|755) blob ([0-9a-f]{40})\t/.exec(entry);
if (!blob) throw new Error('Missing tracked hook');
const bytes = git('cat-file', 'blob', blob[1]);
if (bytes.length > limit || createHash('sha256').update(bytes).digest('hex') !== pin) throw new Error('Unapproved hook');

process.umask(0o077);
const home = mkdtempSync(join(tmpdir(), 'zana-hook-'));
try {
  const child = spawn('/bin/bash', ['--noprofile', '--norc', '-eu', '-s'], {
    detached: true, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home }, stdio: ['pipe', 'ignore', 'ignore']
  });
  const stop = () => {
    if (!child.pid) return;
    try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  const timer = setTimeout(stop, 30_000);
  process.once('SIGTERM', stop);
  try {
    const closed = once(child, 'close');
    child.stdin.on('error', stop);
    child.stdin.end(bytes);
    const [status] = await closed;
    if (status !== 0) throw new Error('Hook failed');
  } finally {
    clearTimeout(timer);
    process.off('SIGTERM', stop);
  }
} finally { rmSync(home, { recursive: true, force: true }); }
`;

export async function runCheckoutHook(transport: Pick<MachineTransport, 'exec'>, resourceId: string, cwd: string,
  kind: 'setup' | 'teardown', pin: string, signal: AbortSignal): Promise<void> {
  validateCheckout(cwd, signal);
  if ((kind !== 'setup' && kind !== 'teardown') || typeof pin !== 'string' || !/^[0-9a-f]{64}$/.test(pin)) {
    throw new Error('Invalid checkout hook');
  }
  const argv = ['node', '--input-type=module', '-e', hook, '--', cwd, kind, pin, '65536', ...gitOptions];
  try {
    await transport.exec(resourceId, argv, undefined, signal);
  } catch {
    signal.throwIfAborted();
    throw new Error(`Checkout ${kind} hook failed`);
  }
}

export async function applyCheckpoint(transport: Pick<MachineTransport, 'exec'>, resourceId: string, cwd: string,
  patch: Uint8Array, signal: AbortSignal): Promise<void> {
  validateCheckout(cwd, signal);
  if (patch.byteLength > limit) throw new Error('Checkpoint exceeds limit');
  if (!patch.byteLength) return;
  await transport.exec(resourceId, ['git', '-C', cwd, ...gitOptions, 'apply', '--index', '--binary', '-'], patch, signal);
}
