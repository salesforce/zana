import { spawnSync } from 'node:child_process';
import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { shellQuote } from './harness/shell-quote.js';

/**
 * Remote delivery of a Squad seat plugin directory (#804, OD5).
 *
 * The directory is built locally, packed into a ustar archive in memory and streamed to the remote host on the
 * stdin of one non-interactive `ssh -T` call, so neither the MCP credential (a URL path segment inside the
 * archive) nor the persona text ever appears in an ssh argv or a process listing. The call also opens the same
 * `-R` reverse forward the interactive session will use, with `ExitOnForwardFailure=yes`: if the remote
 * listen port cannot be bound, ssh exits before running anything and the seat is refused with a specific
 * message instead of starting an agent that cannot reach its gate.
 *
 * The directory lands in `~/.zcc-seats/<session>/<dirName>/` (dirs 0500, files 0400). Every install first
 * sweeps seat directories under `~/.zcc-seats` that were not touched for 24 hours. A running seat refreshes its
 * own directory's timestamp from its gate script, so only an idle or orphaned seat is swept.
 */

/** Bound on the whole install call; the caller blocks for at most this long. */
export const REMOTE_SEAT_INSTALL_TIMEOUT_MS = 30_000;
/** Cap on the archive: a seat plugin is a few KB; a persona over this is refused rather than streamed. */
export const REMOTE_SEAT_PAYLOAD_MAX_BYTES = 512 * 1024;
const REMOTE_SEATS_DIRNAME = '.zcc-seats';
const MAX_ENTRY_NAME = 100;

export interface RemoteSeatFile {
  /** Path relative to the plugin directory; no leading slash and no `..`. */
  readonly path: string;
  readonly contents: string;
}

/** What the remote host must have for this harness, as supplied by its provider. */
export interface RemoteSeatRequirements {
  /** Executable that must be on the remote PATH. */
  readonly binary: string;
  /** Optional POSIX sh snippet that exits non-zero with `echo ZCC_SEAT_ERR=auth` when the harness is logged out. */
  readonly authCheck?: string;
  /** Refusal text for `ZCC_SEAT_ERR=engine` (the remote binary is an engine this provider cannot gate). ; `{host}` stands for the host name. */
  readonly engineRefusal?: string;
}

export interface RemoteSeatInstallInput {
  readonly target: string;
  readonly jumpOpts: readonly string[];
  /** The `-R` spec the interactive session will open (`<remotePort>:127.0.0.1:<localPort>`). */
  readonly reverse: string;
  /** Stable id naming the remote directory (the tmux session id). */
  readonly id: string;
  readonly dirName: string;
  readonly files: readonly RemoteSeatFile[];
  readonly requirements: RemoteSeatRequirements;
}

export interface RemoteSeatInstallCommand {
  readonly args: string[];
  readonly input: Buffer;
}

export interface RemoteSeatInstallResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
  readonly error?: string;
}

export type RemoteSeatInstaller = (command: RemoteSeatInstallCommand, env: NodeJS.ProcessEnv) => RemoteSeatInstallResult;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const SAFE_DIRNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, '0') + '\0';
}

function tarHeader(name: string, mode: number, size: number, type: '0' | '5'): Buffer {
  const header = Buffer.alloc(512);
  if (Buffer.byteLength(name) > MAX_ENTRY_NAME) throw new Error(`seat plugin path is too long: ${name}`);
  header.write(name, 0, 'utf8');
  header.write(octal(mode, 8), 100, 'ascii');
  header.write(octal(0, 8), 108, 'ascii');
  header.write(octal(0, 8), 116, 'ascii');
  header.write(octal(size, 12), 124, 'ascii');
  header.write(octal(0, 12), 136, 'ascii');
  header.write('        ', 148, 'ascii');
  header.write(type, 156, 'ascii');
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return header;
}

/** The files as a ustar archive: directories 0500, files 0400, parents first. Throws on a path that could escape. */
export function buildSeatTar(dirName: string, files: readonly RemoteSeatFile[]): Buffer {
  if (!SAFE_DIRNAME.test(dirName)) throw new Error(`invalid seat plugin directory name: ${dirName}`);
  const blocks: Buffer[] = [];
  const dirs = new Set<string>([dirName]);
  const entries: Array<{ name: string; data: Buffer }> = [];
  for (const file of files) {
    const normal = posix.normalize(file.path);
    if (normal.startsWith('/') || normal === '..' || normal.startsWith('../') || normal.includes('\0') || normal !== file.path) {
      throw new Error(`seat plugin path escapes its directory: ${file.path}`);
    }
    const segments = normal.split('/');
    for (let i = 1; i < segments.length; i++) dirs.add(`${dirName}/${segments.slice(0, i).join('/')}`);
    entries.push({ name: `${dirName}/${normal}`, data: Buffer.from(file.contents, 'utf8') });
  }
  for (const dir of [...dirs].sort()) blocks.push(tarHeader(`${dir}/`, 0o500, 0, '5'));
  for (const entry of entries) {
    blocks.push(tarHeader(entry.name, 0o400, entry.data.length, '0'), entry.data);
    const pad = (512 - (entry.data.length % 512)) % 512;
    if (pad) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024));
  const archive = Buffer.concat(blocks);
  if (archive.length > REMOTE_SEAT_PAYLOAD_MAX_BYTES) {
    throw new Error('the seat plugin is too large to deliver to a remote project (persona text over the size limit)');
  }
  return archive;
}

