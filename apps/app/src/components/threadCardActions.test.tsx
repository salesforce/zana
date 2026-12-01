import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import {
  archiveThreadWithoutConfirm,
  renameThread,
  runThreadMenuAction,
  threadTitle,
  viewingThread,
  ThreadArchiveQuickAction,
  ThreadCardMenu,
  type ThreadMenuContext
} from './threadCardActions.js';
import { useThreads, type ThreadListItem } from '../thread-store.js';
import { countPanes, findPaneByThread, listPanes } from '../lib/split-layout/ops.js';
import { createSinglePaneLayout, threadPaneContent } from '../lib/split-layout/splitThreadNavigation.js';
import { useSplitWorkspace } from '../lib/split-layout/store.js';
import { useData, useUi } from '../store.js';

const thread: ThreadListItem = {
  id: '11111111-1111-4111-8111-111111111111',
  projectId: 'p1',
  hostId: 'h1',
  environmentId: null,
  providerId: 'claude-code',
  status: 'idle',
  title: 'hello',
  createdAt: 1,
  cwd: null,
  branchName: null,
  isWorktree: false
};

function ctx(overrides: Partial<ThreadMenuContext> = {}): ThreadMenuContext {
  return {
    navigate: vi.fn(),
    pathname: '/agents',
    confirm: vi.fn(() => true),
    stop: vi.fn(async () => ({ ok: true })),
    fork: vi.fn(async () => ({ ok: true, value: { id: 'fork-1' } })),
    archive: vi.fn(async () => ({ ok: true })),
    closeFollowup: vi.fn(async () => ({ ok: true, summarized: 1, followedUp: 1 })),
    pin: vi.fn(async () => ({ thread: { ...thread, pinnedAt: 1 } })),
    unpin: vi.fn(async () => ({ thread: { ...thread, pinnedAt: null } })),
    read: vi.fn(async () => ({ thread: { ...thread, lastReadSeq: 2, maxSeq: 2 } })),
    unread: vi.fn(async () => ({ thread: { ...thread, lastReadSeq: 0, maxSeq: 2 } })),
    rename: vi.fn(async () => ({ thread: { ...thread, title: 'Renamed' } })),
    remove: vi.fn(),
    ...overrides
  };
}

describe('threadTitle', () => {
  it('falls back when the title is missing or blank', () => {
    expect(threadTitle({ title: 'hello' })).toBe('hello');
    expect(threadTitle({ title: '  ' })).toBe('Untitled agent');
    expect(threadTitle({ title: null })).toBe('Untitled agent');
  });
});

describe('viewingThread', () => {
  it('matches the open thread route and ignores other paths', () => {
    expect(viewingThread('/threads/11111111-1111-4111-8111-111111111111', thread.id)).toBe(true);
    expect(viewingThread('/projects/p1/threads/11111111-1111-4111-8111-111111111111', thread.id)).toBe(true);
    expect(viewingThread('/threads/other', thread.id)).toBe(false);
    expect(viewingThread('/agents', thread.id)).toBe(false);
    expect(viewingThread('/projects/p1/threads/new', thread.id)).toBe(false);
  });
});

