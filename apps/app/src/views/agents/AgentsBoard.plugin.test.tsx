// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MODERN_SQUAD_THREAD_ORIGIN } from '@zana-ai/zcc-domain/squad-origin';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const fixtures = vi.hoisted(() => ({ slots: [] as any[], view: 'plugin:test/world', compact: false, last: null as any, executions: [] as any[], inspect: vi.fn(), inspectThread: vi.fn() }));
vi.mock('@/components/AgentViewToggle', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/AgentViewToggle')>(),
  AgentViewToggle: () => null, ScheduledColumnToggle: () => null,
  useAgentsBoardView: () => ({ view: fixtures.view, compact: fixtures.compact, pluginViews: fixtures.slots })
}));
vi.mock('@/hooks/useEnsureThreads', () => ({ useEnsureThreads: () => {} }));
vi.mock('@/lib/inspect-session', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/inspect-session')>(),
  inspectAgentSession: fixtures.inspect,
  inspectThread: fixtures.inspectThread
}));
vi.mock('@/components/ExecutionJobDetails', () => ({ ExecutionJobDetails: ({ projectId, executionId }: any) => <output data-testid="execution">{projectId}:{executionId}</output> }));
vi.mock('@/views/agents/SquadFlowView', () => ({
  SquadFlowView: ({ searchQuery, onClearSearch, onDismissExecution }: {
    searchQuery: string;
    onClearSearch: () => void;
    onDismissExecution: (id: string) => void;
  }) => <>
    <output data-testid="squad-search">{searchQuery}</output>
    <button type="button" onClick={onClearSearch}>Clear Squad filters</button>
    <button type="button" onClick={() => onDismissExecution('j1')}>Close reviewed Squad</button>
  </>
}));
vi.mock('@/components/AgentMonitor', () => ({
  AgentMonitor: ({ cards }: { cards: { id: string; title: string }[] }) =>
    <div data-testid="agent-monitor">{cards.map((card) => <span key={card.id}>{card.title}</span>)}</div>
}));
vi.mock('@/components/AgentBoard', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/AgentBoard')>(),
  AgentBoardLanes: ({ executions, mobileSearch, mobileCohorts, cards, hasMoreExecutions, onLoadMoreExecutions, onInspect }: {
    executions: any[]; mobileSearch?: ReactNode; mobileCohorts?: ReactNode; cards: any[];
    hasMoreExecutions?: boolean; onLoadMoreExecutions?: () => void; onInspect: (card: any) => void;
  }) => <div data-testid="board-lanes">
    {mobileSearch}
    {mobileCohorts}
    {cards.map((card) => <button key={card.id} data-kind={card.kind} onClick={() => onInspect(card)}>{card.title}</button>)}
    {executions.map((row) => <span key={row.executionId}>{row.jobTitle}</span>)}
    {hasMoreExecutions && <button type="button" onClick={onLoadMoreExecutions}>Load older runs</button>}
  </div>
}));
vi.mock('../../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => fixtures.compact }));
import { useData, useAgentStatus, useScheduler, useUi } from '@/store';
import { PaneContextProvider } from '@/views/thread-detail/PaneContext';
import { useThreads } from '@/thread-store';
import { usePluginRuntimeContext } from '@/plugins/PluginSlotBoundary';
import { AgentsBoard } from './AgentsBoard.js';
import { setPendingSquadDetailsTarget } from '@/lib/squad-details-target';
function View(props: any) {
  const context = usePluginRuntimeContext(); fixtures.last = { ...props, context };
  return <div data-testid="plugin-view">
    {[...props.members, ...props.executions].map((row: any) => <button key={row.key} onClick={() => props.onInspect(row.key)}>{row.title}</button>)}
    <button onClick={() => props.onInspect('missing:key')}>Stale item</button>
  </div>;
}
const projects = [{ id: 'p1', name: 'One', path: '/one', color: 'blue' }, { id: 'p2', name: 'Two', path: '/two' }] as any[];
beforeEach(() => {
  fixtures.slots = [{ pluginId: 'test', id: 'world', generation: 2, title: 'World', component: View }];
  fixtures.view = 'plugin:test/world'; fixtures.compact = false; fixtures.inspect.mockClear(); fixtures.inspectThread.mockClear();
  fixtures.executions = [{ projectId: 'p1', executionId: 'j1', jobTitle: 'Review', state: 'RUNNING' }, { projectId: 'unknown', executionId: 'j2', jobTitle: 'Missing project', state: 'COMPLETED' }];
  window.cc = { executionBoard: { listProject: async (id: string) => ({ executions: id === 'p1' ? fixtures.executions : [], hasMore: false }) } } as any;
  useData.setState({ projects, terminals: { p1: [{ id: 'a1', profile: 'codex', title: 'Coder', status: 'running', projectId: 'p1' }] as any[] }, includeScheduledAgentsInAgentView: true, idleAttentionSensitivity: 'medium' });
  useAgentStatus.setState({ byId: { a1: 'working' }, since: {} });
  useScheduler.setState({ tasks: [] }); useThreads.setState({ threads: [] }); useUi.setState({ selectedTabId: {}, threadModal: null });
});
afterEach(() => { cleanup(); delete (window as any).cc; });
it('projects the scoped fleet, preserves runtime provenance and routes inspect callbacks', async () => {
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  await screen.findByRole('button', { name: 'Review' });
  expect(fixtures.last.projectId).toBe('p1');
  expect(fixtures.last.projects).toEqual([{ id: 'p1', name: 'One', color: 'blue' }]);
  expect(fixtures.last.context).toEqual({ pluginId: 'test', generation: 2 });
  fireEvent.click(screen.getByRole('button', { name: 'Coder' }));
  expect(fixtures.inspect).toHaveBeenCalledWith('a1', 'p1', expect.any(Function));
  fireEvent.click(screen.getByRole('button', { name: 'Stale item' }));
  expect(screen.queryByTestId('execution')).toBeNull();
  const run = screen.getByRole('button', { name: 'Review' });
  run.focus();
  fireEvent.click(run);
  const details = screen.getByTestId('execution');
  expect(details.textContent).toBe('p1:j1');
  const board = details.closest('[data-execution-open]');
  expect(document.activeElement).toBe(board);
  fireEvent.keyDown(board!, { key: 'Escape' });
  expect(screen.queryByTestId('execution')).toBeNull();
  expect(document.activeElement).toBe(run);
});
const savedLead = {
  id: 'lead', projectId: 'p1', hostId: 'h', environmentId: null, providerId: 'claude-code',
  status: 'idle', title: 'Saved lead', createdAt: 1, cwd: null, branchName: null, isWorktree: false,
  originPluginId: MODERN_SQUAD_THREAD_ORIGIN
};

it('never presents a finished Squad as a solo Idle thread on first load or reopen', async () => {
  fixtures.view = 'board';
  useThreads.setState({ threads: [savedLead, { ...savedLead, id: 'solo', title: 'Solo', originPluginId: null }] });
  const run = { projectId: 'p1', executionId: 'run', jobTitle: 'Finished review', state: 'COMPLETED',
    createdAt: 1, updatedAt: 4000, modernMembers: [
      { threadId: 'lead', slotId: 'lead', personaId: 'lead', role: 'orchestrator', live: false }
    ] };
  const page = { executions: [run], hasMore: false };
  let resolve!: (p: typeof page) => void;
  window.cc.executionBoard.listProject = vi.fn(id => new Promise<any>(done => {
    if (id === 'p1') resolve = done; // p2 stays pending throughout.
  }));
  const board = <MemoryRouter><AgentsBoard scope={{ kind: 'global' }} /></MemoryRouter>;
  const first = render(board);
  expect(screen.getByText('Solo')).toBeTruthy();
  expect(screen.queryByText('Saved lead')).toBeNull();
  await act(async () => resolve(page));
  expect(screen.getByText('Finished review')).toBeTruthy();
  expect(screen.getByText('Saved lead').getAttribute('data-kind')).toBe('agent');
  first.unmount();
  render(board);
  expect(screen.getByText('Finished review')).toBeTruthy();
  expect(screen.getByText('Saved lead').getAttribute('data-kind')).toBe('agent');
  await act(async () => resolve({ ...page, executions: [] }));
  expect(screen.queryByText('Finished review')).toBeNull();
  expect(screen.getByText('Saved lead').getAttribute('data-kind')).toBe('thread');
});

it('keeps a lone Squad out of the empty and idle states, then falls back if history fails', async () => {
  fixtures.view = 'board';
  useData.setState({ terminals: {} });
  useThreads.setState({ threads: [savedLead] });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    window.cc.executionBoard.listProject = vi.fn().mockRejectedValue(new Error('unavailable'));
    render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
    expect(screen.getByText('Loading Squads…')).toBeTruthy();
    expect(screen.queryByText('Saved lead')).toBeNull();
    expect(await screen.findByText('Saved lead')).toBeTruthy();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('refresh failed'), expect.any(Error));
  } finally { log.mockRestore(); }
});

