import { delimiter, resolve } from 'node:path';
import { tmpdir } from 'node:os';

/** Directory holding a `claude` stub that refuses to run and records `--print` spawns. */
export const CLAUDE_GUARD_DIR = resolve(__dirname, 'scripts/test-bin-guard');

/** Stable per-run log shared by globalSetup (owner) and workers (writers via the stub). */
export function claudeSpawnLogPath(): string {
  return process.env.ZANA_TEST_CLAUDE_SPAWN_LOG || resolve(tmpdir(), `zana-vitest-claude-spawns-${process.pid}.log`);
}

/** Put the stub ahead of any real `claude` on PATH. Idempotent. */
export function installClaudeGuard(env: NodeJS.ProcessEnv = process.env): void {
  const parts = (env.PATH ?? '').split(delimiter).filter(Boolean);
  if (parts[0] !== CLAUDE_GUARD_DIR) env.PATH = [CLAUDE_GUARD_DIR, ...parts.filter((p) => p !== CLAUDE_GUARD_DIR)].join(delimiter);
}
