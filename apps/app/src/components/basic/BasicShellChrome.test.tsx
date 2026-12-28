// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect } from 'react';
import type { DragEndEvent } from '@dnd-kit/core';
import * as sortable from '../sidebarSortable.js';
import type { BasicSidebarSectionProps } from '@zana-ai/zcc-plugin-sdk/app';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ThreadListItem } from '../../thread-store.js';
import { BasicTeamActions } from './BasicTeamActions.js';
import { BasicConversationSidebar, BasicShellHeading, BasicUiModeSwitch, BasicUnsupportedDestination, MobileInterfaceView } from './BasicShellChrome.js';
import type { ProfileShell } from '../work-modes/use-view-profiles.js';
import { DEFAULT_VIEW } from '../../lib/view-profiles.js';
import { getBasicUiMode, setBasicUiMode } from '../../lib/basic-ui.js';
import zanaGlyph from '../../assets/zana-glyph.svg';
import { MobileNavDismiss } from '../mobile-nav-context.js';
import { PluginUpdateCount } from '../../updates/PluginUpdateCount.js';
import { DEFAULT_BASIC_CONVERSATION_VIEW, useBasicConversationView } from './basic-conversation-view.js';
import { act, waitFor } from '@testing-library/react';

const slots = vi.hoisted(() => ({ panels: [] as PluginNavPanelRegistration[] }));
vi.mock('../../plugins/plugin-slots.js', () => ({ listNavPanels: () => slots.panels, subscribePluginSlots: () => () => {} }));
const data = vi.hoisted(() => ({ threads: [] as ThreadListItem[], loading: false, scoped: null as string | null, ensure: vi.fn(), remove: vi.fn(), upsert: vi.fn() }));
const actions = vi.hoisted(() => ({
  archive: vi.fn(), unarchive: vi.fn(), pin: vi.fn(), unpin: vi.fn(), read: vi.fn(), unread: vi.fn(), rename: vi.fn(),
  copy: vi.fn(), move: vi.fn(), toast: vi.fn(), openNew: vi.fn(), leaveProject: vi.fn()
}));
vi.mock('../../store.js', () => ({
  useData: (selector: (state: unknown) => unknown) => selector({ projects: [
    { id: 'p1', name: 'Personal' }, { id: 'p2', name: 'Website', color: '#2f81f7' },
    { id: 'ssh', name: 'Build checkout', hostId: 'worker', remote: { host: 'builder' } },
    { id: 'paired', name: 'Linux checkout', hostId: 'linux' }
  ] }),
  useUi: Object.assign((selector: (state: unknown) => unknown) => selector({ enterProjectFocus: vi.fn() }), {
    getState: () => ({ pushToast: actions.toast })
  }),
  errorMessage: (error: Error) => error.message,
  SIDEBAR_MIN: 256, SIDEBAR_MAX: 480
}));
const archive = vi.hoisted(() => ({ listeners: new Set<() => void>(), history: vi.fn() }));
vi.mock('../../thread-store.js', () => ({
  useThreads: Object.assign((selector: (state: unknown) => unknown) => selector(data), { getState: () => data }),
  onThreadArchived: (listener: () => void) => { archive.listeners.add(listener); return () => archive.listeners.delete(listener); }
}));
vi.mock('../../lib/product-client.js', () => ({ product: { threads: { ...actions, history: archive.history }, windows: { openNew: actions.openNew, leaveProject: actions.leaveProject } } }));
vi.mock('../../lib/copy-text.js', () => ({ copyTextOrFail: actions.copy }));
vi.mock('../../lib/session-move.js', () => ({ useSessionMove: { getState: () => ({ open: actions.move }) } }));
vi.mock('../../hooks/useEnsureThreads.js', () => ({ useEnsureThreads: () => data.ensure() }));
vi.mock('../../hooks/useHosts.js', () => ({ useHosts: () => [{ id: 'local', isPrimary: true }], primaryHost: (hosts: { id: string }[]) => hosts[0] }));
vi.mock('../Sidebar.js', () => ({ useSidebarItems: () => ({ items: [], collapsed: false }) }));
vi.mock('../../lib/windowScope.js', () => ({ getScopedProjectId: () => data.scoped }));

function thread(id: string, patch: Partial<ThreadListItem> = {}): ThreadListItem {
  return { id, projectId: 'p1', hostId: 'local', environmentId: null, providerId: 'fake', status: 'idle', title: `Chat ${id}`, createdAt: 1, cwd: null, branchName: null, isWorktree: false, ...patch };
}
function RouteProbe() { const location = useLocation(); return <output data-testid="route">{location.pathname + location.search + location.hash}</output>; }
function LinkToThread() { return <Link to="/threads/two">Open thread directly</Link>; }
function openChatSearch() {
  fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
  return screen.getByRole('searchbox', { name: 'Search chats' }) as HTMLInputElement;
}
function sidebar(path = '/') {
  const onNavigate = vi.fn();
  render(<MemoryRouter initialEntries={[path]}><BasicConversationSidebar onNavigate={onNavigate} /><RouteProbe /></MemoryRouter>);
  return onNavigate;
}
afterEach(() => { cleanup(); useBasicConversationView.setState({ view: { ...DEFAULT_BASIC_CONVERSATION_VIEW }, conversationsCollapsed: false }); archive.history.mockReset(); archive.listeners.clear(); slots.panels = []; data.threads = []; data.loading = false; data.scoped = null; data.ensure.mockClear(); setBasicUiMode('advanced'); });

