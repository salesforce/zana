import { afterEach, expect, it, vi } from 'vitest';
import { createStartupAppPublisher } from './plugin-startup-apps.js';

afterEach(() => { vi.useRealTimers(); });

it('publishes batches during continuous startup and suppresses a redundant last batch', async () => {
  vi.useFakeTimers();
  const publish = vi.fn(async () => {});
  const updates = createStartupAppPublisher(publish);
  updates.changed();
  await vi.advanceTimersByTimeAsync(200);
  updates.changed();
  expect(publish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(50);
  expect(publish).toHaveBeenCalledOnce();
  updates.changed();
  await vi.advanceTimersByTimeAsync(250);
  expect(publish).toHaveBeenCalledTimes(2);
  updates.changed();
  await updates.close();
  updates.changed();
  expect(vi.getTimerCount()).toBe(0);
  expect(publish).toHaveBeenCalledTimes(2);
});

it.each([true, false])('keeps one notification in flight and drains it on close (close while busy %s)', async close => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<void>();
  const publish = vi.fn(async () => {}).mockReturnValueOnce(gate.promise);
  const updates = createStartupAppPublisher(publish);
  updates.changed();
  await vi.advanceTimersByTimeAsync(250);
  updates.changed();
  updates.changed();
  await vi.advanceTimersByTimeAsync(500);
  expect(publish).toHaveBeenCalledOnce();
  const pending = close ? updates.close() : undefined;
  if (close) expect(pending).toBeInstanceOf(Promise);
  gate.resolve();
  await pending;
  await vi.advanceTimersByTimeAsync(250);
  expect(publish).toHaveBeenCalledTimes(close ? 1 : 2);
  await updates.close();
  expect(vi.getTimerCount()).toBe(0);
});
