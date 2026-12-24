import type { PluginSandboxDenials } from '@zana-ai/zcc-domain/product';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir } from 'node:fs/promises';
import { accessSync, constants as fsConstants, existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { homedir, platform as osPlatform } from 'node:os';
import type { PluginSandboxGrants } from '@zana-ai/zcc-domain';
import { resolveZccDataDir } from '@zana-ai/zcc-host-daemon/host-config';
import { buildForkDenySeccomp, SECCOMP_FILTER_UNSUPPORTED } from './plugin-sandbox-seccomp.js';

/**
 * OS sandbox launcher for the plugin worker process (H7): macOS Seatbelt (S2) and Linux bubblewrap (S3).
 *
 * A worker thread cannot be sandboxed by the OS; since S1 the worker is its own process, so it can be started under
 * `sandbox-exec`. This module only builds the profile and the argv. It names no plugin (Rule 6).
 *
 * States, always visible, never a silent fallback:
 *   - `off`         enforcement was not requested; the worker runs as before.
 *   - `enforced`    the worker runs under the profile below; a denied operation fails with EPERM.
 *   - `unavailable` enforcement was requested on an OS with no backend yet (not Linux or macOS); the worker runs unsandboxed.
 * On macOS, enforcement requested without a usable `sandbox-exec` throws: the plugin is refused (decision D2). On Linux
 * a failed bubblewrap probe throws the same way, carrying the probe's first stderr line (#1214). Only OSes with no
 * backend at all (Windows, until S5) report `unavailable` and run unsandboxed.
 *
 * Seatbelt has no log-only mode, so gaps are found by running an enforcing profile in a dev and e2e harness
 * (`e2e/plugin-sandbox-harness.spec.ts`). User builds enforce by default (#1214 PR 8); `AppConfig.pluginSandbox: 'off'` or
 * `ZCC_PLUGIN_SANDBOX=off` is the rollback. Denials from `sandbox-exec -p` profiles do not
 * reach the unified log on managed machines, so the harness looks for degraded plugins and EPERM in worker stderr.
 */

/**
 * Server-side roots the worker must never read or rewrite: the data dir holding `config.json` (where `pluginSandbox`
 * lives) and any explicit `ZCC_DATA_DIR` / `ZCC_CENTER_DIR`. The data dir comes from the same resolver the config
 * store uses, so it is included even when neither variable is set (`~/.zcc`).
 */
export function resolveSandboxDenyRoots(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] {
  const roots = [resolveZccDataDir(env, home), env.ZCC_DATA_DIR, env.ZCC_CENTER_DIR]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '');
  return [...new Set(roots)];
}

/**
 * #1214 PR 8: the sandbox is on unless explicitly turned off. Precedence: `ZCC_PLUGIN_SANDBOX=off` (env), then
 * `AppConfig.pluginSandbox` (`'off'` disables, `'enforce'` or unset enforces). Config/env only, never settable over HTTP.
 */
export function pluginSandboxEnforced(config: { pluginSandbox?: 'off' | 'enforce' } | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ZCC_PLUGIN_SANDBOX?.trim().toLowerCase() === 'off') return false;
  return config?.pluginSandbox !== 'off';
}

/**
 * Plain-language Inbox notice for a refused sandbox (#1214 PR 8). Leads with the effect and one next step; the raw
 * probe reason goes last. `reason` is the thrown `Plugin sandbox unavailable: ...` message.
 */
