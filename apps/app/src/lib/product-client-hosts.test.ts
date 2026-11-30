// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => ({ apiJson: vi.fn(async () => ({ ok: true })) }));
vi.mock('./fetch-with-app-surface.js', async (orig) => ({ ...(await orig<object>()), apiJson: http.apiJson }));
import { product } from './product-client';

afterEach(() => {
  vi.unstubAllGlobals();
  http.apiJson.mockClear();
  delete (window as { cc?: unknown }).cc;
});

it('sends a retry ID through each SSH entry point and omits it on a fresh connection', async () => {
  const event = { type: 'done', hostId: 'box' };
  const fetch = vi.fn(async (_path: string, _init: RequestInit) => new Response(JSON.stringify(event) + '\n'));
  vi.stubGlobal('fetch', fetch);
  const onEvent = vi.fn();
  const retryPreparationId = 'attempt-id';
  await product.hosts.bootstrap('project', onEvent, retryPreparationId);
  await product.hosts.repair('box', onEvent, retryPreparationId);
  await product.hosts.bootstrapBySsh({ host: 'alias', user: 'dev' }, onEvent, retryPreparationId);
  await product.hosts.bootstrapBySsh({ host: 'alias' }, onEvent);
  expect(fetch.mock.calls.map(([path, init]) => [path, init.method, JSON.parse(String(init.body))])).toEqual([
    ['/api/v1/hosts/bootstrap', 'POST', { projectId: 'project', retryPreparationId }],
    ['/api/v1/hosts/box/repair', 'POST', { retryPreparationId }],
    ['/api/v1/hosts/bootstrap', 'POST', { ssh: { host: 'alias', user: 'dev' }, retryPreparationId }],
    ['/api/v1/hosts/bootstrap', 'POST', { ssh: { host: 'alias' } }]
  ]);
  expect(onEvent).toHaveBeenCalledTimes(4);
  expect(onEvent).toHaveBeenLastCalledWith(event);
});

it('relaunches the local host over HTTP without a desktop bridge', async () => {
  await product.hosts.relaunchLocal();
  expect(http.apiJson).toHaveBeenCalledExactlyOnceWith('/hosts/relaunch-local', { method: 'POST', body: '{}' });
});

it('prefers the desktop relaunch IPC when the bridge provides it', async () => {
  const relaunchLocal = vi.fn(async () => ({ ok: true }));
  (window as { cc?: unknown }).cc = { hosts: { relaunchLocal } };
  await product.hosts.relaunchLocal();
  expect(relaunchLocal).toHaveBeenCalledOnce();
  expect(http.apiJson).not.toHaveBeenCalled();
});

it('falls back to HTTP relaunch when the desktop bridge lacks hosts', async () => {
  (window as { cc?: unknown }).cc = {};
  await product.hosts.relaunchLocal();
  expect(http.apiJson).toHaveBeenCalledExactlyOnceWith('/hosts/relaunch-local', { method: 'POST', body: '{}' });
});
