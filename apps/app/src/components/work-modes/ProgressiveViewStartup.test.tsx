// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PluginAppEntry } from '@zana-ai/zcc-domain/product';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';
import { markBootLanding } from '../../lib/basic-ui.js';
import { currentWindowProfile, DEFAULT_VIEW, profileLocation, rememberProfileLocation, saveViewProfile } from '../../lib/view-profiles.js';
import { reconcilePluginApps, usePluginAppModules } from '../../plugins/plugin-app-loader.js';
import { PluginNavPanelHost } from '../../plugins/PluginNavPanelHost.js';
import { ProfileBinding } from './profile-binding.js';
import { useWorkModes } from './use-view-profiles.js';

vi.mock('../../views/thread-detail/PluginPanelHostLayout.js', () => ({
  PluginPanelHostLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>
}));

const app = (id: string): PluginAppEntry => ({
  id, name: id, enabled: true, status: 'running', description: '', icon: 'List', provenance: 'direct',
  appUrl: '/plugins/' + id + '/assets/app.js?v=1', generation: id + '-1'
});
const pending = (id: string): PluginAppEntry => ({ ...app(id), appUrl: null, generation: undefined, status: 'degraded', starting: true });
const importer = vi.fn(async (url: string) => {
  const id = url.split('/')[2]!;
  return { default: definePluginApp(registry => registry.slots.navPanel({
    id: 'board', title: id, icon: 'List', component: () => <input aria-label={id} />
  })) };
});
const publish = (rows: PluginAppEntry[]) => act(() => reconcilePluginApps(rows, { importer }));
function Probe({ basic }: { basic: boolean }) {
  const ready = usePluginAppModules(s => s.reconciled);
  const shell = useWorkModes(true, ready, basic);
  const location = useLocation();
  const navigate = useNavigate();
  return <ProfileBinding.Provider value={shell.binding}>
    <output data-testid="route">{location.pathname + location.search}</output>
    <button onClick={() => navigate('/plugins/quick/board')}>Other panel</button>
    <button onClick={() => navigate('/')}>New Chat</button>
    <PluginNavPanelHost />
  </ProfileBinding.Provider>;
}
function mount(basic: boolean, path = '/') {
  return render(<MemoryRouter initialEntries={[path]}><Probe basic={basic} /></MemoryRouter>);
}
const route = () => screen.getByTestId('route').textContent;
beforeEach(() => {
  markBootLanding(undefined); localStorage.clear(); sessionStorage.clear(); importer.mockClear();
  const home = 'panel:daily/board';
  saveViewProfile({ ...DEFAULT_VIEW, id: 'my-view', name: 'My view', home, basicHome: home,
    destinations: [...DEFAULT_VIEW.destinations, { id: home, visible: true, basic: true }] }, true);
});
afterEach(async () => { cleanup(); await reconcilePluginApps([]); markBootLanding(undefined); localStorage.clear(); sessionStorage.clear(); });

it.each([false, true])('preserves a slow startup View and opens it before unrelated work finishes (Basic %s)', async basic => {
  await publish([app('quick'), pending('daily'), pending('last')]);
  mount(basic);
  expect(usePluginAppModules.getState().reconciled).toBe(false);
  expect(route()).toBe('/');
  expect(currentWindowProfile()).toBe('my-view');
  expect(profileLocation('my-view')).toBeUndefined();
  expect(importer).toHaveBeenCalledOnce();
  await publish([app('quick'), app('daily'), pending('last')]);
  expect(route()).toBe('/plugins/daily/board');
  const panel = screen.getByRole('textbox', { name: 'daily' });
  fireEvent.change(panel, { target: { value: 'draft' } });
  expect(usePluginAppModules.getState().reconciled).toBe(false);
  await publish([app('quick'), app('daily'), app('last')]);
  expect(usePluginAppModules.getState().reconciled).toBe(true);
  expect(screen.getByRole('textbox', { name: 'daily' })).toBe(panel);
  expect((panel as HTMLInputElement).value).toBe('draft');
  expect(importer).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByText('New Chat'));
  expect(route()).toBe('/');
});

it('allows a click to open a ready panel without redirecting when the original Home arrives', async () => {
  await publish([app('quick'), pending('daily')]);
  mount(false);
  fireEvent.click(screen.getByText('Other panel'));
  const panel = screen.getByRole('textbox', { name: 'quick' });
  await publish([app('quick'), app('daily')]);
  expect(route()).toBe('/plugins/quick/board');
  expect(screen.getByRole('textbox', { name: 'quick' })).toBe(panel);
});

it('keeps a direct link and its query while the target plugin is still pending', async () => {
  await publish([app('quick'), pending('daily')]);
  const link = '/plugins/daily/board/report?range=week';
  mount(false, link);
  expect(route()).toBe(link);
  expect(profileLocation('my-view')).toBeUndefined();
  await publish([app('quick'), app('daily')]);
  expect(route()).toBe(link);
  expect(screen.getByRole('textbox', { name: 'daily' })).toBeTruthy();
});

it('never replaces a remembered destination with an earlier Home', async () => {
  rememberProfileLocation('my-view', '/plugins/quick/board');
  await publish([app('daily'), pending('quick')]);
  mount(false);
  expect(route()).toBe('/');
  expect(profileLocation('my-view')).toBe('/plugins/quick/board');
  await publish([app('daily'), app('quick')]);
  expect(route()).toBe('/plugins/quick/board');
});


it('only falls back to plugin setup when a missing Home is confirmed by the final snapshot', async () => {
  await publish([app('quick'), pending('daily')]);
  mount(false);
  expect(route()).toBe('/');
  await publish([app('quick')]);
  expect(route()).toContain('/extensions/plugins/');
  expect(route()).toContain('daily');
});
