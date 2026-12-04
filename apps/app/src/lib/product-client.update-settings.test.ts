// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => ({ fetchWithAppSurface: vi.fn() }));
vi.mock('./fetch-with-app-surface.js', async (orig) => ({ ...(await orig<object>()), fetchWithAppSurface: http.fetchWithAppSurface }));
import { product } from './product-client';

afterEach(() => { delete (window as { cc?: unknown }).cc; http.fetchWithAppSurface.mockReset(); });

it('delegates to the desktop bridge so main can mint the proof', async () => {
  const updateSettings = vi.fn(async () => ({ status: 200, body: { ok: true } }));
  window.cc = { threads: { updateSettings } } as never;
  await expect(product.threads.updateSettings('t1', { permissionMode: 'full', hasPendingApproval: true })).resolves.toEqual({ status: 200, body: { ok: true } });
  expect(updateSettings).toHaveBeenCalledWith('t1', { permissionMode: 'full', hasPendingApproval: true });
});

it('posts without a proof or confirm flag outside the desktop app', async () => {
  http.fetchWithAppSurface.mockResolvedValue({ status: 403, json: async () => ({ error: 'invalid_caller_credential' }) });
  const result = await product.threads.updateSettings('t/1', { permissionMode: 'auto', expectedRevision: 2, hasPendingApproval: true });
  expect(result).toEqual({ status: 403, body: { error: 'invalid_caller_credential' } });
  const [url, init] = http.fetchWithAppSurface.mock.calls[0]!;
  expect(url).toBe('/api/v1/threads/t%2F1/settings');
  expect(JSON.parse(init.body)).toEqual({ permissionMode: 'auto', expectedRevision: 2 });
  expect(init.headers).not.toHaveProperty('x-zcc-ui-settings-proof');
  http.fetchWithAppSurface.mockResolvedValue({ status: 500, json: async () => { throw new Error('x'); } });
  expect(await product.threads.updateSettings('t1', { permissionMode: 'auto' })).toEqual({ status: 500, body: null });
});
