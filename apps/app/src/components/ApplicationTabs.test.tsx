// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import type { Project } from '@zana-ai/zcc-domain/product';
import type { ThreadListItem } from '../thread-store.js';

const h = vi.hoisted(() => ({ panels: [] as Array<{ pluginId: string; id: string; path?: string; placement?: string }>, rpc: vi.fn(), select: vi.fn(), scope: null as string | null, load: vi.fn(), archived: null as null | ((id: string) => void), unsubscribe: vi.fn(), copy: vi.fn(), toast: vi.fn(), archive: vi.fn(), remove: vi.fn(), closeTerminal: vi.fn() }));
vi.mock('../lib/copy-text.js', () => ({ copyTextOrFail: h.copy }));
vi.mock('../lib/product-client.js', () => ({ product: { threads: { archive: h.archive }, pluginApps: { callRpc: h.rpc } } }));
vi.mock('../lib/windowScope.js', () => ({ getScopedProjectId: () => h.scope }));
vi.mock('../store.js', async () => {
  const { create } = await import('zustand');
  return { useData: create(() => ({ projects: [], configLoaded: true, terminals: {}, terminalsLoaded: {}, closeTerminal: h.closeTerminal })), useUi: create(() => ({ pushToast: h.toast, selectedProjectId: null as string | null, selectProject: h.select, unread: {} as Record<string, boolean> })), useAgentStatus: create(() => ({ byId: {} as Record<string, string> })) };
});
vi.mock('../plugins/plugin-slots.js', () => ({ listNavPanels: () => h.panels, listProjectTabs: () => [], projectTabView: () => '' }));
vi.mock('../thread-store.js', async () => {
  const { create } = await import('zustand');
  return { useThreads: create(() => ({ threads: [], load: h.load, remove: h.remove })), onThreadArchived: (cb: (id: string) => void) => { h.archived = cb; return h.unsubscribe; } };
});
vi.mock('./thread/pickers/ProviderIcon.js', () => ({ ProviderIcon: ({ providerId }: { providerId: string }) => <i data-provider={providerId} /> }));
vi.mock('./listpane/FocusedProjectMenu.js', () => ({
  FocusedProjectMenu: ({ project }: { project: Project }) => <div role="group" aria-label={`Project menu for ${project.name}`} />
}));
import { useSplitWorkspace } from '../lib/split-layout/store.js';
import { createSinglePaneLayout } from '../lib/split-layout/splitThreadNavigation.js';
import { listPanes } from '../lib/split-layout/ops.js';
import { useData, useUi, useAgentStatus } from '../store.js';
import { resumingAgents } from '../lib/agent-tab-resume.js';
import { useThreads } from '../thread-store.js';
import { useApplicationTabs } from '../lib/application-tabs.js';
import { getAgentsRoutePath } from '../lib/route-paths.js';
import { useSetupPages, setupPath } from './setup/setup-pages.js';
import { ApplicationTabs } from './ApplicationTabs.js';
import { usePluginAppModules } from '../plugins/plugin-app-loader.js';
import { REFUSAL_MESSAGES, usePinnedItemOverrides } from '../plugins/plugin-pinned-tabs.js';
import { applicationTabId, type PluginApplicationTab } from '../lib/application-tabs.js';

const agentRow = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, projectId: 'p', title, profile: 'claude', cwd: '/x', createdAt: 1, status: 'running', ...extra }) as never;
const row = (id: string, projectId = 'p', extra: Partial<ThreadListItem> = {}): ThreadListItem => ({ id, projectId, title: `Thread ${id}`, providerId: '', status: 'idle', hostId: 'local', environmentId: null, createdAt: 1, cwd: null, branchName: null, isWorktree: false, ...extra });
function Probe() {
  const location = useLocation(); const navigate = useNavigate();
  return <><output data-testid="route">{location.pathname}</output>{['/threads/a', '/threads/b', '/threads/c', '/threads/hidden', '/threads/archived', '/settings', '/projects/p/threads/a', '/setup/machine', '/sessions/s1', '/sessions/s2', '/sessions/gone', '/projects/p/sessions/s1'].map(path => <button key={path} onClick={() => navigate(path)}>{path}</button>)}</>;
}
function mount(path = '/threads/a', includeThreads = true) { return render(<MemoryRouter initialEntries={[path]}><ApplicationTabs includeThreads={includeThreads} /><Probe /></MemoryRouter>); }
const visit = (path: string) => fireEvent.click(screen.getByRole('button', { name: path, exact: true }));
const tabs = () => screen.getAllByRole('tab');

