/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ThreadListItem } from '../thread-store.js';

const openThreadInSplit = vi.hoisted(() => vi.fn());
vi.mock('../lib/split-layout/openThreadInSplit.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/split-layout/openThreadInSplit.js')>()),
  openThreadInSplit
}));

import { ThreadCardMenu } from './threadCardActions.js';
import { useSessionMove } from '../lib/session-move.js';
import { useSplitWorkspace } from '../lib/split-layout/store.js';
import { countPanes, listPanes, MAX_PANES, splitPane } from '../lib/split-layout/ops.js';
import { createSinglePaneLayout, threadPaneContent } from '../lib/split-layout/splitThreadNavigation.js';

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

afterEach(() => {
  cleanup();
  openThreadInSplit.mockReset();
  useSplitWorkspace.getState().setLayout(null);
});

it('forks a new chat from the source conversation and opens it', async () => {
  const fetch = vi.fn(async () => Response.json({ ok: true, value: { id: 'forked' } }));
  vi.stubGlobal('fetch', fetch);
  const setMenu = vi.fn();
  function Location() { return <output>{useLocation().pathname}</output>; }
  try {
    render(<MemoryRouter>
      <ThreadCardMenu menu={{ thread, x: 8, y: 12 }} setMenu={setMenu} />
      <Location />
    </MemoryRouter>);
    const button = screen.getByRole('button', { name: 'Fork' });
    expect(button.title).toBe('Start a new chat from this conversation');
    fireEvent.click(button);
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining(`/threads/${thread.id}/fork`), expect.objectContaining({ method: 'POST' }));
    expect(setMenu).toHaveBeenCalledWith(null);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/\/threads\/forked$/));
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('ThreadCardMenu split items', () => {
  it('opens the shared project picker from the context menu', () => {
    const setMenu = vi.fn();
    render(<MemoryRouter><ThreadCardMenu menu={{ thread, x: 8, y: 12 }} setMenu={setMenu} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Move to project…' }));
    expect(setMenu).toHaveBeenCalledWith(null);
    expect(useSessionMove.getState().request).toEqual({ threadId: thread.id });
    useSessionMove.getState().close();
  });
  it('previews and opens below a pane other than the focused pane', () => {
    const start = createSinglePaneLayout({ kind: 'agents' });
    const layout = splitPane(start, start.focusedPaneId, 'right', { kind: 'home' });
    useSplitWorkspace.getState().setLayout({ ...layout, focusedPaneId: start.focusedPaneId });
    const setMenu = vi.fn();
    render(
      <MemoryRouter initialEntries={['/agents']}>
        <div data-split-pane-id={layout.focusedPaneId} data-testid="workspace-target" />
        <ThreadCardMenu menu={{ thread, x: 8, y: 12 }} setMenu={setMenu} />
      </MemoryRouter>
    );
    vi.spyOn(screen.getByTestId('workspace-target'), 'getClientRects').mockReturnValue({
      length: 1
    } as DOMRectList);
    vi.spyOn(screen.getByTestId('workspace-target'), 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 150, 240, 360));
    fireEvent.click(screen.getByRole('button', { name: 'Open in split…' }));
    const below = screen.getByRole('button', { name: 'Below Home' });
    fireEvent.mouseEnter(below);
    expect(document.querySelector('.split-placement-highlight')).toBeTruthy();
    expect(document.querySelector<HTMLElement>('.split-placement-preview')?.style.top).toBe('330px');
    fireEvent.mouseLeave(below);
    expect(document.querySelector('.split-placement-preview')).toBeNull();
    fireEvent.focus(below);
    fireEvent.blur(below);
    fireEvent.click(below);
    expect(setMenu).toHaveBeenCalledWith(null);
    expect(useSplitWorkspace.getState().layout?.root).toMatchObject({
      dir: 'row', children: [
        { content: { kind: 'agents' } },
        { dir: 'col', children: [{ content: { kind: 'home' } }, { content: threadPaneContent(thread.id, null) }] }
      ]
    });
  });

  it('disables occupied destinations at the pane limit', () => {
    let layout = createSinglePaneLayout({ kind: 'agents' });
    while (countPanes(layout.root) < MAX_PANES) {
      layout = splitPane(layout, layout.focusedPaneId, 'right', { kind: 'home' });
    }
    useSplitWorkspace.getState().setLayout(layout);
    render(<MemoryRouter initialEntries={['/agents']}><ThreadCardMenu menu={{ thread, x: 8, y: 12 }} setMenu={() => {}} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Open in split…' }));
    expect((screen.getByRole('button', { name: 'Right of Agents' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Close a pane to make room')).toBeTruthy();
  });

  it('focuses an existing thread directly', () => {
    const start = createSinglePaneLayout({ kind: 'agents' });
    const layout = splitPane(start, start.focusedPaneId, 'right', threadPaneContent(thread.id, null));
    useSplitWorkspace.getState().setLayout({ ...layout, focusedPaneId: start.focusedPaneId });
    const setMenu = vi.fn();
    render(<MemoryRouter initialEntries={['/agents']}><ThreadCardMenu menu={{ thread, x: 8, y: 12 }} setMenu={setMenu} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Open in split…' }));
    expect(setMenu).toHaveBeenCalledWith(null);
    expect(screen.queryByRole('group', { name: 'Workspace layout' })).toBeNull();
    expect(useSplitWorkspace.getState().layout?.focusedPaneId).toBe(layout.focusedPaneId);
  });

  it('fills an empty pane and can dismiss the picker without changing the layout', () => {
    const start = createSinglePaneLayout({ kind: 'agents' });
    const layout = splitPane(start, start.focusedPaneId, 'right', { kind: 'empty' });
    useSplitWorkspace.getState().setLayout(layout);
    const setMenu = vi.fn();
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    try {
      render(<MemoryRouter initialEntries={['/agents']}><ThreadCardMenu menu={{ thread, x: 8, y: 12, opener }} setMenu={setMenu} /></MemoryRouter>);
      fireEvent.click(screen.getByRole('button', { name: 'Open in split…' }));
      const close = screen.getByRole('button', { name: 'Close split picker' });
      fireEvent.keyDown(close, { key: 'Escape' });
      expect(document.activeElement).toBe(opener);
      expect(useSplitWorkspace.getState().layout).toEqual(layout);
      fireEvent.click(screen.getByRole('button', { name: 'Fill empty pane' }));
      expect(setMenu).toHaveBeenCalledWith(null);
      expect(listPanes(useSplitWorkspace.getState().layout!.root).map(({ content }) => content)).toEqual([
        { kind: 'agents' }, threadPaneContent(thread.id, null)
      ]);
    } finally {
      opener.remove();
    }
  });
});
