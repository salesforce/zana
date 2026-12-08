// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ hero: vi.fn() }));
vi.mock('../../lib/plugin-create-ui.js', () => ({ PLUGIN_CREATE_UI_ENABLED: true }));
vi.mock('@/lib/app-surface', () => ({ hasDesktopBridge: vi.fn(() => true) }));
vi.mock('@/lib/product-client', () => ({ product: {
  extensions: { marketplaceList: async () => ({ ok: true, value: [] }), onChanged: () => () => {}, install: vi.fn() },
  marketplaces: { list: async () => [], add: vi.fn(), refresh: vi.fn(), remove: vi.fn() },
  config: { get: async () => ({ pluginFolderInstallEnabled: false }), onChanged: () => () => {} },
  pluginApps: { onChanged: () => () => {} }
} }));
vi.mock('@/components/plugin/browse-hero/BrowseHeroCarousel', () => ({
  BrowseHeroCarousel: (p: { openRequest: { seed?: string } | null }) => { api.hero(p.openRequest); return <p>Create your plugin</p>; },
  BrowseArchetypeCards: ({ onSelect }: { onSelect: (s: string) => void }) => <button onClick={() => onSelect('archetype seed')}>Pick archetype</button>
}));
vi.mock('@/components/InstallFromGitDialog', () => ({ InstallFromGitDialog: () => null }));
import { MarketplaceView } from './MarketplaceView.js';
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it('opens the composer seeded when ?view=create', async () => {
  render(<MemoryRouter initialEntries={['/plugins/browse?view=create']}><MarketplaceView /></MemoryRouter>);
  expect(await screen.findByText('Create your plugin')).toBeTruthy();
  expect(api.hero.mock.calls[0][0].seed).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Pick archetype' }));
  expect(api.hero.mock.calls.at(-1)![0].seed).toBe('archetype seed');
  fireEvent.click(screen.getByRole('button', { name: 'Back to Browse' }));
  expect(screen.queryByText('Create your plugin')).toBeNull();
});
