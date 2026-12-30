// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, TerminalSession } from '@zana-ai/zcc-domain/product';
import type { ThreadListItem } from '../../thread-store.js';

const h = vi.hoisted(() => ({
  openSetup: vi.fn(),
  hosts: [] as import('@zana-ai/zcc-domain/thread-runtime').Host[],
  projects: [] as Project[],
  terminals: {} as Record<string, TerminalSession[]>,
  threads: [] as ThreadListItem[],
  bots: [] as { conversationThreadIds?: string[] }[],
  hideIdleProjects: false,
  selectedProjectId: null as string | null,
  scopedProjectId: null as string | null,
  projectExpanded: {} as Record<string, boolean>,
  collapsedSections: {} as Record<string, boolean>,
  setProjectExpanded: vi.fn((id: string, expanded: boolean) => { h.projectExpanded = { ...h.projectExpanded, [id]: expanded }; }),
  enterProjectFocus: vi.fn(), selectProject: vi.fn(), toggleSection: vi.fn(), migrateSectionKey: vi.fn(),
  addProjectByPath: vi.fn(async () => ({ id: 'added' })),
  noActions: [] as never[],
  creators: [] as import('@zana-ai/zcc-plugin-sdk').PluginCreateProjectActionRegistration[]
}));

vi.mock('../../lib/profile-bots.js', () => ({ useProfileBotDirectory: () => ({ bots: h.bots }) }));
vi.mock('../setup/useSetupNavigation.js', () => ({ useSetupNavigation: () => h.openSetup }));
vi.mock('../../hooks/useHosts.js', () => ({ useHosts: () => h.hosts }));

vi.mock('../../store.js', () => ({
  useData: (select: (state: unknown) => unknown) => select({
    projects: h.projects, terminals: h.terminals, projectNavigationOrganization: 'sessions', loadProjects: vi.fn(),
    addProjectByPath: h.addProjectByPath
  }),
  useUi: (select: (state: unknown) => unknown) => select({
    selectedProjectId: h.selectedProjectId, focusedProjectId: null, selectedTabId: {}, unread: {}, projectExpanded: h.projectExpanded,
     setProjectExpanded: h.setProjectExpanded,
    hideIdleProjects: h.hideIdleProjects, collapsedSections: h.collapsedSections, enterProjectFocus: h.enterProjectFocus,
    selectProject: h.selectProject, toggleSection: h.toggleSection, migrateSectionKey: h.migrateSectionKey
  }),
  useAgentStatus: (select: (state: unknown) => unknown) => select({ byId: {} }),
  useSubagents: (select: (state: unknown) => unknown) => select({ byId: {} }),
  sortProjectsForDisplay: (projects: Project[]) => projects,
  sortProjectsAlphabetically: (projects: Project[]) => projects,
  listedTerminals: (list: TerminalSession[] = []) => list,
  projectRailTerminals: (list: TerminalSession[] = []) => list
}));
vi.mock('../../thread-store.js', () => ({ useThreads: (select: (state: unknown) => unknown) => select({ threads: h.threads }) }));
vi.mock('../../hooks/useEnsureThreads.js', () => ({ useEnsureThreads: () => undefined }));
vi.mock('../../lib/windowScope.js', () => ({ getScopedProjectId: () => h.scopedProjectId }));
vi.mock('../../plugins/plugin-slots.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  subscribePluginSlots: () => () => undefined,
  listProjectMenuActions: () => h.noActions,
  listCreateProjectActions: () => h.creators
}));
vi.mock('../agentCardActions.js', () => ({
  useAgentCardActions: () => ({ menu: null, setMenu: vi.fn(), actions: {}, rename: null, closeRename: vi.fn(), submitRename: vi.fn() }),
  AgentCardMenu: () => null,
  AgentDeleteQuickAction: () => null
}));
vi.mock('../threadCardActions.js', () => ({
  useThreadCardActions: () => ({ menu: null, setMenu: vi.fn() }),
  ThreadCardMenu: () => null,
  openThreadMenu: vi.fn()
}));
vi.mock('../ListPaneResizer.js', () => ({ ListPaneResizer: () => null }));
vi.mock('./ProjectRollupDot.js', () => ({ ProjectRollupDot: () => null }));
vi.mock('./ProjectOpenActions.js', () => ({ ProjectOpenActions: () => null }));
vi.mock('./ProjectIconPicker.js', () => ({ ProjectIconPicker: () => null }));
vi.mock('../sidebar/useThreadRowSplitDrag.js', () => ({
  usePaneContentSplitDrag: () => ({ onPointerDown: undefined, consumeClick: () => false, openInSplit: vi.fn() }),
  useThreadRowSplitDrag: () => ({ onPointerDown: undefined, consumeClick: () => false, openInSplit: vi.fn() })
}));
vi.mock('../sidebar/paneContentSplitIndicator.js', () => ({ usePaneContentSplitIndicator: () => ({ miniMap: null }) }));

