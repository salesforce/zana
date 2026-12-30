import { expect, it, vi } from 'vitest';
import { acceptSendOnce } from './thread-send-replay.js';

it('shares an in-flight send and replays only matching acknowledgements', async () => {
  const db = {};
  const send = vi.fn(async () => true);
  const run = (key: string, text = 'hello', thread = 't', caller = 'a') =>
    acceptSendOnce(db, thread, [caller], key, { text }, send);
  await Promise.all([run('1'), run('1')]);
  await run('1');
  await expect(run('1', 'different')).rejects.toMatchObject({ status: 409 });
  expect(send).toHaveBeenCalledTimes(1);
  await run('2');
  await run('1', 'hello', 'other');
  await run('1', 'hello', 't', 'b');
  expect(send).toHaveBeenCalledTimes(4);
  await expect(run('')).rejects.toMatchObject({ status: 400 });
});

it('forgets failures and expired successes, and lets legacy sends through', async () => {
  vi.useFakeTimers();
  try {
    const db = {};
    const send = vi.fn(async () => true).mockRejectedValueOnce(new Error('failed'));
    const run = (key?: string) => acceptSendOnce(db, 't', [], key, {}, send);
    await expect(run('k')).rejects.toThrow('failed');
    await run('k');
    await run('k');
    vi.advanceTimersByTime(60_001);
    await run('k');
    await run();
    await run();
    expect(send).toHaveBeenCalledTimes(5);
  } finally { vi.useRealTimers(); }
});

it('bounds the receipt cache without evicting accepted or pending sends', async () => {
  vi.useFakeTimers();
  try {
    const db = {};
    const run = (n: number) => acceptSendOnce(db, 't', [], String(n), { n }, async () => {});
    for (let n = 0; n < 4096; n++) await run(n);
    await run(42);
    await expect(run(4096)).rejects.toMatchObject({ status: 429 });
    vi.advanceTimersByTime(60_001);
    await run(4096);
  } finally { vi.useRealTimers(); }
});