it('keeps actionable Squad threads available while the board is waiting', () => {
  fixtures.view = 'board';
  useThreads.setState({ threads: [{ ...savedLead, hasPendingInteraction: true }] });
  window.cc.executionBoard.listProject = vi.fn(() => new Promise<never>(() => {}));
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'global' }} /></MemoryRouter>);
  expect(screen.getByText('Saved lead')).toBeTruthy();
});

it('routes a Modern squad worker to its thread and the Modern host to Job details', async () => {
  fixtures.executions = [{
    projectId: 'p1', executionId: 'jm', jobTitle: 'Modern job', state: 'RUNNING', teamId: 'modern',
    modernMembers: [
      { threadId: 't-lead', slotId: 'orchestrator', personaId: 'lead', role: 'orchestrator', live: true },
      { threadId: 't-work', slotId: 'writer', personaId: 'writer', role: 'worker', live: true }
    ]
  }];
  const thread = (id: string, title: string) => ({ id, projectId: 'p1', hostId: 'h', environmentId: null, providerId: 'codex', status: 'idle', title, createdAt: 1, cwd: null, branchName: null, isWorktree: false });
  useThreads.setState({ threads: [thread('t-lead', 'Lead thread'), thread('t-work', 'Writer thread')] as any[] });
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  await screen.findByRole('button', { name: 'Writer thread' });
  fireEvent.click(screen.getByRole('button', { name: 'Writer thread' }));
  expect(fixtures.inspectThread).toHaveBeenCalledWith('t-work', 'p1', expect.any(Function));
  expect(screen.queryByTestId('execution')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Lead thread' }));
  expect(screen.getByTestId('execution').textContent).toBe('p1:jm');
  expect(fixtures.inspectThread).toHaveBeenCalledTimes(1);
  expect(fixtures.inspect).not.toHaveBeenCalled();
});
it('filters global executions by title and project, and ignores missing projects', async () => {
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'global' }} /></MemoryRouter>);
  await screen.findByRole('button', { name: 'Review' });
  expect(fixtures.last.projectId).toBeNull(); expect(fixtures.last.projects).toHaveLength(2);
  const filter = screen.getByLabelText('Filter agents');
  fireEvent.change(filter, { target: { value: 'review' } });
  expect(fixtures.last.executions.map((e: any) => e.title)).toEqual(['Review']);
  fireEvent.change(filter, { target: { value: 'one' } });
  expect(fixtures.last.members.map((e: any) => e.title)).toEqual(['Coder']);
  expect(fixtures.last.executions.map((e: any) => e.title)).toEqual(['Review']);
  fireEvent.change(filter, { target: { value: 'absent' } });
  expect(fixtures.last.executions).toEqual([]); expect(fixtures.last.members).toEqual([]);
  expect(fixtures.last.population.members.map((m: any) => m.title)).toEqual(['Coder']);
  expect(fixtures.last.population.executions.map((e: any) => e.title)).toEqual(['Review']);
  fixtures.last.onInspect('agent:a1'); expect(fixtures.inspect).toHaveBeenCalledWith('a1', 'p1', expect.any(Function));
  fixtures.last.onInspect('execution:unknown:j2'); expect(screen.queryByTestId('execution')).toBeNull();
});
it('keeps the full population project-scoped and rejects inspect keys from another project', async () => {
  useData.setState({ terminals: { ...useData.getState().terminals, p2: [{ id: 'a2', profile: 'codex', title: 'Other', status: 'running', projectId: 'p2' }] as any[] } });
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  await screen.findByRole('button', { name: 'Review' });
  expect(fixtures.last.population.members.map((m: any) => m.key)).toEqual(['agent:a1']);
  fixtures.last.onInspect('agent:a2'); expect(fixtures.inspect).not.toHaveBeenCalled();
});
it('keeps the view toolbar available for an empty fleet and falls back when the slot disappears', async () => {
  fixtures.executions = []; useData.setState({ terminals: {} });
  const { rerender } = render(<MemoryRouter><AgentsBoard scope={{ kind: 'global' }} /></MemoryRouter>);
  await waitFor(() => expect(fixtures.last.members).toEqual([]));
  expect(screen.getByLabelText('Filter agents')).toBeTruthy();
  fixtures.slots = []; fixtures.view = 'board';
  rerender(<MemoryRouter><AgentsBoard scope={{ kind: 'global' }} /></MemoryRouter>);
  expect(screen.queryByTestId('plugin-view')).toBeNull();
  expect(screen.getByText('No agents')).toBeTruthy();
});

