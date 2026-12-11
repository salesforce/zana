import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { removePluginTemporaryDirectory } from './plugin-cleanup.js';
import { pluginChildEnv } from './plugin-env.js';

/** File capture also works across Electron's child-process stdout boundary. */
export async function runPluginSourceCommand(command: string, args: string[], cwd: string, options: {
  timeoutMs?: number; maxBytes?: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal;
  /** Which credentials this command may inherit. Defaults to git tokens for `git`, none otherwise. */
  credentials?: 'git' | 'registry' | 'none';
} = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  if (options.signal?.aborted) throw new Error('Plugin source command cancelled');
  const root = mkdtempSync(join(tmpdir(), 'zcc-plugin-source-'));
  const stdoutPath = join(root, 'stdout');
  const stderrPath = join(root, 'stderr');
  const stdoutFd = openSync(stdoutPath, 'wx', 0o600);
  const stderrFd = openSync(stderrPath, 'wx', 0o600);
  const maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
  const credentials = options.credentials ?? (basename(command, extname(command)).toLowerCase() === 'git' ? 'git' : 'none');
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        // windowsHide: the server runs under Electron (a GUI process), so on
        // Windows a console child such as git would otherwise open a window.
        cwd, shell: false, detached: process.platform !== 'win32', windowsHide: true,
        env: { ...pluginChildEnv(process.env, { gitCredentials: credentials === 'git', registry: credentials === 'registry' }), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', npm_config_update_notifier: 'false', ...options.env },
        stdio: ['ignore', stdoutFd, stderrFd]
      });
      let failure: Error | undefined;
      const kill = (error: Error) => {
        failure ??= error;
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch { /* process already exited */ }
      };
      const onAbort = () => kill(new Error('Plugin source command cancelled'));
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) onAbort();
      const timeout = setTimeout(() => kill(new Error('Plugin source command timed out')), options.timeoutMs ?? 60_000);
      const cap = setInterval(() => {
        if (statSync(stdoutPath).size + statSync(stderrPath).size > maxBytes) {
          kill(new Error('Plugin source command output exceeds the size limit'));
        }
      }, 50);
      child.once('error', (error) => { failure ??= error; });
      child.once('close', (code) => {
        options.signal?.removeEventListener('abort', onAbort);
        clearTimeout(timeout);
        clearInterval(cap);
        if (failure) return reject(failure);
        if (statSync(stdoutPath).size + statSync(stderrPath).size > maxBytes) {
          return reject(new Error('Plugin source command output exceeds the size limit'));
        }
        resolve({ code: code ?? 1, stdout: readFileSync(stdoutPath, 'utf8'), stderr: readFileSync(stderrPath, 'utf8') });
      });
    });
  } finally {
    closeSync(stdoutFd);
    closeSync(stderrFd);
    await removePluginTemporaryDirectory(root);
  }
}
