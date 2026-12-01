// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ScheduledTask, TerminalSession } from '@zana-ai/zcc-domain/product';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setBasicUiMode } from '../lib/basic-ui.js';
import { findPaneByThread, listPanes, MAX_PANES, splitPane } from '../lib/split-layout/ops.js';
import { createSinglePaneLayout, threadPaneContent } from '../lib/split-layout/splitThreadNavigation.js';
import { useSplitWorkspace } from '../lib/split-layout/store.js';
import type { PaneContent, SplitLayout } from '../lib/split-layout/types.js';
import { useData, useScheduler } from '../store.js';
import { useThreads, type ThreadListItem } from '../thread-store.js';
import { SplitPlacementPicker } from './SplitPlacementPicker.js';
import { openThreadMenu, ThreadCardMenu, useThreadCardActions } from './threadCardActions.js';

vi.mock('./thread/ThreadNotificationLevel.js', () => ({ ThreadNotificationLevelControl: () => null }));

const thread: ThreadListItem = {
  id: 'selected-thread', projectId: 'p1', hostId: 'host', environmentId: null,
  providerId: 'codex', status: 'idle', title: 'Selected conversation', createdAt: 1,
  cwd: null, branchName: null, isWorktree: false
};
const board = createSinglePaneLayout({ kind: 'agents' });

function MenuFixture() {
  const { menu, setMenu } = useThreadCardActions();
  const pathname = useLocation().pathname;
  return <>
    <button
      onKeyDown={(event) => openThreadMenu(event, thread, setMenu)}
      onContextMenu={(event) => openThreadMenu(event, thread, setMenu)}
    >{thread.title}</button>
    <output aria-label="Route">{pathname}</output>
    {menu && <ThreadCardMenu menu={menu} setMenu={setMenu} />}
  </>;
}

function openMenu(path = '/agents') {
  render(<MemoryRouter initialEntries={[path]}><MenuFixture /></MemoryRouter>);
  const card = screen.getByRole('button', { name: thread.title! });
  fireEvent.keyDown(card, { key: 'ContextMenu' });
  return card;
}

function selectSplit() {
  fireEvent.click(screen.getByRole('button', { name: 'Open in split…' }));
}

function maximizeBoardWith(content: PaneContent) {
  const layout = splitPane(board, board.focusedPaneId, 'right', content);
  useSplitWorkspace.setState({ layout, maximizedPaneId: board.focusedPaneId });
  return layout;
}

function layoutFor(contents: PaneContent[]): SplitLayout {
  return {
    focusedPaneId: 'pane-1',
    root: {
      type: 'split',
      dir: 'row',
      sizes: contents.map(() => 1 / contents.length),
      children: contents.map((content, index) => ({ type: 'pane', paneId: `pane-${index + 1}`, content }))
    }
  };
}

beforeEach(() => {
  useSplitWorkspace.setState({ layout: null, maximizedPaneId: null, scopeKey: 'test', scopes: {} });
  useThreads.setState({ threads: [thread] });
  useData.setState({ terminals: {} });
  useScheduler.setState({ tasks: [] });
});
afterEach(() => {
  cleanup();
  setBasicUiMode('advanced');
  vi.restoreAllMocks();
});