beforeEach(() => {
  useApplicationTabs.setState({ open: [], closed: [], initializedScope: undefined });
  useSplitWorkspace.setState({ layout: null, scopeKey: 'global', scopes: {} });
  useSetupPages.setState({ pages: [] });
  h.panels = [{ pluginId: 'test-plugin', id: 'docs' }];
  h.rpc.mockReset().mockResolvedValue({ available: true }); h.select.mockReset();
  usePinnedItemOverrides.setState({ byId: {} });
  usePluginAppModules.setState({ reconciled: true, modules: [{ id: 'test-plugin' }] as never, runtimeLoadedIds: new Set(['test-plugin']) });
  h.scope = null; h.load.mockReset().mockResolvedValue(undefined); h.unsubscribe.mockReset(); sessionStorage.clear();
  h.copy.mockReset().mockResolvedValue(undefined); h.toast.mockReset();
  h.archive.mockReset().mockResolvedValue({ ok: true });
  h.remove.mockReset().mockImplementation((id: string) => useThreads.setState({ threads: useThreads.getState().threads.filter(row => row.id !== id) }));
  vi.stubGlobal('confirm', vi.fn(() => true));
  useData.setState({ projects: [{ id: 'p', name: 'Project P', color: '#abc' }, { id: 'q', name: 'Project Q' }] as Project[], terminals: { p: [agentRow('s1', 'Agent one'), agentRow('s2', 'Agent two')] }, terminalsLoaded: { p: true, q: true } });
  useUi.setState({ unread: {} }); useAgentStatus.setState({ byId: {} }); h.closeTerminal.mockReset().mockResolvedValue(undefined); resumingAgents.clear();
  useThreads.setState({ threads: [row('a'), row('b', 'q'), row('c', 'p', { title: null }), row('hidden', 'p', { visibility: 'hidden' }), row('archived', 'p', { archivedAt: 1 })] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('keeps the project actions before an empty tab strip and alongside open tabs', () => {
  const project = useData.getState().projects[0]!;
  const content = (current: Project | null) => <MemoryRouter initialEntries={['/projects/p']}><ApplicationTabs project={current} /><Probe /></MemoryRouter>;
  const view = render(content(project));
  const name = screen.getByRole('button', { name: 'Project actions for Project P' });
  const bar = screen.getByTestId('application-tabs');
  expect(bar.firstElementChild?.contains(name)).toBe(true);
  expect(bar.children[1]?.getAttribute('role')).toBe('tablist');
  expect(bar.querySelector('.titlebar-threads-empty')?.textContent).toBe('No open tabs');
  fireEvent.click(name);
  expect(screen.getByRole('group', { name: 'Project menu for Project P' })).toBeTruthy();
  visit('/projects/p/threads/a');
  expect(tabs()).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Project actions for Project P' })).toBe(name);
  view.rerender(content({ ...project, name: 'A very long renamed project' }));
  expect(screen.getByRole('button', { name: 'Project actions for A very long renamed project' })).toBe(name);
  view.rerender(content(useData.getState().projects[1]!));
  expect(screen.getByRole('button', { name: 'Project actions for Project Q' }).getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('group', { name: /Project menu for/ })).toBeNull();
  view.rerender(content(null));
  expect(screen.queryByTestId('titlebar-project')).toBeNull();
  expect(bar.firstElementChild?.getAttribute('role')).toBe('tablist');
  expect(tabs()).toHaveLength(1);
});

it('opens visited threads only, keeps stable order and project context, and updates live metadata', () => {
  mount();
  expect(h.load).toHaveBeenCalledOnce();
  expect(tabs()).toHaveLength(1);
  visit('/threads/b'); visit('/threads/a');
  expect(tabs().map(tab => tab.textContent)).toEqual(['Thread aProject P', 'Thread bProject Q']);
  expect(tabs()[0]!.getAttribute('aria-selected')).toBe('true');
  act(() => useThreads.setState({ threads: [row('a'), row('b', 'q', { title: 'Renamed', status: 'active', maxSeq: 4, lastReadSeq: 0 })] }));
  expect(screen.getByRole('tab', { name: 'Renamed — Project Q — Unread' })).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Working' })).toBeTruthy();
  act(() => useThreads.setState({ threads: [row('a', 'p', { hasPendingInteraction: true }), row('b', 'q', { status: 'error' })] }));
  expect(screen.getByRole('img', { name: 'Needs you' })).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Error' })).toBeTruthy();
});

it('uses each project’s saved icon and color in tabs and the overflow list, independent of harness', () => {
  useData.setState({ projects: [
    { id: 'p', name: 'Project P', icon: 'Rocket', color: '#f85149' },
    { id: 'q', name: 'Project Q', icon: 'Cloud', color: '#2f81f7' }
  ] as Project[] });
  mount(); visit('/threads/b'); visit('/threads/c');
  const markers = [...document.querySelectorAll('[role="tab"] .project-dot')];
  expect(markers.map(marker => marker.getAttribute('data-project-icon'))).toEqual(['Rocket', 'Cloud', 'Rocket']);
  expect(markers.map(marker => (marker as HTMLElement).style.color)).toEqual(['#f85149', '#2f81f7', '#f85149']);
  expect(markers.every(marker => marker.getAttribute('aria-hidden') === 'true')).toBe(true);
  expect(document.querySelector('[data-provider]')).toBeNull();
  const overflow = document.querySelector('.titlebar-threads-results')!;
  expect([...overflow.querySelectorAll('.project-dot')].map(marker => marker.outerHTML)).toEqual(markers.map(marker => marker.outerHTML));
  fireEvent.change(screen.getByLabelText('Find an open tab'), { target: { value: 'Project Q' } });
  expect(overflow.querySelector('[data-project-icon="Cloud"]')).toBeTruthy();
  expect(overflow.querySelector('[data-project-icon="Rocket"]')).toBeNull();
});

it('updates project markers in open tabs and the overflow list without reopening the thread', () => {
  mount();
  const tab = tabs()[0]!;
  const overflow = document.querySelector('.titlebar-threads-results')!;
  for (const root of [tab, overflow]) {
    expect((root.querySelector('.project-dot') as HTMLElement).style.background).toBe('#abc');
  }
  act(() => useData.setState({ projects: [{ id: 'p', name: 'Renamed Project', icon: 'Cloud', color: '#3fb950' }] as Project[] }));
  for (const root of [tab, overflow]) {
    const marker = root.querySelector('[data-project-icon="Cloud"]') as HTMLElement;
    expect(marker.style.color).toBe('#3fb950');
    expect(marker.style.background).toBe('');
  }
  expect(screen.getByRole('tab', { name: 'Thread a — Renamed Project' })).toBe(tab);
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
  act(() => useData.setState({ projects: [{ id: 'p', name: 'Renamed Project', icon: 'Circle', color: '#2f81f7' }] as Project[] }));
  for (const root of [tab, overflow]) {
    expect(root.querySelector('[data-project-icon]')).toBeNull();
    expect((root.querySelector('.project-dot') as HTMLElement).style.background).toBe('#2f81f7');
  }
});

it('preserves the default project’s home marker and uses sidebar fallbacks for unconfigured projects', () => {
  useData.setState({ projects: [
    { id: 'p', name: 'Default Project', quickAgent: true, icon: 'Rocket', color: '#f85149' },
    { id: 'q', name: 'Project Q' }
  ] as Project[] });
  mount(); visit('/threads/b');
  const home = tabs()[0]!.querySelector('.project-dot--home')!;
  expect(home.querySelector('svg.lucide-house')).toBeTruthy();
  expect(home.getAttribute('data-project-icon')).toBeNull();
  expect(home.getAttribute('style')).toBeNull();
  const plain = tabs()[1]!.querySelector('.project-dot')!;
  expect(plain.getAttribute('style')).toBeNull();
  expect(plain.querySelector('svg')).toBeNull();
  expect(document.querySelector('.titlebar-threads-results .project-dot--home svg.lucide-house')).toBeTruthy();
});

it('uses distinct working, input and error icons while leaving idle tabs and project context quiet', () => {
  mount(); visit('/threads/b');
  expect(screen.queryByRole('img')).toBeNull();
  expect(document.querySelector('.titlebar-thread-context i')).toBeNull();
  expect(document.querySelector('.titlebar-thread-project')?.textContent).toBe('Project P');
  act(() => useThreads.setState({ threads: [row('a', 'p', { status: 'active' }), row('b', 'q', { status: 'active', hasPendingInteraction: true })] }));
  const working = screen.getByRole('img', { name: 'Working' });
  const pending = screen.getByRole('img', { name: 'Needs you' });
  expect(working.querySelector('svg.fairy-spinner')?.getAttribute('aria-hidden')).toBe('true');
  expect(pending.querySelector('svg.lucide-message-square-text')).toBeTruthy();
  // A failed thread takes precedence over any leftover pending interaction.
  act(() => useThreads.setState({ threads: [row('a', 'p', { status: 'error', hasPendingInteraction: true }), row('b', 'q')] }));
  expect(screen.getByRole('img', { name: 'Error' }).querySelector('svg.lucide-triangle-alert')).toBeTruthy();
  expect(screen.queryByRole('img', { name: 'Working' })).toBeNull();
  expect(screen.queryByRole('img', { name: 'Needs you' })).toBeNull();
});

it('shows unread with a title emphasis and New label, clearing both when selected or read elsewhere', () => {
  mount(); visit('/threads/b');
  act(() => useThreads.setState({ threads: [row('a', 'p', { maxSeq: 5, lastReadSeq: 2 }), row('b', 'q', { maxSeq: 5, lastReadSeq: 0 })] }));
  const unread = screen.getByRole('tab', { name: 'Thread a — Project P — Unread' });
  expect(unread.closest('.titlebar-thread')?.classList.contains('is-unread')).toBe(true);
  expect(within(unread).getByText('New').getAttribute('aria-hidden')).toBe('true');
  expect(screen.getByRole('tab', { name: 'Thread b — Project Q' }).querySelector('.titlebar-thread-unread-label')).toBeNull();
  expect(document.querySelector('.titlebar-thread-unread')).toBeNull();
  fireEvent.click(unread);
  expect(screen.getByRole('tab', { name: 'Thread a — Project P' }).closest('.titlebar-thread')?.classList.contains('is-unread')).toBe(false);
  expect(screen.getByRole('tab', { name: 'Thread a — Project P' }).querySelector('.titlebar-thread-unread-label')).toBeNull();
  act(() => useThreads.setState({ threads: [row('a', 'p', { maxSeq: 5, lastReadSeq: 5 }), row('b', 'q', { maxSeq: 5, lastReadSeq: 5 })] }));
  visit('/threads/b');
  expect(document.querySelector('.titlebar-thread.is-unread')).toBeNull();
  expect(screen.queryByText('New')).toBeNull();
});

it('closes shortcuts, selects adjacent tabs, reopens closed tabs and falls back after the last close', () => {
  mount(); visit('/threads/b'); visit('/threads/c');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Thread b' }));
  expect(screen.getByTestId('route').textContent).toBe('/threads/c');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Untitled thread' }));
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
  fireEvent.click(screen.getByRole('button', { name: 'Reopen closed tab' }));
  expect(screen.getByTestId('route').textContent).toBe('/threads/c');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Thread a' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Untitled thread' }));
  expect(screen.getByTestId('route').textContent).toBe('/agents');
  expect(document.querySelector('.titlebar-threads-empty')?.textContent).toBe('No open tabs');
  expect(useThreads.getState().threads).toHaveLength(5);
});

it('closes an active tab toward the right, and restores window-local tabs after a remount', () => {
  const view = mount(); visit('/threads/b'); visit('/threads/a');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Thread a' }));
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  view.unmount(); expect(h.unsubscribe).toHaveBeenCalled();
  mount('/settings');
  expect(tabs()).toHaveLength(1);
  expect(tabs()[0]!.getAttribute('tabindex')).toBe('0');
  fireEvent.click(screen.getByRole('button', { name: 'Reopen closed tab' }));
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
});

it('returns to the bound profile’s configured home after its last tab closes', () => {
  const home = '/plugins/team/sales/pipeline~org';
  render(<MemoryRouter initialEntries={['/threads/a']}>
    <ApplicationTabs profileId="local-test" profileHome={home} /><Probe />
  </MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Thread a' }));
  expect(screen.getByTestId('route').textContent).toBe(home);
});

it('keeps project windows scoped, creates threads there, and returns there after closing', () => {
  h.scope = 'p'; mount('/projects/p/threads/a');
  visit('/threads/b');
  expect(tabs()).toHaveLength(1);
  fireEvent.click(tabs()[0]!);
  expect(screen.getByTestId('route').textContent).toBe('/projects/p/threads/a');
  fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
  expect(screen.getByTestId('route').textContent).toBe('/projects/p/threads/new');
  visit('/projects/p/threads/a');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Thread a' }));
  expect(screen.getByTestId('route').textContent).toBe('/projects/p');
});

it('keeps a project route when revisiting its tab and makes new global threads from global pages', () => {
  mount('/projects/p/threads/a'); visit('/settings');
  fireEvent.click(tabs()[0]!);
  expect(screen.getByTestId('route').textContent).toBe('/projects/p/threads/a');
  visit('/settings');
  fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
  expect(screen.getByTestId('route').textContent).toBe('/threads/new');
});

it('ignores hidden, archived, missing threads and removes archived tabs without offering reopen', () => {
  mount(); visit('/threads/hidden'); visit('/threads/archived');
  expect(tabs()).toHaveLength(1);
  visit('/threads/a');
  act(() => {
    useThreads.setState({ threads: [] });
    h.archived?.('a');
  });
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Reopen closed tab' })).toBeNull();
  expect(screen.getByTestId('route').textContent).toBe('/agents');
});

it('provides searchable overflow, keyboard tab navigation and dismissible menus', () => {
  mount(); visit('/threads/b');
  fireEvent.keyDown(tabs()[1]!, { key: 'ArrowLeft' });
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
  fireEvent.keyDown(tabs()[0]!, { key: 'End' });
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  fireEvent.keyDown(tabs()[1]!, { key: 'Home' });
  fireEvent.keyDown(tabs()[0]!, { key: 'ArrowRight' });
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  fireEvent.keyDown(tabs()[1]!, { key: 'Enter' });
  const menu = document.querySelector('details')!;
  menu.open = true;
  fireEvent(menu, new Event('toggle'));
  expect(document.querySelector<HTMLElement>('.titlebar-threads-popover')!.style.left).toBe('8px');
  fireEvent.change(screen.getByRole('textbox', { name: 'Find an open tab' }), { target: { value: 'Project P' } });
  const results = within(document.querySelector('.titlebar-threads-results')! as HTMLElement);
  expect(results.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(results.getByRole('button'));
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
  expect(menu.open).toBe(false);
  menu.open = true; fireEvent.keyDown(document, { key: 'Escape' }); expect(menu.open).toBe(false);
  menu.open = true; fireEvent.pointerDown(document.body); expect(menu.open).toBe(false);
  menu.open = true; fireEvent(window, new Event('resize')); expect(menu.open).toBe(false);
});

const openActions = (name = 'Thread a — Project P') => {
  fireEvent.contextMenu(screen.getByRole('tab', { name, exact: true }), { clientX: 200, clientY: 40 });
  return screen.getByRole('menu', { name: 'Tab actions' });
};
const action = (label: string) => fireEvent.click(screen.getByRole('menuitem', { name: label, exact: true }));

it('opens a portalled menu on an inactive tab without selecting it, including its close control', () => {
  mount(); visit('/threads/b');
  const menu = openActions();
  expect(menu.parentElement).toBe(document.body);
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  expect(screen.getByRole('tab', { name: 'Thread a — Project P' }).getAttribute('aria-expanded')).toBe('true');
  expect((screen.getByRole('menuitem', { name: 'Reopen closed tab' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(tabs()[0]);
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Close tab: Thread a' }));
  action('Close tab');
  expect(tabs()).toHaveLength(1);
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  expect(useThreads.getState().threads).toHaveLength(5);
});

it.each(['ContextMenu', 'F10'])('opens from the keyboard with %s and closes the overflow picker', key => {
  mount();
  const overflow = document.querySelector('details')!;
  overflow.open = true;
  fireEvent.keyDown(tabs()[0]!, { key, shiftKey: key === 'F10' });
  expect(screen.getByRole('menu')).toBeTruthy();
  expect(overflow.open).toBe(false);
  const disabled = ['Close other tabs', 'Close tabs to the right', 'Reopen closed tab'];
  for (const name of disabled) expect((screen.getByRole('menuitem', { name }) as HTMLButtonElement).disabled).toBe(true);
  overflow.open = true; fireEvent(overflow, new Event('toggle'));
  expect(screen.queryByRole('menu')).toBeNull();
});

it('closes tabs to the right, selects a survivor, reopens and closes all without altering threads', () => {
  mount(); visit('/threads/b'); visit('/threads/c');
  openActions(); action('Close tabs to the right');
  expect(tabs()).toHaveLength(1);
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
  openActions(); action('Reopen closed tab');
  expect(tabs()).toHaveLength(2);
  expect(screen.getByTestId('route').textContent).toBe('/threads/c');
  openActions(); action('Close all tabs');
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.getByTestId('route').textContent).toBe('/agents');
  expect(useThreads.getState().threads).toHaveLength(5);
});

it('closes others around an inactive target and leaves a surviving active tab selected', () => {
  mount(); visit('/threads/b'); visit('/threads/c');
  openActions('Thread b — Project Q'); action('Close other tabs');
  expect(tabs()).toHaveLength(1);
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  visit('/threads/a'); visit('/threads/c'); visit('/threads/b');
  openActions('Thread a — Project P'); action('Close tabs to the right');
  expect(tabs()).toHaveLength(2);
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  openActions('Thread a — Project P'); action('Close tab');
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
});

it('opens the target project and clears a menu on route changes or archival', () => {
  mount(); visit('/threads/b'); openActions(); action('Open project');
  expect(screen.getByTestId('route').textContent).toBe('/projects/p');
  openActions(); visit('/settings'); expect(screen.queryByRole('menu')).toBeNull();
  openActions(); act(() => h.archived?.('a')); expect(screen.queryByRole('menu')).toBeNull();
});

it('keeps bulk close and copied links within a scoped project window', async () => {
  h.scope = 'p'; mount('/projects/p/threads/a'); visit('/threads/c');
  openActions(); action('Copy thread link');
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Thread link copied'));
  expect(h.copy).toHaveBeenCalledWith(`${window.location.origin}/projects/p/threads/a`);
  openActions(); action('Close all tabs');
  expect(screen.getByTestId('route').textContent).toBe('/projects/p');
});

it('copies the clicked thread link and reports clipboard failures without changing tabs', async () => {
  mount(); visit('/threads/b'); openActions(); action('Copy thread link');
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Thread link copied'));
  expect(h.copy).toHaveBeenCalledWith(`${window.location.origin}/threads/a`);
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  h.copy.mockRejectedValueOnce(new Error('denied'));
  openActions(); action('Copy thread link');
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Could not copy thread link', 'error'));
  expect(tabs()).toHaveLength(2);
});

it('archives the active thread and forgets its shortcut without offering reopen', async () => {
  mount(); openActions(); action('Archive');
  expect(window.confirm).toHaveBeenCalledWith('Archive “Thread a”?');
  await waitFor(() => expect(h.remove).toHaveBeenCalledWith('a'));
  expect(h.archive).toHaveBeenCalledWith('a');
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.getByTestId('route').textContent).toBe('/agents');
  expect(screen.queryByRole('button', { name: 'Reopen closed tab' })).toBeNull();
  expect(useThreads.getState().threads.some(thread => thread.id === 'a')).toBe(false);
});

it('archives an inactive target while preserving the selected thread and other closed tabs', async () => {
  mount(); visit('/threads/c'); visit('/threads/b');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Untitled thread' }));
  openActions(); action('Archive');
  await waitFor(() => expect(h.remove).toHaveBeenCalledWith('a'));
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  expect(tabs()).toHaveLength(1);
  openActions('Thread b — Project Q'); action('Reopen closed tab');
  expect(screen.getByTestId('route').textContent).toBe('/threads/c');
});

it('returns to the scoped project after archiving an untitled thread', async () => {
  h.scope = 'p'; mount('/threads/c');
  openActions('Untitled thread — Project P'); action('Archive');
  expect(window.confirm).toHaveBeenCalledWith('Archive “Untitled thread”?');
  await waitFor(() => expect(screen.getByTestId('route').textContent).toBe('/projects/p'));
  expect(screen.queryByRole('tab')).toBeNull();
});

it('warns about background processes and leaves the thread untouched when cancelled', () => {
  mount();
  act(() => useThreads.setState({ threads: [row('a', 'p', { activity: { activeBackgroundCommandCount: 1 } as ThreadListItem['activity'] })] }));
  vi.mocked(window.confirm).mockReturnValue(false);
  openActions(); action('Archive');
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('This agent still has a background process running, like a dev server. Ending its session stops it.'));
  expect(h.archive).not.toHaveBeenCalled();
  expect(h.remove).not.toHaveBeenCalled();
  expect(tabs()).toHaveLength(1);
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
});

it('does not redirect a different thread selected while archival is pending', async () => {
  let finish!: (result: { ok: boolean }) => void;
  h.archive.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  mount(); openActions(); action('Archive'); visit('/threads/b');
  await act(async () => finish({ ok: true }));
  expect(h.remove).toHaveBeenCalledWith('a');
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  expect(tabs()).toHaveLength(1);
});

it.each(['refused', 'offline'])('reports an archive request that is %s and keeps the thread available', async reason => {
  if (reason === 'refused') h.archive.mockResolvedValue({ ok: false });
  else h.archive.mockRejectedValue(new Error('offline'));
  mount(); openActions(); action('Archive');
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Could not archive thread', 'error'));
  expect(h.remove).not.toHaveBeenCalled();
  expect(tabs()).toHaveLength(1);
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
});

function openMachineSetup(busy = false) {
  act(() => {
    const id = useSetupPages.getState().open({ kind: 'machine' }, '/threads/a')!;
    useSetupPages.getState().setBusy(id, busy);
  });
  visit('/setup/machine');
}

it('interleaves tab kinds by opening order, searches both and uses one roving keyboard focus', () => {
  mount(); openMachineSetup(); visit('/threads/b');
  expect(tabs().map(tab => tab.getAttribute('aria-label'))).toEqual(['Thread a — Project P', 'Connect a machine', 'Thread b — Project Q']);
  expect(screen.getByRole('tablist', { name: 'Open tabs' })).toBeTruthy();
  fireEvent.keyDown(tabs()[2]!, { key: 'ArrowLeft' });
  expect(screen.getByTestId('route').textContent).toBe(setupPath('machine'));
  expect(tabs().map(tab => tab.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);
  const results = document.querySelector('.titlebar-threads-results')! as HTMLElement;
  expect(within(results).getAllByRole('button')).toHaveLength(3);
  fireEvent.change(screen.getByLabelText('Find an open tab'), { target: { value: 'setup' } });
  expect(within(results).getAllByRole('button')).toHaveLength(1);
  expect(within(results).getByRole('button', { name: /Connect a machine/ })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Find an open tab'), { target: { value: 'no match' } });
  expect(within(results).getByText('No matching tabs')).toBeTruthy();
});

it('offers kind-specific actions and closes mixed neighbors without mutating conversations', () => {
  mount(); openMachineSetup(); visit('/threads/b');
  const menu = openActions('Connect a machine');
  expect(within(menu).queryByRole('menuitem', { name: 'Archive' })).toBeNull();
  expect(within(menu).queryByRole('menuitem', { name: 'Copy thread link' })).toBeNull();
  expect(within(menu).getByText('Close setup and discard its draft')).toBeTruthy();
  action('Close other tabs');
  expect(tabs()).toHaveLength(1);
  expect(screen.getByTestId('route').textContent).toBe('/setup/machine');
  expect(useThreads.getState().threads).toHaveLength(5);
  openActions('Connect a machine'); action('Reopen closed tab');
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Thread b' }));
  expect(screen.getByTestId('route').textContent).toBe('/setup/machine');
  openActions('Connect a machine'); action('Close all tabs');
  expect(screen.queryByRole('tab')).toBeNull();
  expect(useSetupPages.getState().pages).toHaveLength(0);
  expect(useApplicationTabs.getState().closed.every(tab => tab.kind === 'thread')).toBe(true);
  expect(screen.getByTestId('route').textContent).toBe('/agents');
});

it('protects busy setup tabs from every close action and selects a surviving setup after bulk close', () => {
  mount(); openMachineSetup(true); visit('/threads/b');
  expect((screen.getByRole('button', { name: 'Close tab: Connect a machine' }) as HTMLButtonElement).disabled).toBe(true);
  openActions('Connect a machine');
  expect((screen.getByRole('menuitem', { name: 'Close tab', exact: true }) as HTMLButtonElement).disabled).toBe(true);
  action('Close all tabs');
  expect(tabs()).toHaveLength(1);
  expect(useSetupPages.getState().pages[0]?.busy).toBe(true);
  expect(screen.getByTestId('route').textContent).toBe('/setup/machine');
  expect(h.toast).toHaveBeenCalledWith('1 tab stays open while setup is in progress');
  openActions('Connect a machine');
  expect((screen.getByRole('menuitem', { name: 'Close all tabs' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  act(() => useSetupPages.getState().setBusy('machine', false));
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Connect a machine' }));
  expect(screen.queryByRole('tab')).toBeNull();
});

it('reorders mixed tabs from their menus and by dragging without navigating or losing drafts', () => {
  mount(); openMachineSetup(); visit('/threads/b');
  openActions('Connect a machine'); action('Move tab left');
  expect(tabs()[0]!.getAttribute('aria-label')).toBe('Connect a machine');
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  openActions('Connect a machine'); action('Move tab right');
  const transfer = { setData: vi.fn(), effectAllowed: '' };
  fireEvent.dragStart(tabs()[1]!, { dataTransfer: transfer });
  expect(transfer.setData).toHaveBeenCalledWith('application/x-zcc-application-tab', 'setup:machine');
  fireEvent.dragOver(tabs()[2]!); fireEvent.drop(tabs()[2]!); fireEvent.dragEnd(tabs()[1]!);
  expect(tabs()[2]!.getAttribute('aria-label')).toBe('Connect a machine');
  expect(useSetupPages.getState().pages).toHaveLength(1);
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
});

it('keeps setup tabs available when thread tabs are disabled and restores only conversations after reload', () => {
  const id = useSetupPages.getState().open({ kind: 'machine' }, '/')!;
  const view = mount(setupPath(id), false);
  expect(tabs()).toHaveLength(1);
  expect(h.load).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'New thread' })).toBeNull();
  expect(sessionStorage.getItem('zcc.application-tabs.v2')).not.toContain('machine');
  view.unmount();
  useApplicationTabs.setState({ open: [], closed: [], initializedScope: undefined });
  useSetupPages.setState({ pages: [] });
  mount('/settings');
  expect(screen.queryByRole('tab')).toBeNull();
});

const pin = (itemKey: string, extra: Partial<PluginApplicationTab> = {}): PluginApplicationTab => ({ kind: 'plugin', pluginId: 'test-plugin', pageId: 'docs', itemKey, title: `Item ${itemKey}`, projectId: 'p', ...extra });
const seed = (...items: PluginApplicationTab[]) => useApplicationTabs.setState({ open: items, closed: [], initializedScope: h.scope });
const mountAt = (path: string, includeThreads = true) => render(<MemoryRouter initialEntries={[path]}><ApplicationTabs includeThreads={includeThreads} /><Probe /></MemoryRouter>);
const flush = () => act(async () => { await Promise.resolve(); });

it('renders plugin tabs interleaved with thread tabs in open order and marks the one whose route is open', () => {
  seed(pin('one'));
  mountAt('/threads/a');
  visit('/threads/a');
  act(() => { useApplicationTabs.getState().openTab(pin('two')); });
  expect(tabs().map(tab => tab.getAttribute('aria-label'))).toEqual(['Item one — Project P', 'Thread a — Project P', 'Item two — Project P']);
  expect(document.querySelectorAll('[data-tab-kind="plugin"]')).toHaveLength(2);
  expect(tabs()[1]!.getAttribute('aria-selected')).toBe('true');
  fireEvent.click(tabs()[2]!);
  expect(screen.getByTestId('route').textContent).toBe('/plugins/test-plugin/docs/two');
  expect(tabs()[2]!.getAttribute('aria-selected')).toBe('true');
  expect(tabs()[1]!.getAttribute('aria-selected')).toBe('false');
  expect(h.select).toHaveBeenCalledWith('p');
});

it('encodes the item key into the route, honours a panel path and the hub placement, and ignores clicks when the page is missing', () => {
  h.panels = [{ pluginId: 'test-plugin', id: 'docs', path: 'library' }];
  seed(pin('a b/c'));
  mountAt('/settings');
  fireEvent.click(tabs()[0]!);
  expect(screen.getByTestId('route').textContent).toBe('/plugins/test-plugin/library/a%2520b%252Fc');
  h.panels = [{ pluginId: 'test-plugin', id: 'docs', placement: 'extensions' }];
  visit('/settings'); fireEvent.click(tabs()[0]!);
  expect(screen.getByTestId('route').textContent).toBe('/extensions/pages/test-plugin/docs/a%2520b%252Fc');
  h.panels = [];
  visit('/settings'); fireEvent.click(tabs()[0]!);
  expect(screen.getByTestId('route').textContent).toBe('/settings');
});

it('selects the project the item was pinned in when opening a tab from another project', () => {
  seed(pin('one', { projectId: 'q' }));
  mountAt('/settings');
  fireEvent.click(tabs()[0]!);
  expect(h.select).toHaveBeenCalledWith('q');
});

it('dims a tab whose item is unavailable, offers one-click removal and never drops it', () => {
  seed(pin('gone'), pin('ok'));
  mountAt('/settings');
  act(() => usePinnedItemOverrides.getState().merge(applicationTabId(pin('gone')), { available: false }));
  const gone = tabs()[0]!;
  expect(gone.getAttribute('aria-label')).toBe('Item gone — Unavailable');
  expect(gone.closest('.titlebar-thread')!.classList.contains('is-dimmed')).toBe(true);
  expect(tabs()[1]!.closest('.titlebar-thread')!.classList.contains('is-dimmed')).toBe(false);
  const remove = screen.getByRole('button', { name: 'Close tab: Item gone' });
  expect(remove.getAttribute('title')).toBe('Remove unavailable tab');
  fireEvent.click(remove);
  expect(tabs().map(tab => tab.textContent)).toEqual(['Item okProject P']);
});

it('marks tabs unavailable for a disabled plugin or an unregistered page, and shows a loading tab as available', () => {
  seed(pin('one'));
  mountAt('/settings');
  const dimmed = () => tabs()[0]!.closest('.titlebar-thread')!.classList.contains('is-dimmed');
  expect(dimmed()).toBe(false);
  act(() => usePluginAppModules.setState({ reconciled: true, modules: [] }));
  expect(dimmed()).toBe(true);
  act(() => usePluginAppModules.setState({ reconciled: false, modules: [] }));
  expect(tabs()).toHaveLength(1);
  expect(dimmed()).toBe(false);
  expect(tabs()[0]!.getAttribute('aria-label')).toBe('Item one — Project P');
});

it('shows a title learned in memory', () => {
  seed(pin('one'));
  mountAt('/settings');
  act(() => usePinnedItemOverrides.getState().merge(applicationTabId(pin('one')), { title: 'Renamed' }));
  expect(tabs()[0]!.getAttribute('aria-label')).toBe('Renamed — Project P');
});

it('closing a plugin tab only unpins it: the item stays remembered for reopen and no plugin call is made', async () => {
  seed(pin('one'));
  mountAt('/plugins/test-plugin/docs/one');
  await flush();
  h.rpc.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Item one' }));
  expect(tabs).toThrow();
  expect(useApplicationTabs.getState().closed.map(tab => tab.kind)).toEqual(['plugin']);
  expect(h.rpc).not.toHaveBeenCalled();
  expect(screen.getByTestId('route').textContent).toBe('/agents');
  fireEvent.click(screen.getByLabelText('All open tabs').closest('details')!.querySelector('.titlebar-threads-reopen')!);
  expect(tabs()).toHaveLength(1);
  expect(screen.getByTestId('route').textContent).toBe('/plugins/test-plugin/docs/one');
});

it('does not reopen a closed plugin tab for an unknown project, and reports a refused reopen', () => {
  seed(pin('one'));
  mountAt('/settings');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab: Item one' }));
  act(() => useData.setState({ projects: [{ id: 'z', name: 'Z' }] as Project[] }));
  expect(document.querySelector('.titlebar-threads-reopen')).toBeNull();
  act(() => useData.setState({ projects: [{ id: 'p', name: 'Project P' }] as Project[] }));
  const closedTab = useApplicationTabs.getState().closed[0]!;
  act(() => { useApplicationTabs.setState({ open: Array.from({ length: 10 }, (_, i) => pin(`k${i}`, { pluginId: 'test-plugin' })) }); });
  fireEvent.click(document.querySelector('.titlebar-threads-reopen')!);
  expect(h.toast).toHaveBeenCalledWith(REFUSAL_MESSAGES['plugin-cap'], 'error');
  expect(useApplicationTabs.getState().closed).toContainEqual(closedTab);
  expect(useApplicationTabs.getState().open).toHaveLength(10);
});

it('moves arrow, Home and End focus across thread, setup and plugin tabs and drags to reorder them', () => {
  seed(pin('one'));
  mountAt('/threads/a');
  visit('/threads/a');
  act(() => { useApplicationTabs.getState().openTab(pin('two')); });
  const first = tabs()[0]!;
  first.focus();
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
  fireEvent.keyDown(tabs()[1]!, { key: 'End' });
  expect(screen.getByTestId('route').textContent).toBe('/plugins/test-plugin/docs/two');
  fireEvent.keyDown(tabs()[2]!, { key: 'Home' });
  expect(screen.getByTestId('route').textContent).toBe('/plugins/test-plugin/docs/one');
  const data = { setData: vi.fn(), effectAllowed: '' };
  fireEvent.dragStart(tabs()[2]!, { dataTransfer: data });
  fireEvent.drop(tabs()[0]!, { dataTransfer: data });
  expect(useApplicationTabs.getState().open.map(tab => tab.kind === 'plugin' ? tab.itemKey : tab.kind)).toEqual(['two', 'one', 'thread']);
});

it('keeps only plugin tabs of the locked project and hides tabs of unregistered projects once projects loaded', () => {
  h.scope = 'p';
  seed(pin('mine', { projectId: 'p' }), pin('theirs', { projectId: 'q' }), pin('ghost', { projectId: 'nope' }));
  const view = mountAt('/settings');
  expect(tabs().map(tab => tab.textContent)).toEqual(['Item mineProject P']);
  view.unmount();
  h.scope = null;
  seed(pin('mine', { projectId: 'p' }), pin('theirs', { projectId: 'q' }), pin('ghost', { projectId: 'nope' }));
  mountAt('/settings');
  expect(tabs().map(tab => tab.textContent)).toEqual(['Item mineProject P', 'Item theirsProject Q']);
  act(() => useData.setState({ configLoaded: false, projects: [] }));
  expect(tabs()).toHaveLength(3);
});

it('shows plugin tabs when thread tabs are disabled and leaves threads out', () => {
  seed(pin('one'));
  mountAt('/threads/a', false);
  expect(h.load).not.toHaveBeenCalled();
  expect(tabs().map(tab => tab.getAttribute('aria-label'))).toEqual(['Item one — Project P']);
  expect(screen.queryByLabelText('New thread')).toBeNull();
});

it('refreshes a plugin tab on activation and hover through the resolver, without another call inside the interval', async () => {
  seed(pin('one'));
  mountAt('/settings');
  await flush();
  const calls = () => h.rpc.mock.calls.filter(call => call[1] === 'resolvePin');
  expect(calls()).toHaveLength(1);
  expect(calls()[0]).toEqual(['test-plugin', 'resolvePin', { itemKey: 'one', projectId: 'p' }]);
  fireEvent.mouseEnter(tabs()[0]!.closest('.titlebar-thread')!);
  fireEvent.click(tabs()[0]!);
  await flush();
  expect(calls()).toHaveLength(1);
});

it('resolves immediately on hover and activation once the interval has passed', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    seed(pin('one'));
    mountAt('/settings');
    await flush();
    h.rpc.mockResolvedValue({ available: false, title: 'Fresh' });
    vi.setSystemTime(Date.now() + 31_000);
    fireEvent.mouseEnter(tabs()[0]!.closest('.titlebar-thread')!);
    await flush();
    expect(tabs()[0]!.getAttribute('aria-label')).toBe('Fresh — Unavailable');
    vi.setSystemTime(Date.now() + 31_000);
    h.rpc.mockResolvedValue({ available: true });
    fireEvent.click(tabs()[0]!);
    await flush();
    expect(tabs()[0]!.getAttribute('aria-label')).toBe('Fresh — Project P');
  } finally { vi.useRealTimers(); }
});

const setTerms = (p: unknown[], loaded = true) => act(() => useData.setState({ terminals: { p } as never, terminalsLoaded: { p: loaded, q: true } }));

it('opens an agent tab on visit with thread-style label, tooltip, context and keeps it open after leaving', () => {
  mount('/threads/a'); visit('/sessions/s1');
  const tab = screen.getByRole('tab', { name: 'Agent one — Project P — Claude Code' });
  expect(tab.getAttribute('aria-selected')).toBe('true');
  expect(tab.closest('[title]')?.getAttribute('title') ?? tab.getAttribute('title')).toContain('Project P · Claude Code · Idle');
  visit('/threads/a');
  expect(screen.getByRole('tab', { name: 'Agent one — Project P — Claude Code' }).getAttribute('aria-selected')).toBe('false');
  fireEvent.click(screen.getByRole('tab', { name: 'Agent one — Project P — Claude Code' }));
  expect(screen.getByTestId('route').textContent).toBe('/sessions/s1');
});

it('uses the project route for project-scoped visits and stays untouched for unlisted sessions', () => {
  mount('/projects/p/sessions/s1');
  expect(useApplicationTabs.getState().open).toEqual([{ kind: 'agent', sessionId: 's1', projectId: 'p', projectScoped: true }]);
  visit('/sessions/gone');
  setTerms([agentRow('s1', 'Agent one'), agentRow('sched', 'job', { scheduled: true }), agentRow('si', 'sign', { providerSignIn: { providerId: 'x' } })]);
  expect(useApplicationTabs.getState().open).toHaveLength(1);
});

it('shows Working, Needs you and Error icons and quiet idle/exited tabs', () => {
  mount('/threads/a'); visit('/sessions/s1'); visit('/sessions/s2');
  expect(screen.queryByRole('img', { name: 'Working' })).toBeNull();
  act(() => useAgentStatus.setState({ byId: { s1: 'working', s2: 'blocked' } }));
  expect(screen.getByRole('img', { name: 'Working' })).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Needs you' })).toBeTruthy();
  setTerms([agentRow('s1', 'Agent one', { status: 'exited', exitCode: 2 }), agentRow('s2', 'Agent two', { status: 'exited', exitCode: 0 })]);
  expect(screen.getByRole('img', { name: 'Error' })).toBeTruthy();
  expect(screen.queryByRole('img', { name: 'Working' })).toBeNull();
  expect(screen.queryByRole('img', { name: 'Needs you' })).toBeNull();
});

it('marks an inactive agent tab Unread and clears the label when it becomes active', () => {
  mount('/threads/a'); visit('/sessions/s1'); visit('/threads/a');
  act(() => useUi.setState({ unread: { s1: true } }));
  expect(screen.getByRole('tab', { name: 'Agent one — Project P — Claude Code — Unread' })).toBeTruthy();
  visit('/sessions/s1');
  expect(screen.queryByRole('tab', { name: /Unread/ })).toBeNull();
});

it('prunes tabs only for loaded projects, never in-flight, host-owned or scope-hidden sessions', () => {
  mount('/threads/a'); visit('/sessions/s1'); visit('/sessions/s2'); visit('/threads/a');
  setTerms([agentRow('s1', 'Agent one'), agentRow('s2', 'Agent two')], false);
  setTerms([], false);
  expect(useApplicationTabs.getState().open.filter(t => t.kind === 'agent')).toHaveLength(2);
  resumingAgents.add('s1');
  act(() => useData.setState({ terminals: { p: [agentRow('s2', 'Agent two', { hostId: 'h' })] } as never, terminalsLoaded: { p: true } }));
  expect(useApplicationTabs.getState().open.map(applicationTabId)).toContain('agent:s1');
  expect(useApplicationTabs.getState().open.map(applicationTabId)).toContain('agent:s2');
  resumingAgents.clear();
  act(() => useData.setState({ terminals: { p: [] } as never }));
  // s1 (no host) is pruned once it is no longer in flight.
  // s2 was last seen on a host: its absence may be host loss, so the tab stays.
  expect(useApplicationTabs.getState().open.map(applicationTabId)).toEqual(['thread:a', 'agent:s2']);
  expect(useApplicationTabs.getState().closed).toEqual([]);
});

it('prunes the active agent tab and returns to the fallback route', () => {
  mount('/threads/a'); visit('/sessions/s1');
  setTerms([]);
  expect(useApplicationTabs.getState().open.some(t => t.kind === 'agent')).toBe(false);
  expect(screen.getByTestId('route').textContent).toBe('/agents');
});

it('hides agent tabs when threads are off or the project window is scoped elsewhere', () => {
  useApplicationTabs.setState({ open: [{ kind: 'agent', sessionId: 's1', projectId: 'p', projectScoped: false }], closed: [], initializedScope: null });
  mount('/settings', false);
  expect(screen.queryByRole('tab', { name: /Agent one/ })).toBeNull();
  cleanup();
  h.scope = 'q';
  useApplicationTabs.setState({ open: [{ kind: 'agent', sessionId: 's1', projectId: 'p', projectScoped: false }], closed: [], initializedScope: 'q' });
  mount('/settings');
  expect(screen.queryByRole('tab', { name: /Agent one/ })).toBeNull();
  expect(useApplicationTabs.getState().open).toHaveLength(1);
});

it('copies the agent link and closes an agent only after confirm, reporting nothing extra on success', async () => {
  mount('/threads/a'); visit('/sessions/s1');
  const menu = (label: string) => fireEvent.click(screen.getByRole('menuitem', { name: label }));
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'Agent one — Project P — Claude Code' }));
  menu('Copy agent link');
  await waitFor(() => expect(h.copy).toHaveBeenCalledWith(expect.stringContaining('/sessions/s1')));
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'Agent one — Project P — Claude Code' }));
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  menu('Close agent');
  expect(h.closeTerminal).not.toHaveBeenCalled();
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'Agent one — Project P — Claude Code' }));
  menu('Close agent');
  await waitFor(() => expect(h.closeTerminal).toHaveBeenCalledWith('s1', 'p', { keepFinished: true }));
  await waitFor(() => expect(useApplicationTabs.getState().open.some(t => t.kind === 'agent')).toBe(false));
  expect(screen.getByTestId('route').textContent).toBe('/agents');
});

