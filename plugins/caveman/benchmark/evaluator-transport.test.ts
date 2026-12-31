import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { cases } from './cases.mjs';
import { evaluate } from './evaluate.mjs';
import { verifyReview } from './verify-review.mjs';

const launch = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: launch,
}));

const deno = join(tmpdir(), 'fixture-deno');
const argv = process.argv;
const exitCode = process.exitCode;
afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  launch.mockReset();
});

// Simulate only the process protocol. Never execute a candidate module in Node.
// The optional Deno integration tests exercise the real permission boundary.
function simulate(result: 'reference' | 'noise' | 'malformed' | 'timeout' | 'failed') {
  launch.mockImplementation((binary, flags, options, done) => {
    expect(binary).toBe(deno);
    expect(flags).toEqual(expect.arrayContaining(['--no-remote', '--no-npm', '--no-prompt', '-']));
    expect(options.env.HOME).toBe(options.cwd);
    expect(options.maxBuffer).toBe(65536);
    return { stdin: { on: vi.fn(), end(script: string) {
      const marker = script.match(/write\("([^"]+)"/)?.[1];
      const source = Buffer.from(script.match(/base64,([^"]+)/)?.[1] ?? '', 'base64').toString();
      const task = cases.find(row => row.reference === source);
      const values = task?.checks?.map(([, value]) => value) ?? null;
      if (result === 'timeout') return done({ killed: true }, '');
      if (result === 'failed') return done({ code: 'ENOENT' }, '');
      if (result === 'noise') return done(null, 'unsolicited output');
      done(null, marker + (result === 'malformed' ? '{' : JSON.stringify(values)));
    } } };
  });
}

it('checks the review worksheet and both seeded defects without a local Deno install', async () => {
  simulate('reference');
  vi.stubEnv('CAVEMAN_DENO', deno);
  process.argv = [...argv, '--verify-review'];
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await import('./dry-run.mjs');
  expect(JSON.parse(log.mock.calls[0][0]).review).toMatchObject({
    decision: 'hold', reviewed: 15, detectedDefects: 2, modelCalls: 0,
  });
  expect(launch).toHaveBeenCalled();
  for (const [, , options] of launch.mock.calls) expect(existsSync(options.cwd)).toBe(false);
});

it('fails the negative control if the evaluator returns noise for every implementation', async () => {
  simulate('noise');
  await expect(verifyReview(deno)).rejects.toThrow('Review negative control failed');
});

it('distinguishes invalid replies and timeouts from an unavailable evaluator', async () => {
  const task = cases[0];
  const candidate = { files: { ...task.files, 'main.mjs': task.reference }, reply: '' };
  for (const mode of ['malformed', 'timeout'] as const) {
    simulate(mode);
    expect(await evaluate(task, candidate, { deno })).toMatchObject({ automatic: false });
  }
  simulate('failed');
  await expect(evaluate(task, candidate, { deno })).rejects.toThrow('unavailable');
  for (const [, , options] of launch.mock.calls) expect(existsSync(options.cwd)).toBe(false);
});

it('keeps invalid review file contents out of CLI diagnostics', async () => {
  const root = mkdtempSync(join(tmpdir(), 'caveman-bad-json-'));
  try {
    const path = join(root, 'invalid.json');
    writeFileSync(path, 'private text');
    process.argv = [process.execPath, fileURLToPath(new URL('./review-cli.mjs', import.meta.url)), 'score', path, path];
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await import('./review-cli.mjs');
    expect(error).toHaveBeenCalledWith('Invalid JSON input');
    expect(process.exitCode).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
