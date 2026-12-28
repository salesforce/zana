// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useContext, type ComponentProps } from 'react';
import type { ApplicationTabs } from './components/ApplicationTabs.js';
import { OpenPluginLauncher, type PluginLauncher } from './components/plugins/PluginLauncher.js';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { useHelp } from './components/help/HelpProvider.js';
import { setBasicUiMode } from './lib/basic-ui.js';
import type { AppSurface } from './lib/app-surface.js';
import type { ShellPlatform } from './lib/shellChrome.js';

const fixtures = vi.hoisted(() => ({
  compact: false, unread: 0, drawer: vi.fn(),
  entries: [] as Array<{ id: string; availableVersion: string }>,
  modules: [] as Array<{ id: string; icon: string }>,
  nav: 'home', reconciled: true, pluginPanelPath: null as string | null,
  chrome: { surface: 'desktop' as AppSurface, platform: 'linux' as ShellPlatform },
  pluginChanged: null as null | ((entries: unknown[]) => void),
  navigateFromMain: null as null | ((path: string) => void),
  menuEvent: null as null | ((event: string) => void),
  recoverCatalogs: vi.fn(), recoverStale: vi.fn(), recoverAfterWake: vi.fn(), offWake: vi.fn(),
  onWake: null as null | (() => void), reconcilePlugins: vi.fn().mockResolvedValue(undefined),
  unsubscribePlugins: vi.fn(), descriptors: [] as unknown[]
}));
vi.mock('./hooks/useHarnessDescriptors.js', () => ({ useHarnessDescriptors: () => fixtures.descriptors }));
vi.mock('./lib/product-client.js', () => ({ product: new Proxy({}, { get: (_target, surface) => new Proxy({}, {
  get: (_target, method) => String(surface) === 'pluginApps' && String(method) === 'onChanged' ? (callback: (entries: unknown[]) => void) => {
    fixtures.pluginChanged = callback;
    return fixtures.unsubscribePlugins;
  } : String(surface) === 'terminals' && String(method) === 'onWake' ? (callback: () => void) => {
    fixtures.onWake = callback;
    return fixtures.offWake;
  } : String(surface) === 'app' && String(method) === 'onMenuEvent' ? (callback: (event: string) => void) => {
    fixtures.menuEvent = callback;
    return () => {};
  } : String(surface) === 'windows' && String(method) === 'onNavigate' ? (callback: (path: string) => void) => {
    fixtures.navigateFromMain = callback;
    return () => {};
  } : String(method).startsWith('on') ? () => () => {} : async () => []
}) }) }));
vi.mock('./components/thread/pickers/thread-model-catalog.js', async importOriginal => ({
  ...await importOriginal<object>(), recoverUnavailableModelCatalogs: fixtures.recoverCatalogs,
  recoverStaleModelCatalogs: fixtures.recoverStale, recoverModelCatalogsAfterWake: fixtures.recoverAfterWake
}));
vi.mock('./store.js', async importOriginal => ({ ...await importOriginal<object>(),
  useUnreadInboxCount: () => fixtures.unread, installInboxCrossWindowSync: () => () => {}
}));
vi.mock('./hooks/useRouteSync.js', () => ({ useRouteSync: () => {} }));
vi.mock('./hooks/useRouteState.js', () => ({ useRouteState: () => ({ nav: fixtures.nav, focusedProjectId: null, pluginPanelPath: fixtures.pluginPanelPath }) }));
vi.mock('./hooks/useShellChromeState.js', () => ({ useShellChromeState: () => fixtures.chrome }));
vi.mock('./hooks/useCompactLayout.js', () => ({ useCompactLayout: () => fixtures.compact }));
vi.mock('./hooks/useAgentCards.js', () => ({ useFavoriteCount: () => 0 }));
vi.mock('./lib/product-ws.js', () => ({ waitForProductWsOpen: async () => {}, subscribeProductWs: () => () => {}, subscribeProductReconnect: () => () => {} }));
vi.mock('./shortcuts.js', () => ({ installShortcuts: () => () => {} }));
vi.mock('./stores/agent-board-moves.js', () => ({ installAgentBoardMoves: () => () => {} }));
vi.mock('./components/thread/secondary-panel/useThreadOpenFileSignal.js', () => ({ installThreadOpenFileSignals: () => () => {} }));
vi.mock('./components/thread/secondary-panel/useThreadOpenTerminalSignal.js', () => ({ useCliAgentTerminalSignal: () => {} }));
vi.mock('./components/ThreadModal.js', () => ({ ThreadModal: () => <div data-testid="thread-modal-shell" /> }));
vi.mock('./modules/index.js', () => ({ useMergedModules: () => fixtures.modules }));
vi.mock('./modules/loader.js', () => ({ initExtensionModules: async () => {}, reconcileExtensionModules: async () => {} }));
vi.mock('./plugins/plugin-app-loader.js', () => ({
  initPluginApps: async () => {},
  reconcilePluginApps: fixtures.reconcilePlugins,
  usePluginAppModules: (select: (snapshot: { reconciled: boolean; entries: typeof fixtures.entries }) => unknown) =>
    select({ reconciled: fixtures.reconciled, entries: fixtures.entries })
}));
vi.mock('./components/MobileShellChrome.js', () => ({
  useMobileNavigation: () => ({ isCompact: fixtures.compact, drawerOpen: true, setDrawerOpen: fixtures.drawer }),
  MobileShellReporter: () => null,
  MobileNavDrawer: ({ children, shortcuts, headerStart, enabled }: any) => <>{children}{enabled && <>{headerStart}{shortcuts}</>}</>
}));
vi.mock('./components/plugins/PluginLauncher.js', async importOriginal => ({
  ...await importOriginal<typeof import('./components/plugins/PluginLauncher.js')>(),
  PluginLauncher: ({ onOpen, onClose }: ComponentProps<typeof PluginLauncher>) => <div role="dialog" aria-label="Open plugin">
    <button onClick={() => onOpen({ title: 'Reports', pluginName: 'Example', description: '', icon: 'Blocks', href: '/plugins/example/reports' })}>Reports</button>
    <button onClick={onClose}>Cancel</button>
  </div>
}));
vi.mock('./components/Sidebar.js', () => ({ useSidebarItems: () => ({ items: [], collapsed: false }), Sidebar: () => {
  const help = useHelp(), navigate = useNavigate(), location = useLocation();
  const openPlugin = useContext(OpenPluginLauncher);
  return <><button onClick={event => openPlugin?.(event.currentTarget, [])}>Open plugin</button><button onClick={() => help.explore('sidebar')}>Explore project navigation</button>
    <output data-testid="location">{location.pathname + location.search}</output>
    <output data-testid="active-hint">{help.activeSurface}</output>
    <button onClick={() => navigate('/?tab=next')}>Change page query</button></>;
} }));

