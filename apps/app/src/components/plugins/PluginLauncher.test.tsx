// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PluginAppEntry } from '@zana-ai/zcc-domain/product';
import { PluginLauncher } from './PluginLauncher.js';
import { pluginLauncherEntries } from './plugin-launcher-entries.js';

const inventory = vi.hoisted(() => ({
  entries: [] as PluginAppEntry[], panels: [] as unknown[], ready: true,
  refresh: vi.fn(async () => {}),
}));
const none: never[] = [];
vi.mock('../../plugins/plugin-app-loader.js', () => ({
  refreshPluginApps: inventory.refresh,
  usePluginAppModules: (select: (state: { entries: PluginAppEntry[]; reconciled: boolean }) => unknown) =>
    select({ entries: inventory.entries, reconciled: inventory.ready }),
}));
vi.mock('../../modules/index.js', () => ({ useMergedModules: () => none }));
vi.mock('../../plugins/plugin-slots.js', () => ({
  listNavPanels: () => inventory.panels,
  listProjectTabs: () => none,
  projectTabView: (tab: { pluginId: string }) => tab.pluginId,
  subscribePluginSlots: () => () => {},
}));
vi.mock('../../plugins/plugin-nav-href.js', () => ({
  hrefForPluginNavPanel: (pluginId: string, path: string) => `/plugins/${pluginId}/${path}`,
  hrefForPluginProjectTab: (pluginId: string, projectId: string) => `/projects/${projectId}/${pluginId}`,
}));

const plugin = (id: string, props: Partial<PluginAppEntry> = {}): PluginAppEntry => ({
  id, name: id, description: '', icon: 'Blocks', enabled: true, status: 'running', provenance: 'direct', appUrl: null, ...props,
});
const panel = (pluginId: string, title: string, props = {}) => ({
  pluginId, id: 'panel', title, icon: 'Blocks', component: () => null, ...props,
});

afterEach(() => {
  cleanup();
  inventory.entries = [];
  inventory.panels = [];
  inventory.ready = true;
});

it('lists only openable pages missing from the current View', () => {
  const rows = pluginLauncherEntries([
    plugin('board'), plugin('cockpit'), plugin('tools'), plugin('unavailable-project-tab'),
    plugin('config', { hasSettings: true }),
    plugin('offline', { status: 'degraded' }), plugin('disabled', { enabled: false }), plugin('backend')
  ], [
    panel('board', 'Board'), panel('board', 'Duplicate'),
    panel('board', 'Reports', { id: 'reports' }),
    panel('cockpit', 'Cockpit', { placement: 'unlisted', experimental_workMode: {} }),
    panel('tools', 'Internal', { placement: 'unlisted' }), panel('disabled', 'Hidden'),
    panel('offline', 'Offline page'),
  ], [
    { pluginId: 'tools', id: 'tools', label: 'Tools', component: () => null },
    { pluginId: 'unavailable-project-tab', id: 'tab', label: 'Unavailable tab', component: () => null },
  ], [], ['/plugins/board/panel/overview?foo=1', '/plugins/cockpit/panels'], {
    id: 'project', tabAvailability: { tools: { available: true }, 'unavailable-project-tab': { available: false } },
  });

  expect(rows.map(({ title, href }) => [title, href])).toEqual([
    ['Cockpit', '/plugins/cockpit/panel'],
    ['Reports', '/plugins/board/reports'],
    ['Tools', '/projects/project/tools'],
  ]);
});

it('includes global module panels and Basic homes without a project and orders matching page titles by plugin', () => {
  const classic = { id: 'classic', title: 'Reports', icon: 'Blocks', panel: () => null };
  const broken = { ...classic, id: 'broken', loadError: 'Unavailable' };
  const rows = pluginLauncherEntries([
    plugin('classic'), plugin('home', { status: 'needs-configuration' }), plugin('settings'), plugin('broken'), plugin('commands')
  ], [panel('home', 'Reports', { placement: 'unlisted', experimental_basicHomeFor: 'engineering', path: 'reports' })], [], [
    classic, { ...classic, id: 'settings', placement: 'settings' }, broken, { ...classic, id: 'commands', panel: undefined }
  ], []);
  expect(rows.map(({ pluginName, href }) => [pluginName, href])).toEqual([
    ['classic', '/plugins/classic/panel'], ['home', '/plugins/home/reports']
  ]);
});

it('searches the available pages and opens the highlighted option from the keyboard', () => {
  inventory.entries = [plugin('board'), plugin('notes', { hasSettings: true }), plugin('agenda'), plugin('releases', { description: 'Release tickets' })];
  inventory.panels = [panel('board', 'Board'), panel('agenda', 'Agenda'), panel('releases', 'Releases')];
  const onOpen = vi.fn();
  const onClose = vi.fn();
  const button = document.body.appendChild(document.createElement('button'));
  const { unmount } = render(<PluginLauncher visibleHrefs={['/plugins/board/panel']} opener={button}
    onClose={onClose} onOpen={onOpen} />);
  const dialog = within(screen.getByRole('dialog', { name: 'Open plugin' }));
  const search = dialog.getByRole('combobox');
  expect(document.activeElement).toBe(search);
  expect(dialog.getAllByRole('option')).toHaveLength(2);
  expect(dialog.queryByRole('option', { name: /^Board|^notes/ })).toBeNull();
  fireEvent.change(search, { target: { value: 'release tickets' } });
  expect(dialog.getAllByRole('option')).toHaveLength(1);
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Releases' }));
  fireEvent.change(search, { target: { value: 'board' } });
  expect(dialog.getByRole('status').textContent).toBe('No plugins match your search.');
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Releases' }));
  fireEvent.keyDown(search, { key: 'ArrowUp' });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Agenda' }));
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(onClose).toHaveBeenCalled();
  unmount();
  expect(document.activeElement).toBe(button);
  button.remove();
});

it('shows inventory loading and failure, then lets a recovered inventory open with a click', async () => {
  inventory.ready = false;
  const onOpen = vi.fn();
  const props = { visibleHrefs: [], opener: document.body, onClose: vi.fn(), onOpen };
  const { rerender } = render(<PluginLauncher {...props} />);
  expect(screen.getByRole('status').textContent).toBe('Loading plugins…');
  await screen.findByText('Could not load installed plugins.');
  expect(inventory.refresh).toHaveBeenCalled();

  inventory.ready = true;
  rerender(<PluginLauncher {...props} />);
  expect(screen.getByRole('status').textContent).toBe('No plugins to open outside this View.');
  inventory.entries = [plugin('board'), plugin('off', { enabled: false })];
  inventory.panels = [panel('board', 'Board')];
  rerender(<PluginLauncher {...props} />);
  const option = screen.getByRole('option', { name: /^Board/ });
  fireEvent.mouseMove(option);
  expect(option.getAttribute('aria-selected')).toBe('true');
  fireEvent.click(option);
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ title: 'Board' }));
});
