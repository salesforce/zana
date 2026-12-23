import { describe, expect, it, vi } from 'vitest';
import type { CliAgentRecord } from '@zana-ai/zcc-plugin-sdk/server';
import { createCliAgentFanout } from '../cli-agent-fanout.js';
import { createCliAgentFeed } from '../cli-agent-feed.js';
import { createCliAgentStateCache } from '../cli-agent-state-cache.js';

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); };
const rec = (id: string, extra: Partial<CliAgentRecord> = {}): CliAgentRecord => ({ id, projectId: 'p', profile: 'claude', status: 'running', ...extra });

function setup(lookup: (id: string) => Promise<CliAgentRecord | null> = async () => null) {
  const subs = new Map<string, Array<(p: unknown) => void>>();
  const released: string[] = [];
  const hub = { subscribe: (t: string, l: (p: unknown) => void) => { subs.set(t, [...(subs.get(t) ?? []), l]); return () => { released.push(t); }; } };
  const cache = createCliAgentStateCache();
  const fanout = createCliAgentFanout();
  const feed = createCliAgentFeed({
    hub: hub as never, cache, fanout, lookup,
    recordOf: s => (s.notAgent ? null : rec(String(s.id), { projectId: String(s.projectId), ...(s.title ? { title: String(s.title) } : {}), ...(s.providerSessionId ? { providerSessionId: String(s.providerSessionId) } : {}), ...(s.exited ? { status: 'exited' as const } : {}) }))
  });
  const events: Array<{ type: string; agent: CliAgentRecord; previousState?: string }> = [];
  const handle = fanout.attach({ pluginId: 'x', onEvent: e => { events.push(e as never); }, onError: () => undefined });
  handle.begin([]);
  const emit = (t: string, p: unknown) => (subs.get(t) ?? []).forEach(l => l(p));
  const shared = (channel: string, ...args: unknown[]) => emit('shared:changed', { channel, args });
  return { feed, cache, fanout, handle, events, emit, shared, subs, released };
}