// Keep the shell and its HelpProvider real while unrelated panels and modal
// hosts are absent. Their effects and full IPC behavior have Electron coverage.
const emptyComponents: Record<string, string[]> = {
  './components/SessionMoveDialog.js': ['SessionMoveDialog'],
  './components/history/HistoryPage.js': ['HistoryPage'],
  './components/MobileAgentNavigation.js': ['MobileAgentNavigation'],
  './components/SidebarTriggerOverlay.js': ['SidebarTriggerOverlay'],
  './components/MobileSettingsBack.js': ['MobileSettingsBack'],
  './components/GlobalAgentLauncher.js': ['GlobalAgentLauncher'],
  './components/listpane/SettingsPane.js': ['SettingsPane'],
  './components/listpane/ExtensionsPane.js': ['ExtensionsPane'],
  '@/views/project/ProjectView': ['ProjectView'],
  './components/TerminalSurface.js': ['TerminalSurface'],
  '@/views/SplitWorkspaceRoute': ['SplitWorkspaceRoute'],
  './components/ProjectScopedNav.js': ['ProjectScopedNav'],
  '@/views/settings/SettingsView': ['SettingsView'],
  '@/views/settings/PluginSettingsView': ['PluginSettingsView'],
  '@/views/extensions/ExtensionsView': ['ExtensionsView'],
  '@/views/follow-ups/FollowUpsView': ['FollowUpsView'],
  '@/views/suggestions/SuggestionsView': ['SuggestionsView'],
  '@/views/project/GoalsPanel': ['GoalsPanel'],
  './components/SetupChecklist.js': ['SetupChecklistHost'],
  './plugins/PluginContentScriptsHost.js': ['PluginContentScriptsHost'],
  './plugins/PluginThemesHost.js': ['PluginThemesHost'],
  './modules/ModulePanelHost.js': ['ModulePanelHost'],
  './modules/ModuleBackgroundHost.js': ['ModuleBackgroundHost'],
  ...Object.fromEntries(['CommandPalette', 'QuickOpen', 'ResumePicker', 'SearchPanel',
    'AgentTerminalModal', 'FavoriteAgentsDrawer', 'NotificationsDrawer', 'HostInstallDrawer',
    'Walkthrough', 'Toaster', 'PendingLaunches', 'HostDialogs', 'UpdateBanner', 'SponsorNudge',
    'WhatsNewModal', 'ExtensionConsent', 'HashNavigationScroll'].map(name => [`./components/${name}.js`, [name]]))
};
let App: typeof import('./App.js')['App'];
let store: typeof import('./store.js');
beforeAll(async () => {
  for (const [path, names] of Object.entries(emptyComponents)) {
    vi.doMock(path, () => Object.fromEntries(names.map(name => [name, ({ children }: any) => <>{children}</>])));
  }
  vi.doMock('./components/ApplicationTabs.js', () => ({ ApplicationTabs: ({ project, profileId, profileHome, leading }: ComponentProps<typeof ApplicationTabs>) => <div data-testid="thread-tabs-shell" data-profile={profileId} data-home={profileHome}>{leading}{project?.name}</div> }));
  vi.doMock('./components/ShortcutsHelp.js', () => ({
    ShortcutsHelp: ({ ctrlVPasteEnabled }: { ctrlVPasteEnabled?: boolean }) => <div data-testid="shortcuts-help">{String(ctrlVPasteEnabled)}</div>
  }));
  store = await import('./store.js');
  store.useData.setState({ init: vi.fn().mockResolvedValue(undefined), projects: [], terminals: {} });
  App = (await import('./App.js')).App;
});
afterEach(() => {
  cleanup(); localStorage.clear(); fixtures.drawer.mockClear();
  setBasicUiMode('advanced'); sessionStorage.clear();
  fixtures.pluginChanged = null;
  fixtures.entries = [];
  fixtures.recoverCatalogs.mockClear(); fixtures.recoverStale.mockClear(); fixtures.recoverAfterWake.mockClear(); fixtures.offWake.mockClear(); fixtures.reconcilePlugins.mockClear(); fixtures.unsubscribePlugins.mockClear();
});

