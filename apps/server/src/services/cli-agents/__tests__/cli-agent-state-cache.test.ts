import { describe, expect, it, vi } from 'vitest';
import { attachCliAgentStateCache, createCliAgentStateCache } from '../cli-agent-state-cache.js';

describe('cli agent state cache', () => {
  it('starts cold and stale, and takes the first edge', () => {
    const cache = createCliAgentStateCache();
    expect(cache.get('a')).toBeUndefined();
    expect(cache.isStale()).toBe(true);
    expect(cache.applyStatus('a', 'working', 1)).toBe(true);
    expect(cache.get('a')).toEqual({ state: 'working', seq: 1 });
  });

  it('ignores junk, older and equal seq, and dedupes an unchanged state', () => {
    const cache = createCliAgentStateCache();
    const seen = vi.fn();
    cache.onChange(seen);
    expect(cache.applyStatus('', 'idle', 1)).toBe(false);
    expect(cache.applyStatus('a', 'bogus', 1)).toBe(false);
    expect(cache.applyStatus('a', 'idle', 'x')).toBe(false);
    expect(cache.applyStatus('a', 'idle', Number.NaN)).toBe(false);
    cache.applyStatus('a', 'idle', 5);
    expect(cache.applyStatus('a', 'working', 5)).toBe(false);
    expect(cache.applyStatus('a', 'working', 4)).toBe(false);
    expect(cache.applyStatus('a', 'idle', 6)).toBe(false);
    expect(cache.get('a')).toEqual({ state: 'idle', seq: 6 });
    cache.applyStatus('a', 'working', 7);
    expect(seen.mock.calls.map(c => c[0])).toEqual([{ id: 'a', state: 'idle' }, { id: 'a', state: 'working', previousState: 'idle' }]);
  });

  it('seeds: delta before snapshot wins, stale snapshot dropped, marks fresh', () => {
    const cache = createCliAgentStateCache();
    cache.applyStatus('a', 'working', 10);
    expect(cache.seed(8, [['a', 'idle'], ['b', 'idle'], ['c'], 'junk', [1, 'idle']])).toBe(1);
    expect(cache.get('a')).toEqual({ state: 'working', seq: 10 });
    expect(cache.get('b')).toEqual({ state: 'idle', seq: 8 });
    expect(cache.isStale()).toBe(false);
    cache.markStale();
    expect(cache.isStale()).toBe(true);
    expect(cache.seed('x', [])).toBe(0);
    expect(cache.seed(1, 'nope')).toBe(0);
  });

  it('re-seed after a reset does not duplicate events', () => {
    const cache = createCliAgentStateCache();
    const seen = vi.fn();
    cache.onChange(seen);
    cache.seed(3, [['a', 'idle']]);
    cache.markStale();
    cache.seed(3, [['a', 'idle']]);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('a snapshot for an exited session does not resurrect it, and a late edge is dropped', () => {
    const cache = createCliAgentStateCache();
    cache.applyStatus('a', 'working', 1);
    cache.markExited('a');
    expect(cache.get('a')).toBeUndefined();
    expect(cache.isExited('a')).toBe(true);
    expect(cache.applyStatus('a', 'idle', 9)).toBe(false);
    expect(cache.seed(20, [['a', 'idle']])).toBe(0);
    expect(cache.get('a')).toBeUndefined();
  });

  it('bounds the cache by evicting the oldest seq and the tombstones by insertion', () => {
    const cache = createCliAgentStateCache({ cap: 3, tombstones: 2 });
    for (let i = 1; i <= 5; i++) cache.applyStatus(`s${i}`, 'idle', i);
    expect(cache.size()).toBe(3);
    expect(cache.get('s1')).toBeUndefined();
    expect(cache.get('s5')).toBeDefined();
    cache.markExited('x1'); cache.markExited('x2'); cache.markExited('x3');
    expect(cache.isExited('x1')).toBe(false);
    expect(cache.isExited('x3')).toBe(true);
  });

  it('keeps seq monotonic per session and isolates a throwing listener', () => {
    const cache = createCliAgentStateCache();
    const off = cache.onChange(() => { throw new Error('boom'); });
    const seen = vi.fn();
    cache.onChange(seen);
    expect(cache.applyStatus('a', 'idle', 1)).toBe(true);
    expect(seen).toHaveBeenCalled();
    off();
    cache.dispose();
    expect(cache.size()).toBe(0);
  });

  it('attaches to the hub: status edges, exit eviction, reset staleness, release', () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    const offs: string[] = [];
    const hub = { subscribe: (type: 'shared:changed' | 'product:reset', l: (p: unknown) => void) => { handlers.set(type, l); return () => { offs.push(type); }; } };
    const cache = createCliAgentStateCache();
    const detach = attachCliAgentStateCache(hub, cache);
    const shared = handlers.get('shared:changed')!;
    shared({ channel: 'terminals:onAgentStatus', args: ['a', 'working', 2] });
    expect(cache.get('a')?.state).toBe('working');
    shared({ channel: 'terminals:onAgentStatus', args: 'not-an-array' });
    shared(null);
    shared({ channel: 'terminals:onData', args: ['a', 'x'] });
    expect(cache.get('a')?.state).toBe('working');
    shared({ channel: 'terminals:onExit', args: ['a', 0] });
    expect(cache.isExited('a')).toBe(true);
    shared({ channel: 'terminals:onExit', args: [5] });
    cache.seed(1, []);
    handlers.get('product:reset')!({});
    expect(cache.isStale()).toBe(true);
    detach();
    expect(offs.sort()).toEqual(['product:reset', 'shared:changed']);
  });
});