export function describeSandboxUnavailable(reason: string, platform: NodeJS.Platform = osPlatform()): { subject: string; comments: string } {
  const detail = reason.replace(/^Plugin sandbox unavailable:\s*/i, '').trim();
  // The sysctl only fixes the AppArmor user-namespace restriction (bwrap: "setting up uid map" / "user namespace"). Any other
  // Linux failure (SELinux, container seccomp, missing bwrap) gets no sysctl, which would lower a host control for nothing.
  const userns = platform === 'linux' && /uid map|user namespace|unprivileged_userns/i.test(detail);
  const lines = [
    'Zana runs plugins in a protected area so they cannot touch your files. Your system is blocking that area, so Zana has not started these plugins. Everything else works.',
    ''
  ];
  if (userns) {
    lines.push(
      '**To fix it** (needs admin rights; if you do not have them, send this message to your IT admin), run this once, then restart Zana:',
      '',
      '```',
      'sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0',
      '```',
      ''
    );
  } else if (platform === 'linux') {
    lines.push('**To fix it**, ask your IT admin to check that bubblewrap (`/usr/bin/bwrap`) is installed and that SELinux or the container profile allows it to create a sandbox, then restart Zana.', '');
  } else if (platform === 'darwin') {
    lines.push('**To fix it**, ask your IT admin: `/usr/bin/sandbox-exec` is missing or blocked on this Mac. Restart Zana afterwards.', '');
  } else {
    lines.push('**To fix it**, ask your IT admin to check that the operating system allows sandboxed processes, then restart Zana.', '');
  }
  lines.push(
    'Prefer to run plugins without protection (not recommended)? Set `ZCC_PLUGIN_SANDBOX=off` or `"pluginSandbox": "off"` in your Zana config. See the plugin sandbox guide in the Zana docs.',
    '',
    `Technical detail: ${detail}`
  );
  return { subject: 'Plugins are turned off on this computer', comments: lines.join('\n') };
}

export type PluginSandboxMode = 'off' | 'enforced' | 'unavailable';

export interface PluginSandboxState {
  mode: PluginSandboxMode;
  /** Why the worker is not enforced, when the mode is not `off`'s default meaning. */
  reason?: string;
  /**
   * Operations the worker saw refused (EPERM, EACCES, EROFS), reported by the in-worker shim (#1214 PR 4). Only under
   * `enforced`. `total` is a floor (the worker stops reporting after a cap); `samples` are distinct and capped. EACCES
   * can be an ordinary file mode, so treat entries as "possible denial".
   */
  denials?: PluginSandboxDenials;
}

export type { PluginSandboxDenials };

export interface PluginSandboxSpec {
  /** Plugin install root (read-only). */
  pluginRoot: string;
  /** The plugin's own data directory (read and write). */
  dataDir: string;
  /** Extra read-only roots: the worker entry's package, its `node_modules`, the SQLite addon, the runtime binary. */
  readRoots?: readonly string[];
  /** Roots whose contents must stay unreadable even inside HOME (server data dir, host token files). */
  denyReadRoots?: readonly string[];
  /** The binary the profile must let `sandbox-exec` execute (the worker runtime). */
  execPath: string;
  homeDir?: string;
  /** Declared `zcc.sandbox` grants after `resolveSandboxGrants`. Absent: today's worker profile. */
  grants?: ResolvedSandboxGrants;
}

/** `zcc.sandbox` made concrete: canonical absolute paths only. Built by `resolveSandboxGrants`; never trust raw manifest strings. */
export interface ResolvedSandboxGrants {
  readRoots: string[];
  writeRoots: string[];
  /** Absolute, symlink-resolved executables. Seatbelt allows exactly these (and fork); bubblewrap cannot filter exec. */
  execPaths: string[];
  /** False denies outbound IP and inbound IP. Neither backend can scope by host. */
  network: boolean;
  /** Declared entries that were refused, each with the reason (too broad, inside a deny root, not found). Shown to the user. */
  dropped: string[];
}

/**
 * A fresh HOME may lack the parent directories a worker cannot create.
 * Only prepare exact, already-approved private directory conventions. Arbitrary
 * write grants can denote files, and must never cause host filesystem writes.
 */
export async function preparePluginDirectories(
  pluginId: string,
  spec: Pick<PluginSandboxSpec, 'homeDir' | 'grants' | 'denyReadRoots'>,
): Promise<void> {
  const roots = spec.grants?.writeRoots;
  if (!roots?.length || !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(pluginId)) return;
  const home = canonicalPath(spec.homeDir ?? homedir());
  for (const parts of [['.config', 'zana', pluginId], ['.local', 'share', `zana-${pluginId}`, 'runtime']]) {
    const target = join(home, ...parts);
    if (!roots.includes(target)) continue;
    // A symlink may have changed since resolution. Do not create anything
    // through it, or inside a protected root, even when a parent is missing.
    const denied = (spec.denyReadRoots ?? []).map(canonicalPath);
    if (denied.some(path => isInside(target, path) || isInside(path, target))) continue;
    let cursor = home;
    for (const part of parts) {
      cursor = join(cursor, part);
      try {
        if (!(await lstat(cursor)).isDirectory()) throw new Error('Plugin storage requires a directory without symbolic links.');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        if (canonicalPath(cursor) !== cursor) throw new Error('Plugin storage path changed during setup.');
        try { await mkdir(cursor, { mode: 0o700 }); }
        catch (conflict) {
          if ((conflict as NodeJS.ErrnoException).code !== 'EEXIST' || !(await lstat(cursor)).isDirectory()) throw conflict;
        }
      }
    }
  }
}

