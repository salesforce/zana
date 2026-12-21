// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SidebarUpdatesBadge, UpdateBadgeContext } from '../components/sidebar/SidebarUpdatesBadge.js';
import { UpdateCenterProvider } from './UpdateCenterProvider.js';
import { UpdatesView } from '../views/settings/UpdatesView.js';

const h = vi.hoisted(() => ({
  app: { kind: 'available', version: '3.1' },
  desktop: true, scoped: false,
  plugins: [] as object[], hosts: [] as object[],
  check: vi.fn(), fetch: vi.fn(), apply: vi.fn(), bulk: vi.fn(), probe: vi.fn(), install: vi.fn(), download: vi.fn()
}));
vi.mock('../lib/windowScope.js', () => ({ isScopedWindow: () => h.scoped }));
vi.mock('../lib/app-surface.js', () => ({ hasDesktopBridge: () => h.desktop }));
vi.mock('../hooks/useHosts.js', () => ({ useHosts: () => h.hosts }));
vi.mock('../store.js', () => ({ useUpdates: (pick: Function) => pick({ status: h.app }) }));
vi.mock('../plugins/plugin-app-loader.js', () => ({ usePluginAppModules: (pick: Function) => pick({ entries: h.plugins }) }));
vi.mock('../lib/product-client.js', () => ({ product: {
  app: { version: async () => '3.0' },
  updates: { check: h.check, download: h.download },
  pluginApps: { checkUpdates: h.fetch, applyUpdate: h.apply, applyAllUpdates: h.bulk },
  hosts: { providerCliStatus: h.probe, installProviderCli: h.install }
} }));
const tool = { displayName: 'Codex', installed: true, needsUpdate: true, currentVersion: '4', latestVersion: '5', installAction: { kind: 'update' } };
const host = { id: 'mac', name: 'Laptop', status: 'connected' };
const plugin = { id: 'test', name: 'Calendar', availableVersion: '2' };
const other = { id: 'two', name: 'Tools', availableVersion: '3' };
const navigate = vi.fn();
const tree = (settings = true) => <MemoryRouter><UpdateCenterProvider>
  <UpdateBadgeContext.Consumer>{({ pluginCount }) => <output data-testid="plugin-count">{pluginCount}</output>}</UpdateBadgeContext.Consumer>
  <SidebarUpdatesBadge onNavigate={navigate} />{settings && <UpdatesView />}
