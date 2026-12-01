import { afterEach, expect, it, vi } from 'vitest';

const surface = vi.hoisted(() => ({ desktop: false }));
vi.mock('./app-surface.js', async original => ({
  ...await original<typeof import('./app-surface.js')>(), hasDesktopBridge: () => surface.desktop,
}));
afterEach(() => { surface.desktop = false; vi.resetModules(); vi.unstubAllGlobals(); });

it.each([true, false])('uses the owning browser product when desktop-backed is %s', async shared => {
  const result = { ok: true, text: '{"name":"Mine"}' };
  const fetch = vi.fn(async (url: string) => {
    if (url === '/api/v1/system/instance') return Response.json({ sharedProductServices: shared });
    return Response.json(shared ? { ok: true, value: result } : result);
  });
  vi.stubGlobal('window', {});
  vi.stubGlobal('fetch', fetch);
  const { requestViewCustomization } = await import('./product-client.js');
  await expect(requestViewCustomization('Rename', '{}')).resolves.toEqual(result);
  const vars = { request: 'Rename', view: '{}' };
  expect(fetch).toHaveBeenLastCalledWith(shared ? '/api/v1/shared-product' : '/api/v1/views/customize',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(shared ? { method: 'llmPrompts.customizeView', args: [vars] } : vars) }));
});

it('uses native prompt credentials on desktop', async () => {
  surface.desktop = true;
  const customizeView = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('window', { cc: { llmPrompts: { customizeView } } });
  const { requestViewCustomization } = await import('./product-client.js');
  await expect(requestViewCustomization('Rename', '{}')).resolves.toEqual({ ok: true });
  expect(customizeView).toHaveBeenCalledWith({ request: 'Rename', view: '{}' });
});
