import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOST_RPC_PROTOCOL_VERSION } from '@zana-ai/zcc-contracts/host-rpc';
import { createEventSink } from './event-sink.js';

const output = (data: string, terminalId = 'a') => ({ kind: 'terminal.output' as const, terminalId, payload: { data } });

describe('terminal output bursts', () => {
  afterEach(() => vi.useRealTimers());

  it('posts the first output immediately, bounds the first repeat and never moves its deadline', async () => {
    vi.useFakeTimers();
    const post = vi.fn(async () => {});
    const sink = createEventSink({ isSessionOpen: () => true, postEvents: post });
    sink.emit(output('first'));
    expect(post).toHaveBeenCalledExactlyOnceWith([output('first')], expect.any(String));
    await vi.advanceTimersByTimeAsync(1);
    for (let index = 0; index < 4; index++) {
      sink.emit(output(String(index)));
      expect(post).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith(['0', '1', '2', '3'].map(n => output(n)), expect.any(String));
    await vi.advanceTimersByTimeAsync(8);
    sink.emit(output('echo'));
    expect(post).toHaveBeenCalledTimes(3);
    await sink.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets a new terminal, a turn and an exit preempt pending bursts without reordering', async () => {
    vi.useFakeTimers();
    const post = vi.fn(async () => {});
    const sink = createEventSink({ isSessionOpen: () => true, postEvents: post });
    sink.emit(output('first'));
    await vi.advanceTimersByTimeAsync(1);
    for (const release of [output('other', 'b'), { kind: 'turn.completed' as const }, { kind: 'terminal.exited' as const, terminalId: 'a' }]) {
      sink.emit(output('second'));
      expect(vi.getTimerCount()).toBe(1);
      sink.emit(release);
      expect(post).toHaveBeenLastCalledWith([output('second'), release], expect.any(String));
      await vi.advanceTimersByTimeAsync(1);
      expect(vi.getTimerCount()).toBe(0);
    }
    // Reusing the same ID after exit begins a new stream.
    sink.emit(output('restarted'));
    expect(post).toHaveBeenLastCalledWith([output('restarted')], expect.any(String));
    await sink.dispose();
  });

  it.each([2, 7])('counts time waiting for the preceding ACK toward the deadline (%i ms)', async ackAt => {
    vi.useFakeTimers();
    const ack = Promise.withResolvers<void>();
    const post = vi.fn(async () => {}).mockReturnValueOnce(ack.promise);
    const sink = createEventSink({ isSessionOpen: () => true, postEvents: post });
    sink.emit(output('first'));
    await vi.advanceTimersByTimeAsync(1);
    sink.emit(output('next'));
    await vi.advanceTimersByTimeAsync(ackAt - 1);
    expect(post).toHaveBeenCalledOnce();
    ack.resolve();
    await vi.advanceTimersByTimeAsync(0);
    if (ackAt < 5) {
      expect(post).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(5 - ackAt);
    }
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith([output('next')], expect.any(String));
    await sink.dispose();
  });

  it('respects a queued exit behind an unacknowledged batch even if another burst follows it', async () => {
    vi.useFakeTimers();
    const ack = Promise.withResolvers<void>();
    const post = vi.fn(async () => {}).mockReturnValueOnce(ack.promise);
    const sink = createEventSink({ isSessionOpen: () => true, postEvents: post });
    sink.emit(output('one'));
    const exit = { kind: 'terminal.exited' as const, terminalId: 'b' };
    sink.emit(exit);
    sink.emit(output('two'));
    expect(post).toHaveBeenCalledOnce();
    ack.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(post).toHaveBeenLastCalledWith([exit, output('two')], expect.any(String));
    await sink.dispose();
  });

  it('shortens a normal debounce and lets flush or disposal cancel the burst timer', async () => {
    vi.useFakeTimers();
    const post = vi.fn(async () => {});
    const sink = createEventSink({ isSessionOpen: () => true, postEvents: post });
    sink.emit(output('one'));
    await vi.advanceTimersByTimeAsync(1);
    sink.emit({ kind: 'thread.event' });
    sink.emit(output('two'));
    await vi.advanceTimersByTimeAsync(4);
    expect(post).toHaveBeenLastCalledWith([{ kind: 'thread.event' }, output('two')], expect.any(String));
    sink.emit(output('three'));
    await sink.flush();
    expect(post).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    sink.emit(output('four'));
    expect(vi.getTimerCount()).toBe(1);
    await sink.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drains a pending burst on flush even while the first ACK is in flight', async () => {
    vi.useFakeTimers();
    const ack = Promise.withResolvers<void>();
    const post = vi.fn(async () => {}).mockReturnValueOnce(ack.promise);
    const sink = createEventSink({ isSessionOpen: () => true, postEvents: post });
    sink.emit(output('one'));
    sink.emit(output('two'));
    const flushed = sink.flush();
    expect(post).toHaveBeenCalledOnce();
    ack.resolve();
    await flushed;
    expect(post).toHaveBeenLastCalledWith([output('two')], expect.any(String));
    expect(vi.getTimerCount()).toBe(0);
    await sink.dispose();
  });

  it('forgets old burst timestamps even when a session disappears without an exit', async () => {
    vi.useFakeTimers();
    const post = vi.fn(async () => {});
    const sink = createEventSink({ isSessionOpen: () => true, postEvents: post });
    for (let id = 0; id <= 128; id++) {
      sink.emit(output('start', String(id)));
      await sink.flush();
    }
    sink.emit(output('fresh', '0'));
    expect(post).toHaveBeenLastCalledWith([output('fresh', '0')], expect.any(String));
    await sink.dispose();
  });

  it('never delays a scheduled earlier flush and preserves queued output across a disconnect', async () => {
    vi.useFakeTimers();
    let online = true;
    const post = vi.fn(async () => {});
    const sink = createEventSink({ debounceMs: 2, isSessionOpen: () => online, postEvents: post });
    sink.emit(output('one'));
    await vi.advanceTimersByTimeAsync(1);
    sink.emit({ kind: 'thread.event' });
    sink.emit(output('two'));
    await vi.advanceTimersByTimeAsync(2);
    expect(post).toHaveBeenLastCalledWith([{ kind: 'thread.event' }, output('two')], expect.any(String));
    sink.emit(output('three'));
    online = false;
    await vi.advanceTimersByTimeAsync(8);
    expect(post).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    online = true;
    await sink.flush();
    expect(post).toHaveBeenLastCalledWith([output('three')], expect.any(String));
    await sink.dispose();
  });

  it.each([8, 2048])('releases pressure or a full batch early (queue bound %i)', async maxEvents => {
    vi.useFakeTimers();
    const sizes: number[] = [];
    const sink = createEventSink({ maxEvents, isSessionOpen: () => true, postEvents: async batch => { sizes.push(batch.length); } });
    sink.emit(output('first'));
    await vi.advanceTimersByTimeAsync(1);
    const limit = Math.min(maxEvents / 4, 256);
    for (let n = 0; n < limit; n++) sink.emit(output(String(n)));
    expect(sizes).toEqual([1, limit]);
    await sink.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a failed burst immutable through retry and ignores fresh output during backoff', async () => {
    vi.useFakeTimers();
    const post = vi.fn(async () => {}).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('lost'));
    const sink = createEventSink({ isSessionOpen: () => true, postEvents: post });
    sink.emit(output('first'));
    await vi.advanceTimersByTimeAsync(1);
    const mutable = output('next');
    sink.emit(mutable);
    mutable.payload.data = 'mutated';
    await vi.advanceTimersByTimeAsync(4);
    expect(post).toHaveBeenLastCalledWith([output('next')], expect.any(String));
    sink.emit(output('after'));
    sink.emit({ kind: 'terminal.exited', terminalId: 'a' });
    await vi.advanceTimersByTimeAsync(249);
    expect(post).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(post.mock.calls[2]).toEqual(post.mock.calls[1]);
    expect(post).toHaveBeenLastCalledWith([output('after'), { kind: 'terminal.exited', terminalId: 'a' }], expect.any(String));
    await sink.dispose();
  });
});

