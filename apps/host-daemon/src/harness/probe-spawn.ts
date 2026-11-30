/**
 * Spawn for the short-lived model/hook probes (`codex app-server`,
 * `cursor-agent --list-models`). On Windows Node refuses to spawn a `.cmd` or
 * `.bat` file directly (CVE-2024-27980): `spawn` throws `EINVAL` synchronously,
 * which used to reject the whole `harness:descriptors` call. This helper
 * unwraps npm/pnpm and forwarding shims to the program they run (the same
 * handling the PTY launch uses), and never throws: a launch that cannot be made
 * safely reports `undefined` so the probe returns an empty catalog.
 */

import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { join } from 'node:path';
import { windowsDirectLaunch } from './windows-command.js';

const BATCH_RE = /\.(cmd|bat)$/i;
/** Probe arguments are fixed literals; only plain tokens may reach cmd.exe. */
const SAFE_BATCH_ARG_RE = /^[\w.-]+$/;
/** Characters that cmd.exe would treat specially even inside quotes. */
const UNSAFE_BATCH_PATH_RE = /["%&^|<>!\r\n]/;

export interface ProbeLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
  windowsVerbatimArguments?: boolean;
}

/** The launch to use for `binary` + `args`, or `undefined` when none is safe. */
export function probeLaunch(
  binary: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): ProbeLaunch | undefined {
  if (platform !== 'win32') return { command: binary, args: [...args] };
  const { env: shimEnv, ...direct } = windowsDirectLaunch(binary, [...args], platform, env);
  if (!BATCH_RE.test(direct.command)) return shimEnv ? { ...direct, env: shimEnv } : direct;
  // A batch file nothing could unwrap (cursor-agent.cmd runs PowerShell). The
  // arguments are our own constants, so run it through cmd.exe with each part
  // vetted; anything else is refused rather than quoted.
  if (UNSAFE_BATCH_PATH_RE.test(direct.command) || !direct.args.every((arg) => SAFE_BATCH_ARG_RE.test(arg))) {
    return undefined;
  }
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows';
  return {
    command: join(systemRoot, 'System32', 'cmd.exe'),
    args: ['/d', '/s', '/c', `"${[`"${direct.command}"`, ...direct.args].join(' ')}"`],
    windowsVerbatimArguments: true
  };
}

/** Spawn a probe child; `undefined` (never a throw) when it cannot be launched. */
export function spawnProbe(binary: string, args: readonly string[], options: SpawnOptions): ChildProcess | undefined {
  const launch = probeLaunch(binary, args);
  if (!launch) return undefined;
  try {
    return spawn(launch.command, launch.args, {
      ...options,
      windowsHide: true,
      env: launch.env ? { ...(options.env ?? process.env), ...launch.env } : options.env,
      windowsVerbatimArguments: launch.windowsVerbatimArguments
    });
  } catch {
    return undefined;
  }
}
