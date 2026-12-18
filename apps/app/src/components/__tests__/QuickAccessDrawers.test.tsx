// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxEntry, Project } from '@zana-ai/zcc-domain/product';
import type { AgentCard } from '../AgentBoard.js';
import type { ThreadListItem } from '../../thread-store.js';

const calls = vi.hoisted(() => ({ cards: [] as AgentCard[], inspectThread: vi.fn(), inspectAgentSession: vi.fn(), focusInboxEntry: vi.fn() }));
vi.mock('../../hooks/useAgentCards.js', () => ({ useAllAgentCards: () => calls.cards }));
vi.mock('../../lib/inspect-session.js', () => ({ inspectRouteProjectId: () => null, inspectThread: calls.inspectThread, inspectAgentSession: calls.inspectAgentSession }));
vi.mock('../../lib/view-profiles.js', () => ({ createAttentionProfileLookup: () => vi.fn() }));
vi.mock('../../lib/inboxNavigation.js', () => ({ focusInboxEntry: calls.focusInboxEntry, notificationProfile: () => ({ id: 'engineering', name: 'Engineering' }) }));

import { useUi, useData, useInbox, useInboxRead, useFavoriteAgents, favoriteKey } from '../../store.js';
import { useThreads } from '../../thread-store.js';
import { BotReplyNotifications } from '../../lib/bot-reply-notifications.js';
import { registerAppNavigate } from '../../lib/app-navigate.js';
import { sectionOfThread } from '../FavoriteAgentsDrawer.js';
import { QuickAccessDrawers } from '../QuickAccessDrawers.js';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk';
import { clearPluginSlots, interpretPluginApp } from '../../plugins/plugin-slots.js';

function entry(id: string, props: Partial<InboxEntry> = {}): InboxEntry {
  return { id, projectId: 'p1', ts: Date.UTC(2026, 8, 17), subject: id, docs: [], ...props } as InboxEntry;
}
function card(id: string, props: Partial<AgentCard> = {}, session: Partial<AgentCard['session']> = {}): AgentCard {
  return { projectId: 'p1', projectName: 'Design', state: 'idle', ...props,
    session: { id, title: id, status: 'running', ...session } } as AgentCard;
}
function thread(id: string, props: Partial<ThreadListItem> = {}): ThreadListItem {
  return { id, projectId: 'p1', title: id, status: 'idle', ...props } as ThreadListItem;
}
function setup() {
  return render(<MemoryRouter>
    <button className="titlebar-bell has-unread" onClick={() => useUi.getState().toggleNotificationsDrawer()}>Bell</button>
    <button className="titlebar-more" onClick={() => useUi.getState().toggleFavoritesDrawer()}>Star</button>
    <button>Workspace</button>
    <QuickAccessDrawers />
  </MemoryRouter>);
}
beforeEach(() => {
  vi.clearAllMocks();
  calls.cards = [];
  localStorage.clear();
  useUi.setState({ favoritesDrawerOpen: false, notificationsDrawerOpen: false, focusedProjectId: null });
  useData.setState({ projects: [{ id: 'p1', name: 'Design', color: '#234567' }] as Project[] });
  useInbox.setState({ entries: [] });
  useInboxRead.setState({ readIds: {} });
  useFavoriteAgents.setState({ favoriteIds: {} });
  useThreads.setState({ threads: [] });
});
afterEach(cleanup);