it('shows the current interface view in mobile navigation and dismisses it after a change', () => {
  const onChange = vi.fn();
  render(<MemoryRouter initialEntries={['/agents']}><MobileInterfaceView onChange={onChange} /><RouteProbe /></MemoryRouter>);
  const advanced = screen.getByRole('button', { name: 'Interface view Advanced' });
  fireEvent.click(advanced);
  let sheet = within(screen.getByRole('dialog', { name: 'Interface view' }));
  expect(sheet.getByRole('button', { name: 'Advanced' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(sheet.getByRole('button', { name: 'Advanced' }));
  expect(onChange).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(advanced);
  fireEvent.click(advanced);
  sheet = within(screen.getByRole('dialog', { name: 'Interface view' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Basic' }));
  expect(getBasicUiMode()).toBe('basic');
  expect(screen.getByTestId('route').textContent).toBe('/');
  expect(screen.getByRole('button', { name: 'Interface view Basic' })).toBeTruthy();
  expect(onChange).toHaveBeenCalledOnce();
});

describe('Basic conversation navigation', () => {
  it('opens the primary assistant and reuses its conversation', async () => {
    const open = vi.fn().mockResolvedValue('one');
    slots.panels = [{
      id: 'directory', pluginId: 'example', title: 'Bots', icon: 'Bot', generation: 1, component: () => null,
      experimental_profileBots: { open, list: async () => [
        { id: 'primary', name: 'Zana', projectId: 'p1', primaryInBasic: true, mainThreadId: 'one' }
      ] }
    }];
    data.threads = [thread('one')];
    const onNavigate = sidebar();
    const assistant = await screen.findByRole('button', { name: 'Zana', exact: true });
    const rail = screen.getByRole('complementary', { name: 'Conversations' });
    const recent = within(rail).getByRole('navigation', { name: 'Recent conversations' });
    const newChat = within(rail).getByRole('link', { name: 'New chat' });
    const toggle = within(recent).getByRole('button', { name: 'Conversations' });
    expect(rail.firstElementChild?.contains(newChat)).toBe(true);
    expect(rail.firstElementChild?.contains(assistant)).toBe(true);
    expect(assistant.getAttribute('aria-roledescription')).toBe('sortable');
    expect(newChat.getAttribute('aria-roledescription')).toBe('sortable');
    expect(screen.getByRole('button', { name: /Search everything/ }).hasAttribute('aria-roledescription')).toBe(false);
    expect(recent.firstElementChild?.contains(toggle)).toBe(true);
    expect(within(recent).queryByRole('searchbox', { name: 'Search chats' })).toBeNull();
    expect(assistant.getAttribute('aria-describedby')).toBe(within(assistant).getByText('Your super agent').id);
    expect(screen.queryByRole('link', { name: /Chat one/ })).toBeNull();
    fireEvent.click(assistant);
    await waitFor(() => expect(screen.getByTestId('route').textContent).toBe('/threads/one'));
    expect(assistant.getAttribute('aria-current')).toBe('page');
    expect(open).toHaveBeenCalledWith('example', 'primary');
    expect(onNavigate).toHaveBeenCalledOnce();
    fireEvent.click(assistant);
    expect(open).toHaveBeenCalledOnce();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(newChat);
    expect(screen.getByTestId('route').textContent).toBe('/');
    open.mockRejectedValueOnce(new Error('Assistant is offline'));
    fireEvent.click(assistant);
    expect((await screen.findByRole('alert')).textContent).toBe('Assistant is offline');
    fireEvent.click(assistant);
    await waitFor(() => expect(screen.getByTestId('route').textContent).toBe('/threads/one'));
  });
  it('keeps the current chat when a pending Zana open finishes after navigation', async () => {
    let finishOpen!: (threadId: string) => void;
    const open = vi.fn().mockRejectedValueOnce('offline').mockReturnValueOnce(new Promise<string>(resolve => { finishOpen = resolve; }));
    slots.panels = [{
      id: 'directory', pluginId: 'example', title: 'Bots', icon: 'Bot', generation: 1, component: () => null,
      experimental_profileBots: { open, list: async () => [
        { id: 'primary', name: 'Zana', projectId: 'p1', primaryInBasic: true }
      ] }
    }];
    const onNavigate = vi.fn();
    render(<MemoryRouter><BasicConversationSidebar onNavigate={onNavigate} /><RouteProbe /><LinkToThread /></MemoryRouter>);
    const assistant = await screen.findByRole('button', { name: 'Zana' });
    fireEvent.click(assistant);
    expect((await screen.findByRole('alert')).textContent).toBe('Could not open the conversation.');
    fireEvent.click(assistant);
    expect(assistant.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(screen.getByRole('link', { name: 'Open thread directly' }));
    await act(async () => { finishOpen('zana-home'); });
    expect(screen.getByTestId('route').textContent).toBe('/threads/two');
    expect(assistant.getAttribute('aria-busy')).toBe('false');
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('keeps conversations collapsed after reopening the drawer and shows results during search', () => {
    data.threads = [thread('one'), thread('two', { title: 'Website outline' })];
    const drawer = (open: boolean) => <MemoryRouter><MobileNavDismiss.Provider value={() => {}}>
      {open && <BasicConversationSidebar onNavigate={() => {}} />}
    </MobileNavDismiss.Provider></MemoryRouter>;
    const view = render(drawer(true));
    const toggle = () => screen.getByRole('button', { name: 'Conversations', exact: true });
    const list = () => document.getElementById(toggle().getAttribute('aria-controls')!)!;
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle());
    expect(list().hidden).toBe(true);
    expect(screen.queryByRole('link', { name: /Website outline/ })).toBeNull();
    view.rerender(drawer(false));
    view.rerender(drawer(true));
    expect(toggle().getAttribute('aria-expanded')).toBe('false');

    const search = openChatSearch();
    expect(search.closest('.basic-ui-chat-search')?.nextElementSibling?.contains(toggle())).toBe(true);
    fireEvent.change(search, { target: { value: 'website' } });
    expect(list().hidden).toBe(false);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('link', { name: /Website outline/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Chat one/ })).toBeNull();
    fireEvent.change(search, { target: { value: ' ' } });
    expect(list().hidden).toBe(true);
    fireEvent.click(toggle());
    expect(screen.getByRole('link', { name: /Chat one/ })).toBeTruthy();
  });

  it.each([null, 'p1'])('keeps desktop window controls in Basic (%s)', scopedProjectId => {
    vi.stubGlobal('cc', {});
    actions.openNew.mockClear();
    actions.leaveProject.mockClear();
    try {
      data.scoped = scopedProjectId;
      setBasicUiMode('basic');
      sidebar();
      fireEvent.click(screen.getByRole('button', { name: 'New Window' }));
      expect(actions.openNew).toHaveBeenCalledExactlyOnceWith(scopedProjectId ?? undefined, 'basic');
      const back = screen.queryByRole('button', { name: 'Back to all projects' });
      if (scopedProjectId) {
        fireEvent.click(back!);
        expect(actions.leaveProject).toHaveBeenCalledExactlyOnceWith('home');
      } else {
        expect(back).toBeNull();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('provides the shared desktop resize handle and omits it inside the mobile drawer', () => {
    const view = render(<MemoryRouter><BasicConversationSidebar onNavigate={() => {}} /></MemoryRouter>);
    const handle = screen.getByRole('separator');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-valuemin')).toBe('256');
    expect(handle.getAttribute('aria-valuemax')).toBe('480');
    expect(handle.getAttribute('title')).toBe('Drag to resize · double-click to reset');
    view.rerender(<MemoryRouter><MobileNavDismiss.Provider value={() => {}}><BasicConversationSidebar onNavigate={() => {}} /></MobileNavDismiss.Provider></MemoryRouter>);
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Projects', exact: true })).toBeNull();
  });

  it('shows native conversations and project context, excludes archived/hidden rows and searches', () => {
    data.threads = [thread('one'), thread('two', { projectId: 'p2', title: 'Website outline', status: 'error' }), thread('hidden', { visibility: 'hidden', parentThreadId: 'one' }), thread('archived', { archivedAt: 1 })];
    const onNavigate = sidebar('/threads/one');
    expect(screen.getByRole('link', { name: /Chat one/ }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Website')).toBeTruthy();
    expect(screen.getByText('Error')).toBeTruthy();
    expect(screen.queryByText('Chat hidden')).toBeNull();
    expect(screen.queryByText('Chat archived')).toBeNull();
    fireEvent.change(openChatSearch(), { target: { value: 'WEBSITE' } });
    expect(screen.queryByText('Chat one')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: /Website outline/ }));
    expect(screen.getByTestId('route').textContent).toBe('/threads/two');
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(data.ensure).toHaveBeenCalled();
  });

  it('opens chat search on demand and restores focus and results when it closes', () => {
    data.threads = [thread('one'), thread('two', { projectId: 'p2', title: 'Website outline' })];
    sidebar();
    const trigger = screen.getByRole('button', { name: 'Search chats' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('searchbox')).toBeNull();
    const input = openChatSearch();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole('button', { name: 'Clear chat search' })).toBeNull();
    fireEvent.change(input, { target: { value: 'Website' } });
    expect(screen.queryByText('Chat one')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear chat search' }));
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(screen.getByText('Chat one')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'absent' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('absent');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByText('Chat one')).toBeTruthy();
    expect(openChatSearch().value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Close chat search' }));
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it.each(['{', '{}', '[null,3]'])('recovers from a malformed project order (%s) and saves a new one', saved => {
    const key = 'zcc.basicSidebarOrder.default/p2';
    const hook = vi.spyOn(sortable, 'useSortableSidebarNav');
    const actions = () => Array.from(document.querySelectorAll('[data-basic-sidebar-item^="basic-action:"]'), row => row.textContent);
    try {
      localStorage.setItem(key, saved);
      data.scoped = 'p2';
      sidebar('/projects/p2/threads/new');
      expect(actions()).toEqual(['New chat', 'Needs you', 'Files']);
      const drag = hook.mock.results.at(-1)!.value;
      act(() => drag.onDragEnd({ active: { id: 'basic-action:new-chat' }, over: { id: 'basic-action:files' } } as DragEndEvent));
      expect(actions()).toEqual(['Needs you', 'Files', 'New chat']);
      cleanup();
      sidebar('/projects/p2/threads/new');
      expect(actions()).toEqual(['Needs you', 'Files', 'New chat']);
      cleanup();
      data.scoped = 'p1';
      sidebar('/projects/p1/threads/new');
      expect(actions()).toEqual(['New chat', 'Needs you', 'Files']);
    } finally {
      localStorage.removeItem(key);
      hook.mockRestore();
    }
  });

  it('keeps a dedicated project window scoped for rows and new chats', () => {
    data.scoped = 'p2';
    data.threads = [thread('one'), thread('two', { projectId: 'p2' })];
    sidebar('/projects/p2/threads/two');
    expect(screen.queryByText('Chat one')).toBeNull();
    expect(screen.getByRole('link', { name: /Chat two/ }).getAttribute('href')).toBe('/projects/p2/threads/two');
    expect(screen.getByRole('link', { name: 'New chat' }).getAttribute('href')).toBe('/projects/p2/threads/new');
    expect(within(screen.getByRole('navigation', { name: 'Recent conversations' })).getByRole('button', { name: 'Search chats' })).toBeTruthy();
  });

  it('provides loading, empty, search-empty and unknown-project fallbacks', () => {
    data.loading = true;
    const view = render(<MemoryRouter><BasicConversationSidebar onNavigate={() => {}} /></MemoryRouter>);
    expect(within(screen.getByRole('navigation', { name: 'Recent conversations' })).getByRole('status').textContent).toBe('Loading conversations…');
    data.loading = false;
    view.rerender(<MemoryRouter><BasicConversationSidebar onNavigate={() => {}} /></MemoryRouter>);
    expect(within(screen.getByRole('navigation', { name: 'Recent conversations' })).getByRole('status').textContent).toBe('Your conversations will appear here.');
    data.threads = [thread('unknown', { projectId: 'unknown', title: null, hasPendingInteraction: true })];
    view.rerender(<MemoryRouter><BasicConversationSidebar onNavigate={() => {}} /></MemoryRouter>);
    expect(screen.getByText('New conversation')).toBeTruthy();
    expect(screen.getByText('Project unavailable')).toBeTruthy();
    expect(screen.getByText('Needs review')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'New conversation, Project unavailable, Needs review' })).toBeTruthy();
    fireEvent.change(openChatSearch(), { target: { value: 'absent' } });
    expect(within(screen.getByRole('navigation', { name: 'Recent conversations' })).getByRole('status').textContent).toBe('No matching conversations.');
  });

  it('marks finished conversations with unseen replies as Unread, except the open, live or archived ones', () => {
    data.threads = [
      thread('new', { lastReadSeq: 3, maxSeq: 5 }),
      thread('read', { lastReadSeq: 5, maxSeq: 5 }),
      thread('never', { lastReadSeq: null, maxSeq: 2 }),
      thread('open', { lastReadSeq: 1, maxSeq: 5 }),
      thread('live', { status: 'active', lastReadSeq: 1, maxSeq: 5 })
    ];
    sidebar('/threads/open');
    const row = screen.getByTestId('basic-chat-row-new');
    expect(row.dataset.rowStatus).toBe('Unread');
    expect(row.className).toContain('is-unread');
    expect(row.getAttribute('aria-label')).toBe('Chat new, Personal, unread');
    expect(within(row).getByText('Unread')).toBeTruthy();
    for (const id of ['read', 'never', 'open']) {
      expect(screen.queryByTestId(`basic-chat-unread-${id}`)).toBeNull();
      expect(screen.getByTestId(`basic-chat-row-${id}`).className).not.toContain('is-unread');
      expect(screen.getByTestId(`basic-chat-row-${id}`).dataset.rowStatus).toBe('Idle');
    }
    expect(screen.queryByTestId('basic-chat-unread-live')).toBeNull();
    expect(within(screen.getByRole('link', { name: 'Chat live, Personal, Working' })).getByText('Working')).toBeTruthy();
    expect(screen.getByTestId('basic-chat-row-live').dataset.rowStatus).toBe('Working');
  });

  it('shows Unread even inside a project window where no project label is rendered', () => {
    data.scoped = 'p1';
    data.threads = [thread('new', { lastReadSeq: 0, maxSeq: 1 }), thread('archived', { archivedAt: 1, lastReadSeq: 0, maxSeq: 1 })];
    useBasicConversationView.setState({ view: { ...DEFAULT_BASIC_CONVERSATION_VIEW, status: 'all' } });
    archive.history.mockResolvedValue([]);
    sidebar('/projects/p1/threads/new2');
    expect(screen.getByTestId('basic-chat-row-new').getAttribute('aria-label')).toBe('Chat new, unread');
    expect(screen.getByTestId('basic-chat-unread-new')).toBeTruthy();
    expect(screen.queryByTestId('basic-chat-unread-archived')).toBeNull();
  });

  it('pages one flat list and keeps an older active conversation visible', () => {
    data.threads = Array.from({ length: 41 }, (_, i) => thread(String(i), { updatedAt: 100 - i, projectId: i % 2 ? 'p2' : 'p1' }));
    sidebar('/threads/40');
    expect(screen.getByRole('link', { name: 'Chat 40, Personal' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByText('Chat 30')).toBeNull();
    expect(screen.getAllByRole('link').filter(link => link.dataset.testid?.startsWith('basic-chat-row-'))).toHaveLength(31);
    fireEvent.click(screen.getByRole('button', { name: 'Show more conversations' }));
    expect(screen.getByText('Chat 30')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more conversations' })).toBeNull();
  });

  it('shows no project headers, names the project under each title, and searches project names', () => {
    data.threads = [thread('one', { updatedAt: 3 }), thread('two', { projectId: 'p2', title: 'Design a homepage', updatedAt: 2, status: 'active' }), thread('three', { projectId: 'p2', updatedAt: 1 })];
    sidebar();
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Website' })).toBeNull();
    const rows = screen.getAllByRole('link').filter(link => link.dataset.testid?.startsWith('basic-chat-row-'));
    expect(rows.map(link => link.getAttribute('aria-label'))).toEqual(['Chat one, Personal', 'Design a homepage, Website, Working', 'Chat three, Website']);
    const personal = within(rows[0]!).getByText('Personal');
    const website = within(rows[1]!).getByText('Website');
    expect(personal.className).toBe('basic-ui-chat-project');
    expect(website.className).toBe('basic-ui-chat-project');
    expect(website.getAttribute('style')).toBeNull();
    expect(within(rows[1]!).getByText('Working')).toBeTruthy();
    fireEvent.change(openChatSearch(), { target: { value: '  WEBSITE  ' } });
    expect(screen.getAllByRole('link').filter(link => link.dataset.testid?.startsWith('basic-chat-row-'))).toHaveLength(2);
  });

  it('omits the project label inside a dedicated project window', () => {
    data.scoped = 'p1';
    data.threads = [thread('one'), thread('two', { projectId: 'p2' })];
    sidebar();
    const row = screen.getByRole('link', { name: 'Chat one' });
    expect(row.querySelector('.basic-ui-chat-meta')).toBeNull();
    expect(screen.queryByText('Chat two')).toBeNull();
  });
});

describe('Basic shell controls', () => {
  it('provides labeled buttons with tooltips and the current view selected', () => {
    render(<MemoryRouter><BasicUiModeSwitch /></MemoryRouter>);
    const basic = screen.getByRole('button', { name: 'Basic view' });
    const advanced = screen.getByRole('button', { name: 'Advanced view' });
    expect(basic.querySelector('.zana-brand-icon')).toBeTruthy();
    expect(advanced.querySelector('.lucide-panels-top-left')).toBeTruthy();
    for (const button of [basic, advanced]) {
      expect(button.classList.contains('composer-control-tooltip')).toBe(true);
      expect(button.hasAttribute('title')).toBe(false);
    }
    expect(advanced.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(basic);
    expect(basic.getAttribute('aria-pressed')).toBe('true');
    expect(advanced.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(advanced);
    expect(advanced.getAttribute('aria-pressed')).toBe('true');
    expect(basic.getAttribute('aria-pressed')).toBe('false');
  });

  it('puts New chat first when no assistant is available and shows the brand in the Advanced handoff', () => {
    render(<MemoryRouter><BasicConversationSidebar onNavigate={() => {}} /><BasicUnsupportedDestination /></MemoryRouter>);
    const sidebar = screen.getByRole('complementary', { name: 'Conversations' });
    expect(sidebar.firstElementChild?.contains(within(sidebar).getByRole('link', { name: 'New chat' }))).toBe(true);
    expect(within(sidebar).queryByRole('button', { name: 'Projects', exact: true })).toBeNull();
    expect(sidebar.querySelector('.zana-brand-icon')).toBeNull();
    const mark = document.querySelector('.basic-ui-unsupported > .zana-brand-icon') as HTMLElement;
    expect(mark.style.mask).toContain(zanaGlyph);
    expect(mark.getAttribute('aria-hidden')).toBe('true');
  });

  it('puts project New chat first in a dedicated Basic project window', () => {
    data.scoped = 'p2';
    render(<MemoryRouter><BasicConversationSidebar onNavigate={() => {}} /></MemoryRouter>);
    const sidebar = screen.getByRole('complementary', { name: 'Conversations' });
    const newChat = within(sidebar).getByRole('link', { name: 'New chat' });
    expect(sidebar.firstElementChild?.contains(newChat)).toBe(true);
    expect(newChat.getAttribute('href')).toBe('/projects/p2/threads/new');
    expect(within(sidebar).queryByRole('button', { name: 'Projects' })).toBeNull();
  });

  it.each<[string, string | null, string]>([
    ['/scheduler?scope=p#history', null, '/'],
    ['/projects/p2/inbox', 'p2', '/projects/p2/threads/new'],
    ['/threads/one?turn=2#message', null, '/threads/one?turn=2#message'],
    ['/projects/p2/threads/two', 'p2', '/projects/p2/threads/two'],
    ['/projects/p2/threads/new?prompt=hello', 'p2', '/projects/p2/threads/new?prompt=hello'],
    ['/?prompt=hello', null, '/?prompt=hello']
  ])('enters Basic from %s at the conversation or New chat', (from, scope, expected) => {
    data.scoped = scope;
    render(<MemoryRouter initialEntries={[from]}><BasicUiModeSwitch /><RouteProbe /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Basic view' }));
    expect(getBasicUiMode()).toBe('basic');
    expect(screen.getByTestId('route').textContent).toBe(expected);
  });

  it('opens an explicit Advanced-only link at the same destination', () => {
    setBasicUiMode('basic');
    render(<MemoryRouter initialEntries={['/scheduler?scope=p#history']}><BasicUnsupportedDestination /><RouteProbe /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Open in Advanced' }));
    expect(getBasicUiMode()).toBe('advanced');
    expect(screen.getByTestId('route').textContent).toBe('/scheduler?scope=p#history');
  });

  it('keeps the desktop toggle reachable in both states and uses the mobile menu on compact layouts', () => {
    const onToggleNavigation = vi.fn();
    const view = render(<BasicShellHeading compact={false} collapsed={false} onToggleNavigation={onToggleNavigation} />);
    const collapse = screen.getByRole('button', { name: 'Collapse sidebar' });
    expect(collapse.title).toBe('Collapse sidebar');
    expect(collapse.getAttribute('aria-expanded')).toBe('true');
    expect(collapse.getAttribute('aria-controls')).toBe('basic-conversation-sidebar');
    expect(collapse.querySelector('.lucide-panel-left-close')).toBeTruthy();
    expect(collapse.closest('.sidebar-trigger-overlay')).toBeTruthy();
    expect(collapse.closest('.basic-ui-shell-heading')?.textContent).toBe('');
    fireEvent.click(collapse);
    view.rerender(<BasicShellHeading compact={false} collapsed onToggleNavigation={onToggleNavigation} />);
    const expand = screen.getByRole('button', { name: 'Expand sidebar' });
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    expect(expand.querySelector('.lucide-panel-left')).toBeTruthy();
    fireEvent.click(expand);
    view.rerender(<BasicShellHeading compact collapsed onToggleNavigation={onToggleNavigation} />);
    const menu = screen.getByRole('button', { name: 'Open conversations' });
    expect(menu.querySelector('.lucide-menu')).toBeTruthy();
    expect(menu.closest('.sidebar-trigger-overlay')).toBeTruthy();
    fireEvent.click(menu);
    expect(onToggleNavigation).toHaveBeenCalledTimes(3);
  });

  it('retains search state while its sidebar is hidden', () => {
    data.threads = [thread('one'), thread('two', { projectId: 'p2' })];
    const view = render(<MemoryRouter><BasicConversationSidebar onNavigate={() => {}} /></MemoryRouter>);
    fireEvent.change(openChatSearch(), { target: { value: 'Website' } });
    view.rerender(<MemoryRouter><BasicConversationSidebar hidden onNavigate={() => {}} /></MemoryRouter>);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.getElementById('basic-conversation-sidebar')?.hidden).toBe(true);
    view.rerender(<MemoryRouter><BasicConversationSidebar onNavigate={() => {}} /></MemoryRouter>);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('Website');
    expect(screen.queryByText('Chat one')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    expect(screen.getByText('Chat one')).toBeTruthy();
  });
});

it('mounts Basic sections above history, deduplicates their threads and closes the drawer on navigation', () => {
  function Section({ registerThreads, openThread, projectIds, searchQuery }: BasicSidebarSectionProps) {
    useEffect(() => registerThreads(['one']), [registerThreads]);
    return <button onClick={() => openThread('one')}>{projectIds.join(',')} {searchQuery} shortcut</button>;
  }
  slots.panels = [{ id: 'panel', pluginId: 'sample', title: 'Sample', icon: 'List', generation: 1,
    component: () => null, experimental_basicSidebarSection: Section }];
  data.threads = [thread('one'), thread('two')];
  const onNavigate = sidebar();
  const shortcut = screen.getByRole('button', { name: /p1,p2 shortcut/ });
  expect(shortcut.compareDocumentPosition(screen.getByRole('heading', { name: 'Conversations' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText('Chat one')).toBeNull();
  expect(screen.getByRole('link', { name: 'Chat two, Personal' })).toBeTruthy();
  fireEvent.click(shortcut);
  expect(onNavigate).toHaveBeenCalledOnce();
  expect(screen.getByTestId('route').textContent).toBe('/threads/one');
  fireEvent.change(openChatSearch(), { target: { value: 'Scout' } });
  expect(screen.getByRole('button', { name: /Scout shortcut/ })).toBeTruthy();
});

it.each([null, 'ssh'] as const)('offers remote Projects only to bot sections and respects window scope (%s)', async scope => {
  data.scoped = scope;
  function Directory({ projectIds, registerThreads, openThread }: BasicSidebarSectionProps) {
    useEffect(() => registerThreads(['home']), [registerThreads]);
    return <button onClick={() => openThread('home')}>Directory {projectIds.join(',')}</button>;
  }
  const panel: PluginNavPanelRegistration = {
    id: 'directory', pluginId: 'crew', title: 'Directory', icon: 'Bot', generation: 1, component: () => null,
    experimental_basicSidebarSection: Directory,
    experimental_profileBots: { open: async () => 'home', list: async () => [
      { id: 'build', name: 'Build', projectId: 'ssh', mainThreadId: 'home', conversationThreadIds: ['reply', 'wrong-owner'] },
      { id: 'linux', name: 'Linux', projectId: 'paired', conversationThreadIds: ['paired-reply'] }
    ] }
  };
  slots.panels = [panel, {
    ...panel, id: 'other', pluginId: 'other', experimental_profileBots: undefined,
    experimental_basicSidebarSection: ({ projectIds }) => <output data-testid="ordinary-projects">{projectIds.join(',')}</output>
  }];
  const execution = { projectId: 'ssh', hostId: 'worker', originPluginId: 'crew' };
  data.threads = [
    thread('home', execution), thread('reply', execution), thread('outside-directory', execution),
    thread('wrong-owner', { ...execution, originPluginId: 'other' }),
    thread('paired-reply', { ...execution, projectId: 'paired', hostId: 'linux' })
  ];
  sidebar();
  const directory = screen.getByRole('button', { name: scope ? 'Directory ssh' : 'Directory p1,p2,ssh,paired' });
  expect(screen.getByTestId('ordinary-projects').textContent).toBe(scope ? '' : 'p1,p2');
  const reply = await screen.findByRole('link', { name: scope ? 'Chat reply' : 'Chat reply, Build checkout' });
  const prefix = scope ? '/projects/ssh' : '';
  expect(reply.getAttribute('href')).toBe(prefix + '/threads/reply');
  for (const id of ['home', 'wrong-owner', 'outside-directory']) expect(screen.queryByTestId('basic-chat-row-' + id)).toBeNull();
  expect(Boolean(screen.queryByTestId('basic-chat-row-paired-reply'))).toBe(!scope);
  fireEvent.click(directory);
  expect(screen.getByTestId('route').textContent).toBe(prefix + '/threads/home');
});

describe('Basic conversation view menu', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Conversation view options' }));
  const pick = (choice: string, option: string) => {
    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${choice}`) }));
    fireEvent.click(within(screen.getByRole('group', { name: choice })).getByRole('menuitemradio', { name: option }));
  };

  it('switches layouts without leaving the current chat and reveals collapsed groups during search', () => {
    data.threads = [thread('old', { updatedAt: 1 }), thread('web', { projectId: 'p2', updatedAt: 2 }),
      thread('recent', { updatedAt: 3 })];
    sidebar('/threads/web');
    const trigger = screen.getByRole('button', { name: 'Conversation view options' });
    const search = openChatSearch();
    const web = () => screen.getByRole('link', { name: 'Chat web, Website' });
    const chatOrder = () => within(screen.getByRole('navigation', {name:'Recent conversations'})).getAllByRole('link')
      .map(link => (link.querySelector('.basic-ui-chat-name')?.textContent ?? '') + (link.querySelector('.basic-ui-chat-project')?.textContent ?? ''));
    expect(chatOrder()).toEqual(['Chat recentPersonal', 'Chat webWebsite', 'Chat oldPersonal']);

    open();
    pick('Layout', 'By project');
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger.className).not.toContain('is-filtered');
    expect(chatOrder()).toEqual(['Chat recent', 'Chat old', 'Chat web']);
    expect(web().getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('route').textContent).toBe('/threads/web');
    const website = screen.getByRole('button', { name: 'Website' });
    fireEvent.click(website);
    expect(website.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Chat web, Website' })).toBeNull();
    fireEvent.change(search, { target: { value: 'Website' } });
    expect(website.getAttribute('aria-expanded')).toBe('true');
    expect(web()).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    expect(website.getAttribute('aria-expanded')).toBe('false');

    open();
    pick('Layout', 'Quiet list');
    expect(screen.queryByRole('button', { name: 'Website' })).toBeNull();
    expect(web().getAttribute('aria-current')).toBe('page');
  });

  it('sorts by title, hides automations and shows a filter summary', () => {
    data.threads = [thread('b', { title: 'Beta', updatedAt: 9 }), thread('a', { title: 'Alpha', updatedAt: 1 }),
      thread('bot', { title: 'Bot chat', originPluginId: 'bots', updatedAt: 5 })];
    sidebar();
    const names = () => within(screen.getByRole('navigation', { name: 'Recent conversations' })).getAllByRole('link').map(link => link.querySelector('.basic-ui-chat-name')?.textContent);
    expect(names()).toEqual(['Beta', 'Bot chat', 'Alpha']);
    open();
    expect(screen.getByRole('menu', { name: 'Conversation view options' })).toBeTruthy();
    pick('Sort by', 'Title');
    expect(names()).toEqual(['Alpha', 'Beta', 'Bot chat']);
    expect(screen.queryByTestId('basic-conversation-filter')).toBeNull();
    const toggle = screen.getByRole('menuitemcheckbox', { name: 'Automations' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(names()).toEqual(['Alpha', 'Beta']);
    expect(screen.getByTestId('basic-conversation-filter').textContent).toBe('No automations');
    expect(screen.getByRole('button', { name: 'Conversation view options' }).className).toContain('is-filtered');
    pick('Last activity', 'Today');
    expect(screen.getByText('No matching conversations.')).toBeTruthy();
    expect(screen.getByTestId('basic-conversation-filter').textContent).toBe('Today · No automations');
  });

  it('closes on Escape (returning focus) and on an outside click, and toggles submenus', () => {
    sidebar();
    open();
    const sortItem = screen.getByRole('menuitem', { name: /^Sort by/ });
    fireEvent.click(sortItem);
    expect(sortItem.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(sortItem);
    expect(screen.queryByRole('group', { name: 'Sort by' })).toBeNull();
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Conversation view options' }));
    open();
    fireEvent.pointerDown(screen.getByRole('menu'));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    open(); open();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('loads archived conversations from history for Archived and All, and reloads after an archive', async () => {
    archive.history
      .mockResolvedValueOnce({ rows: [{ id: 'old', projectId: 'p2', providerId: 'fake', title: 'Archived plan', updatedAt: 5, archivedAt: 6, hostId: 'local', createdAt: 2, originPluginId: null }], nextOffset: 40 })
      .mockResolvedValueOnce({ rows: [{ id: 'one', projectId: 'p1', providerId: 'fake', title: 'Stale copy', updatedAt: 1, archivedAt: 1 }] })
      .mockResolvedValue({ rows: [] });
    data.threads = [thread('one')];
    sidebar();
    expect(archive.history).not.toHaveBeenCalled();
    open();
    pick('Status', 'All');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Archived plan, Website, Archived' })).toBeTruthy());
    expect(within(screen.getByRole('link', { name: 'Archived plan, Website, Archived' })).getByText('Archived')).toBeTruthy();
    expect(archive.history).toHaveBeenNthCalledWith(1, { archived: 'archived', offset: 0 });
    expect(archive.history).toHaveBeenNthCalledWith(2, { archived: 'archived', offset: 40 });
    expect(screen.getByRole('link', { name: 'Chat one, Personal' })).toBeTruthy();
    expect(screen.queryByText('Stale copy')).toBeNull();
    expect(screen.getByTestId('basic-conversation-filter').textContent).toBe('All');
    pick('Status', 'Archived');
    expect(screen.getByRole('link', { name: 'Archived plan, Website, Archived' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Chat one, Personal' })).toBeNull();
    const calls = archive.history.mock.calls.length;
    act(() => { for (const listener of archive.listeners) listener(); });
    await waitFor(() => expect(archive.history.mock.calls.length).toBeGreaterThan(calls));
  });

  it('reports a failed archived load', async () => {
    archive.history.mockRejectedValue(new Error('offline'));
    data.scoped = 'p1';
    useBasicConversationView.setState({ view: { ...DEFAULT_BASIC_CONVERSATION_VIEW, status: 'archived' } });
    sidebar();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Archived conversations could not be loaded'));
    expect(archive.history).toHaveBeenCalledWith({ archived: 'archived', offset: 0, projectId: 'p1' });
  });
});

describe('Basic conversation row actions', () => {
  const trigger = () => screen.getByRole('button', { name: 'Actions for Chat one' });
  const item = (name: string) => screen.getByRole('menuitem', { name, exact: true });
  const choose = (name: string) => { fireEvent.click(trigger()); fireEvent.click(item(name)); };

  afterEach(() => {
    Object.values(actions).forEach(mock => mock.mockReset());
    data.remove.mockClear();
    data.upsert.mockClear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('opens by right-click or keyboard, returns focus on Escape and copies the row ID without opening it', async () => {
    data.threads = [thread('one')];
    const onNavigate = sidebar();
    fireEvent.contextMenu(screen.getByTestId('basic-chat-row-one'));
    expect(document.activeElement).toBe(item('Pin'));
    fireEvent.keyDown(item('Pin'), { key: 'Escape' });
    expect(document.activeElement).toBe(trigger());
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    fireEvent.click(item('Copy conversation ID'));
    await waitFor(() => expect(actions.toast).toHaveBeenCalledWith('Conversation ID copied'));
    expect(actions.copy).toHaveBeenCalledWith('one');
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('route').textContent).toBe('/');
  });

  it.each([
    ['Pin', 'pin', {}], ['Unpin', 'unpin', { pinnedAt: 1 }],
    ['Mark as unread', 'unread', {}], ['Mark as read', 'read', { maxSeq: 5, lastReadSeq: 0 }]
  ] as const)('wires %s to the existing thread action and refreshes the roster', async (label, method, patch) => {
    data.threads = [thread('one', patch)];
    const changed = thread('one', { updatedAt: 10 });
    actions[method].mockResolvedValue({ thread: changed });
    sidebar();
    choose(label);
    expect(actions[method]).toHaveBeenCalledWith('one');
    await waitFor(() => expect(data.upsert).toHaveBeenCalledWith(changed));
  });

  it('uses the existing move dialog and lets users cancel or submit a rename', async () => {
    data.threads = [thread('one')];
    sidebar();
    choose('Move to project…');
    expect(actions.move).toHaveBeenCalledWith('one');
    choose('Rename');
    let dialog = within(screen.getByRole('dialog', { name: 'Rename conversation' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(actions.rename).not.toHaveBeenCalled();
    choose('Rename');
    dialog = within(screen.getByRole('dialog', { name: 'Rename conversation' }));
    fireEvent.change(dialog.getByRole('textbox', { name: 'Title' }), { target: { value: 'Updated title' } });
    actions.rename.mockResolvedValue({ thread: thread('one', { title: 'Updated title' }) });
    fireEvent.click(dialog.getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(data.upsert).toHaveBeenCalledWith(expect.objectContaining({ title: 'Updated title' })));
    expect(actions.rename).toHaveBeenCalledWith('one', 'Updated title');
  });

  it('confirms archive and returns the selected conversation to Basic new chat', async () => {
    data.threads = [thread('one')];
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal('confirm', confirm);
    actions.archive.mockResolvedValue({ ok: true });
    sidebar('/threads/one');
    choose('Archive');
    expect(actions.archive).not.toHaveBeenCalled();
    choose('Archive');
    expect(confirm).toHaveBeenCalledWith('Archive “Chat one”?');
    expect(actions.archive).toHaveBeenCalledWith('one');
    await waitFor(() => expect(screen.getByTestId('route').textContent).toBe('/'));
    expect(data.remove).toHaveBeenCalledWith('one');
  });

  it('reloads visible archive history when the archive response arrives before the roster event', async () => {
    data.threads = [thread('one')];
    useBasicConversationView.setState({ view: { ...DEFAULT_BASIC_CONVERSATION_VIEW, status: 'all' } });
    archive.history.mockResolvedValue({ rows: [] });
    actions.archive.mockResolvedValue({ ok: true });
    vi.stubGlobal('confirm', vi.fn(() => true));
    sidebar('/threads/two');
    await waitFor(() => expect(archive.history).toHaveBeenCalledTimes(1));
    choose('Archive');
    await waitFor(() => expect(archive.history).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('route').textContent).toBe('/threads/two');
  });

  it('offers only copy and restore for archived conversations and handles a retry after failure', async () => {
    archive.history.mockResolvedValue({ rows: [{ id: 'one', projectId: 'p1', providerId: 'fake', title: 'Chat one', updatedAt: 5, archivedAt: 6 }] });
    useBasicConversationView.setState({ view: { ...DEFAULT_BASIC_CONVERSATION_VIEW, status: 'archived' } });
    actions.unarchive.mockRejectedValueOnce(new Error('Environment unavailable')).mockResolvedValueOnce({ thread: thread('one') });
    sidebar();
    await screen.findByRole('button', { name: 'Actions for Chat one' });
    fireEvent.click(trigger());
    expect(screen.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual(['Copy conversation ID', 'Restore']);
    fireEvent.click(item('Restore'));
    await waitFor(() => expect(actions.toast).toHaveBeenCalledWith('Environment unavailable', 'error'));
    expect(data.upsert).not.toHaveBeenCalled();
    choose('Restore');
    await waitFor(() => expect(data.upsert).toHaveBeenCalledWith(thread('one')));
  });
});

it('keeps update shortcuts out of the Basic footer when plugins have updates', () => {
  render(<MemoryRouter>
    <PluginUpdateCount.Provider value={2}>
      <BasicConversationSidebar onNavigate={vi.fn()} />
    </PluginUpdateCount.Provider>
  </MemoryRouter>);
  const footer = screen.getByRole('link', { name: 'Settings' }).closest('.basic-ui-account-actions')!;
  expect(footer.querySelector('a[href="/settings/updates"]')).toBeNull();
  expect(footer.querySelector('.nav-badge')).toBeNull();
});

it('opens Settings in Advanced without changing modes for modified clicks', () => {
  setBasicUiMode('basic');
  const onNavigate = sidebar();
  const settings = screen.getByRole('link', { name: 'Settings' });
  for (const options of [{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }]) {
    fireEvent.click(settings, options);
    expect(getBasicUiMode()).toBe('basic');
    expect(onNavigate).not.toHaveBeenCalled();
  }
  fireEvent.click(settings);
  expect(getBasicUiMode()).toBe('advanced');
  expect(onNavigate).toHaveBeenCalledOnce();
  expect(screen.getByTestId('route').textContent).toBe('/settings');
});

it('shows the view’s bot collection in Basic and preserves the view when a bot opens', () => {
  const botPanel: PluginNavPanelRegistration = {id: 'directory', pluginId: 'crew', title: 'Directory', icon: 'Bot', generation: 1,
    component: () => null, experimental_profileBots: {list: async () => [], open: async () => 'home'},
    experimental_basicSidebarSection: ({viewPins, openThread}) => <button onClick={() => openThread('home')}>Open {viewPins?.ids.join(',')}</button>};
  slots.panels = [botPanel, {...botPanel, id: 'misc', experimental_profileBots: undefined, experimental_basicSidebarSection: () => <p>Other collection</p>}];
  const profile = {...DEFAULT_VIEW, pinnedBots: [{contributorId: 'crew', botId: 'scout'}]};
  const view = (visible: boolean) => {
    const shell = {profile, profiles: [profile], modes: [], useProfileRail: true,
      basicSections: visible ? [{ id: 'basic-section:crew/directory', panel: botPanel, Component: botPanel.experimental_basicSidebarSection }] : [],
      destinations: [{id: 'collection:bots', label: 'Bots', section: 'bots', visible, available: true}], botDirectory: {providers: [botPanel], bots: [], loading: false, errors: [], refresh: vi.fn()}} as unknown as ProfileShell;
    return <MemoryRouter><BasicConversationSidebar views={shell} onNavigate={vi.fn()} /><CurrentView/></MemoryRouter>;
  };
  function CurrentView() {
    const location = useLocation();
    return <output data-testid="active-view">{location.state?.viewProfileId} {location.pathname}</output>;
  }
  const mounted = render(view(false));
  expect(screen.queryByRole('button', {name: 'Open scout'})).toBeNull();
  mounted.rerender(view(true));
  expect(screen.queryByText('Other collection')).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Open scout'}));
  expect(screen.getByTestId('active-view').textContent).toBe('default /threads/home');
});

describe('Team chat', () => {
  it('shares plain preview text between bot sections, conversations and tooltips without changing history', async () => {
    data.threads = [thread('bot', { originPluginId: 'crew' }), thread('reply')];
    slots.panels = [{ id: 'directory', pluginId: 'crew', title: 'Directory', icon: 'Bot', generation: 1, component: () => null,
      experimental_basicSidebarSection: ({conversationPreviews}) => <p>{conversationPreviews?.get('bot')?.text}</p> }];
    const rows = [
      { id: 'bot', projectId: 'p1', originPluginId: 'crew', updatedAt: 5, preview: 'Andreas, **Slack** is ready' },
      { id: 'reply', projectId: 'p1', preview: '**Find, implement and [verify](https://example.test)' },
    ];
    archive.history.mockResolvedValue({ rows });
    sidebar();
    await screen.findByText('Andreas, Slack is ready');
    expect(screen.getByTitle('Find, implement and verify').textContent).toContain('Find, implement and verify');
    expect(rows[0].preview).toBe('Andreas, **Slack** is ready');
  });

  it('opens only decisions in scope, even when the regular list is filtered', () => {
    data.scoped = 'p1';
    data.threads = [thread('one', {hasPendingPeerReview:true}), thread('two', {hasPendingInteraction:true}),
      thread('closed', {archivedAt: 1, hasPendingInteraction:true}), thread('hidden', {visibility:'hidden', hasPendingInteraction:true}),
      thread('other', {projectId:'p2', hasPendingInteraction:true}), thread('idle')];
    sidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Needs you 2' }));
    const decisions = within(screen.getByRole('region', { name: 'Needs you' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(decisions.getAllByRole('button')).toHaveLength(3);
    fireEvent.click(decisions.getByRole('button', { name: /Chat one.*Message review/ }));
    expect(screen.getByTestId('route').textContent).toBe('/projects/p1/threads/one');
  });

  it('searches across saved messages, opens a matching sequence, and ignores stale responses', async () => {
    let resolve!: (result: unknown) => void;
    data.scoped = 'p1';
    archive.history.mockImplementationOnce(() => new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce({ rows: [{ id: 'old', title: 'Renewal', projectId: 'p1', archivedAt: 5,
        matchingMessage: { sequence: 42, text: 'Northwind seats' } }], nextOffset: 40 })
      .mockResolvedValueOnce({ rows: [{ id: 'another', title: 'Older report', projectId: 'p1' }] });
    sidebar();
    fireEvent.keyDown(document, { key: 'k', metaKey: true });
    const input = screen.getByRole('searchbox', { name: 'Search everything' });
    fireEvent.change(input, {target: {value: 'before'}});
    await waitFor(() => expect(archive.history).toHaveBeenCalledTimes(1));
    fireEvent.change(input, {target: {value: 'Northwind'}});
    await screen.findByText('Northwind seats');
    await act(async () => resolve({ rows: [{ id: 'stale', title: 'Stale result' }] }));
    expect(screen.queryByText('Stale result')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More conversations' }));
    await screen.findByText('Older report');
    expect(archive.history).toHaveBeenLastCalledWith({ projectId: 'p1', query: 'northwind', offset: 40, archived: 'all' });
    fireEvent.keyDown(input, {key: 'ArrowDown'});
    expect(document.activeElement?.textContent).toContain('Renewal');
    fireEvent.keyDown(document.activeElement!, {key:'ArrowUp'});
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, {key:'Enter'});
    expect(screen.getByTestId('route').textContent).toBe('/projects/p1/threads/old?message=42');
  });

  it('can recover from an unavailable search and closing an empty queue', async () => {
    archive.history.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({rows:[]});
    sidebar();
    fireEvent.click(screen.getByRole('button', {name:'Needs you'}));
    expect(screen.getByText('You’re all caught up.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name:'Back to conversations'}));
    expect(document.activeElement).toBe(screen.getByRole('button', {name:'Needs you'}));
    fireEvent.click(screen.getByRole('button', {name:'Search everything'}));
    const search = screen.getByRole('searchbox');
    fireEvent.change(search,{target:{value:'broken'}});
    await screen.findByRole('alert');
    fireEvent.change(search,{target:{value:'retry'}});
    await screen.findByText('No matches. Try a different search.');
    fireEvent.change(search,{target:{value:''}});
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows reply excerpts and reopens scoped recent files using the recorded source', async () => {
    const {appendThreadRecentItem} = await import('../thread/secondary-panel/threadRecentItems.js');
    const {consumePendingOpenFile} = await import('../thread/secondary-panel/useThreadOpenFileSignal.js');
    data.threads = [thread('files'), thread('other',{projectId:'p2'})];
    data.scoped = 'p1';
    appendThreadRecentItem('files', {kind:'file', source:'thread-storage', path:'reports/result.md'});
    appendThreadRecentItem('other', {kind:'file', source:'workspace', path:'private.txt'});
    archive.history.mockResolvedValue({rows:[{id:'files', projectId:'p1', preview:'Result ready'}]});
    sidebar();
    await screen.findByText('Result ready');
    fireEvent.click(screen.getByRole('button', {name:'Files'}));
    const files = within(screen.getByRole('region', {name:'Files'}));
    expect(files.queryByText('private.txt')).toBeNull();
    fireEvent.change(files.getByRole('searchbox'), {target:{value:'reports'}});
    fireEvent.click(files.getByRole('button', {name:/result.md/}));
    expect(consumePendingOpenFile('files')).toMatchObject({source:'thread-storage',path:'reports/result.md'});
    expect(screen.getByTestId('route').textContent).toBe('/projects/p1/threads/files');
  });

  it('searches contributed teammates by name and keeps navigation in the current window', async () => {
    const open = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('t1');
    slots.panels = [{id:'crew',pluginId:'people',generation:1,title:'Team',icon:'Bot',component:()=>null,
      experimental_profileBots:{open,list:async()=>[{id:'scout',name:'Scout',projectId:'p1'}]}}];
    archive.history.mockResolvedValue({rows:[]});
    sidebar();
    fireEvent.click(screen.getByRole('button',{name:'Search everything'}));
    fireEvent.change(screen.getByRole('searchbox'), {target:{value:'scout'}});
    const bot = await screen.findByRole('button',{name:/Scout/});
    fireEvent.click(bot);
    await screen.findByRole('alert');
    fireEvent.click(bot);
    await waitFor(() => expect(screen.getByTestId('route').textContent).toBe('/threads/t1'));
    expect(open).toHaveBeenCalledWith('people','scout');
  });
});

it('creates editable recurring and teammate requests without sending any messages', async () => {
  const insert = vi.fn();
  const open = vi.fn();
  slots.panels = [{id:'crew', pluginId:'people', generation:1, title:'Team', icon:'Bot', component:()=>null,
    experimental_profileBots:{open,list:async()=>[{id:'scout',name:'Scout',projectId:'p1'},{id:'sales',name:'Sales',projectId:'p1'}]}}];
  render(<BasicTeamActions owner="people" name="Scout" insert={insert} />);
  fireEvent.click(screen.getByRole('button', {name:'Make recurring'}));
  expect(insert).toHaveBeenCalledWith(expect.stringContaining('weekly routine'));
  fireEvent.click(await screen.findByRole('button',{name:'Ask a teammate'}));
  expect(screen.queryByText('Scout')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  const trigger = screen.getByRole('button', {name:'Ask a teammate'});
  const sales = screen.getByRole('button',{name:'Sales'});
  expect(document.activeElement).toBe(sales);
  fireEvent.keyDown(sales, {key:'Escape'});
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button',{name:'Cancel teammate selection'}));
  expect(insert).toHaveBeenCalledTimes(1);
  fireEvent.click(trigger);
  fireEvent.click(within(screen.getByRole('group',{name:'Ask a teammate'})).getByRole('button',{name:'Sales'}));
  expect(insert).toHaveBeenCalledWith(expect.stringContaining('Ask Sales'));
  expect(open).not.toHaveBeenCalled();
});

it('clears archived-only history when creating a new conversation and resets filters independently', () => {
  archive.history.mockResolvedValue({ rows: [] });
  useBasicConversationView.getState().update({ status: 'archived', sort: 'title', automations: false });
  sidebar();
  const search = openChatSearch();
  fireEvent.change(search, {target: {value:'old'}});
  fireEvent.click(screen.getByRole('link', {name:'New chat'}));
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(useBasicConversationView.getState().view.status).toBe('active');
  fireEvent.click(screen.getByRole('button',{name:'Clear filters: No automations'}));
  expect(useBasicConversationView.getState().view).toMatchObject({automations:true,sort:'title'});
});

it('keeps team search in the rail, restores focus and leaves the draft usable', () => {
  const reveal = vi.fn();
  render(<MemoryRouter><BasicConversationSidebar onNavigate={vi.fn()} reveal={reveal} /><textarea aria-label="Draft" /></MemoryRouter>);
  const trigger = screen.getByRole('button', { name: 'Search everything' });
  fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
  expect(reveal).toHaveBeenCalledOnce();
  const field = screen.getByRole('searchbox', { name: 'Search everything' });
  expect(field.closest('#basic-conversation-sidebar')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  const draft = screen.getByLabelText('Draft');
  draft.focus();
  expect(document.activeElement).toBe(draft);
  fireEvent.keyDown(draft, { key: 'Escape' });
  expect(screen.queryByRole('searchbox')).toBe(field);
  fireEvent.keyDown(draft, { key: 'k', metaKey: true });
  expect(document.activeElement).toBe(field);
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