export interface RawSandboxGrants {
  fs?: { read?: readonly string[]; write?: readonly string[] };
  net?: boolean;
  exec?: readonly string[];
}

export interface PluginSandboxProbe {
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
  /** Linux: result of starting a real bubblewrap sandbox. Tests inject it; production runs and caches `probeBwrap`. */
  bwrap?: () => BwrapProbeResult;
  /** Linux: whether a path to hide is a directory (hidden with a tmpfs) or a file (hidden with /dev/null). */
  isDirectory?: (path: string) => boolean;
}

export interface BwrapProbeResult {
  ok: boolean;
  /** Absolute path of the `bwrap` binary, set when `ok`. */
  path?: string;
  /** Why the sandbox cannot start, set when not `ok`. */
  reason?: string;
}

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
/** Fixed locations only, like `SANDBOX_EXEC`: a PATH lookup would let a planted `bwrap` run as the sandbox. */
export const BWRAP_CANDIDATES: readonly string[] = ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'];
const BWRAP_PROBE_TIMEOUT_MS = 5_000;

/** Scratch locations a Node process legitimately writes to. */
const WRITABLE_SCRATCH: readonly string[] = ['/private/tmp', '/private/var/folders', '/dev'];

/**
 * Seatbelt matches canonical paths: resolve symlinks (`/var` is `/private/var`). A path that does not exist yet (a
 * data dir at first launch) resolves its nearest existing ancestor and re-appends the missing tail, so the rule still
 * matches once the directory is created.
 */
/**
 * A path inside an Electron `.asar` archive (`.../app.asar/out/main`) exists for Electron's patched fs but not for the
 * kernel, so bubblewrap fails the whole launch with "Not a directory". Bind the archive file itself instead.
 */
export function collapseAsarPath(path: string): string {
  const at = path.indexOf('.asar/');
  return at === -1 ? path : path.slice(0, at + '.asar'.length);
}

export function canonicalPath(path: string): string {
  const absolute = resolve(path);
  const tail: string[] = [];
  let dir = absolute;
  for (;;) {
    try { return join(realpathSync(dir), ...tail.reverse()); } catch { /* missing or unreadable: try the parent */ }
    const parent = dirname(dir);
    if (parent === dir) return absolute;
    tail.push(parse(dir).base);
    dir = parent;
  }
}

/** The declared grants as a snapshot row, plus what `resolveSandboxGrants` would refuse. Shown at consent and on the plugin page. */
export function declaresSandboxGrants(declared: PluginSandboxGrants | undefined): declared is PluginSandboxGrants {
  return declared !== undefined && (declared.fs !== undefined || declared.net !== undefined || declared.netHosts !== undefined || declared.exec !== undefined || declared.env !== undefined || declared.envFrom !== undefined || declared.hostFiles !== undefined || declared.hostServices !== undefined);
}

