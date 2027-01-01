import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { catalog, session, revision } from './fixture.mjs';

// Run the same fixture assertions as the standalone node --test command.
vi.doMock('node:test', () => ({ test: it }));
await import('./check.mjs');

const savedArgv = process.argv;
const savedExitCode = process.exitCode;
let log;
beforeEach(() => {
  vi.stubEnv('ZANA_BB_BUNDLE', undefined);
  vi.stubEnv('ZANA_BENCH_CATALOG', undefined);
  process.argv = ['node', 'benchmark'];
  process.exitCode = 0;
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  process.argv = savedArgv;
  process.exitCode = savedExitCode;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.doUnmock('node:timers/promises');
});

it('counts only complete reads from the optional catalog and refuses unsupported requests', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-catalog-'));
  const file = join(dir, 'catalog.json');
  const events = [];
  let fixture;
  try {
    writeFileSync(file, JSON.stringify([...catalog, { ...catalog[0], name: 'custom_action' }]));
    vi.stubEnv('ZANA_BENCH_CATALOG', file);
    fixture = await session(dir, 'direct', 1, (event) => events.push(event));
    const call = (tool, args) => fixture.call({ tool, arguments: args, callId: String(events.length) });
    const schedules = await call('schedule_list');
    expect(JSON.parse(schedules.contentItems[0].text).count).toBe(21);
    expect((await call('schedule_runs', { state: 'closed' })).success).toBe(false);
    expect((await call('custom_action', {})).success).toBe(false);
    expect(events.map((event) => event.reads)).toEqual([['schedule_list'], [], []]);
  } finally {
    await fixture?.resource.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('checks every arm, including byte-for-byte recovery of large direct reads', async () => {
  await import('./offline.mjs');
  const [header, ...rows] = log.mock.calls.map(([row]) => JSON.parse(row));
  expect(header).toMatchObject({ revision, bbDigest: null, bb: 'SKIP missing ZANA_BB_BUNDLE' });
  expect(rows).toHaveLength(24);
  for (const seed of [0, 1]) {
    for (const n of [190, 500, 1873, 3500]) {
      const group = rows.filter((row) => row.seed === seed && row.n === n);
      expect(group.map((row) => row.arm)).toEqual(['direct', 'code-only', 'reduced']);
      expect(group.every((row) => row.reads === 1 && row.bytes > 0)).toBe(true);
      expect(group.slice(1).every((row) => row.inline && row.pages === 0)).toBe(true);
      expect(group[0].inline || (group[0].recovered && group[0].pages > 0)).toBe(true);
      if (n === 3500) expect(group[0].pages).toBeGreaterThan(1);
    }
  }
  expect(process.exitCode).toBe(0);
}, 60000);

it('verifies the V1 consumer against the source runtime before packaging', async () => {
  vi.doMock('@zcc-ext/zana-harness/runtime', () => import('../src/runtime.ts'));
  try {
    await import('./consumer.mjs');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('V1 consumer passed'));
  } finally {
    vi.doUnmock('@zcc-ext/zana-harness/runtime');
  }
});

it('rotates a four-slot budget across all eight sessions, accounting for every attempt', async () => {
  await import('./capacity.mjs');
  const tally = JSON.parse(log.mock.calls.at(-1)[0]);
  expect(tally).toMatchObject({ attempted: 96, peak: 4, leaks: 0, stopped: 4 });
  expect(tally.admitted + tally.denied).toBe(tally.attempted);
  expect(tally.successful + tally.stopped).toBe(tally.admitted);
  expect(tally.denied).toBeGreaterThan(0);
  expect(tally.byThread.every((n) => n > 0)).toBe(true);
  expect(process.exitCode).toBe(0);
}, 60000);

it('polls the background job to completion and releases its slot', async () => {
  // Shorten only the artificial read delay. Keep polling, SQLite, and the runtime real.
  const wait = vi.fn((ms) => delay(ms === 61500 ? 250 : ms));
  vi.doMock('node:timers/promises', () => ({ setTimeout: wait }));
  await import('./long-job.mjs');
  expect(wait).toHaveBeenCalledWith(61500);
  expect(JSON.parse(log.mock.calls.at(-1)[0])).toMatchObject({
    result: { status: 'done', result: 0 },
    reads: 1,
    leases: 0,
  });
  expect(process.exitCode).toBe(0);
});

it('prints the two oracles without opening a model and scores the BB text envelope', async () => {
  vi.resetModules();
  process.argv.push('--oracle');
  vi.doMock('./upstream.mjs', () => ({
    forward: async (_directory, _catalog, dispatch, plain) => ({
      async start() {},
      async close() {},
      tools: [
        {
          name: 'codemode',
          async execute() {
            const result = await dispatch('library_list', {});
            expect(plain).toBe(true);
            const docs = JSON.parse(result.contentItems[0].text);
            const count = docs.filter(
              (doc) => doc.tags.includes('review') && doc.tags.includes('performance'),
            ).length;
            return { success: true, contentItems: [{ type: 'inputText', text: 'Output:\n' + count }] };
          },
        },
      ],
    }),
  }));
  try {
    const { trial } = await import('./offline.mjs');
    expect(log).toHaveBeenCalledOnce();
    const expected = JSON.parse(log.mock.calls[0][0]);
    expect(expected.map((row) => row.intersect)).toEqual(['7', '5']);
    expect(await trial('bb-text', 190, 1)).toMatchObject({ inline: true, expected: '5', reads: 1 });
  } finally {
    vi.doUnmock('./upstream.mjs');
  }
});
