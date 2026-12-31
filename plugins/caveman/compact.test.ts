import { afterEach, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { byteSize, compact, inputLimit } from './compact.js';
import { createPipe } from './pipe.js';
import { cases } from './benchmark/cases.mjs';

const frame = (text: string | Buffer) => '--zcc-stdin=gzip:' + gzipSync(text).toString('base64');
const many = (n: number, prefix = 'PASS ok') =>
  Array.from({ length: n }, (_, i) => prefix + ' ' + i + '\n').join('');
const scope = { projectId: 'p', threadId: 't', hostId: 'local' };
afterEach(() => vi.useRealTimers());

it('preserves rare failures, warnings, status and stack locations amid noisy success output', () => {
  const original =
    many(700) +
    '\x1b[31mFAIL\x1b[0m retry.test.ts\r\nExpected 2 attempts\nReceived 1\n at src/main.ts:4\n' +
    many(200) +
    'WARN retry succeeded\nCANCELLED: timeout\nTest Files 1 failed | 900 passed\n';
  const r = compact('tests', original);
  expect(r.compacted).toBe(true);
  for (const item of [
    'FAIL retry.test.ts',
    'Expected 2',
    'Received 1',
    'src/main.ts:4',
    'WARN retry succeeded',
    'CANCELLED: timeout',
    'Test Files 1 failed',
  ])
    expect(r.text).toContain(item);
  expect(r.text).not.toContain('\x1b');
  expect(r.text).not.toContain('PASS ok 90\n');
  expect(r.omittedLines + r.text.split('\n').length).toBe(r.originalLines);
  expect(byteSize(r.text)).toBeLessThan(1000);
});
it('preserves synthetic KPI facts for all log and test fixtures', () => {
  for (const task of cases.filter((c) => c.group === 'investigate' || c.group === 'debug')) {
    const original = task.files['run.log'] ?? task.files['test.log'];
    const r = compact(task.group === 'investigate' ? 'logs' : 'tests', original);
    const signal = original.split('\n').find((line) => !line.startsWith('PASS check '));
    expect(r.text).toContain(signal);
    if (original.length > 5000) expect(byteSize(r.text)).toBeLessThan(byteSize(original) / 10);
  }
});
it('counts repeated events, admits unknowns and prioritizes distinct diagnostics', () => {
  const r = compact(
    'logs',
    'INFO same\n'.repeat(400) +
      many(650, 'INFO boot') +
      'STALE_WRITE api-7 Revision changed. Re-read before writing.\nWARN dep\nERROR timeout\n',
  );
  expect(r.text).toContain('INFO same [×400]');
  expect(r.text).toContain('STALE_WRITE');
  expect(r.text).toContain('ERROR timeout');
  const wave = compact('logs', many(2000, 'error'));
  expect(wave.omittedDiagnostics).toBeGreaterThan(0);
  expect(byteSize(wave.text)).toBeLessThanOrEqual(5600);
});
it('keeps examples per search file and diff risk, rename, binary and conflict markers', () => {
  const s = compact(
    'search',
    Array.from({ length: 600 }, (_, i) => 'src/with spaces.ts:' + i + ': match').join('\n') +
      '\nother.ts:19: hit\nfile.js:9: more\n',
  );
  expect(s.text).toContain('other.ts:19: hit');
  expect(s.text).not.toContain('spaces.ts:452:');
  const hints = [
    'diff --git a/a b/b',
    'rename from a',
    'rename to b',
    'Binary files x and y differ',
    '?? new.ts',
    '+<<<<<<< ours',
    '@@ -1 +1 @@',
    '-check permission',
    '+allowlist bypass',
  ];
  const diff = compact('diff', many(800, '+added') + hints.join('\n') + '\n' + many(500, ' context'));
  for (const line of hints) expect(diff.text).toContain(line);
});
it('keeps short output and indicates clipped UTF-8 lines without corrupting code points', () => {
  for (const text of ['', 'ok\r\n', 'a'.repeat(380), '\x1b[34m短い\x1b[0m'])
    expect(compact('logs', text)).toMatchObject({ text, compacted: false });
  const r = compact('logs', 'a' + '🚀'.repeat(12000) + 'z');
  expect(r.clippedLines).toBe(1);
  expect(r.text).not.toContain('�');
  expect(r.text.endsWith('z')).toBe(true);
  expect(() => compact('tests', 'a\0b')).toThrow('Text');
  expect(() => compact('logs', 'a'.repeat(inputLimit + 1))).toThrow('MiB');
  expect(() => compact('search', 'x\n'.repeat(100001))).toThrow('100,000');
});
it('recovers the exact original by page and refuses foreign, stale and cleared references', () => {
  vi.useFakeTimers();
  const pipe = createPipe();
  const source = '\uFEFF' + many(1200) + '🚀'.repeat(15000) + '\r\nERROR interrupted\r\n';
  const args = ['compact', 'tests', frame(source)];
  const result = JSON.parse(pipe.run(scope, args, true).stdout);
  expect(result.text).toContain('ERROR interrupted');
  const show = ['show', result.reference];
  for (const change of [
    { threadId: 'other' },
    { hostId: 'remote' },
    { projectId: 'q' },
    { threadId: undefined },
  ])
    expect(() => pipe.run({ ...scope, ...change }, show, true)).toThrow('unavailable');
  expect(() => pipe.run(scope, [...show, '-1'], true)).toThrow('offset');
  expect(() => pipe.run(scope, [...show, '999999'], true)).toThrow('offset');
  expect(pipe.run(scope, show, false).stderr).toContain('Next');
  let next = 0,
    full = '';
  do {
    const page = JSON.parse(pipe.run(scope, [...show, String(next)], true).stdout);
    full += page.text;
    next = page.next;
  } while (next !== null);
  expect(full === source).toBe(true);
  expect(pipe.stats('p').recoveredBytes).toBeGreaterThan(byteSize(source));
  expect(pipe.stats('q').calls).toBe(0);
  vi.advanceTimersByTime(600000);
  expect(() => pipe.run(scope, show, true)).toThrow('expired');
  const second = JSON.parse(pipe.run(scope, args, true).stdout);
  pipe.clear('p', 'other');
  expect(pipe.run(scope, ['show', second.reference], true).stdout).toContain('next');
  pipe.clear('p', 't');
  expect(() => pipe.run(scope, ['show', second.reference], false)).toThrow();
  pipe.clear();
  expect(pipe.stats('p').calls).toBe(0);
});
it('limits retained originals and rejects malformed or compressed oversized data', () => {
  const pipe = createPipe();
  const refs = Array.from(
    { length: 17 },
    () => JSON.parse(pipe.run(scope, ['compact', 'tests', frame(many(99))], true).stdout).reference,
  );
  expect(() => pipe.run(scope, ['show', refs[0]], true)).toThrow();
  expect(pipe.run(scope, ['show', refs[16]], false).stdout).toBe(many(99));
  expect(pipe.run(scope, ['compact', 'logs', frame('ok')], false).stdout).toBe('ok');
  expect(JSON.parse(pipe.run(scope, ['compact', 'logs', frame('ok')], true).stdout).reference).toBeNull();
  for (const input of [
    '--zcc-stdin',
    '--zcc-stdin=gzip:!!!!!!',
    frame(Buffer.from([255])),
    frame('a'.repeat(inputLimit + 1)),
  ])
    expect(() => pipe.run(scope, ['compact', 'logs', input], true)).toThrow();
  expect(() => pipe.run(scope, ['compact', 'bad', frame('ok')], false)).toThrow();
  const text = pipe.run(
    scope,
    ['compact', 'logs', frame(many(500, 'ERROR') + 'x'.repeat(4000))],
    false,
  ).stdout;
  expect(text).toContain('priority lines omitted');
  expect(text).toContain('Original');
});
it('recovers one-based inclusive line ranges and preserves mixed line endings', () => {
  const pipe = createPipe();
  const input = 'one\r\ntwo\nthree\r\n' + 'x'.repeat(18000) + '\ntail';
  const ref = JSON.parse(pipe.run(scope, ['compact', 'logs', frame(input)], true).stdout).reference;
  const show = (range: string) =>
    JSON.parse(pipe.run(scope, ['show', ref, '--lines', range], true).stdout).text;
  expect(show('1-3')).toBe('one\r\ntwo\nthree\r\n');
  expect(show('5-5')).toBe('tail');
  for (const invalid of ['0-1', '2-1', '4-4', '6-6', '1']) expect(() => show(invalid)).toThrow();
});
it('prioritizes new failures over warning floods and files over repeated keyword hits', () => {
  const log = compact('tests', many(2000, 'WARN old warning') + 'FAIL final.spec.ts:6\nTests 1 failed\n');
  expect(log.text).toContain('FAIL final.spec.ts:6');
  expect(log.text).toContain('Tests 1 failed');
  expect(log.omittedDiagnostics).toBeGreaterThan(0);
  const hits = compact(
    'search',
    Array.from({ length: 1200 }, (_, i) => 'errors.ts:' + i + ': Error').join('\n') +
      '\nlater.ts:13: Error\n',
  );
  expect(hits.text).toContain('later.ts:13: Error');
  expect(hits.text).not.toContain('errors.ts:432: Error');
});