describe('runThreadMenuAction', () => {
  afterEach(() => {
    useSplitWorkspace.setState({ layout: null, maximizedPaneId: null });
  });

  it('opens the thread', async () => {
    const c = ctx();
    await runThreadMenuAction('open', thread, c);
    expect(c.navigate).toHaveBeenCalledWith(`/threads/${thread.id}`);
  });

  it('opens a project-scoped thread without leaving the workspace', async () => {
    const c = ctx({ projectId: 'p1' });
    await runThreadMenuAction('open', thread, c);
    expect(c.navigate).toHaveBeenCalledWith(`/projects/p1/threads/${thread.id}`);
  });

  it('opens another thread in a right split', async () => {
    useSplitWorkspace.setState({
      layout: createSinglePaneLayout(threadPaneContent('other', 'p1')),
      maximizedPaneId: null
    });
    const c = ctx({ projectId: 'p1' });
    await runThreadMenuAction('open-split', thread, c);
    const layout = useSplitWorkspace.getState().layout;
    expect(layout).not.toBeNull();
    if (!layout) return;
    expect(countPanes(layout.root)).toBe(2);
    expect(findPaneByThread(layout.root, 'p1', thread.id)).not.toBeNull();
    expect(c.navigate).toHaveBeenCalledWith(`/projects/p1/threads/${thread.id}`);
  });

  it('opens another thread in a split below', async () => {
    useSplitWorkspace.setState({
      layout: createSinglePaneLayout(threadPaneContent('other', 'p1')),
      maximizedPaneId: null
    });
    const c = ctx({ projectId: 'p1' });
    await runThreadMenuAction('open-split-down', thread, c);
    const layout = useSplitWorkspace.getState().layout;
    expect(layout?.root.type === 'split' && layout.root.dir).toBe('col');
    expect(findPaneByThread(layout!.root, 'p1', thread.id)).not.toBeNull();
    expect(c.navigate).toHaveBeenCalledWith(`/projects/p1/threads/${thread.id}`);
  });

  it('keeps the agents board beside a thread opened from /agents', async () => {
    useSplitWorkspace.setState({ layout: null, maximizedPaneId: null });
    const c = ctx();
    await runThreadMenuAction('open-split', thread, c);
    const layout = useSplitWorkspace.getState().layout;
    expect(layout).not.toBeNull();
    if (!layout) return;
    expect(countPanes(layout.root)).toBe(2);
    expect(findPaneByThread(layout.root, null, thread.id)).not.toBeNull();
    expect(listPanes(layout.root).some((pane) => pane.content.kind === 'agents')).toBe(true);
    expect(c.navigate).toHaveBeenCalledWith(`/threads/${thread.id}`);
  });

  it('stops the running thread', async () => {
    const c = ctx();
    await runThreadMenuAction('stop', thread, c);
    expect(c.stop).toHaveBeenCalledWith(thread.id);
    expect(c.navigate).not.toHaveBeenCalled();
  });

  it('navigates to a successful fork', async () => {
    const c = ctx();
    await runThreadMenuAction('fork', thread, c);
    expect(c.fork).toHaveBeenCalledWith(thread.id);
    expect(c.navigate).toHaveBeenCalledWith('/threads/fork-1');
  });

  it('keeps a fork on the project thread URL', async () => {
    const c = ctx({ projectId: 'p1' });
    await runThreadMenuAction('fork', thread, c);
    expect(c.navigate).toHaveBeenCalledWith('/projects/p1/threads/fork-1');
  });

  it('does not navigate when fork fails', async () => {
    const c = ctx({ fork: vi.fn(async () => ({ ok: false })) });
    await runThreadMenuAction('fork', thread, c);
    expect(c.navigate).not.toHaveBeenCalled();
  });

  it('upserts returned thread views for pin and read actions', async () => {
    useThreads.setState({ threads: [thread] });
    const c = ctx();
    await runThreadMenuAction('pin', thread, c);
    await runThreadMenuAction('read', thread, c);
    expect(c.pin).toHaveBeenCalledWith(thread.id);
    expect(c.read).toHaveBeenCalledWith(thread.id);
    expect(useThreads.getState().threads[0]).toMatchObject({ pinnedAt: 1, lastReadSeq: 2, maxSeq: 2 });
  });

  it('does not send blank or unchanged renames', async () => {
    const c = ctx();
    await expect(renameThread(thread, '  ', c)).resolves.toBe(false);
    await expect(renameThread(thread, ' hello ', c)).resolves.toBe(false);
    expect(c.rename).not.toHaveBeenCalled();
  });

  it('renames with trimmed input and immediately upserts returned thread', async () => {
    useThreads.setState({ threads: [thread] });
    const c = ctx();
    await expect(renameThread(thread, ' Renamed ', c)).resolves.toBe(true);
    expect(c.rename).toHaveBeenCalledWith(thread.id, 'Renamed');
    expect(useThreads.getState().threads[0]?.title).toBe('Renamed');
  });

  it('does not archive when the user cancels', async () => {
    const c = ctx({ confirm: vi.fn(() => false) });
    await runThreadMenuAction('archive', thread, c);
    expect(c.archive).not.toHaveBeenCalled();
    expect(c.remove).not.toHaveBeenCalled();
  });

  it('archives, drops the row, and leaves the thread route when it is open', async () => {
    const c = ctx({ pathname: `/threads/${thread.id}` });
    await runThreadMenuAction('archive', thread, c);
    expect(c.archive).toHaveBeenCalledWith(thread.id);
    expect(c.remove).toHaveBeenCalledWith(thread.id);
    expect(c.navigate).toHaveBeenCalledWith('/agents');
  });

  it('returns to the project workspace after archiving a project thread', async () => {
    const c = ctx({ pathname: `/projects/p1/threads/${thread.id}`, projectId: 'p1' });
    await runThreadMenuAction('archive', thread, c);
    expect(c.navigate).toHaveBeenCalledWith('/projects/p1');
  });

  it('closes with follow-up after confirm and drops the row', async () => {
    const c = ctx({ pathname: `/threads/${thread.id}` });
    await runThreadMenuAction('close-followup', thread, c);
    expect(c.closeFollowup).toHaveBeenCalledWith(thread.id);
    expect(c.archive).not.toHaveBeenCalled();
    expect(c.remove).toHaveBeenCalledWith(thread.id);
    expect(c.navigate).toHaveBeenCalledWith('/agents');
  });

  it('asks the wrap-up question and only toasts when the thread wraps up in the background', async () => {
    useData.setState({ closeWrapUpEnabled: true });
    const pushToast = vi.fn();
    useUi.setState({ pushToast } as never);
    try {
      const c = ctx({
        pathname: `/threads/${thread.id}`,
        closeFollowup: vi.fn(async () => ({ ok: true, summarized: 0, followedUp: 0, wrappingUp: true }))
      });
      await runThreadMenuAction('close-followup', thread, c);
      expect(c.confirm).toHaveBeenCalledWith('Close “hello” with follow-up? The agent first saves what it learnt and tidies up, then closes with a summary in your inbox. If it asks you something, it stays open.');
      expect(pushToast).toHaveBeenCalledWith('Wrapping up… “hello” closes when it finishes.', 'info');
      expect(c.remove).not.toHaveBeenCalled();
      expect(c.navigate).not.toHaveBeenCalled();
    } finally {
      useData.setState({ closeWrapUpEnabled: false });
    }
  });

  it('toasts that the thread is waiting on the user and keeps it when the route says it was left open', async () => {
    useData.setState({ closeWrapUpEnabled: true });
    const pushToast = vi.fn();
    useUi.setState({ pushToast } as never);
    try {
      const c = ctx({
        pathname: `/threads/${thread.id}`,
        closeFollowup: vi.fn(async () => ({ ok: true, summarized: 0, followedUp: 0, keptOpen: 'asks-you' as const }))
      });
      await runThreadMenuAction('close-followup', thread, c);
      expect(pushToast).toHaveBeenCalledWith('“hello” is waiting on your answer, so it was left open (see your inbox).', 'info');
      expect(pushToast).not.toHaveBeenCalledWith(expect.stringContaining('Wrapping up'), expect.anything());
      expect(c.remove).not.toHaveBeenCalled();
      expect(c.navigate).not.toHaveBeenCalled();
    } finally {
      useData.setState({ closeWrapUpEnabled: false });
    }
  });

  it('keeps today\'s confirm text with the experiment off', async () => {
    const c = ctx();
    await runThreadMenuAction('close-followup', thread, c);
    expect(c.confirm).toHaveBeenCalledWith('Close “hello” and file a follow-up if work is left?');
  });

  it('does not close with follow-up when the user cancels', async () => {
    const c = ctx({ confirm: vi.fn(() => false) });
    await runThreadMenuAction('close-followup', thread, c);
    expect(c.closeFollowup).not.toHaveBeenCalled();
    expect(c.remove).not.toHaveBeenCalled();
  });

  it('archives without navigating when some other thread is open', async () => {
    const c = ctx({ pathname: '/threads/other' });
    await runThreadMenuAction('archive', thread, c);
    expect(c.remove).toHaveBeenCalledWith(thread.id);
    expect(c.navigate).not.toHaveBeenCalled();
  });

  it('keeps the row when archive reports failure', async () => {
    const c = ctx({ archive: vi.fn(async () => ({ ok: false })) });
    await runThreadMenuAction('archive', thread, c);
    expect(c.remove).not.toHaveBeenCalled();
    expect(c.navigate).not.toHaveBeenCalled();
  });

  it('warns that archiving or closing stops running background processes', async () => {
    const running = { ...thread, activity: {
      activeWorkflowCount: 0, activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 1, activeGoalCount: 0, activePlanModeCount: 0
    } };
    const c = ctx({ confirm: vi.fn(() => false) });
    await runThreadMenuAction('archive', running, c);
    await runThreadMenuAction('close-followup', running, c);
    expect(c.confirm).toHaveBeenNthCalledWith(1, expect.stringContaining('Archive “hello”?\n\nThis agent still has a background process running'));
    expect(c.confirm).toHaveBeenNthCalledWith(2, expect.stringContaining('Ending its session stops it.'));
    expect(c.archive).not.toHaveBeenCalled();
    expect(c.closeFollowup).not.toHaveBeenCalled();
  });

  it('archives from the quick action without a confirm dialog', async () => {
    const c = ctx({ confirm: vi.fn(() => false) });
    await archiveThreadWithoutConfirm(thread, c);
    expect(c.confirm).not.toHaveBeenCalled();
    expect(c.archive).toHaveBeenCalledWith(thread.id);
    expect(c.remove).toHaveBeenCalledWith(thread.id);
  });
});