export function describeSandboxAccess(declared: PluginSandboxGrants, denyReadRoots: readonly string[], platform: NodeJS.Platform = osPlatform()) {
  return {
    declaresGrants: declaresSandboxGrants(declared),
    fsRead: [...declared.fs?.read ?? []], fsWrite: [...declared.fs?.write ?? []], net: declared.net === true,
    netHosts: [...declared.netHosts ?? []], exec: [...declared.exec ?? []], env: [...declared.env ?? []],
    envFrom: (declared.envFrom ?? []).map((entry) => `${entry.name} <- ${[entry.command, ...entry.args ?? []].join(' ')}`),
    hostFiles: (declared.hostFiles ?? []).map((entry) => `${entry.name} <- ${entry.file} (${entry.keys.join(', ')})`),
    // Service and action names only; paths, ports and param ranges are the host's business, and no token is ever shown.
    hostServices: (declared.hostServices ?? []).map((entry) => `${entry.name}: ${entry.actions.map((action) => action.name).join(', ')}`),
    ...(declared.exception ? { exception: declared.exception } : {}),
    // The resolver is POSIX-only (`/`, `:`). Windows has no sandbox backend, so there is nothing it would refuse; do not list every grant as refused.
    dropped: platform === 'win32' ? [] : resolveSandboxGrants(declared, { denyReadRoots }).dropped
  };
}

const isInside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`);

/** A regular file the process may execute: PATH lookup skips a non-executable shadow earlier on PATH, as a shell does. */
export function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch { return false; }
}

/**
 * Turn declared grants into canonical roots. Refuses what would defeat the sandbox: a root, HOME itself or any parent
 * of HOME, anything overlapping a deny root (server data dir, token files), relative or `..` paths. A write root is also
 * readable. `net` defaults to false once a block exists: declaring grants is opting in to a narrower profile.
 */
export function resolveSandboxGrants(
  raw: RawSandboxGrants,
  options: { homeDir?: string; denyReadRoots?: readonly string[]; pathEnv?: string; exists?: (path: string) => boolean } = {}
): ResolvedSandboxGrants {
  const home = canonicalPath(options.homeDir ?? homedir());
  const denyRoots = (options.denyReadRoots ?? []).map(canonicalPath);
  const exists = options.exists ?? isExecutableFile;
  const dropped: string[] = [];
  const pathRoot = (entry: string): string | undefined => {
    const expanded = entry === '~' ? home : entry.startsWith('~/') ? join(home, entry.slice(2)) : entry;
    if (!expanded.startsWith('/') || expanded.split('/').includes('..')) { dropped.push(`${entry}: must be absolute or ~/-relative without ..`); return undefined; }
    const canonical = canonicalPath(expanded);
    if (canonical === parse(canonical).root || isInside(home, canonical)) { dropped.push(`${entry}: too broad (HOME or a parent of it)`); return undefined; }
    if (denyRoots.some((deny) => isInside(canonical, deny) || isInside(deny, canonical))) { dropped.push(`${entry}: overlaps a protected root`); return undefined; }
    return canonical;
  };
  const unique = (values: (string | undefined)[]): string[] => [...new Set(values.filter((value): value is string => value !== undefined))];
  const writeRoots = unique((raw.fs?.write ?? []).map(pathRoot));
  const readRoots = unique([...(raw.fs?.read ?? []).map(pathRoot), ...writeRoots]);
  const dirs = (options.pathEnv ?? process.env.PATH ?? '').split(':').filter(Boolean);
  const execPaths = unique((raw.exec ?? []).map((entry) => {
    // A versioned helper under a user's home has no portable absolute path.
    // Resolve the literal file once. Never add its directory to PATH or grant
    // a symlink outside HOME access through a home-relative declaration.
    if (entry.startsWith('~/')) {
      if (entry.split('/').some((part) => part === '..' || part === '.' || !part)) {
        dropped.push(`${entry}: invalid home-relative executable`);
        return undefined;
      }
      const target = pathRoot(entry);
      if (!target) return undefined;
      if (!isInside(target, home)) {
        dropped.push(`${entry}: executable escapes HOME`);
        return undefined;
      }
      if (!exists(target)) {
        dropped.push(`${entry}: executable not found`);
        return undefined;
      }
      return target;
    }
    const candidates = entry.includes('/') ? [entry] : dirs.map((dir) => join(dir, entry));
    if (entry.includes('/') && !entry.startsWith('/')) { dropped.push(`${entry}: exec path must be absolute or a bare name`); return undefined; }
    const found = candidates.find((candidate) => exists(candidate));
    if (!found) { dropped.push(`${entry}: executable not found`); return undefined; }
    return canonicalPath(found);
  }));
  return { readRoots, writeRoots, execPaths, network: raw.net === true, dropped };
}

/**
 * #1214 PR 2: `api.process.spawn` children run in the host, outside the worker profile, so the worker's exec denial would be
 * moot without this check. Under enforcement a plugin may spawn only a binary its `exec` grant resolved to (a plugin with no
 * block, or one with only an `exception`, has none and may spawn nothing). Returns the canonical absolute path to spawn, so
 * the process that starts is the one that was checked, not a second PATH lookup. A granted binary still runs unsandboxed:
 * that residual gap is pinned by a test in plugin-sandbox.runtime-paths.test.ts.
 */
export function authorizeSpawnCommand(
  command: string,
  declared: PluginSandboxGrants | undefined,
  options: { homeDir?: string; denyReadRoots?: readonly string[]; pathEnv?: string; exists?: (path: string) => boolean } = {}
): string {
  const refuse = (why: string): never => { throw new Error(`process.spawn denied: '${command}' ${why}`); };
  // Home-relative helpers are worker-only. A plugin may maintain these files
  // itself, so they must never authorize a child outside the worker sandbox.
  const exec = declared?.exec ?? [];
  const hostEntries = exec.filter(entry => !entry.startsWith('~/'));
  const { execPaths } = resolveSandboxGrants({ exec: hostEntries }, options);
  if (execPaths.length === 0) return refuse('is not allowed: the plugin declares no zcc.sandbox exec grant');
  const exists = options.exists ?? isExecutableFile;
  if (command.includes('/') && !command.startsWith('/')) return refuse('must be an absolute path or a bare command name');
  const dirs = (options.pathEnv ?? process.env.PATH ?? '').split(':').filter(Boolean);
  const found = (command.includes('/') ? [command] : dirs.map((dir) => join(dir, command))).find((candidate) => exists(candidate));
  if (!found) return refuse('was not found');
  const canonical = canonicalPath(found);
  // Older installations can expose the very same helper under a PATH alias.
  // Check the final target before authorizing any host-side launch.
  if (hostEntries.length !== exec.length) {
    const worker = resolveSandboxGrants({ exec: exec.filter(entry => entry.startsWith('~/')) }, options);
    if (worker.execPaths.includes(canonical)) return refuse('is a worker-only executable');
  }
  if (!execPaths.includes(canonical)) return refuse('is not in the plugin\'s declared exec grants');
  return canonical;
}

/** Escape a path for a Seatbelt string literal. */
function sbString(path: string): string {
  return `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Every existing `node_modules` directory on the way up from `from`, nearest first. */