it('opens a pending Inbox deep-link target on mount', async () => {
  setPendingSquadDetailsTarget({ projectId: 'p1', executionId: 'j1' });
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  expect((await screen.findByTestId('execution')).textContent).toBe('p1:j1');
});

it('shows a rebooted BLOCKED execution without live agents on the global board', async () => {
  fixtures.view = 'board'; fixtures.slots = [];
  fixtures.executions = [{ projectId: 'p1', executionId: 'boot', jobTitle: 'Boot CLAIMED worker', state: 'BLOCKED' }];
  useData.setState({ terminals: {} });
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'global' }} /></MemoryRouter>);
  expect(await screen.findByText('Boot CLAIMED worker')).toBeTruthy();
  expect(screen.getByTestId('board-lanes')).toBeTruthy();
  expect(screen.queryByText('No matches')).toBeNull();
  fireEvent.change(screen.getByLabelText('Filter agents'), { target: { value: 'absent' } });
  expect(screen.getByText('No matches')).toBeTruthy();
  expect(screen.queryByTestId('board-lanes')).toBeNull();
  fireEvent.click(screen.getByText('Clear filter'));
  expect(screen.getByText('Boot CLAIMED worker')).toBeTruthy();
});
it('opens New Chat from the mobile shell header', () => {
  fixtures.compact = true;
  useUi.setState({ launcherOpen: false });
  try {
    render(<MemoryRouter>
      <div id="mobile-thread-controls" />
      <AgentsBoard scope={{ kind: 'project', project: projects[0] }} />
    </MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'New Chat', exact: true }));
    expect(useUi.getState().launcherOpen).toBe(true);
  } finally {
    useUi.setState({ launcherOpen: false });
  }
});

