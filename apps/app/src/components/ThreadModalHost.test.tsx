// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findPaneByThread, listPanes, splitPane } from '../lib/split-layout/ops.js';
import { createSinglePaneLayout } from '../lib/split-layout/splitThreadNavigation.js';
import { useSplitWorkspace } from '../lib/split-layout/store.js';
import { useData, useUi } from '../store.js';
import { ThreadModalHost } from './ThreadModalHost.js';

vi.mock('../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => false }));
vi.mock('./ThreadModal.js', () => ({
  ThreadModal: ({ threadId, onClose, onOpenFullView }: {
    threadId: string;
    onClose: () => void;
    onOpenFullView?: () => boolean;
  }) => (
    <div role="dialog" aria-label={threadId}>
      <button onClick={onClose}>Close</button>
      {onOpenFullView && <button onClick={onOpenFullView}>Open full view</button>}
    </div>
  )
}));

function Location() {
  return <output aria-label="Route">{useLocation().pathname}</output>;
}

function renderHost() {
  return render(<MemoryRouter initialEntries={['/agents']}><ThreadModalHost /><Location /></MemoryRouter>);
}

const board = createSinglePaneLayout({ kind: 'agents' });

describe('ThreadModalHost', () => {
  beforeEach(() => {
    useData.setState({ classicSessionViewEnabled: false, threadTabsEnabled: false });
    useSplitWorkspace.setState({ layout: null, maximizedPaneId: null, scopeKey: 'test', scopes: {} });
    useUi.setState({ threadModal: null, agentModal: null });
  });
  afterEach(cleanup);

  it('opens and closes a regular inspector, then routes regular threads with tabs enabled', () => {
    renderHost();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => useUi.getState().openThreadModal('first'));
    expect(screen.getByRole('dialog', { name: 'first' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => {
      useData.setState({ threadTabsEnabled: true });
      useUi.getState().openThreadModal('second');
    });
    expect(screen.getByLabelText('Route').textContent).toBe('/threads/second');
    expect(useUi.getState().threadModal).toBeNull();
  });

  it.each(['empty pane', 'new pane'] as const)('keeps the split preview modal and maximizes its %s on demand', (target) => {
    const layout = splitPane(board, board.focusedPaneId, 'right',
      target === 'empty pane' ? { kind: 'empty' } : { kind: 'home' });
    useSplitWorkspace.setState({ layout });
    useData.setState({ classicSessionViewEnabled: true });
    useUi.getState().openThreadModal('preview', { paneId: board.focusedPaneId, projectId: 'p1' });
    renderHost();
    expect(screen.getByRole('dialog', { name: 'preview' })).toBeTruthy();
    expect(screen.getByLabelText('Route').textContent).toBe('/agents');
    fireEvent.click(screen.getByRole('button', { name: 'Open full view' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText('Route').textContent).toBe('/projects/p1/threads/preview');
    const workspace = useSplitWorkspace.getState();
    const panes = listPanes(workspace.layout!.root);
    expect(panes).toHaveLength(target === 'empty pane' ? 2 : 3);
    expect(panes.find((pane) => pane.paneId === board.focusedPaneId)?.content).toEqual({ kind: 'agents' });
    expect(findPaneByThread(workspace.layout!.root, 'p1', 'preview')?.paneId).toBe(workspace.maximizedPaneId);
  });

  it('keeps the preview open when its split scope or source pane is stale', () => {
    useSplitWorkspace.setState({ layout: board });
    useUi.getState().openThreadModal('preview', { paneId: 'removed-pane', projectId: null });
    renderHost();
    const open = screen.getByRole('button', { name: 'Open full view' });
    fireEvent.click(open);
    expect(useSplitWorkspace.getState().layout).toBe(board);
    act(() => useSplitWorkspace.setState({ scopeKey: 'other' }));
    fireEvent.click(open);
    expect(useSplitWorkspace.getState().layout).toBe(board);
    act(() => useSplitWorkspace.setState({ layout: null }));
    fireEvent.click(open);
    expect(screen.getByRole('dialog', { name: 'preview' })).toBeTruthy();
    expect(screen.getByLabelText('Route').textContent).toBe('/agents');
  });
});
