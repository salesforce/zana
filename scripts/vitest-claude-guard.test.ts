import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CLAUDE_GUARD_DIR, installClaudeGuard } from '../vitest.claude-guard';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function resolveClaude(args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'zana-claude-guard-'));
  dirs.push(dir);
  const log = join(dir, 'spawns.log');
  // Private log: the run-level log in globalSetup must stay empty.
  const result = spawnSync('claude', args, { env: { ...process.env, ZANA_TEST_CLAUDE_SPAWN_LOG: log }, encoding: 'utf8' });
  return { result, log };
}

// A native claude.exe spawned with shell:false bypasses PATH stubs on Windows; the stub is POSIX/cmd-shim only.
describe.skipIf(process.platform === 'win32')('vitest claude guard', () => {
  it('puts the refusing stub first on PATH for every test worker', () => {
    expect(process.env.PATH!.split(delimiter)[0]).toBe(CLAUDE_GUARD_DIR);
    const env: NodeJS.ProcessEnv = { PATH: ['/usr/bin', CLAUDE_GUARD_DIR].join(delimiter) };
    installClaudeGuard(env);
    expect(env.PATH!.split(delimiter)).toEqual([CLAUDE_GUARD_DIR, '/usr/bin']);
  });

  it('a bare `claude --print` never reaches the real CLI and is recorded', () => {
    const { result, log } = resolveClaude(['--print', '--', 'hi']);
    expect(result.status).toBe(78);
    expect(result.stderr).toContain('Real Claude is disabled in unit tests');
    expect(readFileSync(log, 'utf8')).toContain('--print');
  });

  it('non-print probes (e.g. --version) are refused but not recorded as micro-call spawns', () => {
    const { result, log } = resolveClaude(['--version']);
    expect(result.status).toBe(78);
    expect(() => readFileSync(log, 'utf8')).toThrow();
  });
});
