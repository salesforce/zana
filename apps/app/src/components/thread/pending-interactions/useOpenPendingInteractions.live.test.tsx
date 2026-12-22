// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useOpenPendingInteractions } from './useOpenPendingInteractions.js';

const h = vi.hoisted(() => ({
  list: vi.fn(), event: (_: unknown) => {}, updated: (_: unknown) => {}, reconnect: () => {}, off: vi.fn()
}));
vi.mock('../../../lib/product-client.js', () => ({ product: { threads: {
  interactions: { list: h.list },
  onEvent: (fn: typeof h.event) => { h.event = fn; return h.off; },
  onUpdated: (fn: typeof h.updated) => { h.updated = fn; return h.off; }
} } }));
vi.mock('../../../lib/product-ws.js', () => ({
  subscribeProductReconnect: (fn: typeof h.reconnect) => { h.reconnect = fn; return h.off; }
}));
const question = { id: 'question' };
beforeEach(() => { vi.useFakeTimers(); h.list.mockReset().mockResolvedValue([]); h.off.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('shares reads, bounds bursts, and tears down only after the last subscriber leaves', async () => {
  const a = renderHook(() => useOpenPendingInteractions('t'));
  const b = renderHook(() => useOpenPendingInteractions('t'));
  await act(async () => {});
  expect(h.list).toHaveBeenCalledTimes(1);
  h.event({ threadId: 'other' });
  h.updated({ id: 'other' });
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(h.list).toHaveBeenCalledTimes(1);
  h.list.mockResolvedValueOnce([question]);
  for (let i = 0; i < 100; i++) h.event({ threadId: 't' });
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(h.list).toHaveBeenCalledTimes(2);
  expect(a.result.current).toEqual([question]);
  expect(b.result.current).toBe(a.result.current);
  a.unmount();
  expect(h.off).not.toHaveBeenCalled();
  h.updated({ id: 't', hasPendingInteraction: true });
  b.unmount();
  expect(h.off).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(300);
  expect(h.list).toHaveBeenCalledTimes(2);
});

it('serializes refreshes, surfaces an approval immediately and keeps it on network failure', async () => {
  let finish!: (value: unknown[]) => void;
  h.list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce([question]);
  const { result } = renderHook(() => useOpenPendingInteractions('t'));
  h.reconnect();
  h.reconnect();
  h.updated({ id: 't', hasPendingInteraction: true });
  expect(h.list).toHaveBeenCalledTimes(1);
  await act(async () => finish([]));
  expect(h.list).toHaveBeenCalledTimes(2);
  expect(result.current).toEqual([question]);
  h.list.mockRejectedValueOnce(new Error('offline'));
  await act(async () => h.reconnect());
  expect(result.current).toEqual([question]);
  await act(async () => h.updated({ id: 't', hasPendingInteraction: false }));
  expect(result.current).toEqual([]);
  expect(h.list).toHaveBeenCalledTimes(4);
});

it('suspends hidden panels, ignores late responses, and reads the current thread on reveal', async () => {
  let release!: (value: unknown[]) => void;
  h.list.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const { result, rerender } = renderHook(({ id, visible }: { id: string | null; visible: boolean }) =>
    useOpenPendingInteractions(id, visible), { initialProps: { id: 'a' as string | null, visible: true } });
  rerender({ id: 'a', visible: false });
  await act(async () => release([question]));
  expect(result.current).toEqual([]);
  expect(h.list).toHaveBeenCalledTimes(1);
  h.list.mockResolvedValueOnce([question]);
  await act(async () => rerender({ id: 'a', visible: true }));
  expect(result.current).toEqual([question]);
  await act(async () => rerender({ id: 'b', visible: true }));
  expect(result.current).toEqual([]);
  expect(h.list).toHaveBeenLastCalledWith('b', expect.objectContaining({ signal: expect.anything() }));
  rerender({ id: null, visible: true });
  expect(result.current).toEqual([]);
});

it('aborts stalled HTTP reads on reconnect, timeout and final unmount', async () => {
  const signals: AbortSignal[] = [];
  h.list.mockImplementation((_id: string, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
    signals.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const view = renderHook(() => useOpenPendingInteractions('t'));
  await act(async () => h.reconnect());
  expect(signals[0]?.aborted).toBe(true);
  expect(signals[1]?.aborted).toBe(false);
  h.event({ threadId: 't' });
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(signals[1]?.aborted).toBe(true);
  expect(signals[2]?.aborted).toBe(false);
  await act(async () => view.unmount());
  expect(signals[2]?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
