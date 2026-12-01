// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { product } from '../../lib/product-client.js';
import { WebProfileTemplates } from './WebProfileTemplates.js';
vi.mock('../../lib/product-client.js', () => ({ product: { marketplaces: { list: vi.fn() } } }));
const catalog = {
  source: 'https://test.example/', sourceKind: 'https' as const, name: 'test', displayName: 'Team', addedAt: 0, entryCount: 0,
  lastRefreshAt: null, lastAttemptAt: null, lastError: null, official: false, viewProfiles: { schemaVersion: 1 as const, profiles: [
    { id: 'triage', version: '2.0.0', name: 'Review dashboard', description: 'Monitor inbox requests.', provider: 'engineering', home: 'app:inbox',
      destinations: [{ id: 'app:inbox', visible: true }], requires: [], showContext: false }
  ] }
};
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const Path = () => <output data-testid="path">{useLocation().pathname}</output>;
it('loads real catalogs over HTTP with local profile installation and no desktop mutation controls', async () => {
  vi.mocked(product.marketplaces.list).mockResolvedValue([catalog]);
  render(<MemoryRouter><WebProfileTemplates /><Path /></MemoryRouter>);
  expect(await screen.findByRole('button', { name: 'Preview Review dashboard' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Catalog sources' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Back to Browse' }));
  expect(screen.getByTestId('path').textContent).toBe('/extensions/plugins/browse');
});
it('retains the bundled collection when the host is offline', async () => {
  vi.mocked(product.marketplaces.list).mockRejectedValue(new Error('offline'));
  render(<MemoryRouter><WebProfileTemplates /></MemoryRouter>);
  expect(await screen.findByText(/marketplace is unavailable/)).toBeTruthy();
  expect(screen.getByRole('button', { name: /Preview Sales/ })).toBeTruthy();
});

it.each(['resolved', 'rejected'])('discards a %s response after leaving the collection', async outcome => {
  let resolve!: (value: typeof catalog[]) => void;
  let reject!: (error: Error) => void;
  vi.mocked(product.marketplaces.list).mockImplementationOnce(() => new Promise((ok, fail) => { resolve = ok; reject = fail; }));
  const page = render(<MemoryRouter><WebProfileTemplates /></MemoryRouter>);
  page.unmount();
  await act(async () => { if (outcome === 'resolved') resolve([catalog]); else reject(new Error('offline')); });
  expect(screen.queryByText(/marketplace is unavailable/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Preview Review dashboard' })).toBeNull();
});