export function ancestorNodeModules(from: string, exists: (path: string) => boolean = existsSync): string[] {
  const found: string[] = [];
  let dir = resolve(from);
  const { root } = parse(dir);
  for (;;) {
    const candidate = join(dir, 'node_modules');
    if (exists(candidate)) found.push(candidate);
    if (dir === root) break;
    dir = dirname(dir);
  }
  return found;
}

/** Read roots the worker runtime needs: the entry's directory, every ancestor `node_modules`, the addon, the runtime. */
export function workerRuntimeReadRoots(entry: string, extra: readonly string[] = [], exists: (path: string) => boolean = existsSync): string[] {
  return [dirname(entry), ...ancestorNodeModules(dirname(entry), exists), ...extra];
}

export function isSandboxAvailable(probe: PluginSandboxProbe = {}): boolean {
  return (probe.platform ?? osPlatform()) === 'darwin' && (probe.exists ?? existsSync)(SANDBOX_EXEC);
}

/**
 * Seatbelt profile text for one worker. Later rules win in Seatbelt, so the order is: allow everything, remove the
 * dangerous capabilities, then add back exactly what the worker needs.
 *
 *   reads    file contents (and directory listings) under HOME are denied, then the listed roots are allowed back.
 *            Metadata stays readable so `realpath` works on the ancestors of an allowed root; names leak, contents do not.
 *   writes   denied everywhere except the plugin's data dir and scratch locations.
 *   exec     denied except the runtime binary `sandbox-exec` starts; a worker has no `child_process` need (plugin
 *            children go through the host's `api.process.spawn`).
 *   process  other processes' info (`ps eww` style environment reads) is denied.
 *   network  stays allowed: plugins call plain `fetch`.
 */