describe('cli agent feed', () => {
  it('is idle until a listener exists and releases hub subscriptions when the last leaves', () => {
    const t = setup();
    expect(t.feed.isActive()).toBe(true);
    t.handle.dispose();
    expect(t.feed.isActive()).toBe(false);
    expect(t.released.sort()).toEqual(['shared:changed', 'terminals:exit', 'terminals:updated']);
    t.feed.dispose();
  });

  it('emits created, updated, providerSessionId, then dedupes identical sessions', async () => {
    const t = setup();
    t.shared('terminals:onUpdated', { id: 'a', projectId: 'p' });
    t.shared('terminals:onUpdated', { id: 'a', projectId: 'p' });
    t.shared('terminals:onUpdated', { id: 'a', projectId: 'p', title: 'T' });
    t.shared('terminals:onUpdated', { id: 'a', projectId: 'p', title: 'T', providerSessionId: 'ps' });
    t.emit('terminals:updated', { id: 'a', projectId: 'p', title: 'T', providerSessionId: 'ps' });
    await flush();
    expect(t.events.map(e => e.type)).toEqual(['created', 'updated', 'providerSessionId']);
  });

  it('ignores non-agent sessions and malformed payloads', async () => {
    const t = setup();
    t.shared('terminals:onUpdated', { id: 'a', projectId: 'p', notAgent: true });
    t.shared('terminals:onUpdated', 'junk');
    t.shared('terminals:onData', 'a');
    t.emit('shared:changed', null);
    t.emit('shared:changed', { channel: 'terminals:onUpdated', args: 'nope' });
    t.emit('terminals:updated', null);
    t.emit('terminals:exit', null);
    await flush();
    expect(t.events).toEqual([]);
  });

  it('emits state edges with previousState from the cache and tracked source', async () => {
    const t = setup();
    t.shared('terminals:onUpdated', { id: 'a', projectId: 'p' });
    t.cache.applyStatus('a', 'working', 1);
    t.cache.applyStatus('a', 'idle', 2);
    t.cache.applyStatus('zzz', 'idle', 3);
    await flush();
    const states = t.events.filter(e => e.type === 'state');
    expect(states.map(e => [e.agent.state, e.previousState])).toEqual([['working', undefined], ['idle', 'working']]);
    expect(states[0]!.agent.stateSource).toBe('tracked');
  });

  it('exited is terminal and carries the exit code, drops state', async () => {
    const t = setup();
    t.shared('terminals:onUpdated', { id: 'a', projectId: 'p' });
    t.cache.applyStatus('a', 'working', 1);
    t.shared('terminals:onExit', 'a', 3);
    t.shared('terminals:onExit', 'a', 4);
    t.cache.applyStatus('a', 'idle', 9);
    t.shared('terminals:onUpdated', { id: 'a', projectId: 'p', title: 'late' });
    t.emit('terminals:exit', { sessionId: 'a', code: 1 });
    await flush();
    const last = t.events.at(-1)!;
    expect(last.type).toBe('exited');
    expect(last.agent.exitCode).toBe(3);
    expect(last.agent.state).toBeUndefined();
    expect(t.events.filter(e => e.type === 'exited')).toHaveLength(1);
    expect(t.cache.isExited('a')).toBe(true);
  });

  it('exit for an unknown id only tombstones; a session already exited is created as exited', async () => {
    const t = setup();
    t.emit('terminals:exit', { sessionId: 'ghost', code: 'x' });
    t.shared('terminals:onUpdated', { id: 'b', projectId: 'p', exited: true });
    await flush();
    expect(t.cache.isExited('ghost')).toBe(true);
    expect(t.events.map(e => [e.type, e.agent.id])).toEqual([['exited', 'b']]);
  });

  it('looks up id-only updates and swallows lookup failures', async () => {
    const lookup = vi.fn(async (id: string) => (id === 'r' ? rec('r') : null));
    const t = setup(lookup);
    t.emit('terminals:updated', { sessionId: 'r' });
    t.emit('terminals:updated', { sessionId: 'none' });
    t.emit('terminals:updated', {});
    await flush();
    expect(t.events.map(e => e.agent.id)).toEqual(['r']);
    const bad = setup(async () => { throw new Error('x'); });
    bad.emit('terminals:updated', { sessionId: 'r' });
    await flush();
    expect(bad.events).toEqual([]);
  });

  it('drops a deferred lookup that resolves after the id exited', async () => {
    let release: (r: CliAgentRecord) => void = () => undefined;
    const t = setup(() => new Promise<CliAgentRecord>(resolve => { release = resolve; }));
    t.emit('terminals:updated', { sessionId: 'r' });
    t.emit('terminals:exit', { sessionId: 'r', code: 0 });
    release(rec('r'));
    await flush();
    expect(t.events).toEqual([]);
    expect(t.cache.isExited('r')).toBe(true);
  });

  it('prime lets later edges diff against the snapshot, and a throwing recordOf never reaches the hub', async () => {
    const t = setup();
    t.feed.prime([rec('a', { state: 'idle' }), rec('a', { state: 'working' })]);
    t.shared('terminals:onUpdated', { id: 'a', projectId: 'p' });
    await flush();
    expect(t.events.map(e => e.type)).toEqual(['state']);
    const subs: Array<(p: unknown) => void> = [];
    const fanout = createCliAgentFanout();
    createCliAgentFeed({ hub: { subscribe: (_t: string, l: (p: unknown) => void) => { subs.push(l); return () => undefined; } } as never, cache: createCliAgentStateCache(), fanout, lookup: async () => null, recordOf: () => { throw new Error('boom'); } });
    fanout.attach({ pluginId: 'x', onEvent: () => undefined, onError: () => undefined });
    expect(() => subs[0]!({ channel: 'terminals:onUpdated', args: [{ id: 'a', projectId: 'p' }] })).not.toThrow();
  });

  it('bounds its diff map', async () => {
    const fanout = createCliAgentFanout();
    const subs: Array<(p: unknown) => void> = [];
    const feed = createCliAgentFeed({ hub: { subscribe: (_t: string, l: (p: unknown) => void) => { subs.push(l); return () => undefined; } } as never, cache: createCliAgentStateCache(), fanout, lookup: async () => null, recordOf: s => rec(String(s.id)), cap: 2 });
    const events: string[] = [];
    fanout.attach({ pluginId: 'x', onEvent: e => { events.push(e.type); }, onError: () => undefined }).begin([]);
    for (const id of ['a', 'b', 'c', 'a']) subs[0]!({ channel: 'terminals:onUpdated', args: [{ id, projectId: 'p' }] });
    await flush();
    expect(events).toEqual(['created', 'created', 'created', 'created']);
    feed.dispose();
  });
});
