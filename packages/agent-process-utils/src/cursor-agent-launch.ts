/**
 * Windows: start the Cursor CLI's own node process instead of its wrapper chain.
 *
 * `cursor-agent.cmd` runs `powershell.exe cursor-agent.ps1`, which runs the
 * real `versions/<v>/node.exe index.js`. Killing the cmd.exe we spawned ends
 * only the root: the powershell and node descendants kept running as orphans.
 * Spawning node.exe directly makes the spawned PID the real process, so a plain
 * kill (and the kill-on-close job of this process) reaches it.
 *
 * The choice mirrors `cursor-agent.ps1`: a `node.exe` next to the script wins;
 * otherwise the newest `versions/YYYY.M.D-<hash>` folder (by date) that holds
 * `node.exe` and `index.js`. The wrapper's environment is kept
 * (`CURSOR_INVOKED_AS`, and `NODE_COMPILE_CACHE` when unset). When the layout
 * is not found the caller keeps the wrapper.
 */
import { readdirSync, statSync } from "node:fs";
import { win32 } from "node:path";

export interface CursorAgentLaunch {
  command: string;
  args: string[];
  /** Environment the wrapper would have set, to merge over the caller's. */
  env: Record<string, string>;
}

export interface CursorAgentLaunchHost {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Working directory the spawn will use; cmd.exe looks there first. */
  cwd: string;
  isFile(path: string): boolean;
  listDirs(path: string): string[];
}