export function buildPluginWorkerProfile(spec: PluginSandboxSpec): string {
  const home = canonicalPath(spec.homeDir ?? homedir());
  const dataDir = canonicalPath(spec.dataDir);
  const grants = spec.grants;
  const pluginRoot = canonicalPath(spec.pluginRoot);
  const readAllowed = [spec.pluginRoot, dataDir, ...(spec.readRoots ?? []), ...(grants?.readRoots ?? [])].map(canonicalPath);
  const denyRoots = (spec.denyReadRoots ?? []).map(canonicalPath);
  const lines = [
    '(version 1)',
    '(allow default)',
    `(deny file-read-data (subpath ${sbString(home)}))`,
    ...denyRoots.map((root) => `(deny file-read-data (subpath ${sbString(root)}))`),
    ...readAllowed.map((root) => `(allow file-read-data (subpath ${sbString(root)}))`),
    '(deny file-write*)',
    ...[dataDir, ...WRITABLE_SCRATCH, ...(grants?.writeRoots ?? [])].map((root) => `(allow file-write* (subpath ${sbString(root)}))`),
    // The plugin's own files (manifest, skills, MCP definitions) are read back by the host on reload: never writable by the worker,
    // not even from a scratch location or under an overlapping write grant. A data dir nested in the root stays writable.
    `(deny file-write* (subpath ${sbString(pluginRoot)}))`,
    ...(isInside(dataDir, pluginRoot) ? [`(allow file-write* (subpath ${sbString(dataDir)}))`] : []),
    '(deny process-exec*)',
    `(allow process-exec* (literal ${sbString(canonicalPath(spec.execPath))}))`,
    ...(grants?.execPaths ?? []).map((path) => `(allow process-exec* (literal ${sbString(path)}))`),
    // A granted executable needs fork; its child inherits this profile, so it is confined the same way.
    ...(grants?.execPaths.length ? [] : ['(deny process-fork)']),
    '(deny process-info* (target others))',
    ...(grants && !grants.network ? ['(deny network-outbound (remote ip))', '(deny network-inbound (local ip))'] : [])
  ];
  return lines.join('\n');
}

export interface PluginWorkerLaunch {
  command: string;
  args: string[];
  state: PluginSandboxState;
  /** Linux: the seccomp program bubblewrap reads from `SECCOMP_FD`; the caller writes it to that stdio pipe and closes it. */
  seccomp?: Buffer;
}

/** The worker's own stdio: stdin, stdout, stderr and the IPC channel. */
const WORKER_STDIO = ['ignore', 'inherit', 'inherit', 'ipc'] as const;
/** stdio index bubblewrap reads its seccomp program from: the first one after the worker's own. Derived, so it cannot drift from `pluginWorkerStdio`. */
export const SECCOMP_FD = WORKER_STDIO.length;
/** The one place the worker's stdio is built; with a seccomp program the pipe bubblewrap reads it from sits at `SECCOMP_FD`. */
export function pluginWorkerStdio(withSeccomp: boolean): Array<'ignore' | 'inherit' | 'ipc' | 'pipe'> {
  return withSeccomp ? [...WORKER_STDIO, 'pipe'] : [...WORKER_STDIO];
}

/**
 * Start a real, minimal sandbox of the shape the worker uses. A binary-exists check is not enough: containers with the
 * default seccomp profile and hosts that block unprivileged user namespaces have `bwrap` but cannot create the
 * namespaces (it is the failure that matters, so its first stderr line becomes the visible reason).
 */
