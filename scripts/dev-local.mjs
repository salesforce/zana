#!/usr/bin/env node
/**
 * Prepare shared local-dev env, then run persistent workspace `dev` tasks
 * through Turbo's TUI (`--ui tui`). Browser local-dev (`ZCC_SKIP_DESKTOP=1`)
 * starts Vite; the default path starts electron-vite.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { prepareSignedDevElectron } from './dev-macos-sign.mjs';

export const SERVER_PACKAGE = '@zana-ai/zcc-server';
export const HOST_DAEMON_PACKAGE = '@zana-ai/zcc-host-daemon';
export const APP_UI_PACKAGE = '@zana-ai/zcc-app-ui';
export const DESKTOP_PACKAGE = '@zana-ai/zcc-desktop';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function createDevTurboCommand(skipDesktop, env = process.env) {
  const uiPackage = skipDesktop ? APP_UI_PACKAGE : DESKTOP_PACKAGE;
  // ZCC_DEV_STREAM swaps Turbo's interactive TUI for plain streamed lines so the
  // combined server/host-daemon console can be piped/tee'd to a greppable file
  // (`ZCC_DEV_STREAM=1 pnpm run dev 2>&1 | tee ~/zcc-dev.log`). The TUI captures
  // nothing usable through a pipe; stream mode is line-oriented.
  const ui = env.ZCC_DEV_STREAM ? 'stream' : 'tui';
  return {
    command: 'pnpm',
    args: [
      'exec',
      'turbo',
      'run',
      'dev',
      `--filter=${uiPackage}`,
      `--filter=${SERVER_PACKAGE}`,
      `--filter=${HOST_DAEMON_PACKAGE}`,
      '--ui',
      ui,
      '--concurrency',
      '20',
      '--no-update-notifier'
    ]
  };
}

/** Keep in lockstep with `DEFAULT_DEV_SERVER_PORT` in apps/server/src/http/ports.ts. */
export const DEFAULT_DEV_SERVER_PORT = '8781';
/** Keep in lockstep with `DEFAULT_SERVER_PORT` in apps/server/src/http/ports.ts. */
export const DEFAULT_PACKAGED_SERVER_PORT = '8780';
/** Keep in lockstep with `ZCC_DEV_DATA_DIR_NAME` in apps/host-daemon/src/host-config.ts. */
export const DEFAULT_DEV_DATA_DIR_NAME = '.zcc-dev';
/** Keep in lockstep with `ZCC_DATA_DIR_NAME` in apps/host-daemon/src/host-config.ts. */
export const PACKAGED_DATA_DIR_NAME = '.zcc';

const PACKAGED_TARGET_FLAGS = new Set(['--packaged', '--installed', '--prod']);
const PACKAGED_TARGET_ENV = new Set(['packaged', 'installed', 'prod', 'production']);

function firstNonCommentLine(text) {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    return trimmed;
  }
  return undefined;
}

function readRepoPublicAppUrl() {
  try {
    return firstNonCommentLine(readFileSync(join(repoRoot, 'public-app-url'), 'utf8'));
  } catch {
    return undefined;
  }
}

