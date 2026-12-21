import { describe, expect, it, vi } from 'vitest';
import { createFinishedRetention, type RetentionLedgerEntry } from './cli-finished-retention.js';

const DAY = 86_400_000;
const NOW = 1_000 * DAY;
const entry = (id: string, projectId: string, ageDays: number, extra: Partial<RetentionLedgerEntry> = {}): RetentionLedgerEntry =>
  ({ id, kept: true, exitedAt: NOW - ageDays * DAY, request: { projectId }, ...extra });

function setup(entries: RetentionLedgerEntry[], cfg: { cliFinishedRetention?: { maxCount: number; maxAgeDays?: number } } = {}, isPending?: (id: string) => boolean) {
  const ledger = [...entries];
  const config = { value: cfg };
  const remove = vi.fn((id: string) => { ledger.splice(ledger.findIndex((e) => e.id === id), 1); });
  const r = createFinishedRetention({ list: () => ledger, remove, getConfig: () => config.value, now: () => NOW, isPending });
  return { r, remove, ledger, config };
}

describe('createFinishedRetention', () => {
  it('trim uses the configured count policy for one Project only', () => {
    const { r, remove } = setup([entry('a', 'p', 1), entry('b', 'p', 2), entry('c', 'p', 3), entry('x', 'q', 9)], { cliFinishedRetention: { maxCount: 2 } });
    expect(r.trim('p')).toBe(1);
    expect(remove.mock.calls).toEqual([['c']]);
  });
  it('legacy behaviour (cap 50, no age) when no policy is stored', () => {
    const many = Array.from({ length: 52 }, (_, i) => entry(`e${i}`, 'p', i / 100));
    const { r, remove } = setup(many);
    expect(r.trim('p')).toBe(2);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(setup([entry('old', 'p', 400)]).r.trimAll()).toBe(0);
  });
  it('sweep drops age-expired entries across every Project', () => {
    const { r, ledger } = setup([entry('a', 'p', 1), entry('b', 'p', 10), entry('c', 'q', 8), entry('d', 'q', 2)], { cliFinishedRetention: { maxCount: 20, maxAgeDays: 7 } });
    expect(r.trimAll()).toBe(2);
    expect(ledger.map((e) => e.id).sort()).toEqual(['a', 'd']);
  });
  it('never trims excluded entries', () => {
    const { r, remove } = setup([
      entry('followup', 'p', 100, { followUpExecutionId: 'ex1' }),
      entry('live', 'p', 100, { exitedAt: undefined }),
      entry('notkept', 'p', 100, { kept: false }),
      entry('noproject', 'p', 100, { request: null }),
      entry('keepme', 'p', 0)
    ], { cliFinishedRetention: { maxCount: 0 } });
    expect(r.trimAll()).toBe(1);
    expect(remove.mock.calls).toEqual([['keepme']]);
  });
  it('a failing ledger write does not abort the rest', () => {
    const { r, remove } = setup([entry('a', 'p', 1), entry('b', 'p', 2)], { cliFinishedRetention: { maxCount: 0 } });
    remove.mockImplementationOnce(() => { throw new Error('disk'); });
    expect(r.trimAll()).toBe(2);
    expect(remove).toHaveBeenCalledTimes(2);
  });
  it('preview equals applied removals and does not mutate', () => {
    const entries = [entry('a', 'p', 1), entry('b', 'p', 2), entry('c', 'p', 20), entry('d', 'q', 3)];
    const { r, remove, config } = setup(entries, { cliFinishedRetention: { maxCount: 50 } });
    const policy = { maxCount: 1, maxAgeDays: 7 };
    const count = r.preview(policy);
    expect(remove).not.toHaveBeenCalled();
    config.value = { cliFinishedRetention: policy };
    expect(r.trimAll()).toBe(count);
    expect(count).toBe(2);
  });
  it('preview normalizes untrusted input', () => {
    const { r } = setup([entry('a', 'p', 1), entry('b', 'p', 2)]);
    expect(r.preview({ maxCount: -5 })).toBe(2);
    expect(r.preview('junk')).toBe(0);
    expect(r.preview(null)).toBe(0);
  });
  it('a config change is picked up by the next trim', () => {
    const { r, config } = setup([entry('a', 'p', 1), entry('b', 'p', 2)], { cliFinishedRetention: { maxCount: 5 } });
    expect(r.trimAll()).toBe(0);
    config.value = { cliFinishedRetention: { maxCount: 1 } };
    expect(r.trimAll()).toBe(1);
  });
  it('skips pending entries in trim and sweep; non-pending entries trim normally', () => {
    const pending = new Set(['c']);
    const { r, remove } = setup(
      [entry('a', 'p', 1), entry('b', 'p', 2), entry('c', 'p', 3), entry('d', 'p', 4)],
      { cliFinishedRetention: { maxCount: 1 } },
      (id) => pending.has(id)
    );
    expect(r.trim('p')).toBe(2);
    expect(remove.mock.calls.map((c) => c[0]).sort()).toEqual(['b', 'd']);
    expect(r.preview({ maxCount: 1 })).toBe(0);
    expect(setup([entry('x', 'p', 400)], { cliFinishedRetention: { maxCount: 5, maxAgeDays: 1 } }, () => true).r.trimAll()).toBe(0);
  });
});
