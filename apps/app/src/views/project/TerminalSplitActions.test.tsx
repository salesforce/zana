/** @vitest-environment happy-dom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TerminalSession } from '@zana-ai/zcc-domain/product';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useSplitWorkspace } from '../../lib/split-layout/store.js';
import { createSinglePaneLayout } from '../../lib/split-layout/splitThreadNavigation.js';
import { listPanes, MAX_PANES, splitPane } from '../../lib/split-layout/ops.js';
import type { PaneContent } from '../../lib/split-layout/types.js';
import { PaneContextProvider, type PaneContextValue } from '../thread-detail/PaneContext.js';
import { TerminalSplitActions } from './TerminalSplitActions.js';

const api = vi.hoisted(() => ({ createTerminal: vi.fn(), closeTerminal: vi.fn(), compact: false, basic: false }));
vi.mock('../../store.js', () => ({ useData: { getState: () => api } }));
vi.mock('../../hooks/useIsCompactViewport.js', () => ({ useIsCompactViewport: () => api.compact }));
vi.mock('../../lib/basic-ui.js', () => ({ useBasicUi: () => api.basic }));
const session = { id: 'source', projectId: 'project', profile: 'shell' } as TerminalSession;
const tab: PaneContent = { kind: 'project-view', projectId: 'project', mode: 'terminals' };
const shell = (id: string, projectId: string | null = 'project'): PaneContent => ({ kind: 'agent-session', sessionId: id, projectId });

function Route() { return <output>{useLocation().pathname}</output>; }
function open(pane = true, terminal = session) {
  const controls = <TerminalSplitActions session={terminal} />;
  return render(<MemoryRouter>
    <Route />
    {pane ? <PaneContextProvider value={{ paneId: 'pane-1' } as PaneContextValue}>{controls}</PaneContextProvider> : controls}
  </MemoryRouter>);
}
beforeEach(() => {
  api.compact = false;
  api.basic = false;
  api.createTerminal.mockReset().mockResolvedValue({ id: 'new' });
  api.closeTerminal.mockReset().mockResolvedValue(undefined);
  useSplitWorkspace.setState({ scopeKey: 'project:project', layout: createSinglePaneLayout(tab), maximizedPaneId: null });
});
afterEach(cleanup);

it.each([['Split right', 'row'], ['Split below', 'col']])('pins the current shell and creates a real project shell with %s', async (label, direction) => {
  open();
  fireEvent.click(screen.getByRole('button', { name: label }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('/projects/project/sessions/new'));
  expect(api.createTerminal).toHaveBeenCalledWith('project', 'shell', 80, 24, { hostId: undefined, workspace: undefined });
  const root = useSplitWorkspace.getState().layout!.root;
  expect(root).toMatchObject({ type: 'split', dir: direction });
  expect(listPanes(root).map(pane => pane.content)).toEqual([shell('source'), shell('new')]);
});

it('uses the session’s enrolled host and registered checkout when opening a sibling', async () => {
  open(true, { ...session, hostId: 'enrolled', workspaceEnvironmentId: 'checkout' });
  fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('/projects/project/sessions/new'));
  expect(api.createTerminal).toHaveBeenCalledWith('project', 'shell', 80, 24, {
    hostId: 'enrolled', workspace: { kind: 'reuse', environmentId: 'checkout' }
  });
});

it('retains global route scope, unrelated panes and restores the layout on a nested split', async () => {
  const start = createSinglePaneLayout(shell('source', null));
  const layout = splitPane(start, 'pane-1', 'right', { kind: 'inbox' });
  useSplitWorkspace.setState({ layout, maximizedPaneId: 'pane-1' });
  open();
  fireEvent.click(screen.getByRole('button', { name: 'Split below' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('/sessions/new'));
  expect(useSplitWorkspace.getState().maximizedPaneId).toBeNull();
  expect(listPanes(useSplitWorkspace.getState().layout!.root).map(p => p.content)).toEqual([
    shell('source', null), shell('new', null), { kind: 'inbox' }
  ]);
});

it('keeps the project strip if the source shell is already in another pane', async () => {
  useSplitWorkspace.setState({ layout: splitPane(createSinglePaneLayout(tab), 'pane-1', 'right', shell('source')) });
  open();
  fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
  await waitFor(() => expect(listPanes(useSplitWorkspace.getState().layout!.root)).toHaveLength(3));
  expect(listPanes(useSplitWorkspace.getState().layout!.root).map(p => p.content)).toEqual([tab, shell('new'), shell('source')]);
});

it('keeps the layout on a failed launch, and locks both controls during a request', async () => {
  let complete!: (v: null) => void;
  api.createTerminal.mockReturnValue(new Promise(resolve => { complete = resolve; }));
  open();
  fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
  const below = screen.getByRole('button', { name: 'Split below' }) as HTMLButtonElement;
  expect(below.disabled).toBe(true);
  fireEvent.click(below);
  expect(api.createTerminal).toHaveBeenCalledTimes(1);
  await act(async () => complete(null));
  expect(below.disabled).toBe(false);
  expect(useSplitWorkspace.getState().layout).toEqual(createSinglePaneLayout(tab));
});

it.each(['unmount', 'scope', 'destination', 'capacity'])('releases the new shell if %s changes before placement', async change => {
  let complete!: (value: { id: string }) => void;
  api.createTerminal.mockReturnValue(new Promise(resolve => { complete = resolve; }));
  const view = open();
  fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
  act(() => {
    if (change === 'unmount') view.unmount();
    if (change === 'scope') useSplitWorkspace.setState({ scopeKey: 'other' });
    if (change === 'destination') useSplitWorkspace.setState({ layout: createSinglePaneLayout({ kind: 'inbox' }) });
    if (change === 'capacity') {
      let layout = createSinglePaneLayout(tab);
      for (let i = 1; i < MAX_PANES; i++) layout = splitPane(layout, 'pane-1', 'right', shell('other-' + i));
      useSplitWorkspace.setState({ layout });
    }
  });
  const previous = useSplitWorkspace.getState().layout;
  await act(async () => complete({ id: 'late' }));
  expect(api.closeTerminal).toHaveBeenCalledWith('late', 'project');
  expect(useSplitWorkspace.getState().layout).toBe(previous);
  if (change === 'capacity') {
    const right = screen.getByRole('button', { name: 'Split right' }) as HTMLButtonElement;
    expect(right.disabled).toBe(true);
    fireEvent.click(right);
    expect(api.createTerminal).toHaveBeenCalledTimes(1);
  }
});

it('omits the controls on compact, Basic and surfaces outside workspace panes', () => {
  api.compact = true;
  const compact = open();
  expect(screen.queryByRole('button')).toBeNull();
  compact.unmount();
  api.compact = false;
  api.basic = true;
  const basic = open();
  expect(screen.queryByRole('button')).toBeNull();
  basic.unmount();
  api.basic = false;
  open(false);
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([{ environment: 'sandbox' as const }, { environment: 'microvm' as const }, { providerSignIn: { providerId: 'x' } }])(
  'keeps specialized terminals on their own launch controls', extra => {
    open(true, { ...session, ...extra });
    expect(screen.queryByRole('button')).toBeNull();
  }
);
