import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildRemoteSeatInstall,
  buildSeatTar,
  describeRemoteSeatFailure,
  installRemoteSeatPlugin,
  makeRemoteSeatInstaller,
  REMOTE_SEAT_OUTPUT_MAX_BYTES,
  REMOTE_SEAT_PAYLOAD_MAX_BYTES,
  runRemoteSeatInstall,
  type RemoteSeatInstallInput
} from '../remote-seat-delivery.js';

const SECRET = 'cred-0123456789abcdef';
const input = (over: Partial<RemoteSeatInstallInput> = {}): RemoteSeatInstallInput => ({
  target: 'dev@box',
  jumpOpts: [],
  reverse: '49500:127.0.0.1:39999',
  id: '11111111-2222-3333-4444-555555555555',
  dirName: 'zcc-seat',
  files: [
    { path: '.cursor-plugin/plugin.json', contents: '{}' },
    { path: 'mcp.json', contents: `{"url":"http://127.0.0.1:49500/mcp/p/s/${SECRET}"}` }
  ],
  requirements: { binary: 'cursor-agent', authCheck: 'echo auth-check' },
  ...over
});

/** Read ustar entries back: name, mode octal, body. */
function readTar(buf: Buffer): Array<{ name: string; mode: string; type: string; body: string }> {
  const out = [];
  for (let off = 0; off + 512 <= buf.length; ) {
    const head = buf.subarray(off, off + 512);
    if (head.every((b) => b === 0)) break;
    const name = head.subarray(0, 100).toString().replace(/\0.*$/, '');
    const mode = head.subarray(100, 107).toString();
    const size = parseInt(head.subarray(124, 135).toString(), 8);
    const type = head.subarray(156, 157).toString();
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : head[i]!;
    expect(parseInt(head.subarray(148, 154).toString(), 8)).toBe(sum);
    out.push({ name, mode, type, body: buf.subarray(off + 512, off + 512 + size).toString() });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

describe('buildSeatTar', () => {
  it('emits directories 0500 before files 0400 under the fixed basename', () => {
    const entries = readTar(buildSeatTar('zcc-seat', input().files));
    expect(entries.map((e) => e.name)).toEqual(['zcc-seat/', 'zcc-seat/.cursor-plugin/', 'zcc-seat/.cursor-plugin/plugin.json', 'zcc-seat/mcp.json']);
    expect(entries.filter((e) => e.type === '5').every((e) => e.mode === '0000500')).toBe(true);
    expect(entries.filter((e) => e.type === '0').every((e) => e.mode === '0000400')).toBe(true);
    expect(entries.at(-1)!.body).toContain(SECRET);
  });
  it('rejects path escapes, absolute paths and bad basenames', () => {
    for (const path of ['../x', '/etc/passwd', 'a/../../b', 'a//b', './a']) {
      expect(() => buildSeatTar('zcc-seat', [{ path, contents: 'x' }])).toThrow(/escapes/);
    }
    expect(() => buildSeatTar('../zcc', [])).toThrow(/invalid seat plugin directory/);
    expect(() => buildSeatTar('a/b', [])).toThrow(/invalid/);
  });
  it('rejects an over-long entry name and an oversized payload', () => {
    expect(() => buildSeatTar('zcc-seat', [{ path: 'a'.repeat(120), contents: 'x' }])).toThrow(/too long/);
    expect(() => buildSeatTar('zcc-seat', [{ path: 'big', contents: 'x'.repeat(REMOTE_SEAT_PAYLOAD_MAX_BYTES) }])).toThrow(/too large/);
  });
});

describe('buildSeatTar with a real tar', () => {
  it('extracts to a read-only plugin directory', () => {
    const dest = mkdtempSync(join(tmpdir(), 'zcc-tar-test-'));
    try {
      const res = spawnSync('tar', ['-xf', '-', '-C', dest], { input: buildSeatTar('zcc-seat', input().files) });
      expect(res.status).toBe(0);
      expect(readFileSync(join(dest, 'zcc-seat/mcp.json'), 'utf8')).toContain(SECRET);
      expect(statSync(join(dest, 'zcc-seat/mcp.json')).mode & 0o777).toBe(0o400);
      expect(statSync(join(dest, 'zcc-seat/.cursor-plugin')).mode & 0o777).toBe(0o500);
    } finally {
      spawnSync('chmod', ['-R', 'u+w', dest]);
      rmSync(dest, { recursive: true, force: true });
    }
  });
});

describe('buildRemoteSeatInstall', () => {
  it('keeps the credential and persona out of ssh argv; they travel only on stdin', () => {
    const cmd = buildRemoteSeatInstall(input());
    expect(cmd.args.join(' ')).not.toContain(SECRET);
    expect(cmd.input.toString()).toContain(SECRET);
    expect(cmd.args).toEqual(expect.arrayContaining(['-T', '-R', '49500:127.0.0.1:39999', 'dev@box']));
    expect(cmd.args.join(' ')).toContain('ExitOnForwardFailure=yes');
    expect(cmd.args.join(' ')).toContain('BatchMode=yes');
  });
  it('places the jump host and sweeps idle seat directories without touching the current id', () => {
    const cmd = buildRemoteSeatInstall(input({ jumpOpts: ['-J', 'bastion'] }));
    expect(cmd.args).toEqual(expect.arrayContaining(['-J', 'bastion']));
    const script = cmd.args.at(-1)!;
    expect(script).toContain('-mtime +0');
    expect(script).toContain(".zcc-seats");
    expect(script).toContain('! -name');
    expect(script).toContain('command -v tar');
    expect(script).toMatch(/command -v .*cursor-agent/);
    expect(script).toContain('echo auth-check');
  });
  it('refuses an id that could inject into the remote script', () => {
    expect(() => buildRemoteSeatInstall(input({ id: "x'; rm -rf ~; '" }))).toThrow(/invalid seat session id/);
  });
  it('quotes a hostile binary name', () => {
    const script = buildRemoteSeatInstall(input({ requirements: { binary: "a'b;c" } })).args.at(-1)!;
    expect(script).not.toMatch(/command -v a'b;c/);
    expect(script).toContain("a'");
  });
});

describe('describeRemoteSeatFailure', () => {
  const ctx = { host: 'box', binary: 'cursor-agent', reversePort: 49500 };
  const r = (stdout = '', stderr = '', extra = {}) => ({ status: 1, stdout, stderr, ...extra });
  it.each([
    ['home', /no writable home directory/],
    ['tar', /no tar command/],
    ['binary', /cursor-agent is not on the PATH of box/],
    ['auth', /logged out/],
    ['extract', /could not be unpacked/]
  ])('names the %s failure', (marker, re) => {
    expect(describeRemoteSeatFailure(r(`ZCC_SEAT_ERR=${marker}\n`), ctx)).toMatch(re);
  });
  it('names the unconfirmed reverse bind', () => {
    expect(describeRemoteSeatFailure(r('', 'Error: remote port forwarding failed for listen port 49500'), ctx)).toMatch(/could not bind remote port 49500/);
  });
  it('names a timeout, a spawn error and a plain ssh failure', () => {
    expect(describeRemoteSeatFailure(r('', '', { timedOut: true }), ctx)).toMatch(/timed out/);
    expect(describeRemoteSeatFailure(r('', '', { error: 'spawn ssh ENOENT' }), ctx)).toMatch(/ENOENT/);
    expect(describeRemoteSeatFailure(r('', 'Permission denied (publickey).'), ctx)).toMatch(/without a password prompt.*Permission denied/);
    expect(describeRemoteSeatFailure(r(), ctx)).toMatch(/ssh to box failed/);
  });
});

describe('installRemoteSeatPlugin', () => {
  const full = { ...input(), host: 'box', reversePort: 49500 };
  it('returns the remote directory the install reported', () => {
    const installer = vi.fn(() => ({ status: 0, stdout: 'ZCC_SEAT_DIR=/home/dev/.zcc-seats/abc/zcc-seat\n', stderr: '' }));
    expect(installRemoteSeatPlugin(full, {}, installer)).toBe('/home/dev/.zcc-seats/abc/zcc-seat');
    expect(installer).toHaveBeenCalledOnce();
  });
  it('throws a specific refusal on a failed install', () => {
    expect(() => installRemoteSeatPlugin(full, {}, () => ({ status: 22, stdout: 'ZCC_SEAT_ERR=binary\n', stderr: '' })))
      .toThrow(/Squad seat contract can't be delivered: cursor-agent is not on the PATH of box/);
  });
  it('refuses a success that reports an unsafe directory', () => {
    expect(() => installRemoteSeatPlugin(full, {}, () => ({ status: 0, stdout: 'ZCC_SEAT_DIR=/x;rm -rf ~\n', stderr: '' }))).toThrow(/home directory of .* characters/);
    expect(() => installRemoteSeatPlugin(full, {}, () => ({ status: 25, stdout: 'ZCC_SEAT_ERR=engine\n', stderr: '' }))).toThrow(/not an engine this seat can run on/);
    expect(() => installRemoteSeatPlugin({ ...full, requirements: { ...full.requirements, engineRefusal: 'custom engine text' } }, {}, () => ({ status: 25, stdout: 'ZCC_SEAT_ERR=engine\n', stderr: '' }))).toThrow(/custom engine text/);
    expect(() => installRemoteSeatPlugin(full, {}, () => ({ status: 0, stdout: '', stderr: '' }))).toThrow(/failed/);
  });
});

describe.skipIf(process.platform === 'win32')('remote install script run by a real sh', () => {
  function run(over: Partial<RemoteSeatInstallInput> = {}, setup: (home: string, bin: string) => void = () => {}) {
    const home = mkdtempSync(join(tmpdir(), 'zcc-home-test-'));
    const bin = join(home, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'cursor-agent'), '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
    setup(home, bin);
    const cmd = buildRemoteSeatInstall(input(over));
    const script = cmd.args.at(-1)!;
    const res = spawnSync('sh', ['-c', script.replace(/^sh -c /, 'sh -c ')], { input: cmd.input, encoding: 'utf8', env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } });
    return { home, res };
  }
  const cleanup = (home: string) => { spawnSync('chmod', ['-R', 'u+w', home]); rmSync(home, { recursive: true, force: true }); };

  it('installs the plugin 0400/0500 under ~/.zcc-seats/<id>/ and reports the directory', () => {
    const { home, res } = run();
    try {
      expect(res.status).toBe(0);
      const dir = /ZCC_SEAT_DIR=(\S+)/.exec(res.stdout)![1]!;
      expect(dir).toBe(join(home, '.zcc-seats', input().id, 'zcc-seat'));
      expect(statSync(join(dir, 'mcp.json')).mode & 0o777).toBe(0o400);
      expect(statSync(join(home, '.zcc-seats')).mode & 0o777).toBe(0o700);
    } finally { cleanup(home); }
  });
  it('replaces a prior install of the same id and sweeps other idle seat directories', () => {
    const { home, res } = run({}, (h) => {
      const idle = join(h, '.zcc-seats', 'idle-old');
      mkdirSync(join(idle, 'zcc-seat'), { recursive: true });
      writeFileSync(join(idle, 'zcc-seat', 'f'), 'x', { mode: 0o400 });
      chmodSync(join(idle, 'zcc-seat'), 0o500);
      spawnSync('touch', ['-t', '200001010000', idle]);
      const fresh = join(h, '.zcc-seats', 'fresh-live');
      mkdirSync(fresh);
      const same = join(h, '.zcc-seats', input().id, 'zcc-seat');
      mkdirSync(same, { recursive: true });
      writeFileSync(join(same, 'stale'), 's', { mode: 0o400 });
      chmodSync(same, 0o500);
    });
    try {
      expect(res.status).toBe(0);
      expect(existsSync(join(home, '.zcc-seats', 'idle-old'))).toBe(false);
      expect(existsSync(join(home, '.zcc-seats', 'fresh-live'))).toBe(true);
      expect(existsSync(join(home, '.zcc-seats', input().id, 'zcc-seat', 'stale'))).toBe(false);
      expect(existsSync(join(home, '.zcc-seats', input().id, 'zcc-seat', 'mcp.json'))).toBe(true);
    } finally { cleanup(home); }
  });
  it('names a missing binary, and a logged-out harness via the auth check', () => {
    const missing = run({ requirements: { binary: 'no-such-agent-binary' } });
    try { expect(missing.res.stdout).toContain('ZCC_SEAT_ERR=binary'); expect(missing.res.status).toBe(22); } finally { cleanup(missing.home); }
    const loggedOut = run({ requirements: { binary: 'cursor-agent', authCheck: 'echo ZCC_SEAT_ERR=auth; exit 24' } });
    try { expect(loggedOut.res.stdout).toContain('ZCC_SEAT_ERR=auth'); expect(loggedOut.res.status).toBe(24); } finally { cleanup(loggedOut.home); }
  });
  it('names an unusable home directory', () => {
    const cmd = buildRemoteSeatInstall(input());
    const res = spawnSync('sh', ['-c', cmd.args.at(-1)!.replace(/^sh -c /, 'sh -c ')], { input: cmd.input, encoding: 'utf8', env: { HOME: '/nonexistent-zcc-home', PATH: '/usr/bin:/bin' } });
    expect(res.stdout).toContain('ZCC_SEAT_ERR=home');
    expect(res.status).toBe(20);
  });
});

describe('runRemoteSeatInstall at the process boundary (fake ssh on PATH)', () => {
  const dirs: string[] = [];
  const setup = (script: string) => {
    const root = mkdtempSync(join(tmpdir(), 'seat-ssh-test-'));
    dirs.push(root);
    const bin = join(root, 'bin');
    const scratch = join(root, 'tmp');
    mkdirSync(bin);
    mkdirSync(scratch);
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, 'ssh'), 0o755);
    const env = { PATH: `${bin}:/usr/bin:/bin`, TMPDIR: scratch } as NodeJS.ProcessEnv;
    return { root, bin, scratch, env };
  };
  const command = { args: ['-T', 'host'], input: Buffer.from('ARCHIVE-BYTES') };
  const withTmp = <T>(scratch: string, fn: () => T): T => {
    const before = process.env.TMPDIR;
    process.env.TMPDIR = scratch;
    try { return fn(); } finally { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before; }
  };
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it('reads the final marker line even when ssh prints far more than 8192 bytes, and passes stdin through', () => {
    const { scratch, env, root } = setup(`cat > "${'${0%/*}'}/../stdin.txt"\nawk 'BEGIN { for (i = 0; i < 6000; i++) print "banner line " i " padding padding padding" }'\necho ZCC_SEAT_DIR=/home/u/.zcc-seats/x/zcc-seat`);
    const result = withTmp(scratch, () => runRemoteSeatInstall(command, env));
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(8192);
    expect(result.stdout.length).toBeLessThanOrEqual(REMOTE_SEAT_OUTPUT_MAX_BYTES);
    expect(result.stdout.trimEnd().endsWith('ZCC_SEAT_DIR=/home/u/.zcc-seats/x/zcc-seat')).toBe(true);
    expect(readFileSync(join(root, 'stdin.txt'), 'utf8')).toBe('ARCHIVE-BYTES');
  });

  it('captures stderr and a non-zero status', () => {
    const { scratch, env } = setup('cat >/dev/null; echo "Permission denied (publickey)." >&2; exit 255');
    const result = withTmp(scratch, () => runRemoteSeatInstall(command, env));
    expect(result.status).toBe(255);
    expect(result.stderr).toContain('Permission denied');
  });

  it('captures into 0600 files in a private directory and removes it on success and on failure', () => {
    const { scratch, env, root } = setup(`d=$(ls -d "$TMPDIR"/zcc-seat-ssh-*)\nls -ln "$d" > "${'${0%/*}'}/../listing.txt"\nls -ldn "$d" >> "${'${0%/*}'}/../listing.txt"\ncat >/dev/null`);
    withTmp(scratch, () => runRemoteSeatInstall(command, env));
    const listing = readFileSync(join(root, 'listing.txt'), 'utf8');
    expect(listing.match(/-rw-------/g)).toHaveLength(2);
    expect(listing).toMatch(/drwx------/);
    expect(existsSync(scratch) && statSync(scratch).isDirectory()).toBe(true);
    expect(readdirSync(scratch)).toEqual([]);
    const failing = setup('exit 3');
    withTmp(failing.scratch, () => runRemoteSeatInstall(command, failing.env));
    expect(readdirSync(failing.scratch)).toEqual([]);
  });

  it('reports a timeout and still cleans up', () => {
    const { scratch, env } = setup('exec sleep 5');
    const result = withTmp(scratch, () => makeRemoteSeatInstaller(300)(command, env));
    expect(result.timedOut).toBe(true);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('reports a missing ssh as an error rather than throwing, and cleans up', () => {
    const { scratch } = setup('exit 0');
    const result = withTmp(scratch, () => runRemoteSeatInstall(command, { PATH: join(scratch, 'nowhere') } as NodeJS.ProcessEnv));
    expect(result.error).toMatch(/ENOENT/);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('reports a failure to prepare the capture files as an error', () => {
    const result = withTmp('/definitely/not/a/dir', () => runRemoteSeatInstall(command, process.env));
    expect(result.status).toBeNull();
    expect(result.error).toBeTruthy();
  });
});