/** The POSIX sh the remote runs. It carries no secret: the credential only travels inside the stdin archive. */
function installScript(input: RemoteSeatInstallInput): string {
  const { id, dirName, requirements } = input;
  const binary = shellQuote(requirements.binary);
  return [
    'umask 077',
    'if [ -z "${HOME:-}" ] || [ ! -d "$HOME" ] || [ ! -w "$HOME" ]; then echo ZCC_SEAT_ERR=home; exit 20; fi',
    'command -v tar >/dev/null 2>&1 || { echo ZCC_SEAT_ERR=tar; exit 21; }',
    `command -v ${binary} >/dev/null 2>&1 || { echo ZCC_SEAT_ERR=binary; exit 22; }`,
    ...(requirements.authCheck ? [requirements.authCheck] : []),
    `base="$HOME/${REMOTE_SEATS_DIRNAME}"`,
    'mkdir -p "$base" && chmod 700 "$base" || { echo ZCC_SEAT_ERR=home; exit 20; }',
    // Idle for a day or more: not touched by any tool call of a live seat. Never the current id.
    `find "$base" -mindepth 1 -maxdepth 1 -type d -mtime +0 ! -name ${shellQuote(id)} -exec sh -c 'chmod -R u+w "$@" 2>/dev/null; rm -rf "$@"' sh {} + 2>/dev/null`,
    `dest="$base/"${shellQuote(id)}`,
    'if [ -e "$dest" ]; then chmod -R u+w "$dest" 2>/dev/null; rm -rf "$dest"; fi',
    'mkdir "$dest" || { echo ZCC_SEAT_ERR=extract; exit 23; }',
    'if ! tar -xf - -C "$dest"; then chmod -R u+w "$dest" 2>/dev/null; rm -rf "$dest"; echo ZCC_SEAT_ERR=extract; exit 23; fi',
    `echo "ZCC_SEAT_DIR=$dest/"${shellQuote(dirName)}`
  ].join('\n');
}

/** The ssh argv and stdin for one install. The argv holds no credential: only host, ports, ids and a fixed script. */
export function buildRemoteSeatInstall(input: RemoteSeatInstallInput): RemoteSeatInstallCommand {
  if (!SAFE_ID.test(input.id)) throw new Error(`invalid seat session id: ${input.id}`);
  const tar = buildSeatTar(input.dirName, input.files);
  return {
    args: [
      '-T',
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=10',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=15',
      ...input.jumpOpts,
      '-R', input.reverse,
      input.target,
      `sh -c ${shellQuote(installScript(input))}`
    ],
    input: tar
  };
}

/** Cap on what is read back from ssh's stdout or stderr: the fixed script prints a marker line, nothing near this. */
export const REMOTE_SEAT_OUTPUT_MAX_BYTES = 64 * 1024;

/** The last `max` bytes of a file (the markers and the final `ZCC_SEAT_DIR` line come last), as utf8. */
function readTail(fd: number, max: number): string {
  const size = fstatSync(fd).size;
  const length = Math.min(size, max);
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const n = readSync(fd, buffer, read, length - read, size - length + read);
    if (n === 0) break;
    read += n;
  }
  return buffer.subarray(0, read).toString('utf8');
}

/**
 * Default installer: one bounded synchronous ssh call. The seat cannot start without it, so the spawn waits.
 *
 * Production-boundary notes (AGENTS.md, child-process integrations): stdout and stderr go to uniquely named
 * 0600 files in a private 0700 directory, not pipes, so a runtime that truncates piped child output (Electron
 * main once cut it at 8192 bytes) cannot drop the `ZCC_SEAT_DIR`/`ZCC_SEAT_ERR` line this reads back. Only the
 * last {@link REMOTE_SEAT_OUTPUT_MAX_BYTES} of each stream are read; the call is bounded by
 * {@link REMOTE_SEAT_INSTALL_TIMEOUT_MS} (and ssh's own ConnectTimeout=10); the directory is removed on every
 * path. The block itself stays synchronous because `PtyManager.create()` is synchronous; it is one call per
 * seat launch and the stdin archive is capped at {@link REMOTE_SEAT_PAYLOAD_MAX_BYTES}.
 */
