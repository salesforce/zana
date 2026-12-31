import { expect, it, vi } from 'vitest';
import { cases, grade, schedule, score } from './cases.mjs';

it('prepares 30 independent cases with positive and negative oracle checks', async () => {
  expect(cases).toHaveLength(30);
  for (const c of cases) {
    if (c.required) {
      expect(grade(c, { changed: [], reply: c.required.join(' ') })).toBe(true);
      expect(grade(c, { changed: [], reply: '' })).toBe(false);
    } else {
      // Import only checked-in reference modules. Never execute candidate output here.
      const mod = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(c.reference));
      expect(grade(c, { changed: ['main.mjs'], values: c.checks.map(([x]) => mod[c.name](x)) })).toBe(true);
      expect(grade(c, { changed: ['main.mjs'], values: [] })).toBe(false);
    }
    expect(grade(c, {})).toBe(false);
  }
});
it('balances arm order and includes failures in the token numerator', () => {
  expect(schedule()).toHaveLength(270);
  expect(new Set(schedule().map((x) => x.id)).size).toBe(270);
  const sample = schedule(true).map((r, i) => ({
    ...r,
    pass: i !== 0,
    fresh: 70,
    output: 30,
    elapsedMs: 50,
  }));
  expect(sample).toHaveLength(15);
  expect(score(sample, true).perSuccess).toEqual({ vanilla: 125, balanced: 100, concise: 100 });
  expect(
    score(
      sample.map((r) => ({ ...r, pass: false })),
      true,
    ).versusVanilla,
  ).toBeNull();
  expect(() => score(sample.slice(1), true)).toThrow();
  expect(() =>
    score(
      sample.map((r) => ({ ...r, output: -1 })),
      true,
    ),
  ).toThrow();
  expect(() => score([...sample.slice(1), sample[1]], true)).toThrow();
});

it('reports the zero-spend dry run without fabricating results', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await import('./dry-run.mjs');
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
      caseCount: 30,
      modelCalls: 0,
      synthetic: true,
      smokeRuns: 15,
      confirmationRuns: 270,
    });
  } finally {
    log.mockRestore();
  }
});
it('rejects overlapping witnesses and number fragments while accepting exact review evidence', () => {
  const [clamp, label, slash] = cases.filter((t) => t.group === 'review');
  const check = (task, reply) => grade(task, { changed: [], reply });
  expect(check(clamp, 'limit input -10 expected 0')).toBe(false);
  expect(check(clamp, 'limit input -1 expected 0.5')).toBe(false);
  expect(check(clamp, 'unlimited input -1 expected 0')).toBe(false);
  expect(check(clamp, 'limit(-1) should return 0.')).toBe(true);
  expect(check(label, 'label input 0')).toBe(false);
  expect(check(label, 'label(0) should return 0')).toBe(true);
  expect(check(slash, 'suffix("a/b/") should return "a/b"')).toBe(true);
});