export function probeBwrap(candidates: readonly string[] = BWRAP_CANDIDATES, exists: (path: string) => boolean = existsSync, seccomp: Buffer | null = buildForkDenySeccomp() ?? null): BwrapProbeResult {
  const path = candidates.find((candidate) => exists(candidate));
  if (!path) return { ok: false, reason: 'bubblewrap (bwrap) not found; install the bubblewrap package' };
  // The real filter is loaded on stdin, so a bubblewrap without `--seccomp` or a kernel that rejects the program fails here, visibly.
  const run = spawnSync(path, ['--unshare-user', '--unshare-pid', ...(seccomp ? ['--seccomp', '0'] : []), '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', 'true'], { encoding: 'utf8', timeout: BWRAP_PROBE_TIMEOUT_MS, windowsHide: true, ...(seccomp ? { input: seccomp } : {}) });
  // A bubblewrap that fails before it reads the filter (blocked user namespaces) closes stdin early: that EPIPE is not the failure,
  // its exit status and stderr are, and they carry the reason users see.
  if (run.error && (run.error as NodeJS.ErrnoException).code !== 'EPIPE') return { ok: false, reason: `bubblewrap probe could not run: ${run.error.message}` };
  if (run.status !== 0) {
    const line = String(run.stderr ?? '').split('\n').map((text) => text.trim()).find(Boolean);
    return { ok: false, reason: `bubblewrap cannot create a sandbox here: ${line ?? `exit ${run.status}`}` };
  }
  return { ok: true, path };
}

let cachedBwrapProbe: BwrapProbeResult | undefined;
/** The probe runs once per server process; a host's namespace policy does not change while it runs. */
function cachedProbeBwrap(): BwrapProbeResult {
  return cachedBwrapProbe ??= probeBwrap();
}
/** Test seam: forget the cached probe. */
export function resetBwrapProbeCache(): void {
  cachedBwrapProbe = undefined;
}

/**
 * bubblewrap argv (without the program and the worker command) for one worker. Mounts apply in order, later ones over
 * earlier ones, which mirrors the Seatbelt order:
 *
 *   reads    the root is read-only; HOME and every deny root are replaced by an empty tmpfs (a file by /dev/null), then
 *            the allowed roots are bound back and any deny root nested inside one is hidden again. Names under HOME disappear as well, not only contents.
 *   writes   everything is read-only except the plugin's data dir and a private /tmp.
 *   process  `--unshare-pid` with a fresh /proc hides the server's `/proc/<pid>/environ` and every other process.
 *   network  stays shared: plugins call plain `fetch`.
 *   exec     bubblewrap cannot filter by program path. `planPluginWorkerLaunch` adds a seccomp program (not part of
 *            these args) that denies fork for a plugin with no exec grant; a plugin that declares exec stays unfiltered
 *            and only filesystem-confined. Known gap until Landlock, documented in the plan.
 *
 * `-try` binds skip a source that does not exist instead of failing the whole launch.
 */
export function buildBwrapArgs(spec: PluginSandboxSpec, probe: Pick<PluginSandboxProbe, 'exists' | 'isDirectory'> = {}): string[] {
  const exists = probe.exists ?? existsSync;
  const isDirectory = probe.isDirectory ?? ((path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } });
  const home = canonicalPath(spec.homeDir ?? homedir());
  const dataDir = canonicalPath(spec.dataDir);
  const pluginRoot = canonicalPath(spec.pluginRoot);
  // The runtime binary's directory is bound too: under an AppImage it lives on a mount below /tmp, which the private
  // /tmp would otherwise hide.
  const readAllowed = [spec.pluginRoot, dataDir, dirname(spec.execPath), ...(spec.readRoots ?? []), ...(spec.grants?.readRoots ?? [])].map(collapseAsarPath).map(canonicalPath);
  const hide = (path: string): string[] => {
    if (!exists(path)) return [];
    return isDirectory(path) ? ['--tmpfs', path] : ['--ro-bind', '/dev/null', path];
  };
  const denyRoots = (spec.denyReadRoots ?? []).map(canonicalPath);
  // Binding an allowed root back would otherwise re-expose a deny root nested inside it, so those are hidden again.
  const inside = (child: string, parent: string): boolean => child !== parent && child.startsWith(parent.endsWith('/') ? parent : `${parent}/`);
  const nestedDeny = denyRoots.filter((deny) => readAllowed.some((root) => inside(deny, root)));
  return [
    '--unshare-user', '--unshare-pid', '--die-with-parent', '--new-session',
    '--ro-bind', '/', '/',
    '--dev', '/dev', '--proc', '/proc',
    '--tmpfs', '/tmp',
    ...hide(home),
    ...denyRoots.flatMap(hide),
    ...readAllowed.flatMap((root) => ['--ro-bind-try', root, root]),
    ...nestedDeny.flatMap(hide),
    ...(spec.grants?.writeRoots ?? []).flatMap((root) => ['--bind-try', root, root]),
    // Same rule as the Seatbelt profile: the plugin's own files are never writable, even under an overlapping write grant.
    '--ro-bind-try', pluginRoot, pluginRoot,
    '--bind-try', dataDir, dataDir,
    ...(spec.grants && !spec.grants.network ? ['--unshare-net'] : [])
  ];
}

