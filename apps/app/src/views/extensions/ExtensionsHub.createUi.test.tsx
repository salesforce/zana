// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const c = vi.hoisted(() => ({ compact: false }));
vi.mock('../../lib/plugin-create-ui.js', () => ({ PLUGIN_CREATE_UI_ENABLED: true }));
vi.mock('@/hooks/useCompactLayout', () => ({ useCompactLayout: () => c.compact }));
vi.mock('@/components/MobilePageHeader', () => ({ MobilePageHeader: ({ primary }: { primary?: React.ReactNode }) => <div data-testid="mobile-header">{primary}</div> }));
vi.mock('@/modules', () => ({ useMergedModules: () => [] }));
vi.mock('@/modules/ModulePanelHost', () => ({ getHost: vi.fn() }));
vi.mock('@/plugins/plugin-app-loader', () => ({ reconcilePluginApps: vi.fn() }));
vi.mock('@/plugins/PluginSettingsSections', () => ({ PluginSettingsSections: () => null }));
vi.mock('./PluginHubIncludes.js', () => ({ PluginHubIncludes: () => null }));
vi.mock('../../lib/product-client.js', () => ({ product: {
  extensions: { list: async () => [], onChanged: () => () => {}, marketplaceList: async () => ({ ok: true, value: [] }) },
  pluginApps: { getSettings: async () => ({ descriptors: {}, values: {} }), list: async () => [], onChanged: () => () => {} }
} }));
import { InstalledView } from './ExtensionsHub.js';

function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname}{l.search}</output>; }
const open = () => render(<MemoryRouter initialEntries={['/extensions/plugins']}><InstalledView /><Where /></MemoryRouter>);
beforeEach(() => { c.compact = false; });
afterEach(cleanup);

it('desktop menu shows Create a plugin and navigates to the composer', async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: /Add a plugin|New|Add/i, expanded: false }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Create a plugin/ }));
  expect(screen.getByTestId('where').textContent).not.toBe('/extensions/plugins');
});

it('compact header exposes the primary Create a plugin button', async () => {
  c.compact = true;
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Create a plugin' }));
  expect(screen.getByTestId('where').textContent).not.toBe('/extensions/plugins');
});
