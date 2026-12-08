import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

/**
 * Install plugins into a not-yet-launched e2e HOME through the real PluginService with the
 * install policy opened (see policy-seed-runner.ts). Pass the same `env` the app will use
 * (registry, git insteadOf rewrites, ...). The app itself is still launched with policy closed.
 * Async on purpose: specs host their fake npm registry in-process, so the event loop must stay free.
 */
export async function seedInstalls(home: string, env: Record<string, string>, installs: Array<{ source: string; enable?: boolean }>): Promise<void> {
  const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
  const runner = resolve('e2e/fixtures/policy-seed-runner.ts');
  await promisify(execFile)(process.execPath, [tsxCli, runner, home, join(home, 'seed-bundled'), ...installs.map(row => JSON.stringify(row))], {
    env: { ...process.env, ...env, HOME: home, ZCC_DATA_DIR: join(home, '.zcc'), VITEST: '1' }, timeout: 120_000
  });
}