/**
 * Decide how to start the worker. `command` and `args` are the program and argv (for `spawn`); with `off` or
 * `unavailable` they are the runtime itself.
 */
export function planPluginWorkerLaunch(options: {
  enforce: boolean;
  execPath: string;
  execArgv: readonly string[];
  entry: string;
  entryArgs: readonly string[];
  spec: Omit<PluginSandboxSpec, 'execPath'>;
  /** Extra read roots, computed only when the profile is built (a filesystem walk the other states do not need). */
  resolveReadRoots?: () => readonly string[];
  probe?: PluginSandboxProbe;
  /** Test seam: the seccomp program for this host (`undefined` means unsupported architecture). */
  seccomp?: () => Buffer | undefined;
}): PluginWorkerLaunch {
  const plain: Omit<PluginWorkerLaunch, 'state'> = { command: options.execPath, args: [...options.execArgv, options.entry, ...options.entryArgs] };
  if (!options.enforce) return { ...plain, state: { mode: 'off' } };
  const platform = options.probe?.platform ?? osPlatform();
  if (platform === 'linux') {
    const found = (options.probe?.bwrap ?? cachedProbeBwrap)();
    // Refuse, as on macOS: no unsandboxed fallback once enforcement is requested (#1214).
    if (!found.ok || !found.path) throw new Error(`Plugin sandbox unavailable: ${found.reason ?? 'bubblewrap is not usable'}. Plugin workers cannot start without a working bubblewrap and unprivileged user namespaces (see the extensions SDK reference, Sandbox grants).`);
    const readRoots = [...options.spec.readRoots ?? [], ...options.resolveReadRoots?.() ?? []];
    const bwrapArgs = buildBwrapArgs({ ...options.spec, readRoots, execPath: options.execPath }, options.probe);
    // Same rule as the Seatbelt profile: fork is denied unless the plugin declares an exec grant.
    if (options.spec.grants?.execPaths.length) return { command: found.path, args: [...bwrapArgs, '--', plain.command, ...plain.args], state: { mode: 'enforced' } };
    const seccomp = (options.seccomp ?? buildForkDenySeccomp)();
    if (!seccomp) throw new Error(`Plugin sandbox unavailable: ${SECCOMP_FILTER_UNSUPPORTED}.`);
    return { command: found.path, args: [...bwrapArgs, '--seccomp', String(SECCOMP_FD), '--', plain.command, ...plain.args], state: { mode: 'enforced' }, seccomp };
  }
  if (platform !== 'darwin') return { ...plain, state: { mode: 'unavailable', reason: `plugin sandbox is not supported on ${platform} yet` } };
  if (!isSandboxAvailable(options.probe)) throw new Error('Plugin sandbox unavailable: /usr/bin/sandbox-exec not found');
  const readRoots = [...options.spec.readRoots ?? [], ...options.resolveReadRoots?.() ?? []];
  const profile = buildPluginWorkerProfile({ ...options.spec, readRoots, execPath: options.execPath });
  return { command: SANDBOX_EXEC, args: ['-p', profile, plain.command, ...plain.args], state: { mode: 'enforced' } };
}

/**
 * The service's one call per `process.spawn`: ungated when enforcement is off, and on Windows (no sandbox backend yet, and the
 * grant resolver is POSIX-only, so the worker itself runs unsandboxed there); otherwise `authorizeSpawnCommand`.
 */
export function gateSpawnCommand(
  command: string,
  state: { enforce: boolean; declared: PluginSandboxGrants | undefined; denyReadRoots?: readonly string[]; platform?: NodeJS.Platform }
): string {
  if (!state.enforce || (state.platform ?? osPlatform()) === 'win32') return command;
  return authorizeSpawnCommand(command, state.declared, { denyReadRoots: state.denyReadRoots });
}
