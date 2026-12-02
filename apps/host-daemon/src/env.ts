import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NoShellFoundError, resolveDefaultShell, type ShellProbe } from '@zana-ai/zcc-process-utils';

/**
 * PATH repair for GUI launches.
 *
 * A macOS/Linux app launched from Finder/Dock (rather than a terminal)
 * inherits a minimal PATH — typically `/usr/bin:/bin:/usr/sbin:/sbin` — that
 * omits every place a user-installed CLI lives (`claude`, node shims).
 * A bare `claude` spawn then fails with ENOENT, the pty exits in milliseconds,
 * and the tab "opens already closed" / scheduled runs error with `exit 1` after
 * ~20ms. Launching from a terminal masks the bug because the shell PATH is
 * inherited.
 *
 * The reliable fix is to ask the user's own login shell for its PATH — the same
 * technique VS Code and the `shell-env`/`fix-path` packages use. That captures
 * wherever the CLI actually is (volta, nvm, asdf, homebrew, a custom prefix),
 * not just the handful of dirs we could guess. The guessed dirs are kept only as
 * a fallback for when the shell query fails (timeout, exotic shell, Windows).
 */

/**
 * Dotfile-managed CLI installers (asdf, volta, cargo, bun, deno, most vendor
 * installers, …) drop a `bin/` or native `local/` dir inside a `~/.<tool>/`
 * home. We don't special-case any one vendor — instead scan the top level of
 * the home dir for those shapes once, so an unfamiliar installer is discovered without vendor-specific paths.
 * Bounded to a single non-recursive `readdir` — cheap, and never throws (a
 * permission error / missing home dir degrades to no extra dirs).
 */
function dotDirSubPaths(sub: 'bin' | 'local', home = homedir()): string[] {
  try {
    return readdirSync(home, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('.'))
      .map((entry) => join(home, entry.name, sub))
      .filter((dir) => existsSync(dir));
  } catch {
    return [];
  }
}

/** Known CLI install dirs — fallback only, when the shell query can't run. */
export function fallbackDirs(home = homedir()): string[] {
  if (process.platform === 'win32') {
    return [
      join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm'),
      join(home, '.local', 'bin'),
      join(home, 'bin'),
      ...dotDirSubPaths('bin', home)
    ];
  }
  return [
    '/usr/local/bin',
    '/opt/homebrew/bin',
    join(home, '.local', 'bin'),
    join(home, 'bin'),
    ...dotDirSubPaths('bin', home),
    ...dotDirSubPaths('local', home)
  ];
}