import { ProjectsList } from './ProjectsList.js';

function project(id: string, name: string): Project {
  return { id, name, path: `/tmp/${id}`, createdAt: 1, lastActiveAt: 1 } as Project;
}

function thread(id: string, projectId: string, title: string, at: number): ThreadListItem {
  return {
    id, projectId, title, hostId: 'h', environmentId: null, providerId: 'claude-code', status: 'idle',
    createdAt: at, updatedAt: at, cwd: null, branchName: null, isWorktree: false
  };
}

function session(id: string, title: string, at: number): TerminalSession {
  return { id, title, status: 'running', profile: 'claude', createdAt: at } as TerminalSession;
}

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>;
}

function renderList(placement: 'sidebar' | 'pane' = 'sidebar') {
  render(<MemoryRouter><ProjectsList placement={placement} /><LocationProbe /></MemoryRouter>);
}

it('moves the only machine into the header and restores groups when an offline machine is added', () => {
  h.hosts = [{ id: 'laptop', name: 'Laptop', status: 'connected', isPrimary: true }] as typeof h.hosts;
  h.collapsedSections = { 'sidebar:machine:local': true };
  const { rerender } = render(<MemoryRouter><ProjectsList placement="sidebar" /></MemoryRouter>);
  const chip = screen.getByRole('button', { name: /^Machine actions for .*online$/ });
  const search = screen.getByRole('textbox', { name: 'Filter projects or chats' });
  expect(screen.getByRole('button', { name: 'Collapse Projects section' })).toBeTruthy();
  expect(document.querySelector('.machine-project-heading, .machine-project-children')).toBeNull();
  expect(screen.getByRole('button', { name: 'Open local-core' })).toBeTruthy();

  fireEvent.change(search, { target: { value: 'missing' } });
  expect(screen.getByRole('status').textContent).toContain('No projects or chats match');
  expect(chip.isConnected).toBe(true);
  fireEvent.change(search, { target: { value: '' } });

  fireEvent.click(chip);
  const actions = screen.getByRole('menu', { name: 'Machine actions' });
  expect(within(actions).getByRole('menuitem', { name: 'View projects' })).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(within(actions).getByRole('menuitem', { name: 'Refresh projects' })).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: 'End' });
  expect(within(actions).getByRole('menuitem', { name: 'Connect a machine' })).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.activeElement).toBe(chip);
  expect(chip.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(chip);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Connect a machine' }));
  expect(h.openSetup).toHaveBeenLastCalledWith({ kind: 'machine' });

  fireEvent.click(screen.getByRole('button', { name: /^Add project on / }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'New folder' }));
  expect(h.openSetup).toHaveBeenLastCalledWith(expect.objectContaining({
    kind: 'project', mode: 'create', group: expect.objectContaining({ hostId: 'laptop' })
  }));
  h.hosts = [...h.hosts, { id: 'remote', name: 'Devbox', status: 'disconnected' } as typeof h.hosts[number]];
  rerender(<MemoryRouter><ProjectsList placement="sidebar" /></MemoryRouter>);
  expect(chip.isConnected).toBe(false);
  expect(screen.getByRole('button', { name: 'Collapse Machines section' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Expand This machine' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Devbox', exact: true })).toBeTruthy();
});

function chooseView(label: 'Projects' | 'Agents only') {
  fireEvent.click(screen.getByRole('button', { name: 'Organize projects' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: label }));
}

beforeEach(() => {
  h.enterProjectFocus.mockClear();
  localStorage.clear();
  h.openSetup.mockClear();
  h.creators = [];
  h.bots = [];
  h.hosts = [];
  h.hideIdleProjects = false;
  h.projectExpanded = {};
  h.collapsedSections = {};
  h.setProjectExpanded.mockClear();
  h.selectedProjectId = null;
  h.scopedProjectId = null;
  h.projects = [project('p1', 'local-core'), project('p2', 'zana-builder'), project('p3', 'empty-one')];
  h.threads = [
    thread('t1', 'p1', 'Check my ticket', 1_000),
    thread('t2', 'p2', 'Next steps', 3_000)
  ];
  h.terminals = { p2: [session('s1', 'CLI run', 2_000)] };
});

