import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { assertNodeMajor } from './scripts/assert-node-major.mjs';
import { claudeSpawnLogPath, installClaudeGuard } from './vitest.claude-guard';

/**
 * Runs once in the main process before workers fork (they inherit this env).
 * Fails the run if any test reached the guarded `claude` stub with `--print`.
 */
export default function setup(): () => void {
  assertNodeMajor();
  const log = claudeSpawnLogPath();
  process.env.ZANA_TEST_CLAUDE_SPAWN_LOG = log;
  writeFileSync(log, '');
  installClaudeGuard();
  return () => {
    const spawns = existsSync(log) ? readFileSync(log, 'utf8').trim() : '';
    rmSync(log, { force: true });
    if (spawns) {
      throw new Error(
        `Tests spawned the real claude CLI (${spawns.split('\n').length} call(s)). Inject a fake provider or disable auto-rename in the test context.\n${spawns}`
      );
    }
  };
}