function isExecutableFile(candidatePath: string): boolean {
  try {
    accessSync(candidatePath, constants.X_OK);
    return statSync(candidatePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Directories that hold `npm i -g` shims, resolved from a `node` on the
 * fallback PATH. Version managers expose `~/.<tool>/bin/node` (picked up by
 * {@link fallbackDirs}) while global CLIs land next to the *real* node in a
 * nested prefix (`…/pkgs/npm/<ver>/…/bin/mastracode`). Finder/login PATH and
 * the shim dir itself do not contain those globals, so Settings reports
 * "not found" for a CLI the user's IDE terminal can run.
 *
 * Local-only — do not fold these into {@link fallbackDirs} / {@link augmentPath}.
 * Those also compose remote SSH PATH, and a local versioned prefix must never
 * leak onto another machine.
 */
export function nodePrefixBinDirs(home = homedir()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const dir of fallbackDirs(home)) {
    const nodeShim = join(dir, 'node');
    if (!isExecutableFile(nodeShim)) continue;
    let real: string;
    try {
      real = realpathSync(nodeShim);
    } catch {
      continue;
    }
    const prefix = dirname(real);
    if (!prefix || prefix === dir || seen.has(prefix) || !existsSync(prefix)) continue;
    seen.add(prefix);
    out.push(prefix);
  }
  return out;
}

/** Append resolved node-prefix bin dirs to `current` (deduped). Pure. */
export function augmentPathWithNodePrefixes(current: string | undefined, home = homedir()): string {
  return composePath(current, ...nodePrefixBinDirs(home));
}

/**
 * Resolve the directory that holds the `zcc` CLI executable, so agents spawned
 * in a pty can resolve a bare `zcc` (the CLI ships as the `@zcc/cli` workspace
 * package; that dir is otherwise absent from the composed PATH). Returns
 * `undefined` — a no-op — when it can't be found, so this degrades cleanly
 * before the CLI is built or on a platform we don't ship a launcher for.
 *
 * Ladder mirrors `extension-installer.ts` bundledRoot(): explicit override →
 * packaged `resourcesPath` → dev repo-relative.
 * The candidates are, in priority order:
 *   1. `ZCC_CLI_DIR` override (only when the dir it names exists),
 *   2. packaged: `resourcesPath/zcc-cli/bin` (electron-builder copies
 *      `packages/cli/dist` -> `zcc-cli`),
 *   3. dev: repo-relative `packages/cli/dist/bin` (compiled to out/main/env.js,
 *      so repo root is two levels up from this file's dir),
 *   4. dev: the npm workspace symlink `<repo>/node_modules/.bin` (where npm links
 *      the `@zcc/cli` bin before/if `packages/cli/dist/bin/zcc` was built).
 *
 * Every non-override candidate is strictly gated on an executable *literally
 * named* `zcc` (no extension) existing in it — a shell resolving a bare `zcc`
 * needs exactly that file, and only `dist/bin` (via the CLI post-build step) or
 * the npm `.bin` symlink provide it (the `.js` file alone is invisible to PATH).
 * We never add these dirs as blanket PATH entries; system tools stay
 * authoritative because the resolved dir is always appended LAST.
 */
export function resolveZccCliBinDir(): string | undefined {
  // Explicit override wins, but only if the dir it names actually exists.
  const override = process.env.ZCC_CLI_DIR;
  if (override && existsSync(override)) return override;

  // Derive the repo root from this module's location. Compiled to out/main/env.js,
  // so repo root is two levels up from this file's dir.
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

  const candidates: string[] = [];
  // Packaged: extraResources copies packages/cli/dist -> resourcesPath/zcc-cli.
  if (process.resourcesPath) candidates.push(join(process.resourcesPath, 'zcc-cli', 'bin'));
  // Dev: the CLI's own build output (post-build emits the extensionless `zcc`).
  candidates.push(join(repoRoot, 'packages', 'cli', 'dist', 'bin'));
  // Dev: the npm workspace symlink for @zcc/cli's bin.
  candidates.push(join(repoRoot, 'node_modules', '.bin'));

  // Only offer a dir when a real, extensionless `zcc` executable lives there.
  for (const dir of candidates) {
    if (existsSync(join(dir, 'zcc'))) return dir;
  }
  return undefined;
}

/**
 * Resolve the directory that holds the embedded `opencode` binary the
 * local OpenCode integration uses. Returns `undefined` when it can't be found,
 * so callers can degrade to an honest "opencode unavailable" error rather than
 * spawning a bare `opencode` and getting ENOENT.
 *
 * Ladder mirrors {@link resolveZccCliBinDir} exactly:
 *   1. `OPENCODE_BIN_DIR` override (only when the dir it names exists),
 *   2. packaged: `resourcesPath/opencode/<arch>` (electron-builder copies
 *      `vendor/opencode` via extraResources, then afterPack keeps only the
 *      current arch — see `electron-builder.yml` and
 *      `scripts/after-pack-trim-opencode.mjs`),
 *   3. dev: repo-relative `vendor/opencode/<arch>` — the same tree
 *      `npm run fetch:opencode` stages ahead of `electron-builder` for a
 *      packaged build (see `scripts/fetch-opencode-binaries.mjs`); running
 *      that script once also unblocks `npm run dev`,
 *   4. dev: the locally-installed `opencode-darwin-<arch>` npm package under
 *      the repo's `node_modules` (mac-only, matching the arch this process is
 *      actually running as — no cross-arch fallback).
 *
 * Every non-override candidate is gated on an executable literally named
 * `opencode` existing in it, same discipline as the CLI resolver.
 */
export function resolveOpencodeBinDir(): string | undefined {
  const override = process.env.OPENCODE_BIN_DIR;
  if (override && existsSync(override)) return override;

  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const arch = process.arch; // 'arm64' | 'x64' — no cross-arch fallback.

  const candidates: string[] = [];
  if (process.resourcesPath) candidates.push(join(process.resourcesPath, 'opencode', arch));
  candidates.push(join(repoRoot, 'vendor', 'opencode', arch));
  candidates.push(join(repoRoot, 'node_modules', `opencode-darwin-${arch}`, 'bin'));

  for (const dir of candidates) {
    if (existsSync(join(dir, 'opencode'))) return dir;
  }
  return undefined;
}

/**
 * Append the resolved `zcc` CLI bin dir to `current` as the LOWEST-precedence
 * entry (deduped via composePath). Pure and idempotent — re-running only
 * re-dedupes. A graceful no-op (returns `current` unchanged) when the dir /
 * `zcc` executable is absent, so callers can compose it unconditionally.
 */
export function augmentPathWithZcc(current: string | undefined): string {
  const dir = resolveZccCliBinDir();
  if (!dir) return current ?? '';
  return composePath(current, dir);
}

/** Merge PATH fragments in priority order, dropping empties and duplicates. */
function composePath(...fragments: Array<string | undefined | null>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const frag of fragments) {
    for (const dir of (frag ?? '').split(delimiter)) {
      const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
      if (dir && !seen.has(key)) {
        seen.add(key);
        out.push(dir);
      }
    }
  }
  return out.join(delimiter);
}

/** Append the fallback CLI dirs to `current` (deduped). Pure. */
export function augmentPath(current: string | undefined): string {
  return composePath(current, ...fallbackDirs());
}

/**
 * Per-invocation session markers Claude Code exports into its OWN child
 * environment. These describe *that* invocation's session — not a config the
 * user chose — so they must never be inherited by a claude WE spawn.
 *
 * Deliberately NARROW: only the markers that identify a running session. We do
 * NOT strip config/auth vars (`CLAUDE_CODE_USE_BEDROCK`,
 * `CLAUDE_CODE_SKIP_BEDROCK_AUTH`, `CLAUDE_CODE_ENABLE_TELEMETRY`,
 * `ANTHROPIC_*`, …) — those carry the user's intended runtime and must pass
 * through untouched. See {@link stripInheritedClaudeSession}.
 */
export const INHERITED_CLAUDE_SESSION_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_EXECPATH'
] as const;