it('keeps the tab and toasts when closing the agent fails; copy failure toasts', async () => {
  mount('/threads/a'); visit('/sessions/s1');
  h.closeTerminal.mockRejectedValueOnce(new Error('x'));
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'Agent one — Project P — Claude Code' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Close agent' }));
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Could not close agent', 'error'));
  expect(useApplicationTabs.getState().open.some(t => t.kind === 'agent')).toBe(true);
  h.copy.mockRejectedValueOnce(new Error('no'));
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'Agent one — Project P — Claude Code' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy agent link' }));
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Could not copy agent link', 'error'));
});

it('closing an agent tab keeps the process running and offers reopen for a live session', () => {
  mount('/threads/a'); visit('/sessions/s1'); visit('/threads/a');
  fireEvent.click(screen.getAllByRole('button', { name: /Close/ }).find(b => b.closest('[data-tab-id="agent:s1"]') || b.getAttribute('aria-label')?.includes('Agent one'))!);
  expect(h.closeTerminal).not.toHaveBeenCalled();
  expect(useApplicationTabs.getState().closed.map(applicationTabId)).toEqual(['agent:s1']);
});


function mountDropTarget() {
  const { container } = render(<div className="split-workspace"><div data-split-pane-id="pane-1"><textarea /></div></div>);
  const pane = container.querySelector<HTMLElement>('[data-split-pane-id]')!;
  vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 500, 300));
  const child = pane.querySelector('textarea')!;
  const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
  const start = (tab: HTMLElement) => fireEvent.dragStart(tab, { dataTransfer });
  const event = (type: string, x: number, y: number) => {
    const drag = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(drag, 'dataTransfer', { value: dataTransfer });
    return fireEvent(child, drag);
  };
  return { start, event, child, dataTransfer, workspace: pane.parentElement! };
}

