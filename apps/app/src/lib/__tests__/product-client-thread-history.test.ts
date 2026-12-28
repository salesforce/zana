// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { product } from '../product-client.js';

afterEach(() => vi.unstubAllGlobals());

it('requests conversation excerpts only for the preview list and preserves the Project filter', async () => {
  const fetch = vi.fn().mockImplementation(async () => Response.json({ rows: [] }));
  vi.stubGlobal('fetch', fetch);
  await product.threads.history({ projectId: 'sales', archived: 'active', includePreview: true });
  await product.threads.history({ query: 'seat count', offset: 40 });
  const [recent, search] = fetch.mock.calls.map(([url]) => new URL(url, window.location.href));
  expect(recent.pathname).toBe('/api/v1/threads/history');
  expect(Object.fromEntries(recent.searchParams)).toEqual({ projectId: 'sales', archived: 'active', preview: '1' });
  expect(Object.fromEntries(search.searchParams)).toEqual({ q: 'seat count', offset: '40' });
});