/**
 * Drop Claude Code's nested-session markers from a child env (mutates in place).
 *
 * When ZCC is launched from inside a Claude Code shell (e.g. `npm run dev` run
 * from a Claude session), the app inherits that session's markers
 * (`CLAUDECODE=1`, `CLAUDE_CODE_SESSION_ID=…`, …) and — spreading `process.env`
 * wholesale into every pty — passes them on to each `claude` it spawns. The
 * spawned claude then sees itself as a NESTED CHILD session and never writes a
 * normal interactive transcript, which silently breaks every transcript-derived
 * feature (the Slack answer-relay, idle-triage, close summaries). A
 * Finder-launched app has a clean env and is unaffected, so the bug only shows
 * in dev — but a sanitize-at-the-source guard is cheap and removes the footgun
 * for good. Idempotent; a no-op when no markers are present. Keep alongside
 * {@link applyHeapCeiling} at the env-build choke point in `pty.ts`.
 */
export function stripInheritedClaudeSession(env: Record<string, string>): void {
  for (const key of INHERITED_CLAUDE_SESSION_VARS) {
    delete env[key];
  }
}

/** A UTF-8 locale for a POSIX process that was started with none. */
export const DEFAULT_UTF8_LOCALE = 'en_US.UTF-8';

/**
 * POSIX resolves a category through `LC_ALL`, then `LC_<CATEGORY>`, then `LANG`.
 * Any one of them being set means the user chose a locale, UTF-8 or not.
 */