it('previews the edge under the pointer, splits at release and focuses an already visible tab', () => {
  mount(); visit('/threads/b'); visit('/threads/a');
  const { start, event, child, dataTransfer } = mountDropTarget();
  const layout = createSinglePaneLayout({ kind: 'thread', threadId: 'a', projectId: null });
  useSplitWorkspace.setState({ layout });
  const order = [...tabs()];
  const childDrop = vi.fn();
  child.addEventListener('drop', childDrop);
  start(order[1]!);
  expect(event('dragover', 110, 250)).toBe(false);
  expect(document.querySelector('.split-drag-overlay-label')?.textContent).toBe('Split left');
  expect(dataTransfer.dropEffect).toBe('move');
  fireEvent(child, new MouseEvent('dragleave', { bubbles: true, relatedTarget: child.parentElement }));
  expect(document.querySelector<HTMLElement>('.split-drag-overlay')?.style.display).toBe('block');
  fireEvent.dragLeave(child, { relatedTarget: null });
  expect(document.querySelector<HTMLElement>('.split-drag-overlay')?.style.display).toBe('none');
  event('dragover', 350, 115);
  expect(document.querySelector('.split-drag-overlay-label')?.textContent).toBe('Split top');
  event('drop', 350, 390);
  expect(childDrop).not.toHaveBeenCalled();
  const after = useSplitWorkspace.getState().layout!;
  expect(after.root).toMatchObject({ type: 'split', dir: 'col' });
  expect(listPanes(after.root).map(p => p.content)).toEqual([
    { kind: 'thread', threadId: 'a', projectId: null }, { kind: 'thread', threadId: 'b', projectId: null }
  ]);
  expect(tabs()).toEqual(order);
  expect(screen.getByTestId('route').textContent).toBe('/threads/b');
  expect(document.querySelector('.split-drag-overlay')).toBeNull();
  start(order[0]!);
  event('dragover', 590, 250);
  expect(document.querySelector('.split-drag-overlay-label')?.textContent).toContain('Already open');
  event('drop', 590, 250);
  expect(useSplitWorkspace.getState().layout?.root).toBe(after.root);
  expect(screen.getByTestId('route').textContent).toBe('/threads/a');
});

