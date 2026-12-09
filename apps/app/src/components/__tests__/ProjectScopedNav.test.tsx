import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps, ReactElement } from 'react';
import type { SidebarRailItem } from '../SidebarRail.js';
import type { AppModule } from '@zana-ai/zcc-extension-sdk/renderer';
import type { Project } from '@zana-ai/zcc-domain/product';
import { readSourceText } from '../../__tests__/helpers/source-text.js';

const project: Project = {
  id: 'proj-1',
  name: 'zana-command-center',
  path: '/tmp/zana-command-center',
  createdAt: 0,
  lastActiveAt: 0
};

const h = vi.hoisted(() => {
  const state = {
    nav: 'projects',
    setNav: vi.fn(),
    sidebarCollapsed: false,
    projectView: {} as Record<string, string>,
    setProjectView: vi.fn(),
    collapsedSections: {},
    toggleSection: vi.fn(),
    setLauncherOpen: vi.fn(),
    exitProjectFocus: vi.fn()
  };
  const data = {
    projects: [] as Project[],
    goalsEnabled: false,
    followUpsEnabled: false,
    suggestionsEnabled: false
  };
  return {
    state,
    data,
    railItems: [] as SidebarRailItem[],
    modules: [] as AppModule[],
    slotTabs: [] as Array<{
      pluginId: string;
      id: string;
      label: string;
      icon: string;
      generation: number;
      global?: boolean;
      component: () => null;
    }>,
    unreadInbox: 15,
    agentCounts: { active: 0, blocked: 0 },
    scheduleCount: 6,
    tabAvailability: {} as Record<string, { available: boolean; reason?: string }>,
    compact: false,
    showInMainWindow: vi.fn(async () => true)
  };
});

vi.mock('../../store', () => ({
  useUi: Object.assign((selector: (state: typeof h.state) => unknown) => selector(h.state), {
    getState: () => h.state
  }),
  useData: (selector: (state: typeof h.data) => unknown) => selector(h.data),
  useUnreadInboxCount: () => h.unreadInbox,
  useAgentNavCounts: () => h.agentCounts,
  useProjectActiveGoalCount: () => 0,
  useProjectOpenFollowUpCount: () => 0,
  useProjectScheduleCount: () => h.scheduleCount,
  useProjectRunningTerminalCount: () => 0,
  applySidebarWidth: vi.fn(),
  SIDEBAR_MIN: 256,
  SIDEBAR_MAX: 480
}));
vi.mock('../../lib/app-surface.js', async (importOriginal) => ({ ...(await importOriginal<object>()), hasDesktopBridge: () => true }));
vi.mock('../../modules', () => ({
  useProjectTabModules: () => h.modules
}));
vi.mock('../../plugins/plugin-slots', () => ({
  listThreadLists: () => [],
  subscribePluginSlots: (listener: () => void) => {
    listener();
    return () => undefined;
  },
  listSidebarFooterActions: () => [],
  listProjectTabs: () => h.slotTabs,
  projectTabView: (
    tab: { pluginId: string; id: string },
    tabs: ReadonlyArray<{ pluginId: string; id: string }>
  ) => {
    const first = tabs.find((row) => row.pluginId === tab.pluginId);
    return first?.id === tab.id ? tab.pluginId : `${tab.pluginId}:${tab.id}`;
  }
}));
vi.mock('../../plugins/plugin-view-windows', () => ({
  showInMainWindow: h.showInMainWindow
}));
vi.mock('../../lib/resolveIcon', () => ({
  resolveIcon: () => () => null
}));
vi.mock('../sidebar/SidebarAccountButton.js', () => ({ SidebarAccountButton: () => null }));
vi.mock('../SidebarRail', async (importOriginal) => {
  const original = await importOriginal<typeof import('../SidebarRail.js')>();
  return {
    ...original,
    SidebarRail: (props: ComponentProps<typeof original.SidebarRail>) => {
      h.railItems = props.items;
      return <original.SidebarRail {...props} />;
    }
  };
});
vi.mock('../../hooks/useProjectTabAvailability', () => ({
  useProjectTabAvailability: () => h.tabAvailability
}));
vi.mock('../../hooks/useCompactLayout', () => ({ useCompactLayout: () => h.compact }));
vi.mock('../../lib/libraryPlugin', () => ({
  resolveProjectTabModule: () => undefined
}));
vi.mock('../listpane/project-session-rail', () => ({
  ProjectSessionRail: ({ hideThreads, projectRow }: { hideThreads?: boolean; projectRow?: boolean }) => (
    <section
      className="sidebar-projects"
      data-testid="project-session-rail"
      data-threads-hidden={hideThreads === true}
      data-project-row={projectRow === true}
    >
      <span>Project</span>
    </section>
  )
}));
vi.mock('../../plugins/PluginExclusiveThreadList', () => ({
  useActiveThreadList: () => ({ id: 'test-list' }),
  PluginExclusiveThreadList: () => <div data-testid="detached-thread-list" />
}));