describe('quick access panel interactions', () => {
  it('opens the third tab with project-scoped activity and a live badge', () => {
    const id = 'activity-example';
    interpretPluginApp(id, definePluginApp(app => app.slots.navPanel({
      id: 'example', title: 'Example', icon: 'Bell', component: () => null,
      experimental_activityPanel: ({ projectId, onNavigate, onWorkingCountChange }) => (
        <button onClick={onNavigate} ref={node => { if (node) onWorkingCountChange(projectId ? 1 : 2); }}>
          Activity for {projectId ?? 'all projects'}
        </button>
      )
    })));
    try {
      setup();
      fireEvent.click(screen.getByText('Bell'));
      expect(screen.queryByRole('button', { name: 'Activity for all projects' })).toBeNull();
      expect(screen.getByText('0 unread · All projects')).toBeTruthy();
      expect(screen.getAllByRole('tab').map(tab => tab.id)).toEqual([
        'quick-access-notifications', 'quick-access-favorites', 'quick-access-activity'
      ]);
      fireEvent.keyDown(screen.getByRole('tab', { name: 'Notifications' }), { key: 'End' });
      expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Bot activity, 2 working', selected: true }));
      expect(screen.getByRole('button', { name: 'Activity for all projects' })).toBeTruthy();
      act(() => useUi.setState({ focusedProjectId: 'p1' }));
      expect(screen.getByRole('tab', { name: 'Bot activity, 1 working', selected: true })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'Escape' });
      expect(document.activeElement).toBe(screen.getByText('Bell'));
      fireEvent.click(screen.getByText('Bell'));
      fireEvent.click(screen.getByRole('tab', { name: /Bot activity/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Activity for p1' }));
      expect(screen.queryByRole('complementary')).toBeNull();
      fireEvent.click(screen.getByText('Star'));
      expect(screen.queryByRole('button', { name: /Activity for/ })).toBeNull();
    } finally {
      act(() => clearPluginSlots(id));
    }
  });

  it('switches a single panel from both launch buttons and persists mutually exclusive state', () => {
    setup();
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.click(screen.getByText('Bell'));
    expect(screen.getByRole('complementary').getAttribute('aria-label')).toBe('Notifications');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Notifications' }));
    fireEvent.pointerDown(screen.getByText('Star'));
    fireEvent.click(screen.getByText('Star'));
    expect(screen.getAllByRole('complementary')).toHaveLength(1);
    expect(screen.getByRole('complementary').getAttribute('aria-label')).toBe('Favorites');
    expect(localStorage.getItem('zcc.notificationsDrawerOpen')).toBe('0');
    expect(localStorage.getItem('zcc.favoritesDrawerOpen')).toBe('1');
    fireEvent.click(screen.getByRole('tab', { name: 'Notifications' }));
    expect(localStorage.getItem('zcc.favoritesDrawerOpen')).toBe('0');
    fireEvent.click(screen.getByText('Bell'));
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.click(screen.getByText('Star'));
    fireEvent.click(screen.getByText('Star'));
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it.each(['desktop', 'mobile'] as const)('returns focus to the %s launcher when the unread bell is absent', surface => {
    const launcher = render(<MemoryRouter>
      {surface === 'desktop' ? <button className="titlebar-more">More controls</button>
        : <div className="sidebar-trigger-overlay"><button>Open navigation</button></div>}
      <QuickAccessDrawers />
    </MemoryRouter>).getByRole('button');
    act(() => useUi.getState().setNotificationsDrawerOpen(true));
    fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'Escape' });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.activeElement).toBe(launcher);
  });

  it('supports roving tab keys, Escape and focus restoration', () => {
    setup();
    fireEvent.click(screen.getByText('Bell'));
    for (const key of ['ArrowRight', 'ArrowLeft', 'End', 'Home']) {
      fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key });
      const selected = screen.getByRole('tab', { selected: true });
      expect(document.activeElement).toBe(selected);
      expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(selected.id);
    }
    fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'a' });
    fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'Escape' });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.activeElement).toBe(screen.getByText('Bell'));
    fireEvent.click(screen.getByText('Star'));
    fireEvent.click(screen.getByRole('button', { name: 'Close favorites' }));
    expect(document.activeElement).toBe(screen.getByText('Star'));
  });

  it('dismisses on outside pointer input, leaves inside input alone and cleans up listeners', () => {
    const remove = vi.spyOn(document, 'removeEventListener');
    const view = setup();
    fireEvent.click(screen.getByText('Bell'));
    fireEvent.pointerDown(screen.getByRole('tabpanel'));
    expect(screen.getByRole('complementary')).toBeTruthy();
    fireEvent.pointerDown(screen.getByText('Workspace'));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(remove).toHaveBeenCalledWith('pointerdown', expect.any(Function), true);
    fireEvent.click(screen.getByText('Star'));
    view.unmount();
    fireEvent.pointerDown(document.body);
    expect(useUi.getState().favoritesDrawerOpen).toBe(true);
    remove.mockRestore();
  });

  it('does not close the active panel when the inactive panel is set closed', () => {
    useUi.getState().setNotificationsDrawerOpen(true);
    useUi.getState().setFavoritesDrawerOpen(false);
    expect(useUi.getState().notificationsDrawerOpen).toBe(true);
    expect(localStorage.getItem('zcc.notificationsDrawerOpen')).toBe('1');
    useUi.getState().setFavoritesDrawerOpen(true);
    useUi.getState().setNotificationsDrawerOpen(false);
    expect(useUi.getState().favoritesDrawerOpen).toBe(true);
    expect(localStorage.getItem('zcc.favoritesDrawerOpen')).toBe('1');
  });
});