describe('event sink', () => {
  it('pauses producers at high water and resumes only after acknowledgement drains the queue', async () => {
    let online = false;
    const onPressure = vi.fn();
    const sink = createEventSink({ isSessionOpen: () => online, postEvents: async () => {}, onPressure, maxBytes: 1000 });
    sink.emit({ kind: 'terminal.output', terminalId: 's', payload: { data: 'x'.repeat(300) } });
    expect(onPressure).toHaveBeenCalledExactlyOnceWith(true);
    online = true; await sink.flush();
    expect(onPressure.mock.calls).toEqual([[true], [false]]); await sink.dispose();
  });
  it('isolates terminal overflow and preserves delivery for unrelated work', async () => {
    const onOverflow = vi.fn(), onTerminalOverflow = vi.fn();
    const events: string[] = [];
    const sink = createEventSink({ isSessionOpen: () => false, postEvents: async batch => { events.push(...batch.map(event => event.kind)); }, maxBytes: 1000, onOverflow, onTerminalOverflow });
    sink.emit({ kind: 'terminal.output', terminalId: 'noisy', payload: { data: 'x'.repeat(900) } });
    sink.emit({ kind: 'thread.started', threadId: 'other' });
    expect(onTerminalOverflow).toHaveBeenCalledExactlyOnceWith('noisy'); expect(onOverflow).not.toHaveBeenCalled();
    await sink.dispose();
  });
  afterEach(() => vi.useRealTimers());
  it('automatically retries a lost acknowledgement without another event or reconnect', async () => {
    vi.useFakeTimers();
    const postEvents = vi.fn().mockRejectedValueOnce(new Error('lost ack')).mockResolvedValue(undefined);
    const sink = createEventSink({ isSessionOpen: () => true, postEvents });
    sink.emit({ kind: 'terminal.exited', payload: { exitCode: 0 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(250);
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents.mock.calls[1]).toEqual(postEvents.mock.calls[0]);
    await sink.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not strand an event emitted while the completed drain is releasing its promise', async () => {
    vi.useFakeTimers();
    let sink: ReturnType<typeof createEventSink>;
    let inject = true;
    const posted: string[] = [];
    sink = createEventSink({ isSessionOpen: () => true, postEvents: async events => {
      posted.push(...events.map(event => event.kind));
      if (inject) {
        inject = false;
        // The second microtask runs after the drain sees an empty queue, but
        // before its finally handler releases the in-flight promise.
        void Promise.resolve().then(() => Promise.resolve().then(() => sink.emit({ kind: 'terminal.exited' })));
      }
    } });
    sink.emit({ kind: 'terminal.output' });
    await vi.advanceTimersByTimeAsync(1);
    expect(posted).toEqual(['terminal.output', 'terminal.exited']);
    await sink.dispose();
  });

  it('backs off repeated failures, stops retrying offline and clears timers on disposal', async () => {
    vi.useFakeTimers();
    let online = true;
    const postEvents = vi.fn().mockRejectedValue(new Error('unavailable'));
    const sink = createEventSink({ isSessionOpen: () => online, postEvents });
    sink.emit({ kind: 'terminal.exited' });
    await vi.advanceTimersByTimeAsync(249);
    expect(postEvents).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(postEvents).toHaveBeenCalledTimes(2);
    sink.emit({ kind: 'terminal.output' });
    await vi.advanceTimersByTimeAsync(499);
    expect(postEvents).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(postEvents).toHaveBeenCalledTimes(3);
    online = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(postEvents).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    online = true;
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(4);
    await sink.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(postEvents).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('retains the same immutable batch on a lost ack, then drains later events in order', async () => {
    let online = false; let fail = true;
    const posted: Array<{ id: string; events: unknown[] }> = [];
    const sink = createEventSink({ isSessionOpen: () => online, postEvents: async (events, id) => { posted.push({ id, events }); if (fail) throw new Error('lost ack'); } });
    const event = { kind: 'thread.started' as const, payload: { name: 'original' } };
    sink.emit(event); event.payload.name = 'mutated'; await sink.flush(); online = true;
    await sink.flush();
    sink.emit({ kind: 'thread.event', payload: { name: 'later' } }); fail = false;
    await sink.flush();
    expect(posted[0]).toEqual(posted[1]);
    expect(posted[0]!.events).toEqual([{ kind: 'thread.started', payload: { name: 'original' } }]);
    expect(posted[2]!.events).toEqual([{ kind: 'thread.event', payload: { name: 'later' } }]);
    expect(posted[2]!.id).not.toBe(posted[0]!.id); await sink.dispose();
  });
  it.each([{ maxBytes: 1 }, { maxEvents: 1 }])('stops instead of growing an unbounded offline queue: %j', async limits => {
    const onOverflow = vi.fn(), postEvents = vi.fn();
    const sink = createEventSink({ isSessionOpen: () => false, postEvents, onOverflow, ...limits });
    for (let n = 0; n < 10; n++) sink.emit({ kind: 'thread.event' });
    await sink.flush(); await sink.dispose();
    expect(onOverflow).toHaveBeenCalledOnce(); expect(postEvents).not.toHaveBeenCalled();
  });
  it('drains bounded batches and releases queued events on disposal', async () => {
    let online = false; const batches: number[] = [];
    const sink = createEventSink({ isSessionOpen: () => online, postEvents: async events => { batches.push(events.length); }, debounceMs: 1 });
    for (let n = 0; n < 300; n++) sink.emit({ kind: 'thread.event' });
    online = true;
    await vi.waitFor(() => expect(batches).toEqual([256, 44]));
    await sink.dispose(); sink.emit({ kind: 'thread.started' }); await sink.flush();
    expect(batches).toEqual([256, 44]);
  });
  it('posts host events without a sequence field', async () => {
    const posted: unknown[] = [];
    const sink = createEventSink({
      isSessionOpen: () => true,
      postEvents: async (events) => {
        posted.push(...events);
      },
      debounceMs: 1
    });
    sink.emit({ threadId: '11111111-1111-4111-8111-111111111111', kind: 'thread.started' });
    await sink.flush();
    expect(posted).toEqual([
      expect.objectContaining({ kind: 'thread.started' })
    ]);
    expect(posted[0]).not.toHaveProperty('sequence');
  });

  it('retries a failed post while the session stays open', async () => {
    const posted: unknown[] = [];
    let fail = true;
    const sink = createEventSink({
      isSessionOpen: () => true,
      postEvents: async (events) => {
        if (fail) throw new Error('transient');
        posted.push(...events);
      },
      debounceMs: 1
    });
    sink.emit({ threadId: '11111111-1111-4111-8111-111111111111', kind: 'turn.completed' });
    await sink.flush();
    expect(posted).toHaveLength(0);
    fail = false;
    await sink.flush();
    expect(posted).toEqual([expect.objectContaining({ kind: 'turn.completed' })]);
  });
});

describe('host event frame sizes', () => {
  afterEach(() => vi.useRealTimers());

  it('splits a burst by encoded bytes and retries the exact same prefix before later events', async () => {
    vi.useFakeTimers();
    let connected = false;
    const post = vi.fn<Parameters<typeof createEventSink>[0]['postEvents']>()
      .mockRejectedValueOnce(Error('lost acknowledgement')).mockResolvedValue(undefined);
    const sink = createEventSink({ isSessionOpen: () => connected, postEvents: post });
    const inputs = Array.from({ length: 65 }, (_, n) => output(n + ':\x1b' + '🚀'.repeat(8192)));
    for (const entry of inputs) sink.emit(entry);
    connected = true;
    await sink.flush();
    expect(post).toHaveBeenCalledOnce();
    const exit = { kind: 'terminal.exited' as const, terminalId: 'a' };
    sink.emit(exit);
    await vi.advanceTimersByTimeAsync(250);
    expect(post.mock.calls[1]).toEqual(post.mock.calls[0]);
    const delivered = post.mock.calls.slice(1);
    expect(delivered.length).toBeGreaterThan(1);
    expect(new Set(delivered.map(([, id]) => id)).size).toBe(delivered.length);
    for (const [events, batchId] of delivered) {
      const frame = { type: 'host.event', protocolVersion: HOST_RPC_PROTOCOL_VERSION, hostId: batchId, instanceId: batchId, batchId, events };
      expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(1024 * 1024);
    }
    expect(delivered.flatMap(([events]) => events)).toEqual([...inputs, exit]);
    await sink.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a single large control event intact and sends the next separately', async () => {
    const posted: number[] = [];
    const sink = createEventSink({ isSessionOpen: () => true,
      postEvents: async events => { posted.push(events.length); } });
    sink.emit({ kind: 'thread.event', payload: 'a'.repeat(1024 * 1024) });
    sink.emit({ kind: 'turn.completed' });
    await sink.flush();
    expect(posted).toEqual([1, 1]);
    await sink.dispose();
  });
});
