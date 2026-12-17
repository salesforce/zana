import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { FLOOR_MS, findReports, mergeDurations, parseArgs, rebase, refresh, updateDurationsFile } from './ci-update-durations.mjs';

const file = (name: string, status: string, span: number, tests: number[] = []) => ({
  name, status, startTime: 1000, endTime: 1000 + span, assertionResults: tests.map(duration => ({ duration }))
});
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('records passing files at the larger of span and summed test time, sorted by path', () => {
  const merged = mergeDurations([{ testResults: [
    file('/r/b.test.ts', 'passed', 3000),
    file('/r/a.test.ts', 'passed', 100, [1500, 1500]),
    file('/r/c.test.ts', 'passed', 2.4)
  ] }], '/r');
  expect(merged).toEqual({ 'a.test.ts': 3000, 'b.test.ts': 3000 });
  expect(Object.keys(merged)).toEqual(['a.test.ts', 'b.test.ts']);
});

it('drops a file that failed in any report and keeps the slowest passing sample', () => {
  const merged = mergeDurations([
    { testResults: [file('/r/x.test.ts', 'passed', 5000), file('/r/y.test.ts', 'passed', 4000), file('/r/z.test.ts', 'passed', 2000)] },
    { testResults: [file('/r/x.test.ts', 'failed', 9000), file('/r/y.test.ts', 'passed', 6000)] }
  ], '/r');
  expect(merged).toEqual({ 'y.test.ts': 6000, 'z.test.ts': 2000 });
});

it('applies the floor, tolerates missing fields and ignores paths outside the root', () => {
  expect(mergeDurations([{ testResults: [file('/r/s.test.ts', 'passed', FLOOR_MS - 1), file('/r/t.test.ts', 'passed', FLOOR_MS)] }], '/r')).toEqual({ 't.test.ts': FLOOR_MS });
  expect(mergeDurations([{}], '/r')).toEqual({});
  expect(mergeDurations([{ testResults: [{ name: '/r/n.test.ts', status: 'passed', startTime: 0, endTime: 0, assertionResults: [{ duration: null }, { duration: 1200 }] }] }], '/r')).toEqual({ 'n.test.ts': 1200 });
  expect(mergeDurations([{ testResults: [file('/elsewhere/q.test.ts', 'passed', 5000)] }], '/r')).toEqual({});
});

it('replaces unit and source but preserves e2e', () => {
  const next = updateDurationsFile({ source: 'old', e2e: { 'e2e/a.spec.ts': 66000 }, unit: { 'old.test.ts': 1 } }, { 'n.test.ts': 2000 }, '123', '2026-12-16');
  expect(next.e2e).toEqual({ 'e2e/a.spec.ts': 66000 });
  expect(next.unit).toEqual({ 'n.test.ts': 2000 });
  expect(next.source).toContain('run 123, 2026-12-16');
});

it('finds test-results.json recursively and ignores other files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'durations-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'root-1'));
  mkdirSync(join(dir, 'root-2'));
  writeFileSync(join(dir, 'root-1', 'test-results.json'), '{}');
  writeFileSync(join(dir, 'root-2', 'test-results.json'), '{}');
  writeFileSync(join(dir, 'root-2', 'coverage-final.json'), '{}');
  expect(findReports(dir).map(path => path.slice(dir.length))).toEqual(['/root-1/test-results.json', '/root-2/test-results.json']);
});

it('exits non-zero with usage on bad arguments and when no reports exist', () => {
  const script = join(import.meta.dirname, 'ci-update-durations.mjs');
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  expect(run().status).toBe(2);
  expect(run('--run', 'abc', '/tmp').status).toBe(2);
  const empty = mkdtempSync(join(tmpdir(), 'durations-empty-'));
  dirs.push(empty);
  const result = run('--run', '123', empty);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('no test-results.json');
});

it('parses --run and the report directory, rejecting anything else', () => {
  expect(parseArgs(['--run', '42', '/tmp/x'])).toEqual({ runId: '42', dir: '/tmp/x' });
  expect(parseArgs(['/tmp/x', '--run', '42'])).toEqual({ runId: '42', dir: '/tmp/x' });
  for (const bad of [[], ['/tmp/x'], ['--run', '42'], ['--run', 'abc', '/tmp/x'], ['--run', '4 2', '/tmp/x']]) expect(parseArgs(bad)).toBeNull();
});

it('rebases CI runner paths onto the checkout and leaves unknown paths alone', () => {
  expect(rebase('/r/apps/app/a.test.ts', '/r')).toBe('/r/apps/app/a.test.ts');
  expect(rebase('/home/runner/work/zana/zana/apps/app/a.test.ts', '/r')).toBe('/r/apps/app/a.test.ts');
  expect(rebase('/home/runner/work/zana/zana/plugins/x/b.test.ts', '/r')).toBe('/r/plugins/x/b.test.ts');
  expect(rebase('/somewhere/else/c.test.ts', '/r')).toBe('/somewhere/else/c.test.ts');
});

it('refreshes a durations file from shard reports and refuses an empty directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'durations-refresh-'));
  dirs.push(dir);
  const target = join(dir, 'durations.json');
  writeFileSync(target, JSON.stringify({ source: 'old', e2e: { 'e2e/a.spec.ts': 1 }, unit: { 'stale.test.ts': 9 } }));
  expect(() => refresh({ dir, runId: '9', root: '/r', target, date: '2026-12-17' })).toThrow('no test-results.json');
  mkdirSync(join(dir, 'root-1'));
  writeFileSync(join(dir, 'root-1', 'test-results.json'), JSON.stringify({ testResults: [
    file('/home/runner/work/zana/zana/apps/a.test.ts', 'passed', 4000),
    file('/home/runner/work/zana/zana/apps/b.test.ts', 'failed', 4000)
  ] }));
  writeFileSync(join(dir, 'root-1', 'ignored.json'), '{}');
  expect(refresh({ dir, runId: '9', root: '/r', target, date: '2026-12-17' })).toEqual({ files: 1, reports: 1 });
  const written = JSON.parse(readFileSync(target, 'utf8'));
  expect(written).toMatchObject({ e2e: { 'e2e/a.spec.ts': 1 }, unit: { 'apps/a.test.ts': 4000 } });
  expect(written.source).toContain('run 9, 2026-12-17');
});
