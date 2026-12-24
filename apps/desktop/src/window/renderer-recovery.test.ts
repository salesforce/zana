import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { watchRendererRecovery } from './renderer-recovery.js';

function setup() {
  vi.useFakeTimers();
  const wc = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, isCrashed: () => true, reload: vi.fn()
  });
  const allowed = vi.fn(() => true);
  const ask = vi.fn(async () => true);
  const error = vi.fn();
  watchRendererRecovery(wc as unknown as WebContents, allowed, ask, error);
  return { wc, allowed, ask, error, crash: (reason = 'crashed') => wc.emit('render-process-gone', {}, { reason }) };
}
afterEach(() => { vi.useRealTimers(); });

it('backs off and requires a manual decision after three crashes', async () => {
  const { wc, crash, ask } = setup();
  for (const delay of [500, 2000, 8000]) {
    crash('oom');
    vi.advanceTimersByTime(delay - 1);
    expect(wc.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(wc.reload).toHaveBeenCalledOnce();
    wc.reload.mockClear();
  }
  ask.mockResolvedValueOnce(false);
  crash();
  await vi.runAllTimersAsync();
  expect(wc.reload).not.toHaveBeenCalled();
  crash();
  await vi.runAllTimersAsync();
  expect(ask).toHaveBeenCalledTimes(2);
  expect(wc.reload).toHaveBeenCalledOnce();
});

it('ignores terminal failures and cancels on navigation, shutdown or destruction', () => {
  const { wc, allowed, crash } = setup();
  for (const reason of ['launch-failed', 'integrity-failure', 'clean-exit']) { crash(reason); vi.runAllTimers(); }
  crash();
  wc.emit('did-start-navigation', {}, '', false, true);
  vi.runAllTimers();
  crash();
  allowed.mockReturnValue(false);
  vi.runAllTimers();
  allowed.mockReturnValue(true);
  crash();
  wc.emit('destroyed');
  vi.runAllTimers();
  expect(wc.reload).not.toHaveBeenCalled();
});
