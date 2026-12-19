import { describe, expect, it } from 'vitest';
import {
  CLI_FINISHED_RETENTION_LEGACY,
  effectiveCliFinishedRetention,
  normalizeCliFinishedRetention,
  selectExpiredFinished
} from '../product';

const DAY = 86_400_000;
const NOW = 1_000 * DAY;
const card = (id: string, projectId: string, ageDays: number) => ({ id, projectId, finishedAt: NOW - ageDays * DAY });

describe('selectExpiredFinished', () => {
  it('returns nothing for empty input', () => {
    expect(selectExpiredFinished([], { maxCount: 5 }, NOW)).toEqual([]);
  });

  it('drops the oldest beyond maxCount, regardless of input order', () => {
    const cards = [card('b', 'p', 2), card('a', 'p', 1), card('c', 'p', 3)];
    expect(selectExpiredFinished(cards, { maxCount: 2 }, NOW)).toEqual(['c']);
  });

  it('keeps exactly maxCount (boundary)', () => {
    const cards = [card('a', 'p', 1), card('b', 'p', 2)];
    expect(selectExpiredFinished(cards, { maxCount: 2 }, NOW)).toEqual([]);
  });

  it('drops by age only when count is not binding', () => {
    const cards = [card('a', 'p', 1), card('b', 'p', 8)];
    expect(selectExpiredFinished(cards, { maxCount: 50, maxAgeDays: 7 }, NOW)).toEqual(['b']);
  });

  it('keeps a card exactly maxAgeDays old (boundary)', () => {
    expect(selectExpiredFinished([card('a', 'p', 7)], { maxCount: 5, maxAgeDays: 7 }, NOW)).toEqual([]);
    expect(selectExpiredFinished([{ id: 'a', projectId: 'p', finishedAt: NOW - 7 * DAY - 1 }], { maxCount: 5, maxAgeDays: 7 }, NOW)).toEqual(['a']);
  });

  it('combines count and age without duplicates', () => {
    const cards = [card('a', 'p', 1), card('b', 'p', 2), card('c', 'p', 30)];
    expect(selectExpiredFinished(cards, { maxCount: 2, maxAgeDays: 7 }, NOW)).toEqual(['c']);
  });

  it('keep none drops everything and ignores the age limit', () => {
    const cards = [card('a', 'p', 0), card('b', 'q', 0)];
    expect(selectExpiredFinished(cards, { maxCount: 0, maxAgeDays: 7 }, NOW).sort()).toEqual(['a', 'b']);
  });

  it('applies the count per Project', () => {
    const cards = [card('a', 'p', 1), card('b', 'p', 2), card('c', 'q', 1), card('d', 'q', 2)];
    expect(selectExpiredFinished(cards, { maxCount: 1 }, NOW).sort()).toEqual(['b', 'd']);
  });

  it('applies no age limit when maxAgeDays is absent', () => {
    expect(selectExpiredFinished([card('a', 'p', 365)], { maxCount: 5 }, NOW)).toEqual([]);
  });
});

describe('normalizeCliFinishedRetention', () => {
  it('rejects invalid shapes', () => {
    for (const bad of [undefined, null, 'x', 5, [], {}, { maxCount: 'a' }, { maxCount: NaN }]) {
      expect(normalizeCliFinishedRetention(bad)).toBeUndefined();
    }
  });

  it('clamps and rounds', () => {
    expect(normalizeCliFinishedRetention({ maxCount: 999, maxAgeDays: 9999 })).toEqual({ maxCount: 50, maxAgeDays: 365 });
    expect(normalizeCliFinishedRetention({ maxCount: -3, maxAgeDays: 0 })).toEqual({ maxCount: 0, maxAgeDays: 1 });
    expect(normalizeCliFinishedRetention({ maxCount: 4.6 })).toEqual({ maxCount: 5 });
  });

  it('drops a non-numeric age', () => {
    expect(normalizeCliFinishedRetention({ maxCount: 5, maxAgeDays: 'x' })).toEqual({ maxCount: 5 });
  });
});

describe('effectiveCliFinishedRetention', () => {
  it('falls back to legacy when absent', () => {
    expect(effectiveCliFinishedRetention({})).toEqual(CLI_FINISHED_RETENTION_LEGACY);
    expect(effectiveCliFinishedRetention(null)).toEqual(CLI_FINISHED_RETENTION_LEGACY);
  });
  it('returns the stored policy', () => {
    expect(effectiveCliFinishedRetention({ cliFinishedRetention: { maxCount: 5, maxAgeDays: 3 } })).toEqual({ maxCount: 5, maxAgeDays: 3 });
  });
});