it('puts search in the compact project board and keeps it available when the query has no matches', () => {
  fixtures.compact = true;
  fixtures.view = 'board';
  fixtures.executions = [];
  delete (window as any).cc;
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);

  const lanes = screen.getByTestId('board-lanes');
  const search = screen.getByPlaceholderText('Filter by task…');
  expect(lanes.contains(search)).toBe(true);
  expect(screen.getByText('Coder')).toBeTruthy();
  fireEvent.change(search, { target: { value: 'unmatched' } });
  expect(lanes.contains(search)).toBe(true);
  expect(screen.queryByText('Coder')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
  expect(screen.getByText('Coder')).toBeTruthy();
});

it('reuses one compact project filter across Board, List and an empty Squads view', () => {
  fixtures.compact = true;
  fixtures.view = 'board';
  fixtures.executions = [];
  delete (window as any).cc;
  const { rerender } = render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Filter agents'), { target: { value: 'unmatched' } });
  expect(screen.queryByText('Coder')).toBeNull();

  fixtures.view = 'list';
  rerender(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  expect(screen.getByTestId('agent-monitor').textContent).toBe('');
  expect(screen.getByLabelText<HTMLInputElement>('Filter agents').value).toBe('unmatched');

  fixtures.view = 'flow';
  useData.setState({ terminals: {} });
  rerender(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  const search = screen.getByLabelText<HTMLInputElement>('Filter agents');
  expect(screen.getByTestId('squad-search').textContent).toBe('unmatched');
  fireEvent.click(screen.getByRole('button', { name: 'Clear Squad filters' }));
  expect(search.value).toBe('');
  expect(document.activeElement).toBe(search);
  expect(screen.getByLabelText('Filter agents')).toBe(search);
});

it('keeps a matching member under its run and hides unrelated runs on Board', async () => {
  fixtures.view = 'board';
  fixtures.executions = [
    { projectId: 'p1', executionId: 'j1', jobTitle: 'Review', state: 'RUNNING' },
    { projectId: 'p1', executionId: 'j2', jobTitle: 'Unrelated run', state: 'COMPLETED' }
  ];
  useData.setState({ terminals: { p1: [{
    id: 'a1', profile: 'codex', title: 'Coder', status: 'running', projectId: 'p1',
    cohort: { executionId: 'j1', role: 'worker' }
  }] as any[] } });
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'global' }} /></MemoryRouter>);
  await screen.findByText('Unrelated run');
  const search = screen.getByLabelText('Filter agents');
  fireEvent.change(search, { target: { value: 'coder' } });
  expect(screen.getByText('Review')).toBeTruthy();
  expect(screen.queryByText('Unrelated run')).toBeNull();
  fireEvent.change(search, { target: { value: 'unrelated' } });
  expect(screen.getByText('Unrelated run')).toBeTruthy();
  expect(screen.queryByText('Review')).toBeNull();
});