function readDotenvKey(key) {
  try {
    const text = readFileSync(join(repoRoot, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx < 1 || trimmed.slice(0, idx).trim() !== key) continue;
      let value = trimmed.slice(idx + 1).trim();
      if (
        (value.startsWith("'") && value.endsWith("'"))
        || (value.startsWith('"') && value.endsWith('"'))
      ) {
        value = value.slice(1, -1);
      }
      return value || undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Isolated `~/.zcc-dev` is the default so `pnpm dev` can sit beside the
 * installed app. `--packaged` / `ZCC_DEV_TARGET=packaged` share `~/.zcc`
 * instead (Turbo still — not the .app). `pnpm dev:prod` is the alias.
 * Do not pass `--prod` to `pnpm` itself (`pnpm dev --prod` is pnpm's
 * production-deps flag); use `pnpm start` to open the packaged app, or
 * `pnpm dev -- --packaged` / `pnpm dev:prod` to point Turbo at `~/.zcc`.
 */
export function parseDevTarget(argv = [], env = process.env) {
  const flags = argv.filter((arg) => arg !== '--');
  if (flags.some((arg) => PACKAGED_TARGET_FLAGS.has(arg))) return 'packaged';
  const raw = env.ZCC_DEV_TARGET?.trim().toLowerCase();
  if (raw && PACKAGED_TARGET_ENV.has(raw)) return 'packaged';
  return 'isolated';
}

/** Keep in lockstep with `PEER_BOOT_KEY_ENV` / `DEV_PEER_KEY_FILE_ENV` in apps/server/src/services/peers/protected-key.ts. */
const PEER_BOOT_KEY_ENV = 'ZCC_PEER_STORAGE_BOOT_KEY';
const DEV_PEER_KEY_FILE_ENV = 'ZCC_DEV_PEER_KEY_FILE';
const DEV_PEER_KEY_FILE = 'dev-peer-key';

/**
 * Dev servers run as a plain Node process, so they never see Electron's safeStorage
 * and peer links / invitations would stay off. Keep the key in a 0600 file in the
 * (isolated, dev-only) data dir and hand the server only its path; the server ignores
 * env secrets. The file holds the key in the clear: dev only, never the packaged target.
 */
export function loadOrCreateDevPeerKey(dataDir) {
  const path = join(dataDir, DEV_PEER_KEY_FILE);
  try {
    // Trust an existing key only if it is a regular, single-link file no one else can read or write (lstat: never follow a link).
    const stat = lstatSync(path);
    const ownerOnly = process.platform === 'win32' || (stat.mode & 0o077) === 0;
    if (stat.isFile() && stat.nlink === 1 && ownerOnly) {
      const existing = readFileSync(path, 'utf8').trim();
      if (/^[A-Za-z0-9_-]{43}$/.test(existing)) return existing;
    }
  } catch { /* first run or unreadable: mint a fresh one */ }
  const key = randomBytes(32).toString('base64url');
  // Replace by unlink + exclusive create so a planted symlink or hard link is never written through.
  rmSync(path, { force: true });
  writeFileSync(path, key, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  return key;
}

export function prepareLocalDevEnv(processEnv = process.env, options = {}) {
  const target = options.target ?? parseDevTarget(options.argv ?? [], processEnv);
  const packaged = target === 'packaged';
  const isolatedDataDir = !processEnv.ZCC_DATA_DIR && !packaged;
  const isolatedPort = !processEnv.ZCC_SERVER_PORT && !packaged;
  const serverPort =
    processEnv.ZCC_SERVER_PORT ?? (packaged ? DEFAULT_PACKAGED_SERVER_PORT : DEFAULT_DEV_SERVER_PORT);
  const skipDesktop = processEnv.ZCC_SKIP_DESKTOP === '1';
  const home = processEnv.HOME?.trim() || homedir();
  const defaultDirName = packaged ? PACKAGED_DATA_DIR_NAME : DEFAULT_DEV_DATA_DIR_NAME;
  const dataDir = processEnv.ZCC_DATA_DIR ?? join(home, defaultDirName);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const enrollToken =
    (processEnv.ZCC_HOST_ENROLL_TOKEN && processEnv.ZCC_HOST_ENROLL_TOKEN.length >= 16
      ? processEnv.ZCC_HOST_ENROLL_TOKEN
      : null) ??
    randomBytes(32).toString('hex');

  const env = {
    ...processEnv,
    ZCC_SERVER_PORT: serverPort,
    ZCC_DATA_DIR: dataDir,
    ZCC_HOST_ENROLL_TOKEN: enrollToken,
    ZCC_PRODUCT_SERVER_CREDENTIAL: processEnv.ZCC_PRODUCT_SERVER_CREDENTIAL ?? randomBytes(32).toString('hex'),
    ZCC_SERVER_URL: `http://127.0.0.1:${serverPort}/`
  };
  if (!packaged && !processEnv[DEV_PEER_KEY_FILE_ENV]) {
    loadOrCreateDevPeerKey(dataDir);
    env[DEV_PEER_KEY_FILE_ENV] = join(dataDir, DEV_PEER_KEY_FILE);
  }
  delete env[PEER_BOOT_KEY_ENV];
  if (!processEnv.ZCC_EXTENSIONS_DIR) {
    env.ZCC_EXTENSIONS_DIR = join(dataDir, 'extensions');
  }
  if (!processEnv.ZCC_APP_URL) {
    const fromDotenv = readDotenvKey('ZCC_APP_URL');
    const fromFile = readRepoPublicAppUrl();
    const publicAppUrl = fromDotenv || fromFile;
    if (publicAppUrl) env.ZCC_APP_URL = publicAppUrl.replace(/\/$/, '');
  }

  return {
    skipDesktop,
    isolated: isolatedDataDir,
    isolatedPort,
    target,
    env
  };
}

/**
 * Vite's optimized dependencies embed resolved package files. A partial pnpm
 * install can leave React and ReactDOM from different versions in this cache,
 * which fails before the renderer can mount an error boundary.
 */
export function clearViteDependencyCache(root = repoRoot) {
  rmSync(join(root, 'apps', 'app', 'node_modules', '.vite'), { recursive: true, force: true });
}

export function formatDevTargetBanner(prepared) {
  const dataDir = prepared.env.ZCC_DATA_DIR;
  const port = prepared.env.ZCC_SERVER_PORT;
  if (prepared.target === 'packaged') {
    return `[zcc dev] using packaged ${dataDir} on :${port} — quit the installed Zana app first (pnpm start launches the .app; pnpm dev for isolated ~/.zcc-dev)\n`;
  }
  if (prepared.isolated) {
    return `[zcc dev] isolated to ${dataDir} on :${port} (pnpm start for the packaged app)\n`;
  }
  return null;
}

export function spawnDevTurbo(args) {
  const command = createDevTurboCommand(args.skipDesktop);
  return args.spawnImpl(command.command, command.args, {
    stdio: 'inherit',
    env: args.env,
    cwd: args.cwd ?? repoRoot,
    shell: process.platform === 'win32'
  });
}

export function attachDevProcessLifecycle(child, proc = process) {
  const shutdown = () => {
    if (child.pid) child.kill('SIGTERM');
  };
  proc.on('SIGINT', shutdown);
  proc.on('SIGTERM', shutdown);
  child.on('exit', (code, signal) => {
    if (signal) {
      proc.exitCode = 1;
      return;
    }
    proc.exit(code ?? 0);
  });
  return shutdown;
}

export function isCliEntry(argv1, moduleHref = import.meta.url) {
  return Boolean(argv1 && resolve(argv1) === fileURLToPath(moduleHref));
}

// Resolve only at launch. Environment preparation is also used by scripts,
// web-only servers and fixtures that must never touch the user's Keychain.
export function devElectronPath(env, platform = process.platform, sign = prepareSignedDevElectron) {
  if (platform !== 'darwin' || env.ZCC_SKIP_DESKTOP === '1' || env.ZCC_E2E_HOME || env.ELECTRON_EXEC_PATH) {
    return env.ELECTRON_EXEC_PATH;
  }
  const selection = (env.ZCC_DEV_SIGN_IDENTITY ?? readDotenvKey('ZCC_DEV_SIGN_IDENTITY'))?.trim();
  if (!selection || selection === 'off') return undefined;
  return sign(repoRoot, selection);
}

function runMain() {
  const target = parseDevTarget(process.argv.slice(2), process.env);
  const prepared = prepareLocalDevEnv(process.env, { target, argv: process.argv.slice(2) });
  const executable = devElectronPath(prepared.env);
  if (executable) prepared.env.ELECTRON_EXEC_PATH = executable;
  clearViteDependencyCache();
  const banner = formatDevTargetBanner(prepared);
  if (banner) process.stderr.write(banner);
  const child = spawnDevTurbo({
    env: prepared.env,
    skipDesktop: prepared.skipDesktop,
    spawnImpl: spawn
  });
  attachDevProcessLifecycle(child);
}

if (isCliEntry(process.argv[1])) {
  runMain();
}