describe('thread card split placement', () => {
  it('navigates to a chosen new pane and restores the visible split', () => {
    maximizeBoardWith({ kind: 'home' });
    openMenu();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open', exact: true }));
    selectSplit();
    fireEvent.click(screen.getByRole('button', { name: 'Below Agents' }));
    expect(screen.queryByTestId('thread-context-menu')).toBeNull();
    expect(screen.getByLabelText('Route').textContent).toBe(`/threads/${thread.id}`);
    const workspace = useSplitWorkspace.getState();
    expect(workspace.maximizedPaneId).toBeNull();
    expect(listPanes(workspace.layout!.root).map(({ content }) => content.kind)).toEqual(['agents', 'thread', 'home']);
  });

  it('uses an existing empty pane and preserves the current project', () => {
    const layout = splitPane(createSinglePaneLayout({ kind: 'project-view', projectId: 'p1', mode: 'agents' }), 'pane-1', 'right', { kind: 'empty' });
    useSplitWorkspace.setState({ layout });
    openMenu('/projects/p1/threads/other-thread');
    selectSplit();
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty pane' }));
    expect(screen.getByLabelText('Route').textContent).toBe(`/projects/p1/threads/${thread.id}`);
    const workspace = useSplitWorkspace.getState();
    expect(findPaneByThread(workspace.layout!.root, 'p1', thread.id)?.paneId).toBe(layout.focusedPaneId);
    expect(listPanes(workspace.layout!.root)).toHaveLength(2);
  });

  it('focuses an already-open thread without allocating another pane', () => {
    const layout = maximizeBoardWith(threadPaneContent(thread.id, null));
    openMenu();
    selectSplit();
    expect(useSplitWorkspace.getState().maximizedPaneId).toBe(layout.focusedPaneId);
    expect(listPanes(useSplitWorkspace.getState().layout!.root)).toHaveLength(2);
    expect(screen.getByLabelText('Route').textContent).toBe(`/threads/${thread.id}`);
  });

  it.each(['/settings', '/agents', '/home'])('uses the regular open action when the picker is unavailable on %s', async (pathname) => {
    if (pathname === '/agents') vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    if (pathname === '/home') setBasicUiMode('basic');
    openMenu(pathname);
    await act(async () => selectSplit());
    expect(screen.queryByText('Choose a pane edge or an empty pane')).toBeNull();
    expect(screen.getByLabelText('Route').textContent).toBe(`/threads/${thread.id}`);
  });

  it('dismisses the picker on Escape and returns focus to the opener', () => {
    const card = openMenu();
    expect(openThreadMenu({
      key: 'ContextMenu', shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn()
    }, thread, vi.fn())).toBe(true);
    selectSplit();
    const close = screen.getByRole('button', { name: 'Close split picker' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(screen.queryByTestId('thread-context-menu')).toBeNull();
    expect(document.activeElement).toBe(card);
    fireEvent.keyDown(card, { key: 'ContextMenu' });
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(screen.queryByTestId('thread-context-menu')).toBeNull();
  });

  it.each(['scope', 'pane'] as const)('discards a choice when the %s changes before the click commits', (changed) => {
    const layout = maximizeBoardWith({ kind: 'home' });
    const card = openMenu();
    selectSplit();
    const target = screen.getByRole('button', { name: 'Below Home' });
    act(() => {
      if (changed === 'scope') useSplitWorkspace.setState({ scopeKey: 'other' });
      else useSplitWorkspace.setState({ layout: board });
      target.click();
    });
    expect(screen.getByLabelText('Route').textContent).toBe('/agents');
    expect(useSplitWorkspace.getState().layout).toBe(changed === 'scope' ? layout : board);
    if (changed === 'scope') expect(document.activeElement).toBe(card);
  });
});

describe('split placement map', () => {
  it('labels occupied panes and leaves a free target at the pane limit', () => {
    const layout = layoutFor([
      threadPaneContent(thread.id, 'p1'),
      threadPaneContent('missing', null),
      { kind: 'agent-session', projectId: 'p1', sessionId: 'a1' },
      { kind: 'agent-session', projectId: null, sessionId: 'missing' },
      { kind: 'schedule', projectId: 'p1', scheduleId: 's1' },
      { kind: 'schedule', projectId: 'p1', scheduleId: 'missing' },
      { kind: 'agents' },
      { kind: 'empty' }
    ]);
    useData.setState({ terminals: { p1: [{ id: 'a1', title: 'CLI conversation' } as TerminalSession] } });
    useScheduler.setState({ tasks: [{ id: 's1', name: 'Daily summary' } as ScheduledTask] });
    const choose = vi.fn();
    render(<SplitPlacementPicker layout={layout} title={thread.title!} x={0} y={0} onChoose={choose} onDismiss={vi.fn()} />);
    expect(listPanes(layout.root)).toHaveLength(MAX_PANES);
    for (const title of [thread.title, 'Thread', 'CLI conversation', 'Agent', 'Daily summary', 'Schedule', 'Agents']) {
      expect((screen.getByRole('button', { name: `Below ${title}` }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByText('Choose a pane edge or an empty pane')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty pane' }));
    expect(choose).toHaveBeenCalledWith({ paneId: 'pane-8', side: 'center', label: 'Fill empty pane' });
  });

  it('previews a destination on the workspace for both hover and keyboard focus', () => {
    const { container } = render(<>
      <div data-split-pane-id={board.focusedPaneId} />
      <SplitPlacementPicker layout={board} title={thread.title!} x={5000} y={5000} onChoose={vi.fn()} onDismiss={vi.fn()} />
    </>);
    const pane = container.querySelector<HTMLElement>('[data-split-pane-id]')!;
    const rect = new DOMRect(80, 40, 480, 360);
    vi.spyOn(pane, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList);
    vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue(rect);
    const overlay = () => document.querySelector<HTMLElement>('.split-placement-preview');
    const right = screen.getByRole('button', { name: 'Right of Agents' });
    const bottom = screen.getByRole('button', { name: 'Below Agents' });
    fireEvent.focus(right);
    expect(overlay()?.style.left).toBe('320px');
    fireEvent.mouseEnter(bottom);
    expect(overlay()?.style.top).toBe('220px');
    fireEvent.resize(window);
    expect(overlay()?.style.top).toBe('220px');
    fireEvent.mouseLeave(bottom);
    expect(overlay()?.style.left).toBe('320px');
    fireEvent.blur(right);
    expect(overlay()).toBeNull();
  });

  it('shows why no placement is available when every pane is occupied', () => {
    const layout = layoutFor(Array.from({ length: MAX_PANES }, () => ({ kind: 'agents' })));
    render(<SplitPlacementPicker layout={layout} title={thread.title!} x={0} y={0} onChoose={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText('Close a pane to make room')).toBeTruthy();
  });
});