describe('ThreadCardMenu', () => {
  it('portals the right-click menu to document.body', () => {
    const source = readFileSync(new URL('./threadCardActions.tsx', import.meta.url), 'utf8');
    const start = source.indexOf('export function ThreadCardMenu');
    const end = source.indexOf('export function ThreadArchiveQuickAction');
    const body = source.slice(start, end);
    expect(body).toContain('createPortal(node, document.body)');
    expect(body).toContain("typeof document === 'undefined'");
    expect(body).toContain('!menu.renaming &&');
  });

  it('offers Stop only while the thread is busy', () => {
    const idle = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadCardMenu menu={{ thread, x: 8, y: 12 }} setMenu={() => undefined} />
      </MemoryRouter>
    );
    expect(idle).toContain('data-testid="thread-context-menu"');
    expect(idle).toContain('Open');
    expect(idle).toContain('Open in split…');
    expect(idle).toContain('Fork');
    expect(idle).toContain('Close with follow-up');
    expect(idle).toContain('Pin');
    expect(idle).toContain('Mark unread');
    expect(idle).toContain('Rename');
    expect(idle).toContain('Archive');
    expect(idle).toContain('data-testid="thread-notification-level"');
    expect(idle).not.toContain('Stop');

    const busy = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadCardMenu
          menu={{ thread: { ...thread, status: 'active' }, x: 8, y: 12 }}
          setMenu={() => undefined}
        />
      </MemoryRouter>
    );
    expect(busy).toContain('Stop');
  });

  it('leaves the notification level out for archived threads', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadCardMenu menu={{ thread: { ...thread, archivedAt: 5 }, x: 8, y: 12 }} setMenu={() => undefined} />
      </MemoryRouter>
    );
    expect(html).not.toContain('thread-notification-level');
  });

  it('renders a one-click archive control', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadArchiveQuickAction thread={thread} />
      </MemoryRouter>
    );
    expect(html).toContain('data-testid="thread-archive-quick"');
    expect(html).toContain('Archive hello');
  });
});