it('cancels tab drops on dragend and navigation and ignores unsupported and external drags', () => {
  mount(); openMachineSetup(); visit('/threads/a');
  const { start, event, workspace } = mountDropTarget();
  start(tabs()[1]!);
  expect(event('dragover', 590, 250)).toBe(true);
  fireEvent.dragEnd(tabs()[1]!);
  start(tabs()[0]!);
  fireEvent.dragOver(workspace);
  event('dragover', 590, 250);
  useSplitWorkspace.setState({ scopeKey: 'project:q' });
  expect(event('dragover', 590, 250)).toBe(true);
  expect(event('drop', 590, 250)).toBe(true);
  useSplitWorkspace.setState({ scopeKey: 'global' });
  fireEvent.dragEnd(tabs()[0]!);
  expect(event('drop', 590, 250)).toBe(true);
  start(tabs()[0]!);
  visit('/settings');
  expect(document.querySelector('.split-drag-overlay')).toBeNull();
  expect(event('drop', 590, 250)).toBe(true);
  expect(useSplitWorkspace.getState().layout).toBeNull();
});

it('uses the destination scope for a CLI agent and preserves project layout isolation', () => {
  mount('/sessions/s1'); visit('/threads/b'); visit('/projects/p/threads/a');
  useSplitWorkspace.setState({ scopeKey: 'project:p', layout: createSinglePaneLayout({ kind: 'thread', threadId: 'a', projectId: 'p' }) });
  const { start, event } = mountDropTarget();
  start(tabs()[1]!);
  expect(event('dragover', 590, 250)).toBe(true);
  fireEvent.dragEnd(tabs()[1]!);
  start(tabs()[0]!);
  event('drop', 350, 250);
  expect(useSplitWorkspace.getState().layout?.root).toMatchObject({ content: { kind: 'agent-session', sessionId: 's1', projectId: 'p' } });
  expect(screen.getByTestId('route').textContent).toBe('/projects/p/sessions/s1');
});

