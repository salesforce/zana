import { describe, expect, it, vi } from 'vitest';
import type { CliAgentEvent, CliAgentRecord } from '@zana-ai/zcc-plugin-sdk/server';
import { createCliAgentFanout } from '../cli-agent-fanout.js';

const agent = (id: string, projectId = 'p', extra: Partial<CliAgentRecord> = {}): CliAgentRecord =>
  ({ id, projectId, profile: 'claude', status: 'running', ...extra });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); };

function listener(fanout: ReturnType<typeof createCliAgentFanout>, pluginId = 'plug', projectId?: string) {
  const events: CliAgentEvent[] = [];
  const errors: Error[] = [];
  const handle = fanout.attach({ pluginId, projectId, onEvent: e => { events.push(e); }, onError: e => { errors.push(e); } });
  return { events, errors, handle };
}

describe('cli agent fanout', () => {
  it('queues deltas until the snapshot, delivers snapshots first, stamps monotonic seq', async () => {
    const fanout = createCliAgentFanout();
    const l = listener(fanout);
    fanout.publish({ type: 'state', agent: agent('a'), previousState: 'idle' });
    await flush();
    expect(l.events).toEqual([]);
    l.handle.begin([agent('a'), agent('b')]);
    await flush();
    expect(l.events.map(e => e.type)).toEqual(['snapshot', 'snapshot', 'state']);
    expect(l.events.map(e => e.seq)).toEqual([1, 2, 3]);
  });

  it('filters by project in snapshots and deltas', async () => {
    const fanout = createCliAgentFanout();
    const l = listener(fanout, 'plug', 'p1');
    l.handle.begin([agent('a', 'p1'), agent('b', 'p2')]);
    fanout.publish({ type: 'created', agent: agent('c', 'p2') });
    fanout.publish({ type: 'created', agent: agent('d', 'p1') });
    await flush();
    expect(l.events.map(e => e.agent.id)).toEqual(['a', 'd']);
  });

  it('rejects the 33rd listener for a plugin, frees a slot on dispose, double dispose is a no-op', () => {
    const fanout = createCliAgentFanout();
    const handles = Array.from({ length: 32 }, () => listener(fanout).handle);
    expect(() => listener(fanout)).toThrow('at most 32 subscriptions per plugin');
    expect(() => listener(fanout, 'other')).not.toThrow();
    handles[0]!.dispose(); handles[0]!.dispose();
    expect(fanout.countFor('plug')).toBe(31);
    expect(() => listener(fanout)).not.toThrow();
  });

  it('enforces the global cap across plugins', () => {
    const fanout = createCliAgentFanout({ perPlugin: 100, global: 3 });
    for (let i = 0; i < 3; i++) listener(fanout, `p${i}`);
    expect(() => listener(fanout, 'p9')).toThrow('256'.replace('256', '3'));
  });

  it('overflow keeps the newest 200 and sends one events dropped notice with the right n', async () => {
    const fanout = createCliAgentFanout();
    const l = listener(fanout);
    for (let i = 0; i < 250; i++) fanout.publish({ type: 'updated', agent: agent(`a${i}`) });
    l.handle.begin([]);
    await flush();
    expect(l.events).toHaveLength(200);
    expect(l.events[0]!.agent.id).toBe('a50');
    expect(l.events.at(-1)!.agent.id).toBe('a249');
    expect(l.errors.map(e => e.message)).toEqual(['events dropped (50)']);
  });

  it('counts a snapshot that overflows the queue', async () => {
    const fanout = createCliAgentFanout({ queue: 2 });
    const l = listener(fanout);
    l.handle.begin([agent('a'), agent('b'), agent('c')]);
    await flush();
    expect(l.events.map(e => e.agent.id)).toEqual(['b', 'c']);
    expect(l.errors.map(e => e.message)).toEqual(['events dropped (1)']);
  });

  it('a slow listener does not block another', async () => {
    const fanout = createCliAgentFanout();
    const slowEvents: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const slow = fanout.attach({ pluginId: 'a', onEvent: async e => { await gate; slowEvents.push(e.agent.id); }, onError: () => undefined });
    const fast = listener(fanout, 'b');
    slow.begin([]); fast.handle.begin([]);
    fanout.publish({ type: 'created', agent: agent('x') });
    await flush();
    expect(fast.events).toHaveLength(1);
    expect(slowEvents).toEqual([]);
    release();
    await flush();
    expect(slowEvents).toEqual(['x']);
  });

  it('isolates a throwing onEvent and a throwing onError', async () => {
    const fanout = createCliAgentFanout();
    const onError = vi.fn(() => { throw new Error('bad error handler'); });
    const bad = fanout.attach({ pluginId: 'a', onEvent: () => { throw new Error('boom'); }, onError });
    const good = listener(fanout, 'b');
    bad.begin([]); good.handle.begin([]);
    fanout.publish({ type: 'created', agent: agent('x') });
    fanout.publish({ type: 'created', agent: agent('y') });
    await flush();
    expect(onError).toHaveBeenCalledTimes(2);
    expect(good.events).toHaveLength(2);
  });

  it('wraps a non-Error throw', async () => {
    const fanout = createCliAgentFanout();
    const errors: Error[] = [];
    const h = fanout.attach({ pluginId: 'a', onEvent: () => { throw 'str'; }, onError: e => errors.push(e) });
    h.begin([]);
    fanout.publish({ type: 'created', agent: agent('x') });
    await flush();
    expect(errors[0]!.message).toBe('str');
  });

  it('delivers nothing after dispose, clones records per listener', async () => {
    const fanout = createCliAgentFanout();
    const a = listener(fanout, 'a'), b = listener(fanout, 'b');
    a.handle.begin([]); b.handle.begin([]);
    const source = agent('x', 'p', { title: 'one' });
    fanout.publish({ type: 'created', agent: source });
    await flush();
    a.events[0]!.agent.title = 'mutated';
    expect(b.events[0]!.agent.title).toBe('one');
    expect(source.title).toBe('one');
    a.handle.dispose();
    fanout.publish({ type: 'created', agent: agent('y') });
    await flush();
    expect(a.events).toHaveLength(1);
    expect(b.events).toHaveLength(2);
  });

  it('fail() reports the read error and opens delivery; begin after open or dispose is inert', async () => {
    const fanout = createCliAgentFanout();
    const l = listener(fanout);
    fanout.publish({ type: 'created', agent: agent('x') });
    l.handle.fail(new Error('read failed'));
    l.handle.begin([agent('late')]);
    l.handle.fail(new Error('again'));
    await flush();
    expect(l.errors.map(e => e.message)).toEqual(['read failed']);
    expect(l.events.map(e => e.agent.id)).toEqual(['x']);
    const d = listener(fanout);
    d.handle.dispose();
    d.handle.begin([agent('z')]); d.handle.fail(new Error('x'));
    await flush();
    expect(d.events).toEqual([]);
  });

  it('reports size changes and disposes everything', () => {
    const fanout = createCliAgentFanout();
    const sizes: number[] = [];
    fanout.onSizeChange(n => sizes.push(n));
    const l = listener(fanout);
    l.handle.dispose();
    listener(fanout);
    fanout.dispose();
    expect(sizes).toEqual([1, 0, 1, 0]);
    expect(fanout.size()).toBe(0);
  });
});