it.each([
  ['desktop', 'macos', true],
  ['desktop', 'windows', false],
  ['web', 'macos', false],
  ['mobile', 'macos', false]
] as const)('renders the Glass Mode preference on %s/%s only when supported', (surface, platform, supported) => {
  const chrome = fixtures.chrome;
  const { glassModeEnabled } = store.useData.getState();
  fixtures.chrome = { surface, platform };
  store.useData.setState({ glassModeEnabled: false });
  try {
    const { container } = render(<MemoryRouter><App /></MemoryRouter>);
    const shell = container.querySelector('.app-shell')!;
    expect(shell.getAttribute('data-glass-mode')).toBe('false');
    act(() => store.useData.setState({ glassModeEnabled: true }));
    expect(shell.getAttribute('data-glass-mode')).toBe(String(supported));
  } finally {
    cleanup();
    fixtures.chrome = chrome;
    store.useData.setState({ glassModeEnabled });
  }
});

it('switches to Basic and collapses its sidebar without changing the Advanced rail', () => {
  fixtures.compact = false;
  const original = store.useUi.getState();
  store.useUi.setState({ sidebarMode: 'rail', sidebarCollapsed: false });
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  const shell = () => view.container.querySelector('.app-shell')!;
  try {
    expect(shell().classList.contains('sidebar-is-rail')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'More controls' }));
    fireEvent.click(screen.getByRole('button', { name: 'Basic view' }));
    expect(shell().getAttribute('data-ui-mode')).toBe('basic');
    expect(shell().classList.contains('sidebar-is-rail')).toBe(false);
    const sidebar = screen.getByTestId('basic-ui-sidebar');
    expect(sidebar.hidden).toBe(false);
    expect(view.container.querySelector('.shell-main')!.hasAttribute('inert')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(sidebar.hidden).toBe(true);
    expect(shell().classList.contains('sidebar-is-collapsed')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(sidebar.hidden).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'More controls' }));
    fireEvent.click(screen.getByRole('button', { name: 'Advanced view' }));
    expect(shell().getAttribute('data-ui-mode')).toBe('advanced');
    expect(shell().classList.contains('sidebar-is-rail')).toBe(true);
    expect(store.useUi.getState().sidebarMode).toBe('rail');
  } finally {
    view.unmount();
    store.useUi.setState(original);
  }
});

it('opens Settings in Advanced without a separate Basic footer link for pending updates', () => {
  fixtures.compact = false;
  fixtures.nav = 'home';
  fixtures.entries = [{ id: 'calendar', availableVersion: '1.2.0' }];
  setBasicUiMode('basic');
  function RouteProbe() {
    const navigate = useNavigate();
    return <><output data-testid="updates-route">{useLocation().pathname}</output>
      <button onClick={() => navigate('/settings/notifications')}>Test another section</button>
      <button onClick={() => navigate('/')}>Test return</button></>;
  }
  const view = render(<MemoryRouter><App /><RouteProbe /></MemoryRouter>);
  const sidebar = within(screen.getByTestId('basic-ui-sidebar'));
  expect(sidebar.queryByRole('link', { name: '1 update available' })).toBeNull();
  fireEvent.click(sidebar.getByRole('link', { name: 'Settings' }));
  expect(screen.getByTestId('updates-route').textContent).toBe('/settings');
  fireEvent.click(screen.getByText('Test another section'));
  expect(view.container.querySelector('.app-shell')!.getAttribute('data-ui-mode')).toBe('advanced');
  fireEvent.click(screen.getByText('Test return'));
  expect(view.container.querySelector('.app-shell')!.getAttribute('data-ui-mode')).toBe('basic');
});

it('opens New chat when switching to Basic from Settings', () => {
  fixtures.compact = false; fixtures.nav = 'settings';
  function RouteProbe() { return <output data-testid="basic-handoff-route">{useLocation().pathname}</output>; }
  const view = render(<MemoryRouter initialEntries={['/settings']}><App /><RouteProbe /></MemoryRouter>);
  try {
    fireEvent.click(screen.getByRole('button', { name: 'More controls' }));
    fireEvent.click(screen.getByRole('button', { name: 'Basic view' }));
    expect(screen.queryByTestId('basic-ui-unsupported')).toBeNull();
    expect(view.container.querySelector('.shell-main')!.hasAttribute('inert')).toBe(false);
    expect(screen.getByTestId('basic-handoff-route').textContent).toBe('/');
  } finally {
    view.unmount(); fixtures.nav = 'home';
  }
});