</UpdateCenterProvider></MemoryRouter>;
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const ready = async () => waitFor(() => expect(button('Check for updates').hasAttribute('disabled')).toBe(false));

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  h.app = { kind: 'available', version: '3.1' };
  h.desktop = true; h.scoped = false;
  h.plugins = [plugin]; h.hosts = [host];
  h.fetch.mockResolvedValue([{ id: 'test', current: '1', available: '2' }]);
  h.check.mockResolvedValue(undefined);
  h.probe.mockResolvedValue({ codex: tool, pi: { installed: false, installAction: { kind: 'install' } } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('counts available releases and installed tools before opening Settings, without applying any', async () => {
  const view = render(tree(false));
  const link = await screen.findByRole('link', { name: '3 updates available' });
  expect(link.getAttribute('href')).toBe('/settings/updates');
  expect(h.fetch).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(navigate).toHaveBeenCalledOnce();
  view.rerender(tree());
  await ready();
  expect(screen.getByText('1 → 2')).toBeTruthy();
  expect(screen.getByText('Laptop · 4 → 5')).toBeTruthy();
  expect(h.apply).not.toHaveBeenCalled();
  expect(h.install).not.toHaveBeenCalled();
  expect(h.download).not.toHaveBeenCalled();
  click('Install on quit');
  expect(h.download).toHaveBeenCalledWith({ installNow: false });
});

it('tracks only pending plugin versions as updates are applied', async () => {
  h.plugins = [plugin, other, { id: 'empty', availableVersion: ' ' }];
  const view = render(tree(false));
  await screen.findByRole('link', { name: '4 updates available' });
  expect(screen.getByTestId('plugin-count').textContent).toBe('2');
  h.plugins = [other];
  view.rerender(tree(false));
  expect(screen.getByTestId('plugin-count').textContent).toBe('1');
  h.plugins = [];
  view.rerender(tree(false));
  expect(screen.getByTestId('plugin-count').textContent).toBe('0');
  expect(screen.getByRole('link', { name: '2 updates available' })).toBeTruthy();
});

it('hides only known versions across visits and restores the badge on a new release', async () => {
  h.hosts = [];
  render(tree()); await ready(); click('Hide badge');
  expect(screen.queryByTestId('sidebar-updates')).toBeNull();
  expect(screen.getByTestId('plugin-count').textContent).toBe('0');
  cleanup();
  const view = render(tree()); await ready();
  expect(screen.queryByTestId('sidebar-updates')).toBeNull();
  h.plugins = [{ ...plugin, availableVersion: '4' }];
  view.rerender(tree());
  expect(screen.getByRole('link', { name: '2 updates available' })).toBeTruthy();
  expect(screen.getByTestId('plugin-count').textContent).toBe('1');
  click('Hide badge'); click('Show badge');
  expect(screen.getByTestId('sidebar-updates')).toBeTruthy();
  h.scoped = true;
  view.rerender(tree());
  expect(screen.queryByTestId('sidebar-updates')).toBeNull();
  expect(screen.getByTestId('plugin-count').textContent).toBe('0');
});

it('keeps failed and incompatible checks out of the count and never calls desktop actions on web', async () => {
  h.desktop = false;
  h.plugins = [
    { id: 'x', name: 'X', updateCheck: { outcome: 'incompatible', blocked: { version: '5', reasons: ['Needs SDK 4'] } } },
    { id: 'y', name: 'Y', updateCheck: { outcome: 'unavailable', detail: 'Offline' } }
  ];
  h.probe.mockRejectedValue(new Error('Disconnected'));
  render(tree()); await ready();
  expect(screen.queryByTestId('sidebar-updates')).toBeNull();
  expect(screen.getByText(/Needs SDK 4/)).toBeTruthy();
  expect(screen.getByText(/Source check failed/)).toBeTruthy();
  expect(screen.getByText(/Could not check CLI tools on Laptop/)).toBeTruthy();
  expect(screen.getByText('Update check incomplete')).toBeTruthy();
  expect(screen.getByText(/Open the desktop app/)).toBeTruthy();
  click('Check for updates'); await ready();
  expect(h.check).not.toHaveBeenCalled();
});

it('checks all sources on demand and reports each failure independently', async () => {
  h.app.kind = 'idle'; h.plugins = []; h.hosts = [];
  render(tree()); await ready();
  expect(screen.getByText('No pending plugin updates')).toBeTruthy();
  h.check.mockRejectedValue(new Error('offline'));
  h.fetch.mockRejectedValue(new Error('unavailable'));
  click('Check for updates'); await ready();
  expect(h.check).toHaveBeenCalledOnce();
  expect(screen.getByText(/Could not check for Zana/)).toBeTruthy();
  expect(screen.getByText(/Could not check for plugin/)).toBeTruthy();
});

it('serializes plugin actions, preserves failure details and reports partial success', async () => {
  h.plugins = [plugin, other];
  const pending = Promise.withResolvers<{ok: boolean}>();
  h.apply.mockReturnValueOnce(pending.promise).mockResolvedValue({ ok: false, message: 'Activation failed' });
  h.bulk.mockResolvedValueOnce({ ok: true, value: { updated: ['test'], failed: [{ id: 'two', message: 'Timed out' }] } })
    .mockResolvedValue({ ok: false, message: 'Permission denied' });
  render(tree()); await ready();
  click('Update Calendar to 2');
  expect(h.apply).toHaveBeenCalledWith('test');
  expect(button('Update all plugins').hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('link', { name: 'Updates in progress' })).toBeTruthy();
  pending.resolve({ ok: true });
  expect(await screen.findByText('1 plugin updated')).toBeTruthy();
  click('Update Tools to 3');
  expect(await screen.findByText('Activation failed')).toBeTruthy();
  click('Update all plugins');
  expect(await screen.findByText('two — Timed out')).toBeTruthy();
  click('Update all plugins');
  expect(await screen.findByText('Permission denied')).toBeTruthy();
  expect(h.install).not.toHaveBeenCalled();
});

it('runs only supported CLI updates and keeps host identity on failures', async () => {
  h.hosts = [host, { ...host, id: 'linux', name: 'Build' }, { ...host, id: 'offline', status: 'disconnected' }];
  h.probe.mockResolvedValue({ codex: tool, pi: { ...tool, displayName: 'Pi', installAction: null, updateUnavailableReason: 'Managed externally' } });
  h.install.mockResolvedValueOnce([{ type: 'completed', success: true }]).mockRejectedValueOnce(new Error('No space'))
    .mockResolvedValue([{ type: 'completed', success: true }]);
  render(tree()); await ready();
  expect(screen.getAllByText('Managed externally')).toHaveLength(2);
  click('Update all CLI tools'); await ready();
  expect(h.install).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Codex on Build — No space')).toBeTruthy();
  expect(screen.getByText('1 CLI tool updated')).toBeTruthy();
  click('Update Codex on Laptop'); await ready();
  expect(h.install).toHaveBeenLastCalledWith('mac', { provider: 'codex', actionKind: 'update' }, undefined);
  expect(h.apply).not.toHaveBeenCalled();
});

it('ignores stale machine probes, refreshes periodically and cleans up on unmount', async () => {
  vi.useFakeTimers();
  h.app.kind = 'idle'; h.plugins = [];
  const pending = Promise.withResolvers<object>();
  h.probe.mockReturnValueOnce(pending.promise).mockResolvedValue({});
  const view = render(tree(false));
  h.hosts = [{ ...host, id: 'new' }];
  await act(async () => view.rerender(tree(false)));
  await act(async () => pending.resolve({ codex: tool }));
  expect(screen.queryByTestId('sidebar-updates')).toBeNull();
  h.probe.mockResolvedValue({ codex: tool });
  await act(async () => vi.advanceTimersByTimeAsync(21600000));
  expect(screen.getByRole('link', { name: '1 update available' })).toBeTruthy();
  view.unmount();
  await vi.advanceTimersByTimeAsync(21600000);
  expect(h.probe).toHaveBeenCalledTimes(3);
});
