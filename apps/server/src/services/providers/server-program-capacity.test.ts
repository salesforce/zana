import { it, expect } from 'vitest';
import { ProgramCapacity } from './server-program-capacity.js';

it('reserves slots across threads, tolerates repeats and reclaims expired or disconnected owners', () => {
  const cap = new ProgramCapacity(),
    a = {},
    b = {};
  expect(cap.change(a, 'job', 60000, 1, 0)).toBe(true);
  expect(cap.change(a, 'job', 60000, 1, 1)).toBe(true);
  expect(cap.change(a, 'job', 60001, 1, 1)).toBe(false);
  expect(cap.change(b, 'job', 60000, 1, 1)).toBe(false);
  cap.release(a);
  expect(cap.change(b, 'job', 60000, 1, 1)).toBe(true);
  expect(cap.change(a, 'job', 120000, 1, 60001)).toBe(true);
  expect(cap.change(a, 'job', 0, 1, 60001)).toBe(true);
  for (let n = 1; n <= 4; n++) expect(cap.change(b, String(n), 90000, NaN, 60001)).toBe(true);
  expect(cap.change(b, 'extra', 90000, 32, 60001)).toBe(false);
  expect(cap.change(a, 'late', 1, 32, 60001)).toBe(false);
  expect(cap.change(a, 'over', 3600001, 32, 0)).toBe(false);
});