it('uses the compact drawer controls and closes it when Basic starts a chat', () => {
  fixtures.compact = true;
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  try {
    expect(screen.queryByRole('button', { name: 'Basic view' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Interface view Advanced' }));
    fireEvent.click(screen.getByRole('button', { name: 'Basic', exact: true }));
    expect(fixtures.drawer).toHaveBeenCalledWith(false);
    fixtures.drawer.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Open conversations' }));
    expect(fixtures.drawer).toHaveBeenCalledWith(false);
    fixtures.drawer.mockClear();
    fireEvent.click(screen.getByRole('link', { name: 'New chat' }));
    expect(fixtures.drawer).toHaveBeenCalledWith(false);
  } finally {
    view.unmount(); fixtures.compact = false;
  }
});

it('keeps a project focus until the project list has loaded, then drops a removed one', () => {
  const original = store.useUi.getState();
  store.useData.setState({ projects: [], configLoaded: false });
  store.useUi.setState({ focusedProjectId: 'p-removed' });
  try {
    render(<MemoryRouter><App /></MemoryRouter>);
    expect(store.useUi.getState().focusedProjectId).toBe('p-removed');
    act(() => store.useData.setState({ configLoaded: true }));
    expect(store.useUi.getState().focusedProjectId).toBeNull();
  } finally {
    store.useUi.setState({ focusedProjectId: original.focusedProjectId, nav: original.nav });
    store.useData.setState({ configLoaded: false });
  }
});

it('switches titlebar navigation live and retains compact chrome', () => {
  fixtures.compact = false;
  store.useData.setState({ threadTabsEnabled: true });
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  expect(screen.getByTestId('thread-tabs-shell')).toBeTruthy();
  act(() => store.useData.setState({ threadTabsEnabled: false }));
  expect(screen.queryByTestId('thread-tabs-shell')).toBeNull();
  act(() => store.useData.setState({ threadTabsEnabled: true }));
  expect(screen.getByTestId('thread-tabs-shell')).toBeTruthy();
  fixtures.compact = true;
  view.rerender(<MemoryRouter><App /></MemoryRouter>);
  expect(screen.queryByTestId('thread-tabs-shell')).toBeNull();
  fixtures.compact = false;
});

it('passes the focused project to the tab bar only while its project rail is showing', () => {
  const originalData = store.useData.getState();
  const originalUi = store.useUi.getState();
  fixtures.nav = 'projects';
  store.useData.setState({ threadTabsEnabled: true, projects: [{ id: 'p-heading', name: 'Project heading', path: '/tmp/project-heading', createdAt: 0, lastActiveAt: 0 }] });
  store.useUi.setState({ focusedProjectId: 'p-heading' });
  try {
    const view = render(<MemoryRouter><App /></MemoryRouter>);
    expect(screen.getByTestId('thread-tabs-shell').textContent).toContain('Project heading');
    act(() => store.useData.setState({ projects: [{ ...store.useData.getState().projects[0]!, name: 'Renamed project heading' }] }));
    expect(screen.getByTestId('thread-tabs-shell').textContent).toContain('Renamed project heading');
    fixtures.nav = 'agents';
    view.rerender(<MemoryRouter><App /></MemoryRouter>);
    expect(screen.getByTestId('thread-tabs-shell').textContent).not.toContain('Renamed project heading');
  } finally {
    fixtures.nav = 'home';
    store.useData.setState({ projects: originalData.projects, threadTabsEnabled: originalData.threadTabsEnabled });
    store.useUi.setState({ focusedProjectId: originalUi.focusedProjectId });
  }
});

it('always applies the inset workspace design on desktop and retains compact chrome', () => {
  fixtures.compact = false;
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  const shell = () => view.container.querySelector('.app-shell')!;
  try {
    expect(shell().classList.contains('shell-inset')).toBe(true);
    fixtures.compact = true;
    view.rerender(<MemoryRouter><App /></MemoryRouter>);
    expect(shell().classList.contains('shell-inset')).toBe(false);
    fixtures.compact = false;
    view.rerender(<MemoryRouter><App /></MemoryRouter>);
    expect(shell().classList.contains('shell-inset')).toBe(true);
  } finally {
    fixtures.compact = false;
    view.unmount();
  }
});

it('keeps the tab strip for a plugin tab while thread tabs are disabled, and drops it with the last plugin tab', async () => {
  fixtures.compact = false;
  const { useApplicationTabs } = await import('./lib/application-tabs.js');
  const original = useApplicationTabs.getState();
  store.useData.setState({ threadTabsEnabled: false });
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  try {
    expect(screen.queryByTestId('thread-tabs-shell')).toBeNull();
    act(() => useApplicationTabs.setState({ open: [{ kind: 'plugin', pluginId: 'test-plugin', pageId: 'docs', itemKey: 'one', title: 'One', projectId: 'p' }] }));
    expect(screen.getByTestId('thread-tabs-shell')).toBeTruthy();
    act(() => useApplicationTabs.setState({ open: [] }));
    expect(screen.queryByTestId('thread-tabs-shell')).toBeNull();
  } finally {
    view.unmount();
    useApplicationTabs.setState({ open: original.open });
    store.useData.setState({ threadTabsEnabled: true });
  }
});

it('in a project-scoped window, only that project\'s plugin tabs keep the tab strip', async () => {
  fixtures.compact = false;
  const { useApplicationTabs } = await import('./lib/application-tabs.js');
  const scope = await import('./lib/windowScope.js');
  const spy = vi.spyOn(scope, 'getScopedProjectId').mockReturnValue('p');
  const original = useApplicationTabs.getState();
  store.useData.setState({ threadTabsEnabled: false });
  const tab = (projectId: string) => ({ kind: 'plugin' as const, pluginId: 'test-plugin', pageId: 'docs', itemKey: 'one', title: 'One', projectId });
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  try {
    act(() => useApplicationTabs.setState({ open: [tab('other')] }));
    expect(screen.queryByTestId('thread-tabs-shell')).toBeNull();
    act(() => useApplicationTabs.setState({ open: [tab('other'), tab('p')] }));
    expect(screen.getByTestId('thread-tabs-shell')).toBeTruthy();
  } finally {
    view.unmount();
    spy.mockRestore();
    useApplicationTabs.setState({ open: original.open });
    store.useData.setState({ threadTabsEnabled: true });
  }
});

it('promotes an existing thread inspector when thread tabs are enabled', async () => {
  fixtures.compact = false;
  const original = store.useUi.getState();
  store.useData.setState({ threadTabsEnabled: false, classicSessionViewEnabled: false });
  store.useUi.setState({ nav: 'agents', focusedProjectId: null, threadModal: { threadId: 'tabs-probe' } });
  const view = render(<MemoryRouter initialEntries={['/agents']}><App /></MemoryRouter>);
  try {
    expect(screen.getByTestId('thread-modal-shell')).toBeTruthy();
    await act(async () => store.useData.setState({ threadTabsEnabled: true }));
    expect(screen.queryByTestId('thread-modal-shell')).toBeNull();
    expect(store.useUi.getState().threadModal).toBeNull();
    expect(screen.getByTestId('location').textContent).toBe('/threads/tabs-probe');
  } finally {
    view.unmount();
    store.useUi.setState(original);
    store.useData.setState({ threadTabsEnabled: true });
  }
});

it('retries unavailable model catalogs on plugin changes and ignores late pushes after unmount', async () => {
  fixtures.compact = false; fixtures.unread = 0;
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  const notify = fixtures.pluginChanged!;
  expect(notify).toBeTypeOf('function');
  const entries = [{ id: 'reconnected-provider' }];
  await act(async () => { notify(entries); });
  expect(fixtures.recoverCatalogs).toHaveBeenCalledOnce();
  expect(fixtures.reconcilePlugins).toHaveBeenCalledWith(entries);
  view.unmount();
  expect(fixtures.unsubscribePlugins).toHaveBeenCalled();
  await act(async () => { notify([]); });
  expect(fixtures.recoverCatalogs).toHaveBeenCalledOnce();
  expect(fixtures.reconcilePlugins).toHaveBeenCalledOnce();
});

it('native menu items reach the same store actions as their shortcuts', async () => {
  const actions = { toggleSettings: vi.fn(), toggleInbox: vi.fn(), setNav: vi.fn(), setPaletteOpen: vi.fn(), setShortcutsOpen: vi.fn() };
  const original = store.useUi.getState();
  store.useUi.setState({ ...actions, selectedProjectId: null, nav: 'home', reconciled: true, pluginPanelPath: null as string | null, shortcutsOpen: false });
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  try {
    act(() => {
      for (const event of ['app:openSettings', 'app:toggleInbox', 'app:openPalette', 'app:openShortcuts',
        'app:toggleProjectView', 'app:openHome', 'app:newClaudeTab', 'app:reopenTab', 'app:closeTab']) fixtures.menuEvent!(event);
    });
    // Settings… shares ⌘,'s toggle, so drilled in it opens Project settings too.
    expect(actions.toggleSettings).toHaveBeenCalledOnce();
    // Toggle Inbox shares ⌘I's toggle, so it returns to the previous view too.
    expect(actions.toggleInbox).toHaveBeenCalledOnce();
    expect(actions.setNav).not.toHaveBeenCalledWith('inbox');
    expect(actions.setNav).toHaveBeenCalledWith('home');
    expect(actions.setPaletteOpen).toHaveBeenCalledWith(true);
    expect(actions.setShortcutsOpen).toHaveBeenCalledWith(true);
  } finally {
    view.unmount();
    store.useUi.setState(original);
  }
});

it('refreshes visible Git consumers on focus and releases the focus listener', () => {
  const previous = store.useData.getState().refreshVisibleGitStatus;
  const refreshVisibleGitStatus = vi.fn();
  store.useData.setState({ refreshVisibleGitStatus });
  try {
    const view = render(<MemoryRouter><App /></MemoryRouter>);
    window.dispatchEvent(new Event('focus'));
    expect(refreshVisibleGitStatus).toHaveBeenCalledOnce();
    view.unmount();
    window.dispatchEvent(new Event('focus'));
    expect(refreshVisibleGitStatus).toHaveBeenCalledOnce();
  } finally {
    store.useData.setState({ refreshVisibleGitStatus: previous });
  }
});

it('recovers model catalogs when the window becomes visible or the machine wakes', async () => {
  fixtures.compact = false; fixtures.unread = 0;
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  try {
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fixtures.recoverStale).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fixtures.recoverStale).toHaveBeenCalledOnce();
    expect(fixtures.onWake).toBe(fixtures.recoverAfterWake);
    view.unmount();
    expect(fixtures.offWake).toHaveBeenCalledOnce();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fixtures.recoverStale).toHaveBeenCalledOnce();
  } finally {
    visibility.mockRestore();
  }
});