export const defaultCursorAgentLaunchHost: CursorAgentLaunchHost = {
  get platform() { return process.platform; },
  get env() { return process.env; },
  get cwd() { return process.cwd(); },
  isFile(path) {
    try { return statSync(path).isFile(); } catch { return false; }
  },
  listDirs(path) {
    try {
      return readdirSync(path, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch { return []; }
  },
};

const WRAPPER_NAMES = new Set(["cursor-agent", "agent"]);
const VERSION_DIR_RE = /^(\d{4})\.(\d{1,2})\.(\d{1,2})-[a-f0-9]+$/;

/** `YYYYMMDD` as the wrapper script compares it, or null for a non-version folder. */
function versionKey(name: string): number | null {
  const match = name.match(VERSION_DIR_RE);
  if (!match) return null;
  return Number(`${match[1]}${match[2]!.padStart(2, "0")}${match[3]!.padStart(2, "0")}`);
}

type WrapperLookup = { path: string } | { reason: string } | null;

const NOT_THE_WRAPPER = "the command resolves to a file other than the Cursor .cmd wrapper";
const DEFAULT_PATHEXT = ".EXE;.CMD;.BAT;.COM";

/** The child's PATHEXT as cross-spawn reads it (any key case), else the process default. */
function pathExtOf(env: NodeJS.ProcessEnv): string[] {
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATHEXT");
  return (key ? env[key] : undefined)?.split(win32.delimiter) ?? DEFAULT_PATHEXT.split(win32.delimiter);
}

/**
 * The first existing file for `base` in one directory, trying PATHEXT in order
 * (an empty extension first when the name has a dot), like `which` under cross-spawn.
 */
function firstMatch(base: string, host: CursorAgentLaunchHost, env: NodeJS.ProcessEnv): string | null {
  const extensions = pathExtOf(env);
  if (base.includes(".")) extensions.unshift("");
  for (const extension of extensions) {
    if (host.isFile(base + extension)) return base + extension;
  }
  return null;
}

/** null: not a Cursor wrapper command at all. */
function wrapperPathFor(command: string, host: CursorAgentLaunchHost, env: NodeJS.ProcessEnv): WrapperLookup {
  const extension = win32.extname(command).toLowerCase();
  const name = win32.basename(command, extension).toLowerCase();
  if (!WRAPPER_NAMES.has(name) || (extension !== "" && extension !== ".cmd")) return null;
  const isWrapper = (file: string) => win32.basename(file).toLowerCase() === `${name}.cmd`;
  if (command.includes("/") || command.includes("\\")) {
    if (!win32.isAbsolute(command)) return { reason: "the command is a relative path" };
    if (extension === ".cmd") return { path: command };
    const match = firstMatch(command, host, env);
    return match === null ? { path: `${command}.cmd` } : isWrapper(match) ? { path: match } : { reason: NOT_THE_WRAPPER };
  }
  // Bare name: the working directory first, then each PATH entry in order, and
  // in each the PATHEXT order. Only a first match that is the installed .cmd is
  // redirected; anything else is what the wrapper chain would have run too.
  const entries = [host.cwd, ...(env.PATH ?? env.Path ?? "").split(win32.delimiter)];
  for (const [index, entry] of entries.entries()) {
    if (!entry) continue;
    const match = firstMatch(win32.join(win32.resolve(host.cwd, entry), name), host, env);
    if (match === null) continue;
    return index > 0 && win32.isAbsolute(entry) && isWrapper(match) ? { path: match } : { reason: NOT_THE_WRAPPER };
  }
  return { reason: "the wrapper is not on PATH" };
}

function pickNodeDir(root: string, host: CursorAgentLaunchHost): string | null {
  const usable = (dir: string) => host.isFile(win32.join(dir, "node.exe")) && host.isFile(win32.join(dir, "index.js"));
  if (usable(root)) return root;
  const versions = win32.join(root, "versions");
  const ranked = host.listDirs(versions)
    .flatMap((name) => { const key = versionKey(name); return key === null ? [] : [{ name, key }]; })
    .sort((a, b) => b.key - a.key || (a.name < b.name ? 1 : -1));
  for (const { name } of ranked) {
    const dir = win32.join(versions, name);
    if (usable(dir)) return dir;
  }
  return null;
}

export type CursorAgentLaunchOutcome =
  | { launch: CursorAgentLaunch }
  /** A Cursor wrapper command that keeps the wrapper chain, and why. */
  | { fallbackReason: string }
  /** Not a Cursor wrapper command, or not Windows: nothing to say. */
  | null;

/** Resolve the direct node launch, or say why a Cursor wrapper command keeps the wrapper. */
export function resolveCursorAgentLaunchOutcome(
  command: string,
  args: readonly string[],
  hostOverride: Partial<CursorAgentLaunchHost> = {},
): CursorAgentLaunchOutcome {
  const host = { ...defaultCursorAgentLaunchHost, ...hostOverride };
  if (host.platform !== "win32") return null;
  const env = host.env;
  const lookup = wrapperPathFor(command, host, env);
  if (lookup === null) return null;
  if ("reason" in lookup) return { fallbackReason: lookup.reason };
  const wrapper = lookup.path;
  if (!host.isFile(wrapper)) return { fallbackReason: "the wrapper file does not exist" };
  const root = win32.dirname(wrapper);
  // The same marker the wrapper chain needs: its PowerShell script.
  if (!host.isFile(win32.join(root, "cursor-agent.ps1"))) return { fallbackReason: "cursor-agent.ps1 is not next to the wrapper" };
  const nodeDir = pickNodeDir(root, host);
  if (nodeDir === null) return { fallbackReason: "no version folder holds node.exe and index.js" };
  const localAppData = env.LOCALAPPDATA;
  return {
    launch: {
      command: win32.join(nodeDir, "node.exe"),
      args: [win32.join(nodeDir, "index.js"), ...args],
      env: {
        CURSOR_INVOKED_AS: win32.basename(wrapper).toLowerCase(),
        ...(!env.NODE_COMPILE_CACHE && localAppData ? { NODE_COMPILE_CACHE: win32.join(localAppData, "cursor-compile-cache") } : {}),
      },
    },
  };
}

/**
 * The direct node launch for a Cursor CLI wrapper, or null (not win32, not the
 * Cursor layout, or no usable version folder) so the caller keeps the wrapper.
 */
export function resolveCursorAgentLaunch(
  command: string,
  args: readonly string[],
  hostOverride: Partial<CursorAgentLaunchHost> = {},
): CursorAgentLaunch | null {
  const outcome = resolveCursorAgentLaunchOutcome(command, args, hostOverride);
  return outcome !== null && "launch" in outcome ? outcome.launch : null;
}
