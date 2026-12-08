// @vitest-environment happy-dom
import { renderHook, waitFor, act } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ get: vi.fn(), onChanged: vi.fn(), unsub: vi.fn(), listener: null as null | ((c: unknown) => void) }));
vi.mock('./product-client.js', () => ({ product: { config: { get: h.get, onChanged: h.onChanged } } }));
import { useFolderInstallEnabled } from './use-folder-install-enabled.js';

beforeEach(() => {
  vi.clearAllMocks();
  h.onChanged.mockImplementation((cb: (c: unknown) => void) => { h.listener = cb; return h.unsub; });
});

it('defaults off, reads the config, follows changes, unsubscribes on unmount', async () => {
  h.get.mockResolvedValue({ pluginFolderInstallEnabled: true });
  const { result, unmount } = renderHook(() => useFolderInstallEnabled());
  expect(result.current).toBe(false);
  await waitFor(() => expect(result.current).toBe(true));
  act(() => h.listener!({ pluginFolderInstallEnabled: false }));
  expect(result.current).toBe(false);
  act(() => h.listener!({ pluginFolderInstallEnabled: true }));
  expect(result.current).toBe(true);
  unmount();
  expect(h.unsub).toHaveBeenCalledOnce();
});

it('stays off when config read fails or flag is absent', async () => {
  h.get.mockRejectedValue(new Error('boom'));
  const { result } = renderHook(() => useFolderInstallEnabled());
  await act(async () => { await Promise.resolve(); });
  expect(result.current).toBe(false);
  act(() => h.listener!({}));
  expect(result.current).toBe(false);
});

it('ignores a late config result after unmount', async () => {
  let resolve!: (v: unknown) => void;
  h.get.mockReturnValue(new Promise((r) => { resolve = r; }));
  const { result, unmount } = renderHook(() => useFolderInstallEnabled());
  unmount();
  await act(async () => { resolve({ pluginFolderInstallEnabled: true }); await Promise.resolve(); });
  expect(result.current).toBe(false);
});

it('treats a null config result as off', async () => {
  h.get.mockResolvedValue(null);
  const { result } = renderHook(() => useFolderInstallEnabled());
  await act(async () => { await Promise.resolve(); });
  expect(result.current).toBe(false);
  act(() => h.listener!(null));
  expect(result.current).toBe(false);
});

it('ignores a config change delivered after unmount', async () => {
  h.get.mockResolvedValue({});
  const { result, unmount } = renderHook(() => useFolderInstallEnabled());
  unmount();
  act(() => h.listener!({ pluginFolderInstallEnabled: true }));
  expect(result.current).toBe(false);
});