export function makeRemoteSeatInstaller(timeoutMs: number): RemoteSeatInstaller {
  return (command, env) => {
  let dir: string | undefined;
  let outFd: number | undefined;
  let errFd: number | undefined;
  try {
    dir = mkdtempSync(join(tmpdir(), 'zcc-seat-ssh-'));
    outFd = openSync(join(dir, 'stdout'), 'wx+', 0o600);
    errFd = openSync(join(dir, 'stderr'), 'wx+', 0o600);
    const result = spawnSync('ssh', command.args, {
      input: command.input,
      env,
      stdio: ['pipe', outFd, errFd],
      timeout: timeoutMs,
      windowsHide: true
    });
    return {
      status: result.status,
      stdout: readTail(outFd, REMOTE_SEAT_OUTPUT_MAX_BYTES),
      stderr: readTail(errFd, REMOTE_SEAT_OUTPUT_MAX_BYTES),
      ...(result.error ? { error: result.error.message } : {}),
      ...((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? { timedOut: true } : {})
    };
  } catch (error) {
    return { status: null, stdout: '', stderr: '', error: error instanceof Error ? error.message : String(error) };
  } finally {
    for (const fd of [outFd, errFd]) if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort; the dir is empty of secrets */ } }
  }
  };
}

export const runRemoteSeatInstall: RemoteSeatInstaller = makeRemoteSeatInstaller(REMOTE_SEAT_INSTALL_TIMEOUT_MS);

const SAFE_REMOTE_DIR = /^\/[A-Za-z0-9._/-]+$/;

/** Which remote requirement a failed install named, as a user-facing refusal. Pure so every branch is testable. */
export function describeRemoteSeatFailure(
  result: RemoteSeatInstallResult,
  context: { host: string; binary: string; reversePort: number; engineRefusal?: string }
): string {
  const { host, binary, reversePort } = context;
  const marker = /ZCC_SEAT_ERR=(\w+)/.exec(result.stdout)?.[1];
  switch (marker) {
    case 'home': return `${host} has no writable home directory ($HOME), so the seat plugin cannot be installed there`;
    case 'tar': return `${host} has no tar command, so the seat plugin cannot be installed there`;
    case 'binary': return `${binary} is not on the PATH of ${host}; install it there to run this seat`;
    case 'auth': return `${binary} on ${host} is logged out; log in to it on that host and relaunch the seat`;
    case 'engine': return context.engineRefusal?.replaceAll('{host}', host) ?? `${binary} on ${host} is not an engine this seat can run on`;
    case 'extract': return `the seat plugin could not be unpacked on ${host}`;
    default: break;
  }
  if (/remote port forwarding failed/i.test(result.stderr)) {
    return `ssh could not bind remote port ${reversePort} on ${host}, so the seat could not reach back to this app for its tool gate and MCP tools (port in use, or AllowTcpForwarding or GatewayPorts disallow it on the remote)`;
  }
  if (result.timedOut) return `ssh to ${host} timed out while installing the seat plugin`;
  const detail = (result.error ?? result.stderr).trim().split('\n').slice(-1)[0]?.slice(0, 200) ?? '';
  return `ssh to ${host} failed while installing the seat plugin (it must connect without a password prompt)${detail ? `: ${detail}` : ''}`;
}

/** Run the install and return the remote plugin directory, or throw a refusal naming what is missing. */
export function installRemoteSeatPlugin(
  input: RemoteSeatInstallInput & { host: string; reversePort: number },
  env: NodeJS.ProcessEnv,
  installer: RemoteSeatInstaller = runRemoteSeatInstall
): string {
  const result = installer(buildRemoteSeatInstall(input), env);
  const dir = /^ZCC_SEAT_DIR=(.+)$/m.exec(result.stdout)?.[1];
  if (result.status === 0 && dir && SAFE_REMOTE_DIR.test(dir)) return dir;
  if (result.status === 0 && dir) {
    throw new Error(
      `Squad seat contract can't be delivered: the home directory of ${input.host} has characters the seat plugin path cannot carry (only letters, digits and . _ / - are allowed)`
    );
  }
  throw new Error(`Squad seat contract can't be delivered: ${describeRemoteSeatFailure(result, {
    host: input.host,
    binary: input.requirements.binary,
    reversePort: input.reversePort,
    engineRefusal: input.requirements.engineRefusal
  })}`);
}