it('opens squad details from the open event and ignores incomplete event details', async () => {
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  await screen.findByRole('button', { name: 'Review' });
  window.dispatchEvent(new CustomEvent('zana:open-squad-details', { detail: { projectId: 'p1' } }));
  window.dispatchEvent(new CustomEvent('zana:open-squad-details'));
  await waitFor(() => expect(screen.queryByTestId('execution')).toBeNull());
  window.dispatchEvent(new CustomEvent('zana:open-squad-details', { detail: { projectId: 'p1', executionId: 'j1' } }));
  expect((await screen.findByTestId('execution')).textContent).toBe('p1:j1');
});
it('shows the fairy spinner on Close idle while agents are closing', async () => {
  fixtures.view = 'board'; fixtures.slots = []; fixtures.executions = [];
  useAgentStatus.setState({ byId: { a1: 'idle' }, since: {} });
  let release!: () => void;
  const closeIdleAgents = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
  useData.setState({ closeIdleAgents } as any);
  const { container } = render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  const button = await screen.findByRole('button', { name: 'Close 1 idle agents' });
  expect(button.querySelector('.fairy-spinner')).toBeNull();
  fireEvent.click(button);
  const dialog = container.ownerDocument.querySelector('.modal, [role="dialog"]') as HTMLElement;
  fireEvent.click([...dialog.querySelectorAll('button.btn.primary')].at(-1)!);
  const busy = await screen.findByRole('button', { name: 'Closing 1 idle agents' });
  expect(busy.querySelector('svg.fairy-spinner')).toBeTruthy();
  release();
  await screen.findByRole('button', { name: 'Close 1 idle agents' });
});
it('counts working threads before filtering, even when the toggle hides the entire board', async () => {
  const { interpretPluginApp, clearPluginSlots } = await import('@/plugins/plugin-slots');
  const { definePluginApp } = await import('@zana-ai/zcc-plugin-sdk');
  const { useAgentsBoardThreadToggles } = await import('@/plugins/agents-board-thread-toggles');
  fixtures.slots = [];
  fixtures.executions = [];
  fixtures.view = 'board';
  useData.setState({ terminals: {} });
  useAgentsBoardThreadToggles.setState({ shown: {} });
  interpretPluginApp('owner', definePluginApp(app => {
    app.slots.experimental_agentsBoardThreadToggle({ id: 'threads', title: 'Owned' });
  }));
  const active = {
    id: 'one', projectId: 'p1', hostId: 'h', environmentId: null, providerId: 'codex',
    title: 'First conversation', status: 'active', originPluginId: 'owner',
    createdAt: 1, cwd: null, branchName: null, isWorktree: false
  };
  useThreads.setState({ threads: [
    active,
    { ...active, id: 'two', projectId: 'p2', status: 'starting' },
    { ...active, id: 'archived', archivedAt: 5 },
    { ...active, id: 'idle', status: 'idle', title: 'Idle conversation' }
  ] });
  try {
    const { rerender } = render(<MemoryRouter><AgentsBoard scope={{ kind: 'global' }} /></MemoryRouter>);
    expect(screen.getByText('All conversations hidden')).toBeTruthy();
    expect(screen.getByRole('button', { name: '2 running · Show Owned' }).textContent).toBe('2');
    rerender(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
    const button = screen.getByRole('button', { name: '1 running · Show Owned' });
    fireEvent.click(button);
    expect(button.title).toBe('1 running · Hide Owned');
    expect(screen.getByRole('button', { name: 'First conversation' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter agents'), { target: { value: 'idle' } });
    expect(screen.queryByRole('button', { name: 'First conversation' })).toBeNull();
    expect(button.querySelector('.nav-badge--running')?.textContent).toBe('1');
    act(() => useThreads.getState().upsert({ ...active, status: 'idle' }));
    expect(button.title).toBe('Hide Owned');
    expect(button.querySelector('.nav-badge')).toBeNull();
  } finally {
    cleanup();
    clearPluginSlots('owner');
    useAgentsBoardThreadToggles.getState().setShown('owner', false);
  }
});

it('keeps threads that need you visible with their plugin toggle off', async () => {
  const { interpretPluginApp, clearPluginSlots } = await import('@/plugins/plugin-slots');
  const { definePluginApp } = await import('@zana-ai/zcc-plugin-sdk');
  const { useAgentsBoardThreadToggles } = await import('@/plugins/agents-board-thread-toggles');
  interpretPluginApp('owner', definePluginApp((app) => {
    app.slots.experimental_agentsBoardThreadToggle({ id: 'threads', title: 'Owned' });
  }));
  useAgentsBoardThreadToggles.setState({ shown: {} });
  const thread = (id: string, title: string, originPluginId: string | null) => ({ id, projectId: 'p1', hostId: 'h', environmentId: null, providerId: 'codex', status: 'idle', title, createdAt: 1, cwd: null, branchName: null, isWorktree: false, originPluginId });
  const waiting = { ...thread('t-waiting', 'Waiting bot', 'owner'), hasPendingInteraction: true };
  useThreads.setState({ threads: [
    thread('t-own', 'Owned thread', 'owner'), { ...thread('t-other', 'Other plugin thread', 'other'), status: 'active' }, thread('t-user', 'User thread', null),
    waiting,
    { ...thread('t-review', 'Pending bot review', 'owner'), hasPendingPeerReview: true },
    { ...waiting, id: 't-archived', title: 'Archived bot', archivedAt: 2 },
    { ...waiting, id: 't-outside', title: 'Bot in another project', projectId: 'p2' }
  ] });
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  await screen.findByRole('button', { name: 'User thread' });
  expect(screen.getByRole('button', { name: 'Show Owned' }).querySelector('.nav-badge')).toBeNull();
  expect(screen.getByRole('button', { name: 'Other plugin thread' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Owned thread' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Waiting bot' }));
  expect(fixtures.inspectThread).toHaveBeenCalledWith(waiting.id, 'p1', expect.any(Function));
  expect(screen.getByRole('button', { name: 'Pending bot review' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Archived bot' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Bot in another project' })).toBeNull();
  act(() => useThreads.getState().upsert({ ...waiting, hasPendingInteraction: false }));
  expect(screen.queryByRole('button', { name: 'Waiting bot' })).toBeNull();
  act(() => useAgentsBoardThreadToggles.getState().setShown('owner', true));
  expect(await screen.findByRole('button', { name: 'Owned thread' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Waiting bot' })).toBeTruthy();
  clearPluginSlots('owner');
  localStorage.clear();
});

it('keeps a run closed from Squads when an older page and refresh are still in flight', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const reviewed = { projectId: 'p1', executionId: 'j1', jobTitle: 'Review', state: 'COMPLETED', createdAt: 30 };
    const existing = { ...reviewed, executionId: 'j2', jobTitle: 'Other run', createdAt: 20 };
    const older = { ...reviewed, executionId: 'older', jobTitle: 'Earlier run', createdAt: 10 };
    const page = (executions: typeof reviewed[]) => ({ executions, hasMore: true });
    let finishPage!: (result: ReturnType<typeof page>) => void;
    let finishRefresh!: (result: ReturnType<typeof page>) => void;
    const listProject = vi.fn()
      .mockResolvedValueOnce(page([reviewed, existing]))
      .mockResolvedValueOnce(page([older]))
      .mockImplementationOnce(() => new Promise(resolve => { finishPage = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }))
      .mockResolvedValue(page([existing]));
    window.cc = { executionBoard: { listProject } } as unknown as typeof window.cc;
    fixtures.view = 'board';
    const board = <MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>;
    const { rerender } = render(board);
    await screen.findByText('Review');
    const search = screen.getByLabelText<HTMLInputElement>('Filter agents');
    fireEvent.change(search, { target: { value: 'earlier' } });
    expect(screen.queryByText('Review')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Load older runs' }));
    await screen.findByText('Earlier run');
    expect(search.value).toBe('earlier');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Load older runs' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(listProject).toHaveBeenCalledTimes(4);

    fixtures.view = 'flow';
    rerender(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Close reviewed Squad' }));
    await act(async () => {
      finishPage(page([reviewed]));
      finishRefresh(page([reviewed, existing]));
    });

    fixtures.view = 'board';
    rerender(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
    expect(screen.queryByText('Review')).toBeNull();
    expect(screen.getByText('Other run')).toBeTruthy();
    expect(screen.getByText('Earlier run')).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])('routes board thread selection with pane maximized=%s', (isMaximized) => {
  fixtures.view = 'board';
  useThreads.setState({ threads: [{
    id: 'board-thread', projectId: 'p1', hostId: 'host', environmentId: null,
    providerId: 'codex', status: 'idle', title: 'Board conversation', createdAt: 1,
    cwd: null, branchName: null, isWorktree: false
  }] });
  render(<MemoryRouter>
    <PaneContextProvider value={{
      paneId: 'board-pane', isSplitPane: true, isMaximized, isFocused: true,
      isBoundedPane: true, secondaryPanelHost: null, onRequestClose: null,
      onToggleMaximize: null, navigateInPane: vi.fn()
    }}>
      <AgentsBoard scope={{ kind: 'global' }} />
    </PaneContextProvider>
  </MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Board conversation' }));
  if (isMaximized) {
    expect(fixtures.inspectThread).toHaveBeenCalledWith('board-thread', 'p1', expect.any(Function));
    expect(useUi.getState().threadModal).toBeNull();
  } else {
    expect(fixtures.inspectThread).not.toHaveBeenCalled();
    expect(useUi.getState().threadModal).toMatchObject({ threadId: 'board-thread', split: { paneId: 'board-pane' } });
  }
});

it('opens a finished CLI card by resuming it when CLI-friendly mode is on (#852)', async () => {
  fixtures.view = 'board';
  const restart = vi.fn(async () => ({ id: 'a1-new' }));
  useData.setState({
    cliFriendlyModeEnabled: true,
    restartTerminal: restart as never,
    terminals: { p1: [{ id: 'a1', profile: 'codex', title: 'Coder', status: 'exited', projectId: 'p1' }] as any[] }
  });
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Coder' }));
  await waitFor(() => expect(fixtures.inspect).toHaveBeenCalledWith('a1-new', 'p1', expect.any(Function)));
  expect(restart).toHaveBeenCalledWith('a1', 'p1');
});

it('opens a finished CLI card directly when CLI-friendly mode is off', async () => {
  fixtures.view = 'board';
  const restart = vi.fn();
  useData.setState({
    cliFriendlyModeEnabled: false,
    restartTerminal: restart as never,
    terminals: { p1: [{ id: 'a1', profile: 'codex', title: 'Coder', status: 'exited', projectId: 'p1' }] as any[] }
  });
  render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Coder' }));
  expect(restart).not.toHaveBeenCalled();
  expect(fixtures.inspect).toHaveBeenCalledWith('a1', 'p1', expect.any(Function));
});
it('closes open squad details on the close event and stops listening after unmount', async () => {
  const { unmount } = render(<MemoryRouter><AgentsBoard scope={{ kind: 'project', project: projects[0] }} /></MemoryRouter>);
  await screen.findByRole('button', { name: 'Review' });
  window.dispatchEvent(new CustomEvent('zana:open-squad-details', { detail: { projectId: 'p1', executionId: 'j1' } }));
  await screen.findByTestId('execution');
  window.dispatchEvent(new Event('zana:close-squad-details'));
  await waitFor(() => expect(screen.queryByTestId('execution')).toBeNull());
  const remove = vi.spyOn(window, 'removeEventListener');
  unmount();
  expect(remove).toHaveBeenCalledWith('zana:close-squad-details', expect.any(Function));
  remove.mockRestore();
});
