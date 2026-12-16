import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, win32 } from 'node:path';
import type { PluginSandboxEnvFrom } from '@zana-ai/zcc-domain';
import { isDeniedPluginEnvName, legacyServerEnv } from './plugin-env.js';

/** A credential is short. A longer answer is a wrong command, and stays well under the 8192-byte pipe truncation seen in Electron main. */
const MAX_VALUE_BYTES = 4096;
const TIMEOUT_MS = 5000;
/** GUI-launched apps often lack Homebrew on PATH; these are looked up after PATH, never before. */
const FALLBACK_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];

export type EnvFromRunner = (file: string, args: readonly string[], env: Record<string, string>) => Promise<string>;

const defaultRunner: EnvFromRunner = (file, args, env) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { env, timeout: TIMEOUT_MS, maxBuffer: MAX_VALUE_BYTES, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error); else resolve(stdout);
    });
  });

export interface EnvFromResult {
  env: Record<string, string>;
  /** One line per entry that produced nothing, with the reason. Never contains a value. */
  skipped: string[];
}

/**
 * Fill worker variables for a bundled plugin by running each declared command once, outside the sandbox, with the
 * server environment minus the Zana denylist. `execFile` only: a bare program name and argv, no shell. A variable the
 * server environment already sets wins and its command is not run. A failure, an empty answer, a multi-line answer or
 * a name on the denylist is skipped, so the plugin starts without the variable instead of failing to start.
 */
export async function resolvePluginEnvFrom(
  entries: readonly PluginSandboxEnvFrom[],
  options: { source?: Readonly<Record<string, string | undefined>>; run?: EnvFromRunner; exists?: (path: string) => boolean; platform?: NodeJS.Platform } = {}
): Promise<EnvFromResult> {
  const source = options.source ?? process.env;
  const run = options.run ?? defaultRunner;
  const exists = options.exists ?? existsSync;
  const env: Record<string, string> = {};
  const skipped: string[] = [];
  const windows = (options.platform ?? process.platform) === 'win32';
  // Windows: `;`-separated PATH (read case-insensitively), and `gh` is `gh.exe` or `gh.cmd`; the Homebrew fallbacks are POSIX only.
  const pathValue = windows ? source.PATH ?? source.Path ?? source.path ?? '' : source.PATH ?? '';
  const dirs = [...pathValue.split(windows ? ';' : ':').filter(Boolean), ...(windows ? [] : FALLBACK_DIRS)];
  const extensions = windows ? ['', ...(source.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean).map((ext) => ext.toLowerCase())] : [''];
  const childEnv = legacyServerEnv(source);
  for (const entry of entries) {
    if (isDeniedPluginEnvName(entry.name)) { skipped.push(`${entry.name}: name is on the credential denylist`); continue; }
    if (typeof source[entry.name] === 'string' && source[entry.name] !== '') { skipped.push(`${entry.name}: already set in the server environment`); continue; }
    const file = dirs.flatMap((dir) => extensions.map((ext) => (windows ? win32.join(dir, entry.command + ext) : join(dir, entry.command + ext)))).find((candidate) => exists(candidate));
    if (!file) { skipped.push(`${entry.name}: ${entry.command} not found`); continue; }
    try {
      const value = (await run(file, entry.args ?? [], childEnv)).replace(/\r?\n$/u, '');
      if (!value || /[\r\n\0]/u.test(value) || Buffer.byteLength(value) > MAX_VALUE_BYTES) { skipped.push(`${entry.name}: ${entry.command} gave no usable single-line value`); continue; }
      env[entry.name] = value;
    } catch (error) {
      skipped.push(`${entry.name}: ${entry.command} failed (${error instanceof Error ? error.message.split('\n')[0]!.slice(0, 120) : 'error'})`);
    }
  }
  return { env, skipped };
}