it('passes the live "Ctrl+V pastes" setting to the shortcuts help', () => {
  fixtures.compact = false; fixtures.unread = 0;
  store.useUi.setState({ shortcutsOpen: true });
  store.useData.setState({ terminalCtrlVPasteEnabled: false });
  try {
    render(<MemoryRouter><App /></MemoryRouter>);
    expect(screen.getByTestId('shortcuts-help').textContent).toBe('false');
    act(() => { store.useData.setState({ terminalCtrlVPasteEnabled: true }); });
    expect(screen.getByTestId('shortcuts-help').textContent).toBe('true');
  } finally {
    store.useUi.setState({ shortcutsOpen: false });
  }
});

it('follows links that a plugin view window routes to the main window', async () => {
  fixtures.compact = false; fixtures.unread = 0;
  render(<MemoryRouter><App /></MemoryRouter>);
  await act(async () => { fixtures.navigateFromMain!('/settings?tab=plugins'); });
  expect(screen.getByTestId('location').textContent).toBe('/settings?tab=plugins');
});

it('shares Help between the titlebar and navigation and clears exploration on query navigation', () => {
  fixtures.compact = false; fixtures.unread = 0;
  render(<MemoryRouter><App /></MemoryRouter>);
  const toggle = screen.getByTestId('titlebar-help-toggle');
  expect(toggle.className).toContain('is-active');
  fireEvent.click(screen.getByText('Explore project navigation'));
  expect(screen.getByTestId('active-hint').textContent).toBe('sidebar');
  fireEvent.click(screen.getByText('Change page query'));
  expect(screen.getByTestId('active-hint').textContent).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'More controls' }));
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('switch', { name: /Page hints/ }));
  expect(toggle.className).not.toContain('is-active');
  expect(screen.queryByTestId('mobile-help-toggle')).toBeNull();
});
it('offers tutorial discovery only after configuration and onboarding finish on a full-size window', async () => {
  const { useOnboarding } = await import('./components/onboarding/onboarding-store.js');
  const onboarding = useOnboarding.getState();
  const configLoaded = store.useData.getState().configLoaded;
  fixtures.compact = false;
  store.useData.setState({ configLoaded: false });
  useOnboarding.setState({ loaded: true, open: true });
  const view = render(<MemoryRouter><App /></MemoryRouter>);
  try {
    expect(screen.queryByRole('region', { name: 'Discover video tutorials' })).toBeNull();
    act(() => { store.useData.setState({ configLoaded: true }); });
    expect(screen.queryByRole('region', { name: 'Discover video tutorials' })).toBeNull();
    act(() => { useOnboarding.setState({ open: false }); });
    await screen.findByRole('region', { name: 'Discover video tutorials' });
    fixtures.compact = true;
    view.rerender(<MemoryRouter><App /></MemoryRouter>);
    expect(screen.queryByRole('region', { name: 'Discover video tutorials' })).toBeNull();
  } finally {
    view.unmount(); fixtures.compact = false;
    useOnboarding.setState(onboarding); store.useData.setState({ configLoaded });
  }
});
it.each([0, 2, 105])('shares the mobile Help state and closes navigation for %s unread notifications', unread => {
  fixtures.compact = true; fixtures.unread = unread;
  const notifications = vi.fn(); store.useUi.setState({ toggleNotificationsDrawer: notifications });
  render(<MemoryRouter><App /></MemoryRouter>);
  fireEvent.click(screen.getByTestId('mobile-help-toggle'));
  expect(screen.queryByTestId('titlebar-help-toggle')).toBeNull();
  const drawerButton = screen.getAllByRole('button', { name: unread ? `Notifications — ${unread} unread` : 'Notifications' }).find(button => button.textContent?.includes('Notifications'))!;
  fireEvent.click(drawerButton);
  expect(fixtures.drawer).toHaveBeenCalledWith(false);
  expect(notifications).toHaveBeenCalledOnce();
  if (unread) expect(drawerButton.textContent).toContain(unread > 99 ? '99+' : String(unread));
});
it('opens the video library from mobile navigation and closes the drawer', async () => {
  fixtures.compact = true; fixtures.unread = 0;
  const { useHelpVideos } = await import('./components/help/help-videos-store.js');
  render(<MemoryRouter><App /></MemoryRouter>);
  fireEvent.click(screen.getByTestId('mobile-help-videos'));
  expect(fixtures.drawer).toHaveBeenCalledWith(false);
  expect(useHelpVideos.getState().openId).toBe('guided-start');
  act(() => useHelpVideos.getState().close());
});

