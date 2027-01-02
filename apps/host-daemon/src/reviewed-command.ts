import { removeTreeWithoutFollowingLinksAsync } from '@zana-ai/zcc-agent-process-utils';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  realpath,
  stat,
  writeFile,
  readFile,
  open,
  rename,
  readdir,
  lstat,
  unlink,
} from 'node:fs/promises';
import { join, resolve, parse } from 'node:path';
import { homedir } from 'node:os';
import {
  HostHarnessCommandCommandSchema,
  HostHarnessCommandResultSchema as result,
} from '@zana-ai/zcc-contracts/host-rpc';
import { HostCommandError } from './host-command-error.js';

const running = new Map<string, () => void>();
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const denied = () => new HostCommandError('invalid_path', 'Approved command unavailable on this machine.');
// The server owns the durable approval record. These local receipts suppress
// duplicate RPCs and remember a stop that arrived before its start. A command
// can only start within two minutes of dispatch. Retain records longer than
// that window, including clock skew, even when the directory is full.
const MAX_RECEIPTS = 2048;
const DISPATCH_WINDOW_MS = 120_000;
const KEEP_MS = 300_000;
let admission = Promise.resolve();

function reserve(base: string, key: string, issuedAt: number, state: 'stopped' | 'unknown') {
  const work = admission.then(async () => {
    const names = (await readdir(base)).filter(name => /^[a-f0-9]{64}$/.test(name));
    if (names.includes(key)) return false;
    if (names.length >= MAX_RECEIPTS) {
      const cutoff = Date.now() - KEEP_MS;
      let removed = 0;
      for (const name of names) {
        if (running.has(name)) continue;
        const file = join(base, name);
        const entry = await lstat(file);
        if (!entry.isFile() || entry.mtimeMs >= cutoff) continue;
        await unlink(file);
        if (++removed === 128) break;
      }
      if (names.length - removed >= MAX_RECEIPTS)
        throw new HostCommandError('internal', 'Recent command receipts at capacity. Retry later.');
    }
    const age = Date.now() - issuedAt;
    if (age < -30_000 || age > DISPATCH_WINDOW_MS) throw denied();
    try {
      await writeFile(join(base, key), JSON.stringify({ state }), { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
  });
  admission = work.then(() => {}, () => {});
  return work;
}

let admitted = 0;
export async function executeReviewedCommand(dataDir: string, raw: unknown) {
  const { root, threadId, request, issuedAt } = HostHarnessCommandCommandSchema.parse(raw);
  if (
    !['darwin', 'linux'].includes(process.platform) ||
    root !== resolve(root) ||
    root === parse(root).root ||
    root === homedir() ||
    root !== (await realpath(root))
  )
    throw denied();
  const key = hash([root, threadId, request.operationId]);
  const base = join(await realpath(dataDir), 'reviewed-commands');
  await mkdir(base, { recursive: true, mode: 0o700 });
  if ((await realpath(base)) !== base) throw denied();
  const path = join(base, key);
  const previous = async () => {
    if (running.has(key)) return result.parse({ state: 'running' });
    try {
      if ((await stat(path)).size > 4096 || (await realpath(path)) !== path)
        return result.parse({ state: 'unknown' });
      const saved = JSON.parse(await readFile(path, 'utf8'));
      return result.parse(saved);
    } catch {
      return result.parse({ state: 'unknown' });
    }
  };
  if ('control' in request) {
    if (request.control === 'stop') {
      running.get(key)?.();
      // A stop may overtake the start RPC or arrive during file preparation.
      if (!running.has(key)) {
        await reserve(base, key, issuedAt, 'stopped');
        running.get(key)?.();
      }
    }
    return previous();
  }
  if (admitted >= 4) throw new HostCommandError('internal', 'Command capacity reached.');
  admitted++;
  let home: string | undefined;
  let owns = false;
  try {
    const cwd = join(root, request.cwd ?? '');
    if ((await realpath(cwd)) !== cwd || !(await stat(cwd)).isDirectory()) throw denied();
    if (!(await reserve(base, key, issuedAt, 'unknown'))) return previous();
    let cancelled = false;
    owns = true;
    running.set(key, () => {
      cancelled = true;
    });
    home = await mkdtemp(join(base, 'run-'));
    const file = join(home, 'run.sh');
    await writeFile(file, request.command + '\n', { flag: 'wx', mode: 0o600 });
    const stdout = await open(join(home, 'out'), 'wx+', 0o600);
    try {
      const stderr = await open(join(home, 'err'), 'wx+', 0o600);
      try {
        if (cancelled) {
          await writeFile(path, '{"state":"stopped"}', { mode: 0o600 });
          return result.parse({ state: 'stopped' });
        }
        const child = spawn('/bin/sh', [file], {
          cwd,
          env: {
            HOME: home,
            TMPDIR: home,
            PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
            LANG: 'C',
          },
          windowsHide: true,
          detached: true,
          stdio: ['ignore', stdout.fd, stderr.fd],
        });
        let state: 'complete' | 'timeout' | 'stopped' = 'complete';
        const terminate = () => {
          if (child.pid)
            try {
              process.kill(-child.pid, 'SIGKILL');
            } catch {
              /* already settled */
            }
        };
        running.set(key, () => {
          state = 'stopped';
          terminate();
        });
        const timer = setTimeout(() => {
          state = 'timeout';
          terminate();
        }, request.timeoutMs ?? 30000);
        const guard = setInterval(() => {
          void Promise.all([stdout.stat(), stderr.stat()])
            .then((stats) => {
              if (running.has(key) && stats.some((s) => s.size > 4 * 1024 * 1024)) {
                state = 'stopped';
                terminate();
              }
            })
            .catch(() => {});
        }, 50);
        try {
          const { exitCode, signal } = await new Promise<{
            exitCode: number | null;
            signal: string | null;
          }>((accept, reject) => {
            child.once('error', reject);
            child.once('exit', (exitCode, signal) => accept({ exitCode, signal }));
          });
          terminate();
          running.delete(key);
          const receipt = { state, exitCode, signal };
          const tmp = join(home, 'receipt');
          await writeFile(tmp, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
          await rename(tmp, path);
          let truncated = false;
          const read = async (h: typeof stdout) => {
            if ((await h.stat()).size > 65536) truncated = true;
            const data = Buffer.alloc(65536);
            const { bytesRead } = await h.read(data, 0, data.length, 0);
            return data.toString('utf8', 0, bytesRead);
          };
          return result.parse({
            ...receipt,
            stdout: await read(stdout),
            stderr: await read(stderr),
            truncated,
          });
        } finally {
          clearTimeout(timer);
          clearInterval(guard);
          running.delete(key);
        }
      } finally {
        await stderr.close();
      }
    } finally {
      await stdout.close();
    }
  } finally {
    if (owns) running.delete(key);
    admitted--;
    if (home) await removeTreeWithoutFollowingLinksAsync(home);
  }
}
