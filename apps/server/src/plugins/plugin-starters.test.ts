import { describe, expect, it, vi } from 'vitest';
import type { PluginStarterRegistration } from '@zana-ai/zcc-plugin-sdk/server';
import { createStarterEvaluator, STARTER_LIST_MAX } from './plugin-starters.js';

const starter = (overrides: Partial<PluginStarterRegistration> = {}): PluginStarterRegistration => ({
  id: 'reviews',
  title: 'Catch up on my reviews',
  prompt: 'Find PRs waiting on my review.',
  order: 100,
  ...overrides
});

describe('createStarterEvaluator', () => {
  it('returns rows with signals, sorted by order then key', async () => {
    const evaluator = createStarterEvaluator();
    const rows = await evaluator.list({
      projectId: null,
      sources: [
        { pluginId: 'b', starters: [starter({ id: 'late', order: 50, sources: ['GitHub'], icon: 'GitPullRequest', logo: 'data:image/png;base64,iVBO', description: 'PRs' })] },
        { pluginId: 'a', starters: [starter({ id: 'first', order: 10, signal: () => ({ value: '5', label: 'waiting on you', attention: true }) })] }
      ]
    });
    expect(rows.map(row => row.key)).toEqual(['a:first', 'b:late']);
    expect(rows[0]!.signal).toEqual({ value: '5', label: 'waiting on you', attention: true });
    expect(rows[1]).toMatchObject({ signal: null, sources: ['GitHub'], icon: 'GitPullRequest', logo: 'data:image/png;base64,iVBO', description: 'PRs' });
    expect(rows[0]).not.toHaveProperty('logo');
  });

  it('hides a starter whose available() is false, throws or misses the deadline', async () => {
    const onError = vi.fn();
    const evaluator = createStarterEvaluator({ timeoutMs: 20, onError });
    const rows = await evaluator.list({
      projectId: 'p1',
      sources: [{
        pluginId: 'x',
        starters: [
          starter({ id: 'off', available: () => false }),
          starter({ id: 'boom', available: () => { throw new Error('no auth'); } }),
          starter({ id: 'slow', available: () => new Promise<boolean>(() => undefined) }),
          starter({ id: 'on', available: async ({ projectId }) => projectId === 'p1' })
        ]
      }]
    });
    expect(rows.map(row => row.id)).toEqual(['on']);
    expect(onError).toHaveBeenCalledWith('x', 'boom', expect.any(Error));
    expect(onError).toHaveBeenCalledWith('x', 'slow', expect.objectContaining({ message: 'starter timed out' }));
  });

  it('keeps a starter without a signal when signal() fails, is late or returns junk', async () => {
    let aborted = false;
    const evaluator = createStarterEvaluator({ timeoutMs: 20 });
    const rows = await evaluator.list({
      projectId: null,
      sources: [{
        pluginId: 'x',
        starters: [
          starter({ id: 'a', signal: () => { throw new Error('rate limited'); } }),
          starter({ id: 'b', signal: ({ signal }) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); }) }),
          starter({ id: 'c', signal: () => ({ value: '', label: 'empty' }) }),
          starter({ id: 'd', signal: () => ({ value: '12345678901234567890', label: 'x'.repeat(200) }) })
        ]
      }]
    });
    expect(rows.map(row => [row.id, row.signal?.value ?? null])).toEqual([
      ['a', null], ['b', null], ['c', null], ['d', '1234567890123456']
    ]);
    expect(rows[3]!.signal!.label).toHaveLength(80);
    expect(aborted).toBe(true);
  });

  it('caches per project for the TTL, shares in-flight work and re-evaluates on refresh', async () => {
    let now = 1_000;
    const signal = vi.fn(async () => ({ value: String(signal.mock.calls.length), label: 'calls' }));
    const evaluator = createStarterEvaluator({ now: () => now, ttlMs: 60_000 });
    const sources = [{ pluginId: 'x', starters: [starter({ signal })] }];

    const [first, concurrent] = await Promise.all([
      evaluator.list({ sources, projectId: null }),
      evaluator.list({ sources, projectId: null })
    ]);
    expect(signal).toHaveBeenCalledTimes(1);
    expect(concurrent[0]!.signal).toEqual(first[0]!.signal);

    await evaluator.list({ sources, projectId: 'other' });
    expect(signal).toHaveBeenCalledTimes(2);

    now += 59_999;
    await evaluator.list({ sources, projectId: null });
    expect(signal).toHaveBeenCalledTimes(2);

    await evaluator.list({ sources, projectId: null, refresh: true });
    expect(signal).toHaveBeenCalledTimes(3);

    now += 60_000;
    await evaluator.list({ sources, projectId: null });
    expect(signal).toHaveBeenCalledTimes(4);
  });

  it('re-evaluates when a plugin re-registers the starter', async () => {
    const evaluator = createStarterEvaluator();
    const before = await evaluator.list({ projectId: null, sources: [{ pluginId: 'x', starters: [starter({ signal: () => ({ value: '1', label: 'old' }) })] }] });
    const after = await evaluator.list({ projectId: null, sources: [{ pluginId: 'x', starters: [starter({ signal: () => ({ value: '2', label: 'new' }) })] }] });
    expect(before[0]!.signal?.label).toBe('old');
    expect(after[0]!.signal?.label).toBe('new');
  });

  it('bounds the cache and the number of rows', async () => {
    const evaluator = createStarterEvaluator({ maxEntries: 3 });
    const many = Array.from({ length: 20 }, (_, index) => starter({ id: `s${index}`, order: index }));
    const rows = await evaluator.list({ projectId: null, sources: [{ pluginId: 'x', starters: many }] });
    expect(rows).toHaveLength(STARTER_LIST_MAX);
    expect(rows[0]!.id).toBe('s0');
    expect(evaluator.size()).toBe(3);
    evaluator.clear();
    expect(evaluator.size()).toBe(0);
  });
});