describe('notification content', () => {
  it('shows concise empty copy and opens the full Inbox', () => {
    setup();
    fireEvent.click(screen.getByText('Bell'));
    expect(screen.getByText('You’re all caught up')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View all in Inbox' }));
    expect(useUi.getState().notificationsDrawerOpen).toBe(false);
    expect(useUi.getState().nav).toBe('inbox');
  });

  it('preserves priority groups, unread filtering and loud updates, with separate preview and project/date', () => {
    const question = entry('Choose a direction', { question: { prompt: 'Which direction?' } as InboxEntry['question'] });
    const report = entry('Review ready', { comments: 'Read the summary.' });
    useInbox.setState({ entries: [report, question, entry('Goal complete', { dedupeKey: 'goal:123' }),
      entry('Read already'), entry('Quiet run', { scheduled: true }),
      entry('Loud run', { dedupeKey: 'auto-close:test', scheduled: true, notify: 'loud', projectId: 'missing', projectLabel: 'Fallback project' }),
      entry('Project removed', { projectId: 'removed' })] });
    useInboxRead.setState({ readIds: { 'Read already': true } });
    setup();
    fireEvent.click(screen.getByText('Bell'));
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Needs your answer1', 'Goals1', 'Reports2', 'Other1']);
    expect(screen.queryByText('Quiet run')).toBeNull();
    expect(screen.queryByText('Read already')).toBeNull();
    expect(screen.getByText('Fallback project')).toBeTruthy();
    expect(screen.getByText('removed')).toBeTruthy();
    const row = screen.getByRole('button', { name: /Review ready/ });
    expect(within(row).getByText('Engineering')).toBeTruthy();
    expect(row.querySelector('.quick-access-row-preview')?.textContent).toBe('Read the summary.');
    expect(row.querySelector('time')?.getAttribute('datetime')).toBe('2026-09-17T00:00:00.000Z');
    fireEvent.click(row);
    expect(calls.focusInboxEntry).toHaveBeenCalledWith(report);
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('caps recent rows while showing the true total and respects project scope', () => {
    useInbox.setState({ entries: Array.from({ length: 25 }, (_, i) => entry(`Report ${i}`, { ts: Date.UTC(2026, 8, 17) + i })) });
    setup();
    fireEvent.click(screen.getByText('Bell'));
    expect(screen.getByText('25 unread · All projects')).toBeTruthy();
    expect(document.querySelectorAll('.notifications-drawer-row')).toHaveLength(20);
    expect(screen.queryByText('Report 0')).toBeNull();
    expect(screen.getByRole('button', { name: /showing 20 of 25/ })).toBeTruthy();
    act(() => useUi.setState({ focusedProjectId: 'p1' }));
    expect(screen.getByText('25 unread · Design')).toBeTruthy();
    act(() => useUi.setState({ focusedProjectId: 'other' }));
    expect(screen.getByText('0 unread · This project')).toBeTruthy();
  });
});

describe('favorites content', () => {
  it('shows a short empty state and opens the full Agents view', () => {
    setup();
    fireEvent.click(screen.getByText('Star'));
    expect(screen.getByText('Keep important work close')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View all agents' }));
    expect(useUi.getState().nav).toBe('agents');
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('groups followed threads and agents by status, excludes archived/unstarred entries, and opens exact targets', () => {
    calls.cards = [card('Blocked', { state: 'blocked' }), card('Busy', { state: 'working' }),
      card('Idle'), card('Background', {}, { headless: true }), card('Exited', {}, { status: 'exited' }), card('Unstarred')];
    useThreads.setState({ threads: [thread('Conversation', { hasPendingInteraction: true }), thread('Archived', { archivedAt: 1 }), thread('Not followed'), thread('Fallback', { projectId: 'missing' })] });
    useFavoriteAgents.setState({ favoriteIds: Object.fromEntries(['Blocked', 'Busy', 'Idle', 'Background', 'Exited', 'thread:Conversation', 'thread:Archived', 'thread:Fallback'].map((id) => [id, true])) });
    setup();
    fireEvent.click(screen.getByText('Star'));
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Needs you2', 'Working1', 'Idle2', 'Background1', 'Done1']);
    expect(screen.queryByText('Archived')).toBeNull();
    expect(screen.queryByText('Unstarred')).toBeNull();
    expect(screen.queryByText('Not followed')).toBeNull();
    expect(screen.getByText('Unknown')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Conversation Design Thread/ }));
    expect(calls.inspectThread).toHaveBeenCalledWith('Conversation', 'p1', expect.any(Function));
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.click(screen.getByText('Star'));
    fireEvent.click(screen.getByRole('button', { name: /Blocked Design CLI agent/ }));
    expect(calls.inspectAgentSession).toHaveBeenCalledWith('Blocked', 'p1', expect.any(Function));
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('removes both kinds through separate native buttons without opening the item', () => {
    const agent = card('CLI', {}, { claudeSessionId: 'stable' });
    calls.cards = [agent];
    useThreads.setState({ threads: [thread('Chat')] });
    useFavoriteAgents.setState({ favoriteIds: { [favoriteKey(agent.session)]: true, 'thread:Chat': true } });
    setup();
    fireEvent.click(screen.getByText('Star'));
    const panel = screen.getByRole('complementary');
    expect(panel.querySelectorAll('button button, button [role="button"]')).toHaveLength(0);
    fireEvent.click(within(panel).getByRole('button', { name: 'Remove Chat from favorites' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Remove CLI from favorites' }));
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Favorites' }));
    expect(useFavoriteAgents.getState().favoriteIds).toEqual({});
    expect(calls.inspectThread).not.toHaveBeenCalled();
    expect(calls.inspectAgentSession).not.toHaveBeenCalled();
    expect(screen.getByText('Keep important work close')).toBeTruthy();
  });

  it('keeps waiting work in Working and unknown states in Idle', () => {
    expect(sectionOfThread('waiting')).toBe('working');
    expect(sectionOfThread('unknown')).toBe('idle');
  });
});

it('counts an unread bot reply and closes the drawer after opening its thread', () => {
  const reply = { homeId: 'home', threadId: 'request', projectId: 'p1', name: 'Scout', title: 'Release update', lastAnswerSeq: 7 };
  render(<MemoryRouter><BotReplyNotifications.Provider value={[reply]}><QuickAccessDrawers /></BotReplyNotifications.Provider></MemoryRouter>);
  act(() => useUi.getState().setNotificationsDrawerOpen(true));
  expect(screen.getByText('1 unread · All projects')).toBeTruthy();
  const row = within(screen.getByRole('region', {name: 'Bot replies'})).getByRole('button', {name: /Scout replied.*Release update/});
  fireEvent.click(row);
  expect(useUi.getState().notificationsDrawerOpen).toBe(true);
  const navigate = vi.fn();
  registerAppNavigate(navigate);
  try {
    fireEvent.click(row);
    expect(navigate).toHaveBeenCalledWith('/threads/home?replyThread=request', undefined);
    expect(useUi.getState().notificationsDrawerOpen).toBe(false);
  } finally { registerAppNavigate(null); }
});

it('marks only the chosen item read without navigating and opens notification preferences', () => {
  const navigate = vi.fn();
  registerAppNavigate(navigate);
  const markRead = vi.spyOn(useInboxRead.getState(), 'markRead').mockImplementation(id => {
    useInboxRead.setState(({ readIds }) => ({ readIds: { ...readIds, [id]: true } }));
  });
  try {
    useInbox.setState({ entries: [entry('First'), entry('Second')] });
    setup();
    fireEvent.click(screen.getByText('Bell'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Mark as read' })[0]);
    expect(markRead).toHaveBeenCalledExactlyOnceWith('First');
    expect(screen.queryByText('First')).toBeNull();
    expect(screen.getByText('1 unread · All projects')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mark as read' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
    expect(screen.getByText('0 unread · All projects')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Notifications' }));
    expect(calls.focusInboxEntry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Notification settings' }));
    expect(navigate).toHaveBeenCalledWith('/settings/notifications', undefined);
    expect(useUi.getState().notificationsDrawerOpen).toBe(false);
  } finally {
    markRead.mockRestore();
    registerAppNavigate(null);
  }
});
