import { it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mkdtemp, realpath, rm, readFile, writeFile, readdir, symlink, mkdir, utimes } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeReviewedCommand } from './reviewed-command.js';
let root: string, db: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'test-command-')));
  db = join(root, 'data');
  await mkdir(db);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});
function execute(request: unknown, issuedAt = Date.now()) {
  return executeReviewedCommand(db, { type: 'host.harness_command', threadId: 'fixture', root, request, issuedAt });
}
it.skipIf(process.platform === 'win32')(
  'captures full streams and actual status without real environment secrets or duplicate launches',
  async () => {
    vi.stubEnv('TEST_PRIVATE_VALUE', 'must-not-leak');
    const request = {
      operationId: randomUUID(),
      command:
        'printf x >> counter; printf "%012000d" 1; printf "%013000d" 2 >&2; echo "$TEST_PRIVATE_VALUE" >&2; exit 9',
    };
    const result = await execute(request);
    expect(result.stdout).toHaveLength(12000);
    expect(result.stderr).toHaveLength(13001);
    expect(result.exitCode).toBe(9);
    expect(await execute(request)).toEqual({ state: 'complete', exitCode: 9, signal: null });
    expect(await readFile(join(root, 'counter'), 'utf8')).toBe('x');
    expect(await readdir(join(db, 'reviewed-commands'))).toHaveLength(1);
    const partial = await execute({ operationId: randomUUID(), command: 'printf "%070000d" 1' });
    expect(partial.stdout).toHaveLength(65536);
    expect(partial.truncated).toBe(true);
  },
);
it.skipIf(process.platform === 'win32')(
  'rejects escaped cwd and stops an exact operation on request or timeout',
  async () => {
    const operationId = randomUUID();
    await symlink(tmpdir(), join(root, 'elsewhere'));
    for (const cwd of ['../other', 'elsewhere', '/tmp'])
      await expect(execute({ operationId, command: 'echo ok', cwd })).rejects.toThrow();
    const wait = execute({ operationId, command: 'sleep 20' });
    await vi.waitFor(async () =>
      expect((await execute({ operationId, control: 'status' })).state).toBe('running'),
    );
    await execute({ operationId, control: 'stop' });
    expect((await wait).state).toBe('stopped');
    expect((await execute({ operationId: randomUUID(), command: 'sleep 4', timeoutMs: 120 })).state).toBe(
      'timeout',
    );
  },
);

it.skipIf(process.platform === 'win32')(
  'does not start work when a stop arrives before the start RPC',
  async () => {
    const operationId = randomUUID();
    await execute({ operationId, control: 'stop' });
    expect(await execute({ operationId, command: 'echo nope > marker' })).toEqual({ state: 'stopped' });
    expect(await readdir(root)).not.toContain('marker');
  },
);

it.skipIf(process.platform === 'win32')('treats missing or oversized receipts as unknown and preserves a prior stop', async () => {
  const operationId = randomUUID();
  const status = () => execute({ operationId, control: 'status' });
  expect(await status()).toEqual({ state: 'unknown' });
  for (let i = 0; i < 2; i++) {
    expect(await execute({ operationId, control: 'stop' })).toEqual({ state: 'stopped' });
  }
  const base = join(db, 'reviewed-commands');
  const [receipt] = await readdir(base);
  await writeFile(join(base, receipt!), ' '.repeat(4097) + '{"state":"complete"}');
  expect(await status()).toEqual({ state: 'unknown' });
});

it.skipIf(process.platform === 'win32')('preserves Unicode and repeated spaces exactly, and rejects ambiguous control text', async () => {
  const operationId = randomUUID();
  const value = 'café  東京 🌿';
  expect((await execute({ operationId, command: "printf '%s' '" + value + "'" })).stdout).toBe(value);
  for (const command of [' ', 'echo a\nb', 'echo\tword', 'echo \x1b[31m', 'echo \u202Esecret', 'echo \u200B', 'echo \u2028', 'echo \uD800', 'echo a\u00a0b']) {
    await expect(execute({ operationId: randomUUID(), command })).rejects.toThrow();
  }
});

it.skipIf(process.platform === 'win32')('makes room for a new thread while preserving recent stops and refusing stale deliveries', async () => {
  const base = join(db, 'reviewed-commands');
  const oldTime = Date.now() - 3600_000;
  const stale = { operationId: randomUUID(), command: 'echo stale > marker' };
  const fresh = { operationId: randomUUID(), command: 'printf hello' };
  await execute({ operationId: stale.operationId, control: 'stop' });
  const [name] = await readdir(base);
  await utimes(join(base, name!), oldTime / 1000, oldTime / 1000);
  const stopped = randomUUID();
  await execute({ operationId: stopped, control: 'stop' });
  for (let i = 0; i < 2046; i += 32) {
    await Promise.all(Array.from({length: Math.min(32, 2046-i)}, async (_, j) => {
      const path = join(base, (i+j).toString(16).padStart(64,'0'));
      await writeFile(path, '{"state":"complete"}');
    }));
  }
  await mkdir(join(base, 'run-unrelated'));
  await expect(execute(fresh)).resolves.toMatchObject({ stdout: 'hello' });
  expect(await readdir(base)).not.toContain(name);
  expect(await readdir(base)).toContain('run-unrelated');
  await expect(execute(fresh)).resolves.toMatchObject({ state: 'complete' });
  await expect(execute({ operationId: stopped, command: 'touch marker' })).resolves.toEqual({ state: 'stopped' });
  // Make space so the replay check cannot pass merely because the directory is full.
  const spare = join(base, '0'.repeat(64));
  await rm(spare);
  await expect(execute(stale, oldTime)).rejects.toThrow(/unavailable/i);
  await expect(execute(stale, Date.now() + 3600_000)).rejects.toThrow(/unavailable/i);
  await writeFile(spare, '{"state":"complete"}');
  await expect(execute(stale)).rejects.toThrow(/capacity|recent/i);
  expect(await readdir(root)).not.toContain('marker');
}, 30000);
