import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, statfsSync, writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

process.umask(0o077);
const [action, state, ...args] = process.argv.slice(1);
const runtime = join(state, 'runtime');
const entry = join(runtime, 'join.mjs');
const owner = join(state, 'owner.json');
const access = join(state, 'connect-access.json');
const home = realpathSync(homedir());

function check(condition) {
  if (!condition) throw new Error('Invalid machine state');
}

function privateDirectory(path) {
  const info = lstatSync(path);
  check(info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077) && realpathSync(path) === path);
}

function checkout(repository, ref, mode) {
  const url = `https://github.com/${repository}.git`;
  const [organization, name] = repository.split('/');
  const root = join(home, 'zana-projects');
  const parent = join(root, organization);
  const cwd = join(parent, name);
  const env = { PATH: process.env.PATH, HOME: state, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https', GIT_LFS_SKIP_SMUDGE: '1' };
  const git = (directory, ...params) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'http.followRedirects=false', ...params], {
    cwd: directory, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 45_000, maxBuffer: 16_384
  }).trim();
  for (const path of [root, parent]) {
    if (!existsSync(path) && mode === 'create') mkdirSync(path, { mode: 0o700 });
    privateDirectory(path);
  }
  if (mode === 'create') {
    check(!existsSync(cwd));
    const temporary = mkdtempSync(join(parent, '.checkout-'));
    try {
      git(temporary, 'init', '-q', '--template=');
      git(temporary, 'remote', 'add', 'origin', url);
      const token = readFileSync(0, 'utf8');
      check(!token || /^[\w.-]{1,512}$/.test(token));
      const socket = join(state, 'git.sock');
      const cache = (operation, input) => execFileSync('git', ['credential-cache', '--timeout=60', `--socket=${socket}`, operation], {
        env, cwd: temporary, input, timeout: 5000, stdio: ['pipe', 'ignore', 'ignore']
      });
      const auth = token ? ['-c', 'credential.useHttpPath=true', '-c', `credential.helper=cache --timeout=60 --socket=${socket}`] : [];
      try {
        if (token) cache('store', `url=${url}\nusername=x-access-token\npassword=${token}\n\n`);
        git(temporary, ...auth, 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--depth=1', 'origin', ref);
      } finally { if (token) cache('exit'); }
      git(temporary, 'checkout', '-q', '-b', 'zana', 'FETCH_HEAD');
      if (/^[a-f0-9]{40}$/i.test(ref)) check(git(temporary, 'rev-parse', 'HEAD') === ref.toLowerCase());
      git(temporary, 'config', 'zana.bootstrapRef', ref);
      renameSync(temporary, cwd);
    } finally { rmSync(temporary, { recursive: true, force: true }); }
  }
  privateDirectory(cwd);
  check(lstatSync(join(cwd, '.git')).isDirectory());
  check(git(cwd, 'rev-parse', '--show-toplevel') === cwd);
  check(git(cwd, 'remote', 'get-url', 'origin') === url && git(cwd, 'config', '--local', 'zana.bootstrapRef') === ref);
  git(cwd, 'rev-parse', '--verify', 'HEAD^{commit}');
  return cwd;
}

function install(digest, protocol) {
  const archive = join(state, 'host.tgz');
  const info = lstatSync(archive);
  check(info.isFile() && info.size <= 32 * 1024 * 1024 && createHash('sha256').update(readFileSync(archive)).digest('hex') === digest);
  mkdirSync(runtime, { mode: 0o700 });
  const files = ['package.json', 'join.mjs', 'zcc-provider-bridge-worker.mjs', 'zcc-pi-bridge.mjs', 'zcc-plugin-host-worker.mjs'];
  execFileSync('tar', ['-xzf', archive, '-C', runtime, ...files], { timeout: 15_000, stdio: 'ignore', env: { PATH: process.env.PATH } });
  rmSync(archive);
  for (const file of files) {
    const extracted = lstatSync(join(runtime, file));
    check(extracted.isFile() && extracted.nlink === 1);
  }
  execFileSync(process.execPath, [entry, '--check-protocol', protocol], { cwd: runtime, timeout: 15_000, stdio: 'ignore' });
}

function identity(pid) {
  check(Number.isSafeInteger(pid) && pid > 1);
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ');
    if (fields[0] === 'Z') return null;
    const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    check(command[1] === entry && command[2] === 'join' && /^\d+$/.test(fields[19]));
    return fields[19];
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function start() {
  const { expiresAt, enrollToken, ...grant } = JSON.parse(readFileSync(0, 'utf8'));
  const save = (file, value) => writeFileSync(file, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  save(join(state, 'connect-enroll.json'), { hostId: grant.hostId, expiresAt, enrollToken });
  save(access, grant);
  const env = { ...process.env, ZCC_DATA_DIR: state, ZCC_PROJECT_CATALOGUE_DATA_DIR: state, ZCC_SERVER_URL: grant.serverUrl };
  for (const key of ['ZCC_HOST_AUTO_UPDATE', 'ZCC_HOST_SERVICE_MANAGED', 'ZCC_HOST_REPLACE_ENROLLMENT', 'ZCC_HOST_ENROLL_TOKEN']) delete env[key];
  const child = spawn(process.execPath, [entry, 'join', '--host-id', grant.hostId, '--server-url', grant.serverUrl, '--host-daemon-port', '38888'], {
    env, cwd: home, detached: true, stdio: 'ignore'
  });
  try {
    await once(child, 'spawn');
    const started = identity(child.pid);
    check(started);
    save(owner, { pid: child.pid, started });
    child.unref();
  } catch (error) {
    if (child.kill('SIGKILL')) await once(child, 'exit');
    rmSync(access, { force: true });
    throw error;
  }
}

async function shutdown() {
  if (!existsSync(state)) return;
  privateDirectory(state);
  if (existsSync(owner)) {
    const { pid, started } = JSON.parse(readFileSync(owner, 'utf8'));
    const alive = () => {
      const current = identity(pid);
      check(!current || current === started);
      return current !== null;
    };
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      if (!alive()) break;
      try { process.kill(pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      for (let retry = 0; retry < 40 && alive(); retry++) await delay(50);
    }
    check(!alive());
  } else {
    check(!existsSync(access) && !existsSync(join(state, 'auth.json')));
  }
  rmSync(state, { recursive: true, force: true });
  check(!existsSync(state));
}

try {
  check(state === '/dev/shm/zana-remote-host' && Number(process.versions.node.split('.')[0]) >= 22 && statfsSync(dirname(state)).type === 0x01021994);
  if (action === 'prepare') {
    check(!existsSync(state));
    mkdirSync(state, { mode: 0o700 });
    try { console.log(checkout(...args)); }
    catch (error) { rmSync(state, { recursive: true, force: true }); throw error; }
  } else if (action === 'shutdown') {
    await shutdown();
    console.log('stopped');
  } else {
    privateDirectory(state);
    if (action === 'install') {
      install(...args);
      console.log('installed');
    } else {
      check(action === 'start');
      await start();
      console.log('started');
    }
  }
} catch {
  process.exitCode = 1;
}
