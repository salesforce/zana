import { runPluginSourceCommand as run } from './plugin-source-command.js';
import { pluginGitFailure, runPluginGitCommand } from './plugin-git-command.js';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { PNPM_ISOLATION_FLAGS, pnpmConfigEnvFromNpm, resolveBundledPnpmCli } from '@zana-ai/zcc-plugin-build';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { removePluginTemporaryDirectory } from './plugin-cleanup.js';

const MARKETPLACE_MAX_BYTES = 1_048_576;
export const MARKETPLACE_FETCH_TIMEOUT_MS = 15_000;

// eslint-disable-next-line no-control-regex
const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

/**
 * Runs the bundled pnpm (never the shell's) against the npm registry.
 * `view` and `config` are read-only; `add` installs with scripts disabled.
 */
export async function defaultSpawnNpm(
  args: string[],
  cwd: string,
  signal?: AbortSignal
): Promise<{ code: number; stdout: string; stderr: string }> {
  mkdirSync(cwd, { recursive: true });
  // A failed online check must not silently fall back to stale registry metadata.
  const cache = args[0] === 'view' ? mkdtempSync(join(tmpdir(), 'zcc-plugin-npm-check-')) : undefined;
  // pnpm parses fetch limits per command: `add` takes them as flags, `view` and `config`
  // reject `--fetch-*` and only honour `--config.fetch-retries` (a bad `--config.fetch-timeout`
  // crashes `view`), so the timeout rides in the environment for all three.
  const commandFlags = args[0] === 'add'
    ? [...PNPM_ISOLATION_FLAGS.filter(flag => !args.includes(flag)), '--fetch-retries=0', '--fetch-timeout=15000']
    : ['--config.fetch-retries=0'];
  try {
    const result = await run(process.execPath, [resolveBundledPnpmCli(), ...args, ...commandFlags,
      ...(cache ? [`--config.cache-dir=${cache}`] : [])
    ], cwd, {
      // FORCE_COLOR=0 keeps escape codes out of user-facing messages. NO_COLOR must be unset: Node warns on
      // stderr when both are set, and that warning would replace pnpm's real error text.
      env: { ...pnpmConfigEnvFromNpm(process.env), ELECTRON_RUN_AS_NODE: '1', FORCE_COLOR: '0', NO_COLOR: undefined, npm_config_fetch_timeout: '15000' },
      timeoutMs: 120_000, signal, credentials: 'registry'
    });
    return { ...result, stderr: stripAnsi(result.stderr), stdout: stripAnsi(result.stdout) };
  } finally { if (cache) await removePluginTemporaryDirectory(cache); }
}

export async function defaultCloneGit(
  url: string,
  dest: string,
  spec: string,
  signal?: AbortSignal
): Promise<{ commit: string; refKind: 'branch' | 'tag' | 'commit' }> {
  // Git resolves a relative dest against the child's cwd, which is not process.cwd().
  dest = resolve(dest);
  mkdirSync(dirname(dest), { recursive: true });
  // Neither the clone nor its UUID parent may be a child's working directory:
  // Windows can retain that directory handle briefly after the child exits.
  const cwd = dirname(dirname(dest));
  if (spec.startsWith('commit:') || /^[a-f0-9]{7,40}$/i.test(spec)) {
    const commit = spec.replace(/^commit:/, '');
    if (!/^[a-f0-9]{7,40}$/i.test(commit)) throw new Error('Invalid Git commit');
    for (const args of [['init', dest], ['-C', dest, 'fetch', '--depth', '1', '--', url, commit], ['-C', dest, 'checkout', '--detach', 'FETCH_HEAD']]) {
      const result = args.includes('fetch')
        ? await runPluginGitCommand(args, cwd, url, { signal })
        : await run('git', args, cwd, { signal });
      if (result.code !== 0) throw new Error(pluginGitFailure(result.stderr, 'Git could not materialize the selected commit'));
    }
  } else {
    if (spec.startsWith('semver:')) throw new Error('Git ranges must be resolved before cloning');
    const cloneArgs = ['clone', '--depth', '1'];
    if (spec && spec !== 'HEAD') cloneArgs.push('--branch', spec.replace(/^ref:/, ''));
    cloneArgs.push('--', url, dest);
    const cloned = await runPluginGitCommand(cloneArgs, cwd, url, { signal });
    if (cloned.code !== 0) throw new Error(pluginGitFailure(cloned.stderr, 'Git clone failed'));
  }
  const head = await run('git', ['-C', dest, 'rev-parse', 'HEAD'], cwd, { signal });
  if (head.code !== 0) throw new Error('Git rev-parse failed');
  const branch = await run('git', ['-C', dest, 'symbolic-ref', '--quiet', 'HEAD'], cwd, { signal });
  return { commit: head.stdout.trim(), refKind: spec.startsWith('commit:') || /^[a-f0-9]{7,40}$/i.test(spec) ? 'commit' : branch.code === 0 ? 'branch' : 'tag' };
}

export async function defaultFetchJson(url: string): Promise<unknown> {
  if (!url.startsWith('https://')) throw new Error('marketplace URL must be https');
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new Error('marketplace request timed out'));
  }, MARKETPLACE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { redirect: 'error', signal: controller.signal });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`marketplace fetch failed: ${res.status}`);
    }
    if (!res.body) throw new Error('marketplace response is empty');
    const reader = res.body.getReader();
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MARKETPLACE_MAX_BYTES) {
          throw new Error(`marketplace index exceeds ${MARKETPLACE_MAX_BYTES} bytes`);
        }
        chunks.push(Buffer.from(value));
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  } finally {
    clearTimeout(timeout);
  }
}

export function ensureDir(path: string): void {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
}

/** Compare tracked build inputs without checking out or executing the repository. */
export async function defaultGitPluginChanged(
  url: string, subdir: string, installedCommit: string, candidateCommit: string, signal?: AbortSignal
): Promise<boolean> {
  if (![installedCommit, candidateCommit].every(value => /^[a-f0-9]{40}$/i.test(value)) ||
      !subdir || subdir.startsWith('-') || subdir.includes('\\') || subdir.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid scoped Git comparison');
  }
  const directory = mkdtempSync(join(tmpdir(), 'zcc-plugin-trees-'));
  try {
    const initialized = await run('git', ['init', '--bare', directory], tmpdir(), { signal });
    if (initialized.code !== 0) throw new Error('Git comparison initialization failed');
    for (const commit of [installedCommit, candidateCommit]) {
      const fetched = await runPluginGitCommand(['fetch', '--depth=1', '--filter=blob:none', '--no-tags', '--', url, commit], directory, url, { signal });
      if (fetched.code !== 0) throw new Error('Git comparison commit unavailable');
    }
    // Monorepo shared build inputs can alter the installed artifact too.
    const compared = await run('git', ['diff-tree', '--quiet', '-r', installedCommit, candidateCommit, '--', `:(literal)${subdir}`,
      'package.json', 'pnpm-lock.yaml', 'package-lock.json', 'pnpm-workspace.yaml', 'packages', 'scripts', 'tsconfig.json'], directory, { signal });
    if (compared.code > 1) throw new Error('Git comparison failed');
    return compared.code !== 0;
  } finally {
    await removePluginTemporaryDirectory(directory);
  }
}