describe('thread context-menu wiring', () => {
  it('is attached on every surface that lists threads beside agents', () => {
    const agents = readFileSync(new URL('./listpane/AgentsList.tsx', import.meta.url), 'utf8');
    expect(agents).toContain('onContextMenu={(e) => {');
    expect(agents).toContain('openThreadMenu(e, entry.thread, setThreadMenu)');
    expect(agents).toContain('<ThreadCardMenu menu={threadMenu}');

    const board = readFileSync(new URL('./AgentBoard.tsx', import.meta.url), 'utf8');
    expect(board).toContain('openThreadMenu(event, item.thread, setThreadMenu)');
    expect(board).toContain('onKeyDown={showThreadMenu}');
    expect(board).toContain('<ThreadCardMenu menu={threadMenu}');

    const monitor = readFileSync(new URL('./AgentMonitor.tsx', import.meta.url), 'utf8');
    expect(monitor).toContain('openThreadMenu(e, item.thread, setThreadMenu)');
    expect(monitor).toContain('<ThreadCardMenu menu={threadMenu}');

    const projects = readFileSync(new URL('./listpane/ProjectsList.tsx', import.meta.url), 'utf8');
    expect(projects).toContain('onContextMenu={(e) => openThreadMenu(e, thread, setThreadMenu)}');
    expect(projects).toContain('<ThreadCardMenu menu={threadMenu}');
    const rows = readFileSync(new URL('./listpane/project-session-rail-rows.tsx', import.meta.url), 'utf8');
    expect(rows).toContain('<ThreadArchiveQuickAction thread={thread} />');

    const tray = readFileSync(new URL('./AgentTray.tsx', import.meta.url), 'utf8');
    expect(tray).toContain('openThreadMenu(e, thread, setThreadMenu)');
    expect(tray).toContain('<ThreadCardMenu menu={threadMenu}');
  });
});