import { ProjectScopedNav } from '../ProjectScopedNav.js';
import { setCommandShortcutOverride } from '../../lib/keyboard-shortcut-settings.js';
import { anchorTag, stubKeybindingStorage } from '../../__tests__/helpers/keybinding-storage.js';

function renderNav(node: ReactElement, path = '/') {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>);
}

describe('ProjectScopedNav matches the global sidebar chrome', () => {
  it.each(['focus', 'window'] as const)('navigates to project New Chat from the %s rail', (variant) => {
    h.state.setLauncherOpen.mockClear();
    h.state.setNav.mockClear();
    renderNav(<ProjectScopedNav project={project} variant={variant} />);
    const newChat = h.railItems.find((item) => item.kind === 'row' && item.id === 'home');
    if (!newChat || newChat.kind !== 'row') throw new Error('New Chat is missing');
    expect(newChat.to).toBe('/projects/proj-1/threads/new');
    expect(newChat.onClick).toBeUndefined();
    expect(h.state.setLauncherOpen).not.toHaveBeenCalled();
    expect(h.state.setNav).not.toHaveBeenCalled();
    expect(newChat.splitContent).toEqual({ kind: 'new-thread', projectId: project.id });
  });

  it('highlights New Chat instead of Agents on the project compose route', () => {
    renderNav(<ProjectScopedNav project={project} />, '/projects/proj-1/threads/new');
    expect(h.railItems.find((item) => item.kind === 'row' && item.id === 'home')).toMatchObject({ active: true });
    expect(h.railItems.find((item) => item.kind === 'row' && item.id === 'agents')).toMatchObject({ active: false });
    renderNav(<ProjectScopedNav project={project} />, '/projects/proj-1');
    expect(h.railItems.find((item) => item.kind === 'row' && item.id === 'home')).toMatchObject({ active: false });
    expect(h.railItems.find((item) => item.kind === 'row' && item.id === 'agents')).toMatchObject({ active: true });
  });

  it.each(['focus', 'window'] as const)('pins New Chat and Projects in the %s rail footer', (variant) => {
    const markup = renderNav(<ProjectScopedNav project={project} variant={variant} />);
    const start = markup.indexOf('data-testid="project-nav-home"');
    expect(start).toBeGreaterThan(-1);
    const row = markup.slice(start, markup.indexOf('</a>', start));
    expect(row).toContain('href="/projects/proj-1/threads/new"');
    expect(row).toContain('>New Chat<');
    expect(markup).not.toContain('data-sortable-nav-id="home"');
    const footer = markup.indexOf('aria-label="Sidebar shortcuts"');
    expect(footer).toBeGreaterThan(markup.indexOf('data-testid="project-nav-inbox"'));
    expect(start).toBeGreaterThan(footer);
    expect(markup.indexOf('aria-label="Projects"', start)).toBeGreaterThan(start);
  });

  it('keeps threads in the project tree when a thread-list plugin is active', () => {
    const markup = renderNav(<ProjectScopedNav project={project} variant="focus" />);
    expect(markup).toContain('data-threads-hidden="false"');
    expect(markup).not.toContain('data-testid="detached-thread-list"');
  });

  it('uses titlebar history controls, a flat destination list, and the utility dock', () => {
    const markup = renderNav(
      <ProjectScopedNav project={project} variant="focus" onBack={() => undefined} />
    );

    expect(markup).toContain('class="sidebar sidebar--titlebar-controls project-scoped-nav project-focused-nav"');
    expect(markup).toContain('data-testid="sidebar-navigation"');
    expect(markup).not.toContain('class="sidebar-chrome"');
    expect(markup).toContain('aria-label="Back to all projects"');
    expect(markup).toContain('class="settings-app-back"');
    expect(markup).toContain('>Back</button>');
    expect(markup).toContain('class="sidebar-utility-bar"');
    expect(markup).toContain('class="sidebar-resizer"');
    expect(markup).toContain('aria-label="Settings"');
    expect(markup).toContain('href="/projects/proj-1/settings"');
    expect(markup).not.toContain('aria-label="Report a bug"');
    expect(markup).toContain('aria-label="More"');
    expect(markup).toContain('aria-label="New Window"');
    expect(markup).not.toContain('>Settings<');
    expect(markup).not.toContain('>Open in new window<');
    expect(markup).not.toContain('Project workspace');
    expect(markup).not.toContain('nav-section-label');
    expect(markup).not.toContain('brand-avatar');
    expect(markup).not.toContain('>Workspace<');
    expect(markup).not.toContain('>System<');
    expect(markup).toContain('data-testid="project-nav-inbox"');
    expect(markup).toContain('href="/projects/proj-1/inbox"');
    expect(markup).toContain('href="/projects/proj-1"');
    expect(markup).toContain('href="/projects/proj-1/terminals"');
    expect(markup).toContain('href="/projects/proj-1/scheduler"');
    expect(markup).toContain('data-testid="project-nav-agents"');
    expect(markup).not.toContain('data-sortable-nav-id="inbox"');
    expect(markup).toContain('data-sortable-nav-id="agents"');
    expect(markup).toContain('data-sortable-nav-id="feed"');
    expect(markup).toContain('data-sortable-nav-id="terminals"');
    expect(markup).toContain('data-sortable-nav-id="scheduler"');
    expect(markup).toContain('aria-roledescription="sortable"');
    expect(markup).not.toContain('data-sortable-sidebar-section-id="sidebar-section:agents"');
    expect(markup).toContain('class="sidebar-nav sidebar-nav--sortable"');
    expect(markup).toContain('data-testid="project-nav-terminals"');
    expect(markup).toContain('data-testid="project-nav-scheduler"');
    expect(markup).toContain('>Inbox<');
    expect(markup).not.toContain('class="sidebar-agents "');
    expect(markup).not.toContain('data-testid="sidebar-agents-heading"');
    expect(markup).not.toContain('data-testid="sidebar-agents-toggle"');
    expect(markup).not.toContain('aria-label="Collapse Agents section"');
    expect(markup).not.toContain('aria-label="Open Agents dashboard"');
    expect(markup).not.toContain('data-agent-tray-project="proj-1"');
    expect(markup).not.toContain('data-agent-tray-placement="inline"');
    expect(markup).toContain('>Agents<');
    expect(markup).toContain('>Scheduler<');
    expect(markup.indexOf('data-testid="project-nav-inbox"')).toBeLessThan(
      markup.indexOf('data-testid="project-nav-agents"')
    );
    expect(markup.indexOf('data-testid="project-nav-agents"')).toBeLessThan(
      markup.indexOf('data-testid="project-nav-feed"')
    );
    expect(markup.indexOf('data-testid="project-nav-scheduler"')).toBeLessThan(
      markup.indexOf('data-testid="project-session-rail"')
    );
    expect(markup).not.toContain('data-sortable-sidebar-section-id="sidebar-section:project-sessions"');
    expect(markup).toContain('>Project<');
    // Desktop: the titlebar names the project and owns its menu, so the rail
    // drops its redundant project row.
    expect(markup).toContain('data-project-row="false"');
  });

  it('keeps the rail project row on the compact layout, which has no titlebar project button', () => {
    h.compact = true;
    try {
      const markup = renderNav(<ProjectScopedNav project={project} variant="focus" onBack={() => undefined} />);
      expect(markup).toContain('data-project-row="true"');
    } finally {
      h.compact = false;
    }
  });

  it('badges this project Agents row from the scoped fleet count', () => {
    h.agentCounts = { active: 3, blocked: 0 };
    const markup = renderNav(
      <ProjectScopedNav project={project} variant="focus" onBack={() => undefined} />
    );
    const agentsStart = markup.indexOf('data-testid="project-nav-agents"');
    const agentsChunk = markup.slice(agentsStart, markup.indexOf('</a>', agentsStart));

    expect(agentsChunk).toContain('href="/projects/proj-1"');
    expect(agentsChunk).toContain('class="nav-badge nav-badge--running"');
    expect(agentsChunk).toContain('aria-label="3 active"');
    expect(agentsChunk).toContain('>3<');
    h.agentCounts = { active: 0, blocked: 0 };
  });

  it('offers New Window and Back in a dedicated project window', () => {
    const markup = renderNav(
      <ProjectScopedNav project={project} variant="window" />
    );

    expect(markup).toContain('sidebar--titlebar-controls');
    expect(markup).not.toContain('project-focused-nav');
    expect(markup).toContain('aria-label="New Window"');
    expect(markup).toContain('aria-label="Settings"');
    expect(markup).toContain('href="/projects/proj-1/settings"');
    expect(markup).not.toContain('aria-label="Report a bug"');
    expect(markup).toContain('aria-label="More"');
    expect(markup).not.toContain('aria-label="Go back"');
    expect(markup).toContain('aria-label="Back to all projects"');
    expect(markup).toContain('title="Back to all projects"');
    expect(markup).toContain('>Back</button>');
  });

  it('renders extension project tabs as ordinary destination rows', () => {
    h.modules = [
      {
        id: 'consensus',
        title: 'Consensus',
        icon: 'Layers',
        panel: (() => null) as AppModule['panel'],
        projectTab: { label: 'Consensus' }
      }
    ];

    const markup = renderNav(
      <ProjectScopedNav project={project} variant="focus" onBack={() => undefined} />
    );

    expect(markup).toContain('data-testid="project-nav-consensus"');
    expect(markup).toContain('href="/projects/proj-1/consensus"');
    expect(markup).toContain('data-sortable-nav-id="consensus"');
    expect(markup).toContain('>Consensus<');
    expect(markup).not.toContain('>Extensions</div>');
    h.modules = [];
  });

  it('puts Salesforce SOQL on the project rail, not as a global sidebar panel', () => {
    h.slotTabs = [
      {
        pluginId: 'salesforce',
        id: 'salesforce',
        label: 'Salesforce',
        icon: 'Cloud',
        generation: 1,
        global: false,
        component: () => null
      },
      {
        pluginId: 'salesforce',
        id: 'soql',
        label: 'SOQL',
        icon: 'Database',
        generation: 1,
        global: false,
        component: () => null
      }
    ];

    const markup = renderNav(
      <ProjectScopedNav project={project} variant="focus" onBack={() => undefined} />
    );

    expect(markup).toContain('data-testid="project-nav-salesforce"');
    expect(markup).toContain('href="/projects/proj-1/salesforce"');
    expect(markup).toContain('>Salesforce<');
    expect(markup).toContain('data-testid="project-nav-salesforce:soql"');
    expect(markup).toContain('href="/projects/proj-1/salesforce%3Asoql"');
    expect(markup).toContain('>SOQL<');
    expect(markup).not.toContain('data-testid="nav-salesforce/soql"');
    h.slotTabs = [];
  });

  it('keeps a plugin tab visible but disabled with its reason when availability says no', () => {
    h.slotTabs = [
      {
        pluginId: 'salesforce',
        id: 'salesforce',
        label: 'Salesforce',
        icon: 'Cloud',
        generation: 1,
        global: false,
        component: () => null
      }
    ];
    h.tabAvailability = {
      salesforce: { available: false, reason: 'no org connected' }
    };

    const markup = renderNav(
      <ProjectScopedNav project={project} variant="focus" onBack={() => undefined} />
    );

    expect(markup).toContain('data-testid="project-nav-salesforce"');
    expect(markup).toContain('href="/projects/proj-1/salesforce"');
    expect(markup).toContain('>Salesforce<');
    expect(markup).toContain('nav-item--disabled');
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain('title="no org connected"');
    h.tabAvailability = {};
    h.slotTabs = [];
  });

  it('opens this project Agents board from the Agents destination', () => {
    const source = readSourceText(new URL('../ProjectScopedNav.tsx', import.meta.url));

    expect(source).toContain("mode: 'agents'");
    expect(source).toContain('useUi.getState().exitProjectFocus(');
    expect(source).toContain("route.isProjectSettings ? getSettingsRoutePath() : routeMemory.projectBackRoutePath");
    expect(source).toContain("'Back to Global settings'");
    expect(source).not.toContain('void navigate(routeMemory.projectBackRoutePath)');
    expect(source).toContain('getProjectModeRoutePath(project.id, item.mode)');
    expect(source).toContain('testId: `project-nav-${item.mode}`');
    expect(source).toContain("splitContent: { kind: 'project-view', projectId: project.id, mode: item.mode }");
    expect(source).toContain("splitContent: { kind: 'inbox', projectId: project.id }");
    expect(source).toContain('splitContent: { kind: \'project-view\', projectId: project.id, mode: m.id }');
    expect(source).toContain('splitContent: { kind: \'project-view\', projectId: project.id, mode: railId }');
    expect(source).toContain('PROJECT_NAV_ORDER_KEY');
    expect(source).toContain('sidebar--titlebar-controls');
    expect(source).toContain('PROJECT_SESSIONS_SECTION_SORT_ID');
    expect(source).toContain('TRAILING_PROJECT_NAV_IDS');
    expect(source).toContain('trailingIds={TRAILING_PROJECT_NAV_IDS}');
    expect(source).not.toContain('useProjectRailSessions');
    expect(source).not.toContain('AgentsSidebarSection');
    expect(source).not.toContain('onOpenDashboard');
    expect(source).not.toContain('AgentTray');
  });

  it('pins the Project session tree at the bottom of the rail, not under Agents', () => {
    const markup = renderNav(
      <ProjectScopedNav project={project} variant="focus" onBack={() => undefined} />
    );
    const agents = markup.indexOf('data-testid="project-nav-agents"');
    const feed = markup.indexOf('data-testid="project-nav-feed"');
    const scheduler = markup.indexOf('data-testid="project-nav-scheduler"');
    const rail = markup.indexOf('data-testid="project-session-rail"');

    expect(feed).toBeGreaterThan(agents);
    expect(rail).toBeGreaterThan(scheduler);
    expect(markup).not.toContain('data-sortable-sidebar-section-id="sidebar-section:project-sessions"');
    expect(markup).toContain('class="sidebar-projects"');
    expect(markup).toContain('>Project<');
    expect(markup).not.toContain('class="sidebar-agents "');
    expect(markup).not.toContain('data-agent-tray-placement="inline"');
    expect(markup).not.toContain('aria-label="Organize projects"');
    expect(markup).not.toContain('aria-label="Add project"');
  });

  it('lets the Project tree occupy the same bottom rail slot as global Projects', () => {
    const css = readSourceText(new URL('../../styles/global.css', import.meta.url));
    const source = readSourceText(new URL('../ProjectScopedNav.tsx', import.meta.url));
    expect(source).toContain('kind: \'section\'');
    expect(source).toContain('TRAILING_PROJECT_NAV_IDS');
    expect(css).toContain('.project-scoped-nav .sidebar-nav {\n  display: flex;\n  flex: 1 1 auto;\n  flex-direction: column;\n  gap: 2px;\n  min-height: 0;\n  overflow: hidden;');
    expect(css).toContain('.project-scoped-nav .project-terminals {\n  margin: 1px 0 4px 8px;\n}');
    expect(css).toContain('.sidebar-section-sortable:last-child:has(.sidebar-projects:not(.sidebar-projects--collapsed)) .sidebar-projects');
    expect(css).toMatch(/\.settings-app-back \{[\s\S]*?-webkit-app-region: no-drag;/);
  });
});


describe('ProjectScopedNav shortcut tooltips', () => {
  beforeEach(() => {
    stubKeybindingStorage();
    vi.stubGlobal('navigator', { platform: 'Linux' });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['focus', 'window'] as const)('adds shortcuts to New Chat, Explorer and Settings in the %s rail', (variant) => {
    const markup = renderNav(<ProjectScopedNav project={project} variant={variant} />);
    expect(anchorTag(markup, 'project-nav-home')).toContain('title="New chat in zana-command-center (Ctrl + N)"');
    expect(anchorTag(markup, 'project-nav-explorer')).toContain('title="Explorer (Ctrl + B)"');
    expect(markup).toContain('title="Settings (Ctrl + ,)"');
    expect(markup).toContain('aria-label="Settings"');
    expect(anchorTag(markup, 'project-nav-inbox')).toContain('title="Inbox for this project (Ctrl + I)"');
    expect(anchorTag(markup, 'project-nav-agents')).toContain('title="Agents (Ctrl + O)"');
    expect(anchorTag(markup, 'project-nav-scheduler')).toContain('title="Scheduler (Ctrl + J)"');
    expect(anchorTag(markup, 'project-nav-feed')).toContain('title="Feed"');
  });

  it('follows a rebinding and drops the suffix when unbound', () => {
    setCommandShortcutOverride('sidebar.toggle', { key: 'k', mod: true, meta: false, control: false, alt: true, shift: false });
    setCommandShortcutOverride('thread.new', null);
    const markup = renderNav(<ProjectScopedNav project={project} variant="focus" />);
    expect(anchorTag(markup, 'project-nav-explorer')).toContain('title="Explorer (Ctrl + Alt + K)"');
    expect(anchorTag(markup, 'project-nav-home')).toContain('title="New chat in zana-command-center"');
  });
});
