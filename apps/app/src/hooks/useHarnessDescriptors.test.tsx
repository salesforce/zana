// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const descriptors = vi.hoisted(() => vi.fn());
vi.mock('../lib/product-client.js', () => ({ product: { harness: { descriptors } } }));

import { HARNESS_DESCRIPTORS_TTL_MS, invalidateHarnessDescriptors, useHarnessDescriptors } from './useHarnessDescriptors.js';

const row = (label: string) => [{ id: 'cursor', label }] as never;

describe('useHarnessDescriptors', () => {
  beforeEach(() => { invalidateHarnessDescriptors(); descriptors.mockReset(); });
  afterEach(() => vi.useRealTimers());

  it('shares one request between concurrent mounts and reuses the settled value on remount', async () => {
    descriptors.mockResolvedValue(row('Grok Build'));
    const a = renderHook(() => useHarnessDescriptors());
    const b = renderHook(() => useHarnessDescriptors());
    await waitFor(() => expect(a.result.current[0]?.label).toBe('Grok Build'));
    await waitFor(() => expect(b.result.current[0]?.label).toBe('Grok Build'));
    a.unmount();
    const c = renderHook(() => useHarnessDescriptors());
    expect(c.result.current[0]?.label).toBe('Grok Build');
    expect(descriptors).toHaveBeenCalledTimes(1);
  });

  it('probes again after the TTL or an explicit invalidation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    descriptors.mockResolvedValueOnce(row('one')).mockResolvedValueOnce(row('two')).mockResolvedValueOnce(row('three'));
    const first = renderHook(() => useHarnessDescriptors());
    await waitFor(() => expect(first.result.current[0]?.label).toBe('one'));
    vi.setSystemTime(Date.now() + HARNESS_DESCRIPTORS_TTL_MS + 1);
    const second = renderHook(() => useHarnessDescriptors());
    await waitFor(() => expect(second.result.current[0]?.label).toBe('two'));
    invalidateHarnessDescriptors();
    const third = renderHook(() => useHarnessDescriptors());
    await waitFor(() => expect(third.result.current[0]?.label).toBe('three'));
    expect(descriptors).toHaveBeenCalledTimes(3);
  });

  it('never keeps a failed load', async () => {
    descriptors.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(row('back'));
    const failed = renderHook(() => useHarnessDescriptors());
    await waitFor(() => expect(descriptors).toHaveBeenCalledTimes(1));
    expect(failed.result.current).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const retry = renderHook(() => useHarnessDescriptors());
    await waitFor(() => expect(retry.result.current[0]?.label).toBe('back'));
  });
});