afterEach(() => cleanup());

describe('ProjectsList agents-only view', () => {
  it('opens local folder, clone and machine setup directly from the project list', () => {
    h.hosts = [{ id: 'local', name: 'Laptop', isPrimary: true, status: 'connected' }] as typeof h.hosts;
    renderList('pane');
    fireEvent.click(screen.getByRole('button', { name: 'Add a local folder as a project' }));
    expect(h.openSetup).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'project', mode: 'open', group: expect.objectContaining({ primary: true, hostId: 'local' }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Import a project from a git URL' }));
    expect(h.openSetup).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'project', mode: 'clone', group: expect.objectContaining({ primary: true, hostId: 'local' }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect a machine', exact: true }));
    expect(h.openSetup).toHaveBeenLastCalledWith({ kind: 'machine' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the organize menu open inside and dismisses it on Escape or outside click', () => {
    renderList();
    const trigger = screen.getByRole('button', { name: 'Organize projects' });
    fireEvent.click(trigger);
    fireEvent.mouseDown(screen.getByRole('menuitemradio', { name: 'Projects', exact: true }));
    expect(screen.getByRole('menuitemradio', { name: 'Projects', exact: true })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'a' });
    expect(screen.getByRole('menuitemradio', { name: 'Projects', exact: true })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menuitemradio', { name: 'Projects', exact: true })).toBeNull();
    fireEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menuitemradio', { name: 'Projects', exact: true })).toBeNull();
  });
  it('defaults to the project tree', () => {
    renderList();
    expect(screen.getByRole('button', { name: 'Open local-core' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Agents' })).toBeNull();
    expect(screen.getByPlaceholderText('Filter projects or chats')).toBeTruthy();
  });

  it('finds older chat titles in collapsed projects without changing the saved tree', () => {
    h.projectExpanded = { p1: false };
    h.threads = [
      ...Array.from({ length: 9 }, (_, i) => thread(String(i), 'p1', 'Recent conversation', 100 - i)),
      thread('old', 'p1', 'Release checklist', 1),
      { ...thread('hidden', 'p2', 'Release secret', 2), visibility: 'hidden' },
      { ...thread('archived', 'p2', 'Release archive', 3), archivedAt: 4 }
    ];
    renderList();
    const input = screen.getByRole('textbox', { name: 'Filter projects or chats' });
    fireEvent.change(input, { target: { value: '  RELEASE  ' } });
    expect(screen.getByRole('button', { name: 'Release checklist' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open zana-builder' })).toBeNull();
    expect(screen.queryByText('Recent conversation')).toBeNull();
    expect(screen.getAllByTestId('project-thread-row')).toHaveLength(1);
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Expand sessions for local-core' })).toBeTruthy();
    expect(screen.queryByText('Release checklist')).toBeNull();
    expect(h.setProjectExpanded).not.toHaveBeenCalled();
  });

  it('searches the full visible history in Agents only and restores the idle limit on clear', () => {
    localStorage.setItem('zcc.sidebarProjectView', 'agents');
    h.threads = [
      ...Array.from({ length: 9 }, (_, i) => thread(String(i), 'p1', 'Recent conversation', 100 - i)),
      thread('old', 'p1', 'Release checklist', 4),
      { ...thread('hidden', 'p1', 'Release secret', 3), visibility: 'hidden' },
      { ...thread('archived', 'p1', 'Release archive', 2), archivedAt: 4 }
    ];
    renderList();
    const input = screen.getByRole('textbox', { name: 'Filter agents' });
    expect(screen.queryByText('Release checklist')).toBeNull();
    fireEvent.change(input, { target: { value: '  RELEASE  ' } });
    expect(screen.getAllByTestId('project-thread-row')).toHaveLength(1);
    expect(screen.getByText('Release checklist')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'local-core' } });
    expect(screen.getAllByTestId('project-thread-row')).toHaveLength(10);
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getAllByTestId('project-thread-row')).toHaveLength(8);
  });

  it('hides project rows and lists every session newest-first, tagged with its project', () => {
    renderList();
    chooseView('Agents only');
    expect(localStorage.getItem('zcc.sidebarProjectView')).toBe('agents');
    expect(screen.queryByRole('button', { name: 'Open local-core' })).toBeNull();
    const list = screen.getByRole('list', { name: 'Agents' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('.project-terminal-name')?.textContent)).toEqual([
      'Next steps', 'CLI run', 'Check my ticket'
    ]);
    expect(rows.map((row) => row.querySelector('.project-terminal-project')?.textContent)).toEqual([
      'zana-builder', 'zana-builder', 'local-core'
    ]);
    expect(rows[0].querySelector('.project-terminal-detail')?.textContent).toBe('Idle · Thread · zana-builder');
    expect(screen.getByRole('button', { name: 'Organize projects' }).className).toContain('on');
  });

  it('restores the persisted view and filters by session title or project name', () => {
    localStorage.setItem('zcc.sidebarProjectView', 'agents');
    renderList();
    const input = screen.getByPlaceholderText('Filter agents');
    fireEvent.change(input, { target: { value: 'local' } });
    expect(within(screen.getByRole('list', { name: 'Agents' })).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.change(input, { target: { value: 'cli' } });
    const rows = within(screen.getByRole('list', { name: 'Agents' })).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('.project-terminal-name')?.textContent)).toEqual(['CLI run']);
    fireEvent.change(input, { target: { value: 'nothing' } });
    expect(screen.getByRole('status').textContent).toContain('No agents match');
  });

  it('opens thread and CLI agent rows on their routes', () => {
    localStorage.setItem('zcc.sidebarProjectView', 'agents');
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Check my ticket' }));
    expect(screen.getByTestId('location').textContent).toBe('/threads/t1');
    fireEvent.click(screen.getByRole('button', { name: 'CLI run' }));
    expect(screen.getByTestId('location').textContent).toBe('/sessions/s1');
  });

  it('filters squad workers by their own title and orchestrators by job title', () => {
    localStorage.setItem('zcc.sidebarProjectView', 'agents');
    const cohort = { cohortId: 'c', teamId: 't', teamName: 'Squad', executionId: 'e', executionJobTitle: 'Run Aida Plan' };
    h.threads = [];
    h.terminals = {
      p1: [
        { ...session('w1', 'Engineer', 2_000), cohort: { ...cohort, role: 'worker' } } as TerminalSession,
        { ...session('o1', 'Claude Code', 1_000), cohort: { ...cohort, role: 'orchestrator' } } as TerminalSession
      ]
    };
    renderList();
    const input = screen.getByPlaceholderText('Filter agents');
    const names = () => within(screen.getByRole('list', { name: 'Agents' })).getAllByRole('listitem')
      .map((row) => row.querySelector('.project-terminal-name')?.textContent);
    fireEvent.change(input, { target: { value: 'engineer' } });
    expect(names()).toEqual(['Engineer']);
    fireEvent.change(input, { target: { value: 'aida' } });
    expect(names()).toEqual(['Run Aida Plan']);
  });

  it('offers a way back to projects when there are no agents', () => {
    h.threads = [];
    h.terminals = {};
    localStorage.setItem('zcc.sidebarProjectView', 'agents');
    renderList();
    expect(screen.getByRole('status').textContent).toContain('No agents yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Show projects' }));
    expect(localStorage.getItem('zcc.sidebarProjectView')).toBe('projects');
    expect(screen.getByRole('button', { name: 'Open local-core' })).toBeTruthy();
  });

  it('switches back to the tree from the organize menu', () => {
    localStorage.setItem('zcc.sidebarProjectView', 'agents');
    renderList();
    chooseView('Projects');
    expect(screen.queryByRole('list', { name: 'Agents' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open zana-builder' })).toBeTruthy();
  });
});

describe('ProjectsList empty project filter', () => {
  const getFilter = () => screen.getByRole('menuitemcheckbox', { name: 'Hide empty projects' });
  const getOrganize = () => screen.getByRole('button', { name: 'Organize projects' });
  const getProject = (name: string) => screen.queryByRole('button', { name: `Open ${name}` });

  it('hides empty projects, persists the choice, and restores rows when unchecked', () => {
    h.projects.push(project('p4', 'archived-only'), { ...project('p5', 'Default Project'), quickAgent: true });
    h.threads = [h.threads[0], { ...thread('t4', 'p4', 'Archived task', 4_000), archivedAt: 5_000 }];
    renderList();
    expect(getProject('empty-one')).toBeTruthy();
    fireEvent.click(getOrganize());
    expect(getFilter().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(getFilter());
    expect(getFilter().getAttribute('aria-checked')).toBe('true');
    expect(getOrganize().classList.contains('on')).toBe(true);
    expect(getProject('local-core')).toBeTruthy(); // Idle conversation.
    expect(getProject('zana-builder')).toBeTruthy(); // CLI agent only.
    expect(getProject('Default Project')).toBeTruthy();
    expect(getProject('empty-one')).toBeNull();
    expect(getProject('archived-only')).toBeNull();
    expect(document.querySelectorAll('.sidebar-projects-body .project-item')).toHaveLength(3);

    getFilter().focus();
    fireEvent.keyDown(getFilter(), { key: 'Escape' });
    expect(document.activeElement).toBe(getOrganize());
    cleanup();
    renderList();
    expect(getProject('empty-one')).toBeNull();
    fireEvent.click(getOrganize());
    expect(getFilter().getAttribute('aria-checked')).toBe('true');
    fireEvent.click(getFilter());
    expect(getOrganize().classList.contains('on')).toBe(false);
    expect(getProject('empty-one')).toBeTruthy();
    expect(getProject('archived-only')).toBeTruthy();
    expect(document.querySelectorAll('.sidebar-projects-body .project-item')).toHaveLength(5);
  });

  it('keeps selected projects and machine actions available, and combines with search', () => {
    h.hosts = [{ id: 'remote', name: 'Devbox', status: 'connected' }] as typeof h.hosts;
    h.projects.push({ ...project('p4', 'remote-empty'), hostId: 'remote' });
    h.selectedProjectId = 'p3';
    localStorage.setItem('zcc.sidebarHideEmptyProjects', 'true');
    renderList();
    expect(getProject('empty-one')).toBeTruthy();
    expect(getProject('remote-empty')).toBeNull();
    expect(screen.getByRole('button', { name: 'Devbox', exact: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add project on Devbox' })).toBeTruthy();
    const search = screen.getByRole('textbox', { name: 'Filter machines, projects or chats' });
    fireEvent.change(search, { target: { value: 'local-core' } });
    expect(getProject('local-core')).toBeTruthy();
    expect(getProject('empty-one')).toBeNull();
  });

  it('keeps the scoped project visible and omits the filter in modes without a project list', () => {
    localStorage.setItem('zcc.sidebarHideEmptyProjects', 'true');
    h.scopedProjectId = 'p3';
    renderList();
    expect(getProject('empty-one')).toBeTruthy();
    fireEvent.click(getOrganize());
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Hide empty projects' })).toBeNull();

    cleanup();
    h.scopedProjectId = null;
    localStorage.setItem('zcc.sidebarProjectView', 'agents');
    renderList();
    expect(screen.getByRole('list', { name: 'Agents' })).toBeTruthy();
    fireEvent.click(getOrganize());
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Hide empty projects' })).toBeNull();
  });
});


describe('machine project hierarchy', () => {
  it('opens projects and new threads from the overview, and opens machine-scoped setup pages', async () => {
    h.hosts = [{ id: 'remote', name: 'Devbox', status: 'connected' }] as typeof h.hosts;
    h.projects = [{ ...project('api', 'API'), hostId: 'remote' }]; h.threads = []; h.terminals = {};
    renderList();
    const machine = screen.getByRole('button', { name: 'Devbox', exact: true });
    h.toggleSection.mockClear();
    fireEvent.click(machine);
    expect(h.toggleSection).toHaveBeenCalledWith('sidebar:machine:remote');
    expect(screen.queryByRole('dialog')).toBeNull();
    const openOverview = () => {
      fireEvent.contextMenu(machine, { clientX: 120, clientY: 180 });
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(screen.getByRole('menuitem', { name: 'View projects' }));
      expect(screen.queryByRole('menu', { name: 'Machine actions' })).toBeNull();
    };
    openOverview();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Devbox', exact: true })).getByRole('button', { name: 'Close', exact: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
    openOverview();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Devbox', exact: true })).getByRole('button', { name: 'API', exact: true }));
    expect(h.enterProjectFocus).toHaveBeenCalledWith('api');
    expect(screen.queryByRole('dialog')).toBeNull();
    openOverview();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Devbox', exact: true })).getByRole('button', { name: 'New thread', exact: true }));
    expect(screen.getByTestId('location').textContent).toBe('/threads/new');
    openOverview();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Devbox', exact: true })).getByRole('button', { name: 'Add project', exact: true }));
    expect(h.openSetup).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'project', mode: 'open', group: expect.objectContaining({ hostId: 'remote' }) }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const remote = document.querySelector('[data-machine-id="remote"]') as HTMLElement;
    expect(within(remote).queryByRole('button', { name: 'Add project', exact: true })).toBeNull();
    for (const [label, mode] of [['Add folder', 'open'], ['New folder', 'create'], ['Clone from Git', 'clone']]) {
      fireEvent.click(within(remote).getByRole('button', { name: 'Add project on Devbox', exact: true }));
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      expect(h.openSetup).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'project', mode, group: expect.objectContaining({ hostId: 'remote' }) }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Connect a machine', exact: true }));
    expect(h.openSetup).toHaveBeenLastCalledWith({ kind: 'machine' });
    fireEvent.click(within(remote).getByRole('button', { name: 'Collapse Devbox' }));
    expect(h.toggleSection).toHaveBeenCalledWith('sidebar:machine:remote');
  });

  it('migrates a primary machine collapsed under its legacy host-id key to the stable key', () => {
    h.hosts = [{ id: 'laptop', name: 'Laptop', isPrimary: true, status: 'connected' }, { id: 'remote', name: 'Devbox', status: 'connected' }] as typeof h.hosts;
    h.projects = [project('api', 'API')]; h.threads = []; h.terminals = {};
    h.collapsedSections = { 'sidebar:machine:laptop': true };
    h.migrateSectionKey.mockClear();
    renderList();
    expect(h.migrateSectionKey).toHaveBeenCalledWith('sidebar:machine:laptop', 'sidebar:machine:local');
    cleanup();
    h.collapsedSections = { 'sidebar:machine:local': true };
    h.toggleSection.mockClear();
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Expand This machine' }));
    expect(h.toggleSection).toHaveBeenCalledWith('sidebar:machine:local');
  });

  it('nests only the host-owned threads below each default and searches machines', () => {
    h.hosts = [{ id: 'local', name: 'Laptop', isPrimary: true, status: 'connected' }, { id: 'remote', name: 'Devbox', status: 'connected' }] as typeof h.hosts;
    h.projects = [{ ...project('default', 'Default Project'), quickAgent: true }, { ...project('api', 'API'), hostId: 'remote' }];
    h.threads = [{ ...thread('local-thread', 'default', 'Local task', 2), hostId: 'local' }, { ...thread('remote-thread', 'default', 'Remote task', 3), hostId: 'remote' }];
    h.terminals = {};
    renderList();
    const remote = document.querySelector('[data-machine-id="remote"]') as HTMLElement;
    const local = document.querySelector('[data-machine-id="local"]') as HTMLElement;
    expect(within(remote).getByRole('button', { name: 'Open Default Project' }).getAttribute('aria-disabled')).toBeNull();
    expect(within(remote).getByRole('button', { name: 'Remote task' })).toBeTruthy();
    expect(within(remote).queryByRole('button', { name: 'Local task' })).toBeNull();
    expect(within(local).getByRole('button', { name: 'Local task' })).toBeTruthy();
    expect(within(local).queryByRole('button', { name: 'Open API' })).toBeNull();
    fireEvent.click(within(remote).getByRole('button', { name: 'Open Default Project' }));
    expect(h.enterProjectFocus).not.toHaveBeenCalled();
    expect(screen.getByTestId('location').textContent).toBe('/threads/new');
    fireEvent.change(screen.getByPlaceholderText('Filter machines, projects or chats'), { target: { value: 'remote task' } });
    expect(document.querySelector('[data-machine-id="local"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Remote task' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Filter machines, projects or chats'), { target: { value: 'Devbox' } });
    expect(document.querySelector('[data-machine-id="local"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open API' })).toBeTruthy();
  });
  it('opens the machine overview even when it only has a default project', () => {
    h.hosts = [{ id: 'remote', name: 'Empty box', status: 'disconnected' }] as typeof h.hosts;
    h.projects = [{ ...project('default', 'Default Project'), quickAgent: true }]; h.threads = []; h.terminals = {};
    renderList();
    const machine = screen.getByRole('button', { name: 'Empty box', exact: true });
    for (const shortcut of [{ key: 'ContextMenu' }, { key: 'F10', shiftKey: true }]) {
      fireEvent.keyDown(machine, shortcut);
      expect(screen.getByRole('menuitem', { name: 'View projects' })).toBe(document.activeElement);
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(screen.queryByRole('menu', { name: 'Machine actions' })).toBeNull();
      expect(document.activeElement).toBe(machine);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    fireEvent.contextMenu(machine);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu', { name: 'Machine actions' })).toBeNull();
    fireEvent.contextMenu(machine);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(screen.queryByRole('menu', { name: 'Machine actions' })).toBeNull();
    fireEvent.contextMenu(machine);
    fireEvent.click(screen.getByRole('menuitem', { name: 'View projects' }));
    const dialog = screen.getByRole('dialog', { name: 'Empty box' });
    expect(within(dialog).getByText('Ready to start')).toBeTruthy();
    expect(within(dialog).getByText('No threads')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Default Project', exact: true }));
    expect(screen.getByTestId('location').textContent).toBe('/threads/new');
    expect(h.enterProjectFocus).not.toHaveBeenCalled();
  });
});

it('offers plugin project creators only on the primary machine and gives offline machines connection recovery', () => {
  h.hosts = [{ id: 'local', name: 'Laptop', isPrimary: true, status: 'connected' }, { id: 'remote', name: 'Offline', status: 'disconnected' }] as typeof h.hosts;
  h.creators = [{ id: 'new', pluginId: 'crm', generation: 1, title: 'CRM project', icon: 'Cloud', component: () => null, run: ctx => { ctx.openDialog({ title: 'Create CRM project' }); } }];
  renderList();
  fireEvent.click(within(document.querySelector('[data-machine-id="local"]') as HTMLElement).getByRole('button', { name: /^Add project on / }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'CRM project' }));
  expect(h.openSetup).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'plugin', group: expect.objectContaining({ primary: true, hostId: 'local' }), state: expect.objectContaining({ title: 'Create CRM project' }) }));
  fireEvent.click(screen.getByRole('button', { name: 'Add project on Offline' }));
  expect(screen.queryByRole('menuitem', { name: 'CRM project' })).toBeNull();
  for (const label of ['Add folder', 'New folder', 'Clone from Git']) expect((screen.getByRole('menuitem', { name: label }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('This machine is offline. Reconnect it to add a project.')).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Manage connection' }));
  expect(screen.getByTestId('location').textContent).toBe('/settings/machines');
});

it('uses the registered plugin title and default icon when a creator supplies no overrides', () => {
  h.hosts = [{ id: 'local', name: 'Laptop', isPrimary: true, status: 'connected' }] as typeof h.hosts;
  h.creators = [{ id: 'new', pluginId: 'crm', generation: 1, title: 'CRM project', component: () => null, run: ctx => { ctx.openDialog(); } }];
  renderList();
  fireEvent.click(screen.getByRole('button', { name: /^Add project on / }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'CRM project' }));
  expect(h.openSetup).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'plugin', state: expect.objectContaining({ title: 'CRM project', params: null }) }));
});
it('keeps collapsed Default Project and primary machine collapsed when hosts hydrate with a primary host id', () => {
  h.hosts = [];
  h.projects = [{ ...project('default', 'Default Project'), quickAgent: true }];
  h.threads = [{ ...thread('t-local', 'default', 'Local thread', 100), hostId: undefined as unknown as string }];
  h.projectExpanded = { 'local:default': false };
  const { rerender } = render(<MemoryRouter><ProjectsList placement="sidebar" /><LocationProbe /></MemoryRouter>);
  expect(screen.queryByRole('button', { name: 'Local thread' })).toBeNull();

  // Hosts finish loading with a non-'local' primary host ID:
  h.hosts = [{ id: 'host-primary-uuid', name: 'Laptop', isPrimary: true, status: 'connected' }] as typeof h.hosts;
  h.threads = [{ ...thread('t-local', 'default', 'Local thread', 100), hostId: 'host-primary-uuid' }];
  rerender(<MemoryRouter><ProjectsList placement="sidebar" /><LocationProbe /></MemoryRouter>);
  expect(screen.queryByRole('button', { name: 'Local thread' })).toBeNull();
});

it('removes only conversations represented in the sidebar bot collection', () => {
  h.bots = [{conversationThreadIds: ['t1']}, {}];
  h.projectExpanded = {p1: true, p2: true};
  renderList();
  expect(screen.queryByText('Check my ticket')).toBeNull();
  expect(screen.getByText('Next steps')).toBeTruthy();
});