function hasUserLocale(env: Record<string, string>): boolean {
  return [env.LC_ALL, env.LC_CTYPE, env.LANG].some((value) => (value ?? '').trim() !== '');
}

/**
 * Advertise a color-capable interactive TTY to agent CLIs, and a UTF-8 locale
 * when none was inherited.
 *
 * The host daemon inherits whatever launched it (`pnpm dev:web` from Cursor
 * often sets `CI=1` / `NO_COLOR`). Ink and Claude Code treat those as "dumb
 * terminal" and drop 256-color / truecolor SGR — the status-line chips render
 * in default foreground. Finder-launched Electron is unaffected. Always force
 * `TERM` + `COLORTERM` and drop the disable flags at the same choke point as
 * {@link stripInheritedClaudeSession}.
 *
 * A Finder or Dock launch may also hand the app no `LANG` / `LC_*` at all, and a
 * CLI agent started that way mangles accented text (#857). tmux paths already
 * force UTF-8 (`tmux -u`); the plain PTY gets it here. A locale the user set is
 * never overridden. Windows is left alone: a POSIX locale is not verified there,
 * and a WSL or Git Bash session brings its own.
 */
export function ensureInteractiveTerminalEnv(env: Record<string, string>, platform: NodeJS.Platform = process.platform): void {
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  delete env.CI;
  delete env.NO_COLOR;
  const forceColor = env.FORCE_COLOR?.trim().toLowerCase();
  if (forceColor === '0' || forceColor === 'false') delete env.FORCE_COLOR;
  if (platform !== 'win32' && !hasUserLocale(env)) env.LANG = DEFAULT_UTF8_LOCALE;
}

/** The PATH a Finder or Dock launch already hands to an app. */
export const LOGIN_SHELL_BASE_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/**
 * PATH to start the login-shell probe with; `undefined` keeps the inherited one.
 * Only a macOS process started by something other than launchd (a terminal,
 * pnpm, a test runner) gets the baseline. launchd (parent pid 1: Finder, Dock,
 * `open`, login items) never prepends launch-only dirs, so its PATH, including
 * one set with `launchctl config user path`, is passed on as before.
 */
export function loginShellProbePath(platform: NodeJS.Platform, ppid: number, inherited: string | undefined): string | undefined {
  return platform === 'darwin' && ppid !== 1 ? LOGIN_SHELL_BASE_PATH : inherited;
}

/**
 * Resolve the PATH a real interactive login shell would have, by running it
 * once and printing `$PATH`. The shell is the first one that exists
 * ({@link resolveDefaultShell}: `SHELL`, the login shell, `/bin/bash`,
 * `/bin/sh`). Returns null when it can't be determined (Windows, no shell,
 * timeout) so the caller can fall back to the guessed dirs.
 *
 * `-i` (interactive) is deliberate: many users set PATH in `~/.zshrc` /
 * `~/.bashrc`, which a non-interactive shell skips. We bracket the value in
 * sentinels so rc-file banners/noise on stdout don't corrupt the parse.
 *
 * This runs synchronously on the main thread before the window opens, so the
 * timeout is also the worst-case startup-latency ceiling: a misbehaving rc can
 * delay launch by at most `timeout` ms, then we fall back to the guessed dirs.
 * stdin is `/dev/null` so a stray `read` in an rc returns EOF instead of
 * blocking; stderr is ignored so "can't access tty; job control turned off"
 * and similar interactive-shell noise can't corrupt the parse. The marker
 * strings are hardcoded constants — never interpolate user input here, or the
 * `-c` payload becomes an injection surface.
 *
 * On macOS, when something other than launchd started us, the shell gets
 * {@link LOGIN_SHELL_BASE_PATH} instead of our own PATH. `/etc/zprofile` runs
 * `path_helper`, which puts the `/etc/paths` directories first and the
 * inherited ones after them, so probing with a launcher's PATH would bury the
 * directories the launcher put in front. A launchd start (Finder, Dock) and
 * other platforms keep the inherited PATH: launchd adds no launch-only dirs,
 * Linux has no `path_helper`, and its `/usr/local/bin` and similar come from
 * PAM or systemd, not from the shell.
 */