it.each([
  ['/settings/plugins/sample', '/settings/plugins/sample'],
  ['/extensions/plugins/sample?view=installed&setting=token#plugin-configure', '/settings/plugins/sample?setting=token&area=configuration'],
  ['/extensions/plugins/sample?view=installed&setup=connect#plugin-configure', '/settings/plugins/sample?setup=connect&area=plugin'],
  ['/extensions/plugins/sample?view=installed', '/extensions/plugins/sample?view=installed']
])('routes plugin settings and preserves management URLs: %s', async (url, expected) => {
  fixtures.nav = 'home'; fixtures.compact = false;
  render(<MemoryRouter initialEntries={[url]}><App /></MemoryRouter>);
  expect((await screen.findByTestId('location')).textContent).toBe(expected);
});

it('reflects the sidebar mode on the shell and forces rail expanded on Settings', async () => {
  fixtures.compact = false;
  const shell = () => document.querySelector('.app-shell')!;
  const mount = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
  try {
    store.useUi.setState({ sidebarMode: 'hidden', sidebarCollapsed: true });
    let view = mount('/');
    expect(shell().className).toContain('sidebar-is-collapsed');
    expect(shell().className).not.toContain('sidebar-is-rail');
    view.unmount();

    store.useUi.setState({ sidebarMode: 'rail', sidebarCollapsed: false });
    view = mount('/');
    expect(shell().className).toContain('sidebar-is-rail');
    expect(shell().className).not.toContain('sidebar-is-collapsed');
    view.unmount();

    fixtures.nav = 'settings';
    view = mount('/settings');
    expect(shell().className).toContain('shell-rail-settings');
    expect(shell().className).not.toContain('sidebar-is-rail');
    expect(store.useUi.getState().sidebarMode).toBe('rail'); // override is not persisted
    view.unmount();
  } finally {
    fixtures.nav = 'home';
    store.useUi.setState({ sidebarMode: 'expanded', sidebarCollapsed: false });
  }
});

it('renders the project-scoped rail in a project window and when a project is focused', async () => {
  fixtures.compact = false;
  const scope = await import('./lib/windowScope.js');
  const project = { id: 'p-rail', name: 'Rail project', path: '/tmp/rail-project', createdAt: 0, lastActiveAt: 0 };
  store.useData.setState({ projects: [project] });
  store.useUi.setState({ sidebarMode: 'rail', sidebarCollapsed: false });
  const spy = vi.spyOn(scope, 'getScopedProjectId').mockReturnValue('p-rail');
  try {
    // Scoped window: the project rail shows with the rail class.
    let view = render(<MemoryRouter><App /></MemoryRouter>);
    expect(document.querySelector('.app-shell')!.className).toContain('sidebar-is-rail');
    view.unmount();

    // Main window drilled into a project on a focus-rail destination.
    spy.mockReturnValue(null);
    fixtures.nav = 'projects';
    store.useUi.setState({ focusedProjectId: 'p-rail' });
    view = render(<MemoryRouter><App /></MemoryRouter>);
    expect(document.querySelector('.app-shell')!.className).toContain('sidebar-is-rail');
    view.unmount();
  } finally {
    spy.mockRestore();
    fixtures.nav = 'home';
    store.useData.setState({ projects: [] });
    store.useUi.setState({ sidebarMode: 'expanded', sidebarCollapsed: false, focusedProjectId: null });
  }
});