it('opens a pinned item at its own subpath in the existing plugin pane', () => {
  seed(pin('one'), pin('two')); mountAt('/plugins/test-plugin/docs/one');
  useSplitWorkspace.setState({ layout: createSinglePaneLayout({ kind: 'plugin-panel', pluginId: 'test-plugin', panelPath: 'docs', subPath: 'one' }) });
  const { start, event } = mountDropTarget();
  start(tabs()[1]!);
  event('drop', 590, 250);
  expect(h.select).toHaveBeenCalledWith('p');
  expect(screen.getByTestId('route').textContent).toBe('/plugins/test-plugin/docs/two');
  expect(listPanes(useSplitWorkspace.getState().layout!.root)).toHaveLength(1);
});

it('shows the restore chip only while agents restore, and opens the Agents board from it', () => {
  mount('/threads/a');
  expect(screen.queryByTestId('restore-chip')).toBeNull();
  act(() => { useData.setState({ restoringAgents: { total: 3, done: 1, failed: 0, phase: 'running' } } as never); });
  fireEvent.click(screen.getByTestId('restore-chip'));
  expect(screen.getByTestId('route').textContent).toBe(getAgentsRoutePath());
  act(() => { useData.setState({ restoringAgents: null } as never); });
  expect(screen.queryByTestId('restore-chip')).toBeNull();
});