export function loginShellPath(probe: ShellProbe = {}): string | null {
  if (process.platform === 'win32') return null;
  let shell: string;
  try {
    shell = resolveDefaultShell(probe);
  } catch (error) {
    if (!(error instanceof NoShellFoundError)) throw error;
    console.warn(`[env] login-shell PATH probe skipped: ${error.message}`);
    return null;
  }
  const marker = '__ZCC_PATH_START__';
  const endMarker = '__ZCC_PATH_END__';
  try {
    const out = execFileSync(shell, ['-ilc', `printf '%s%s%s' '${marker}' "$PATH" '${endMarker}'`], {
      encoding: 'utf8',
      timeout: 3_000,
      env: { ...process.env, PATH: loginShellProbePath(process.platform, process.ppid, process.env.PATH) },
      // Interactive zsh ignores the default SIGTERM, so the timeout alone
      // would never end a shell wedged on a heavy rc file.
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const start = out.indexOf(marker);
    const end = out.indexOf(endMarker);
    if (start === -1 || end === -1 || end <= start) return null;
    const value = out.slice(start + marker.length, end).trim();
    return value || null;
  } catch {
    // Shell missing, non-zero exit, or timed out — fall back to guessed dirs.
    return null;
  }
}

/**
 * The leading run of launched dirs that the login PATH lacks: walk the launched
 * PATH in order and stop at the first dir the login PATH has. A launcher's
 * prepended dirs are exactly that run. Dirs further along stay behind the login
 * PATH, and a second `ensureProcessPath()` on an already composed PATH adds
 * nothing new at the front, so the repair stays idempotent.
 */
export function launchedPathOverrides(loginPath: string | null | undefined, launchedPath: string | undefined): string {
  const login = new Set((loginPath ?? '').split(delimiter).filter(Boolean));
  const leading: string[] = [];
  for (const dir of (launchedPath ?? '').split(delimiter)) {
    if (!dir) continue;
    if (login.has(dir)) break;
    leading.push(dir);
  }
  return leading.join(delimiter);
}

/**
 * Repair this process's PATH so every downstream spawn (local pty, file
 * openers, scheduler fires) can resolve user-installed CLIs. Idempotent —
 * re-running only re-dedupes. Call once at app startup, before any pty is
 * created.
 *
 * Order: launch-only PATH dirs first (the leading dirs a launcher put in front
 * of PATH, such as a stub `gh` in E2E), then the real login-shell PATH
 * (authoritative for Finder/Dock launches), then the PATH we were launched
 * with, then the guessed fallback dirs, then node-prefix bins behind
 * `~/.<tool>/bin/node` shims (`npm i -g` CLIs), and finally the bundled `zcc`
 * CLI bin dir as the LOWEST-precedence entry.
 *
 * The `zcc` dir is appended HERE, not in fallbackDirs(): fallbackDirs() also
 * feeds augmentPath(), which composes the REMOTE SSH path, and a local
 * repo/resources path must never leak into a remote session.
 */
export function ensureProcessPath(): void {
  const login = loginShellPath();
  const launched = process.env.PATH;
  const base = composePath(launchedPathOverrides(login, launched), login, launched, ...fallbackDirs());
  process.env.PATH = augmentPathWithZcc(augmentPathWithNodePrefixes(base));
}