it('switches the tab strip and sidebar to the selected view and opens setup for a missing contributor', async () => {
  const previous = store.useData.getState();
  store.useData.setState({ threadTabsEnabled: true });
  localStorage.setItem('zcc.view-profiles.v1/salesforce/support', JSON.stringify({
    name: 'Support', provider: 'salesforce/support', home: 'queue', destinations: [{ id: 'queue', visible: true }], showContext: true,
  }));
  try {
    const ui = render(<MemoryRouter initialEntries={['/agents']}><App /></MemoryRouter>);
    const tabs = screen.getByTestId('thread-tabs-shell');
    const picker = within(tabs).getByLabelText('View: Default');
    fireEvent.click(picker);
    fireEvent.click(within(tabs).getByRole('button', { name: 'Support', exact: true }));
    await screen.findByRole('heading', { name: 'Set up Support' });
    expect(tabs.getAttribute('data-profile')).toBe('salesforce/support');
    expect(tabs.getAttribute('data-home')).toContain('profileSetup');
    expect(screen.getByRole('navigation', { name: 'Support navigation' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Default' }));
    expect(within(tabs).getByLabelText('View: Default')).toBeTruthy();
    ui.unmount();
  } finally { cleanup(); store.useData.setState(previous); }
});

it.each(['advanced', 'basic'] as const)('opens a plugin page in a temporary tab from %s', async mode => {
  const { useApplicationTabs } = await import('./lib/application-tabs.js');
  const previous = useApplicationTabs.getState();
  useApplicationTabs.setState({ open: [] });
  setBasicUiMode(mode);
  function CurrentPath() { return <output aria-label="Current page">{useLocation().pathname}</output>; }
  try {
    render(<MemoryRouter><App /><CurrentPath /></MemoryRouter>);
    const open = () => fireEvent.click(screen.getByRole('button', { name: 'Open plugin', exact: true }));
    open();
    const dialog = () => within(screen.getByRole('dialog', { name: 'Open plugin' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Open plugin' })).toBeNull();
    expect(screen.getByLabelText('Current page').textContent).toBe('/');
    open();
    fireEvent.click(dialog().getByRole('button', { name: 'Reports' }));
    await waitFor(() => expect(screen.getByLabelText('Current page').textContent).toBe('/plugins/example/reports'));
    open();
    fireEvent.click(dialog().getByRole('button', { name: 'Reports' }));
    expect(useApplicationTabs.getState().open).toEqual([expect.objectContaining({ kind: 'plugin-page', href: '/plugins/example/reports' })]);
    expect(document.querySelector('.app-shell')?.getAttribute('data-ui-mode')).toBe(mode);
    expect(fixtures.drawer).toHaveBeenCalledWith(false);
  } finally {
    cleanup();
    useApplicationTabs.setState(previous);
  }
});

it.each(['advanced', 'basic'] as const)('offers customization from the compact %s view picker and closes navigation while editing', async mode => {
  const previous = store.useData.getState();
  fixtures.compact = true;
  setBasicUiMode(mode);
  store.useData.setState({ threadTabsEnabled: false });
  try {
    const { container } = render(<MemoryRouter><App /></MemoryRouter>);
    expect(within(container.querySelector<HTMLElement>('.titlebar')!).queryByLabelText('View: Default')).toBeNull();
    fireEvent.click(screen.getByLabelText('View: Default'));
    fireEvent.click(screen.getByRole('button', { name: 'Customize view', exact: true }));
    const editor = await screen.findByRole('region', { name: 'Customize view' });
    expect(fixtures.drawer).toHaveBeenCalledWith(false);
    fireEvent.click(within(editor).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: 'Customize view' })).toBeNull();
  } finally { cleanup(); fixtures.compact = false; store.useData.setState(previous); }
});

it.each([false, true])('keeps the desktop View picker in the title bar in both modes with thread tabs enabled=%s', threadTabsEnabled => {
  const previous = store.useData.getState();
  store.useData.setState({ threadTabsEnabled });
  try {
    const { container } = render(<MemoryRouter><App /></MemoryRouter>);
    const titlebar = within(container.querySelector<HTMLElement>('.titlebar')!);
    expect(titlebar.getByLabelText('View: Default')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More controls' }));
    fireEvent.click(screen.getByRole('button', { name: 'Basic view' }));
    const sidebar = screen.getByTestId('basic-ui-sidebar');
    expect(within(sidebar).queryByLabelText('View: Default')).toBeNull();
    fireEvent.click(titlebar.getByRole('button', { name: 'Collapse sidebar' }));
    expect(sidebar.hidden).toBe(true);
    fireEvent.click(titlebar.getByLabelText('View: Default'));
    fireEvent.click(titlebar.getByRole('button', { name: 'Customize view', exact: true }));
    expect(screen.getByRole('region', { name: 'Customize view' })).toBeTruthy();
  } finally {
    cleanup();
    setBasicUiMode('advanced');
    store.useData.setState(previous);
  }
});

it.each([
  { available: true, expected: 'reading-room' },
  { available: false, expected: 'home' }
])('keeps the legacy Library route pending until it can resolve to $expected', async ({ available, expected }) => {
  const setNav = vi.spyOn(store.useUi.getState(), 'setNav').mockImplementation(() => {});
  fixtures.nav = 'library';
  fixtures.reconciled = false;
  const app = () => <MemoryRouter initialEntries={['/library']}><App /></MemoryRouter>;
  try {
    const view = render(app());
    expect(setNav).not.toHaveBeenCalled();
    // An available library can open before the rest of the plugins finish.
    if (available) fixtures.modules = [{ id: 'reading-room', icon: 'Library' }];
    else fixtures.reconciled = true;
    view.rerender(app());
    await waitFor(() => expect(setNav).toHaveBeenCalledExactlyOnceWith(expected));
  } finally {
    cleanup();
    fixtures.modules = [];
    fixtures.reconciled = true;
    fixtures.nav = 'home';
    setNav.mockRestore();
  }
});

it('holds an unresolved plugin deep link until bundle reconciliation and redirects when its contributor is absent', async () => {
  const previous = store.useData.getState();
  const setNav = vi.spyOn(store.useUi.getState(), 'setNav').mockImplementation(() => {});
  fixtures.nav = 'no-longer-installed';
  fixtures.reconciled = false;
  fixtures.pluginPanelPath = 'sample';
  const app = () => <MemoryRouter initialEntries={['/plugins/no-longer-installed/sample']}><App /></MemoryRouter>;
  try {
    const ui = render(app());
    expect(setNav).not.toHaveBeenCalledWith('home');
    fixtures.reconciled = true;
    ui.rerender(app());
    await waitFor(() => expect(setNav).toHaveBeenCalledWith('home'));
  } finally {
    cleanup();
    fixtures.reconciled = true;
    fixtures.pluginPanelPath = null;
    fixtures.nav = 'home';
    store.useData.setState(previous);
    setNav.mockRestore();
  }
});

it('titles the window with the product name for an unrenamed alias tab, in scoped, local and remote shells', async () => {
  fixtures.compact = false;
  fixtures.descriptors = [
    { id: 'cursor', label: 'Grok Build', agentDefaultEligible: true },
    { id: 'grok', label: 'Grok Build', agentDefaultEligible: true, supersededBy: 'cursor' }
  ];
  const scope = await import('./lib/windowScope.js');
  const project = { id: 'p-title', name: 'Titled', path: '/tmp/titled', createdAt: 0, lastActiveAt: 0 };
  const tab = (over: object) => ({ id: 't1', projectId: 'p-title', title: 'Cursor', profile: 'cursor', status: 'running', ...over });
  const spy = vi.spyOn(scope, 'getScopedProjectId').mockReturnValue(null);
  const base = () => document.title;
  try {
    store.useData.setState({ projects: [project], terminals: { 'p-title': [tab({})] } as never });
    store.useUi.setState({ selectedProjectId: 'p-title', selectedTabId: { 'p-title': 't1' } });
    // Main window, last-branch title.
    let view = render(<MemoryRouter><App /></MemoryRouter>);
    await waitFor(() => expect(base()).toContain('Grok Build · Titled'));
    view.unmount();
    // A user-renamed tab keeps its title.
    store.useData.setState({ terminals: { 'p-title': [tab({ title: 'My notes' })] } as never });
    view = render(<MemoryRouter><App /></MemoryRouter>);
    await waitFor(() => expect(base()).toContain('My notes · Titled'));
    view.unmount();
    // Remote project keeps the raw name.
    store.useData.setState({ projects: [{ ...project, remote: { host: 'h' } }] as never, terminals: { 'p-title': [tab({})] } as never });
    view = render(<MemoryRouter><App /></MemoryRouter>);
    await waitFor(() => expect(base()).toContain('Cursor · Titled'));
    view.unmount();
    // Project window: presented title, no active tab, and the inbox view.
    spy.mockReturnValue('p-title');
    store.useData.setState({ projects: [project] });
    view = render(<MemoryRouter><App /></MemoryRouter>);
    await waitFor(() => expect(base()).toContain('Titled · Grok Build'));
    view.unmount();
    store.useUi.setState({ selectedTabId: {} });
    view = render(<MemoryRouter><App /></MemoryRouter>);
    await waitFor(() => expect(base()).toMatch(/^Titled — /));
    view.unmount();
    fixtures.nav = 'inbox';
    view = render(<MemoryRouter><App /></MemoryRouter>);
    await waitFor(() => expect(base()).toContain('Titled · Inbox'));
    view.unmount();
  } finally {
    spy.mockRestore();
    fixtures.nav = 'home';
    fixtures.descriptors = [];
    store.useData.setState({ projects: [], terminals: {} });
    store.useUi.setState({ selectedProjectId: null, selectedTabId: {} });
  }
});

it('titles global and project History pages without using the active terminal title', async () => {
  const scope = await import('./lib/windowScope.js');
  const project = { id: 'atlas', name: 'Atlas', path: '/tmp/atlas', createdAt: 0, lastActiveAt: 0 };
  const previous = store.useData.getState().projects;
  const spy = vi.spyOn(scope, 'getScopedProjectId').mockReturnValue(null);
  fixtures.nav = 'conversation-history';
  try {
    store.useData.setState({ projects: [project] });
    const globalPage = render(<MemoryRouter initialEntries={['/history']}><App /></MemoryRouter>);
    await waitFor(() => expect(document.title).toContain('History · Zana'));
    globalPage.unmount();
    spy.mockReturnValue(project.id);
    render(<MemoryRouter initialEntries={['/projects/atlas/history']}><App /></MemoryRouter>);
    await waitFor(() => expect(document.title).toContain('Atlas · History'));
  } finally {
    cleanup();
    spy.mockRestore();
    fixtures.nav = 'home';
    store.useData.setState({ projects: previous });
  }
});