it('marks thread and agent tabs with their harness, names it, and filters the overflow list by it', () => {
  useThreads.setState({ threads: [row('a', 'p', { providerId: 'claude-code' }), row('b', 'p', { providerId: 'codex' })] });
  useData.setState({ terminals: { p: [agentRow('s1', 'Agent one', { profile: 'codex-yolo' })] } });
  mount('/threads/a'); visit('/threads/b'); visit('/sessions/s1');
  const marks = [...document.querySelectorAll('.titlebar-thread [role="tab"] .application-tab-harness, [role="tab"] .application-tab-harness')];
  expect(marks.map(mark => mark.getAttribute('data-harness'))).toEqual(['claude-code', 'codex', 'codex']);
  expect(marks[2]!.classList.contains('application-tab-harness--yolo')).toBe(true);
  expect(screen.getByRole('tab', { name: 'Thread a — Project P — Claude Code' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Agent one — Project P — Codex (YOLO)' })).toBeTruthy();
  const menu = document.querySelector('details')!;
  menu.open = true; fireEvent(menu, new Event('toggle'));
  const results = document.querySelector('.titlebar-threads-results')! as HTMLElement;
  expect(results.textContent).toContain('Codex (YOLO)');
  fireEvent.change(screen.getByRole('textbox', { name: 'Find an open tab' }), { target: { value: 'claude code' } });
  expect(within(results).getAllByRole('button')).toHaveLength(1);
  expect(results.textContent).toContain('Thread a');
});
