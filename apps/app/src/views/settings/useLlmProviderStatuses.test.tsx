// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLlmProviderStatuses } from './useLlmProviderStatuses.js';

const providers = vi.hoisted(() => vi.fn());
vi.mock('../../lib/product-client.js', () => ({ product: { llmPrompts: { providers } } }));

const missing = [{ id: 'codex', available: false, reason: 'no-login' }];
const ready = [{ id: 'codex', available: true }];
const flush = () => act(async () => {});

afterEach(() => {
  cleanup();
  providers.mockReset();
});

describe('useLlmProviderStatuses', () => {
  it('loads on mount, keeps the list while refreshing, and never overlaps checks', async () => {
    providers.mockResolvedValueOnce(missing);
    const { result } = renderHook(() => useLlmProviderStatuses());
    expect(result.current.statuses).toBeNull();
    await flush();
    expect(result.current.statuses).toEqual(missing);

    let answer!: (value: unknown) => void;
    providers.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    providers.mockResolvedValueOnce(ready);
    act(() => { result.current.refresh(); result.current.refresh(); result.current.refresh(); });
    expect(providers).toHaveBeenCalledTimes(2);
    expect(result.current.statuses).toEqual(missing);
    // The login appeared during a check that still answers "missing"; one more check finds it.
    await act(async () => { answer(missing); });
    expect(providers).toHaveBeenCalledTimes(3);
    expect(result.current.statuses).toEqual(ready);

    const before = result.current.statuses;
    providers.mockResolvedValueOnce([{ ...ready[0] }]);
    await act(async () => { result.current.refresh(); });
    expect(providers).toHaveBeenCalledTimes(4);
    expect(result.current.statuses).toBe(before);
  });

  it('is empty after a failed first check, and a failed refresh keeps the last list', async () => {
    providers.mockRejectedValueOnce(new Error('ipc'));
    const { result } = renderHook(() => useLlmProviderStatuses());
    await flush();
    expect(result.current.statuses).toEqual([]);
    providers.mockResolvedValueOnce(ready);
    await act(async () => { result.current.refresh(); });
    providers.mockRejectedValueOnce(new Error('ipc'));
    await act(async () => { result.current.refresh(); });
    expect(result.current.statuses).toEqual(ready);
  });

  it('ignores an answer that arrives after unmount', async () => {
    let answer!: (value: unknown) => void;
    providers.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const { result, unmount } = renderHook(() => useLlmProviderStatuses());
    unmount();
    await act(async () => { answer(ready); });
    expect(result.current.statuses).toBeNull();
  });
});
