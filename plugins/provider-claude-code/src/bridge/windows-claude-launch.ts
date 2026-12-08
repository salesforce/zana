/**
 * Windows launch for an npm `claude.cmd` / `.bat` the user points the bridge
 * at (ZCC_CLAUDE_CODE_EXECUTABLE or the configured Claude binary).
 *
 * Node refuses to spawn a batch file without a shell (EINVAL), and cmd.exe
 * caps a command line at 8191 characters and re-parses `%` and `!`. So, in
 * order of preference:
 * 1. an npm shim for the native build runs its `claude.exe` directly;
 * 2. an npm shim for the Node build runs `node.exe cli.js` directly, with node
 *    resolved as the shim does (its own folder, then PATH);
 * 3. any other batch file runs through `cmd.exe /d /s /c` with every argument
 *    double-quoted, refusing arguments cmd.exe would expand (`%`, `!`), a
 *    quote, or a line break, and a command line over the cmd.exe limit.
 *
 * Identity off win32 and for anything that is not `.cmd` / `.bat`.
 */
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { npmClaudeShimTarget } from "./session-options.js";

/** cmd.exe's maximum command-line length. */
export const CMD_COMMAND_LINE_LIMIT = 8191;

const BATCH_RE = /\.(cmd|bat)$/iu;
/** What cmd.exe still interprets inside double quotes, plus what breaks quoting. */
const CMD_UNSAFE_RE = /[%!"\r\n\0]/u;

export interface ClaudeLaunch {
  command: string;
  args: string[];
  /** Pass `args` to CreateProcess as written (the cmd.exe fallback quotes them itself). */
  windowsVerbatimArguments?: boolean;
}

export interface ClaudeLaunchContext {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

export function isWindowsBatchFile(command: string): boolean {
  return BATCH_RE.test(command);
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function findNodeExe(shimDir: string, env: NodeJS.ProcessEnv): string | null {
  const local = join(shimDir, "node.exe");
  if (isFile(local)) return local;
  const pathEnv = env.PATH ?? env.Path;
  for (const dir of pathEnv?.split(";") ?? []) {
    if (!dir) continue;
    const candidate = join(dir, "node.exe");
    if (isFile(candidate)) return candidate;
  }
  return null;
}

/** MSVC-style double quoting for an argument that holds no quote. */
function quoteArg(arg: string): string {
  return `"${arg.replace(/(\\+)$/u, "$1$1")}"`;
}

function cmdExePath(env: NodeJS.ProcessEnv): string {
  const comspec = env.ComSpec ?? env.COMSPEC;
  if (comspec?.trim()) return comspec.trim();
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  return root?.trim() ? `${root.trim()}\\System32\\cmd.exe` : "cmd.exe";
}

/** The `cmd.exe /d /s /c "<line>"` launch for a batch file, or a clear error. */
export function cmdExeLaunch(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): ClaudeLaunch {
  for (const value of [command, ...args]) {
    if (CMD_UNSAFE_RE.test(value)) {
      throw new Error(
        `Cannot start ${command} through cmd.exe: an argument contains %, !, a quote or a line break, which cmd.exe would rewrite. Set ZCC_CLAUDE_CODE_EXECUTABLE to claude.exe, or install the native Claude Code build.`,
      );
    }
  }
  const line = [command, ...args].map(quoteArg).join(" ");
  const shell = cmdExePath(env);
  // /s strips the outer quotes and keeps the rest verbatim.
  const wrapped = `"${line}"`;
  const length = [quoteArg(shell), "/d", "/s", "/c", wrapped].join(" ").length;
  if (length > CMD_COMMAND_LINE_LIMIT) {
    throw new Error(
      `Cannot start ${command}: its command line is ${length} characters, over the cmd.exe limit of ${CMD_COMMAND_LINE_LIMIT}. Set ZCC_CLAUDE_CODE_EXECUTABLE to claude.exe, or install the native Claude Code build.`,
    );
  }
  return {
    command: shell,
    args: ["/d", "/s", "/c", wrapped],
    windowsVerbatimArguments: true,
  };
}

export function resolveClaudeLaunch(
  command: string,
  args: string[],
  context: ClaudeLaunchContext = {},
): ClaudeLaunch {
  const platform = context.platform ?? process.platform;
  if (platform !== "win32" || !isWindowsBatchFile(command)) return { command, args };
  const env = context.env ?? process.env;
  const exe = npmClaudeShimTarget(command, "claude.exe");
  if (exe) return { command: exe, args };
  const script = npmClaudeShimTarget(command, "cli.js");
  const node = script ? findNodeExe(dirname(command), env) : null;
  if (script && node) return { command: node, args: [script, ...args] };
  return cmdExeLaunch(command, args, env);
}
