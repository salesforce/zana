import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AppModule } from '@zana-ai/zcc-extension-sdk/renderer';
import type { PluginSidebarSectionProps } from '@zana-ai/zcc-plugin-sdk';

const h = vi.hoisted(() => {
  const cache = new Map<string, unknown>();
  const state = {
    nav: 'projects',
    setNav: vi.fn(),
    sidebarCollapsed: false,
    toggleSidebar: vi.fn(),
    exitProjectFocus: vi.fn(),
    selectProject: vi.fn(),
    collapsedSections: {} as Record<string, boolean>,
    pinnedOnlySections: {} as Record<string, boolean>,
    toggleSection: vi.fn(),
    setSectionCollapsed: vi.fn(),
    setSectionPinnedOnly: vi.fn(),
    setAgentsBoardView: vi.fn(),
    setLauncherOpen: vi.fn()
  };
  const data = { projects: [], suggestionsEnabled: false, followUpsEnabled: false };
  return {
    cache,
    state,
    data,
    modules: [] as AppModule[],
    agentCounts: { active: 0, blocked: 0 },
    enabledSchedules: 0,
    runningSchedules: 0,
    navigate: vi.fn(),
    navPanels: [] as Array<{
      pluginId: string;
      path: string;
      id: string;
      title: string;
      icon: string;
      generation: number;
      component: () => null;
      experimental_profileBots?: object;
      experimental_sidebarAccessory?: () => JSX.Element;
      experimental_sidebarSection?: (props: PluginSidebarSectionProps) => JSX.Element;
      placement?: 'sidebar' | 'extensions' | 'unlisted';
    }>
  };
});

vi.mock('react-router-dom', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-router-dom')>(),
  useNavigate: () => h.navigate
}));

// Sidebar pulls in renderer stores (which close over window.cc / IPC) at module
// load. Stub enough surface to render the rail through React SSR.
vi.mock('../../store', () => ({
  useUi: Object.assign((selector: (state: typeof h.state) => unknown) => selector(h.state), {
    getState: () => h.state
  }),
  useData: (selector: (state: typeof h.data) => unknown) => selector(h.data),
  useUnreadInboxCount: () => 0,
  useEnabledSchedulerCount: () => h.enabledSchedules,
  useRunningSchedulerCount: () => h.runningSchedules,
  useAgentNavCounts: () => h.agentCounts,
  applySidebarWidth: vi.fn(),
  SIDEBAR_MIN: 256,
  SIDEBAR_MAX: 480
}));
vi.mock('../../modules', () => ({ useMergedModules: () => h.modules }));
vi.mock('../listpane/ProjectsList', () => ({
  ProjectsList: ({ hideThreads }: { hideThreads?: boolean }) => (
    <div data-testid="sidebar-projects" data-threads-hidden={hideThreads === true} />
  )
}));
// A registered thread-list plugin must not replace the project session tree.
vi.mock('../../plugins/PluginExclusiveThreadList', () => ({
  useActiveThreadList: () => ({ id: 'test-list' }),
  PluginExclusiveThreadList: () => <div data-testid="detached-thread-list" />
}));
vi.mock('../../plugins/plugin-slots', () => ({
  listThreadLists: () => [],
  subscribePluginSlots: (listener: () => void) => {
    listener();
    return () => undefined;
  },
  listSidebarFooterActions: () => [],
  listNavPanels: () => h.navPanels,
  listSidebarNavPanels: () => h.navPanels.filter((panel) => panel.placement !== 'extensions' && panel.placement !== 'unlisted')
}));

import { Sidebar, useSidebarItems } from '../Sidebar.js';
import { PluginUpdateCount } from '../../updates/PluginUpdateCount.js';
import { setCommandShortcutOverride } from '../../lib/keyboard-shortcut-settings.js';
import { anchorTag, stubKeybindingStorage } from '../../__tests__/helpers/keybinding-storage.js';
import { MobileNavDrawer } from '../MobileShellChrome.js';

function renderSidebar(path = '/') {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar />
    </MemoryRouter>
  );
}

describe('Sidebar structure and compact accessibility', () => {
  it('renders labelled phone destinations even when the desktop rail is collapsed', () => {
    h.state.sidebarCollapsed = true;
    try {
      const markup = renderToStaticMarkup(
        <MemoryRouter><MobileNavDrawer enabled open onClose={() => {}}><Sidebar /></MobileNavDrawer></MemoryRouter>
      );
      expect(markup).toContain('data-testid="nav-agents"');
      expect(markup).toContain('data-testid="nav-extensions"');
      expect(markup).toContain('aria-label="Settings"');
      expect(markup).toContain('mobile-tools-grid');
      expect(h.state.sidebarCollapsed).toBe(true);
    } finally {
      h.state.sidebarCollapsed = false;
    }
  });
  it('keeps threads inside Projects when a thread-list plugin is active', () => {
    h.state.sidebarCollapsed = false;
    const markup = renderSidebar();
    expect(markup).toContain('data-threads-hidden="false"');
    expect(markup).not.toContain('data-testid="detached-thread-list"');
  });

  it('renders a labelled navigation region that owns the scrollable destinations', () => {
    h.state.sidebarCollapsed = false;
    h.modules = [];
    h.agentCounts = { active: 0, blocked: 0 };
    h.enabledSchedules = 0;
    h.runningSchedules = 0;

    const markup = renderSidebar();

    expect(markup).toContain('class="sidebar sidebar--global"');
    expect(markup).toContain('data-testid="sidebar-navigation"');
    expect(markup).toContain('aria-label="Main navigation"');
    expect(markup).toContain('data-testid="sidebar-projects"');
    expect(markup).not.toContain('data-sortable-sidebar-section-id="sidebar-section:agents"');
    expect(markup).toContain('data-sortable-sidebar-section-id="sidebar-section:projects"');
    expect(markup.indexOf('data-testid="nav-home"')).toBeLessThan(
      markup.indexOf('data-sortable-sidebar-section-id="sidebar-section:projects"')
    );
    expect(markup.indexOf('data-testid="nav-inbox"')).toBeLessThan(
      markup.indexOf('data-sortable-nav-id="agents"')
    );
    expect(markup.indexOf('data-sortable-nav-id="agents"')).toBeLessThan(
      markup.indexOf('data-sortable-nav-id="scheduler"')
    );
    expect(markup).toContain('data-sortable-nav-id="home"');
    expect(markup).not.toContain('data-sortable-nav-id="inbox"');
    expect(markup).toContain('>New Chat<');
    expect(markup).not.toContain('>Home<');
    expect(markup).toContain('>Agents<');
    expect(markup).toContain('>Scheduler<');
    expect(markup).not.toContain('>Docs<');
    expect(markup).not.toContain('>New thread<');
    expect(markup).not.toContain('aria-label="Search commands"');
    expect(markup).not.toContain('Command center');
    expect(markup).not.toContain('aria-label="Go back"');
    expect(markup).toContain('href="/inbox"');
    expect(markup).toContain('href="/agents"');
    expect(markup).toContain('href="/scheduler"');
    expect(markup).toContain('href="/settings"');
    expect(markup).toContain('data-testid="nav-agents"');
    expect(markup).toContain('data-sortable-nav-id="scheduler"');
    expect(markup).not.toContain('data-sortable-nav-id="personas"');
    expect(markup).not.toContain('data-sortable-nav-id="squads"');
    expect(markup).not.toContain('data-sortable-nav-id="usage"');
    expect(markup).not.toContain('data-sortable-nav-id="settings"');
    expect(markup).toContain('class="sidebar-utility-bar"');
    expect(markup).toContain('class="sidebar-resizer"');
    expect(markup).toContain('aria-orientation="vertical"');
    expect(markup).toContain('aria-label="Settings"');
    expect(markup).not.toContain('aria-label="Report a bug"');
    expect(markup).toContain('aria-label="More"');
    expect(markup).not.toContain('>Settings<');
    expect(markup).not.toContain('aria-label="Open Agents dashboard"');
    expect(markup).not.toContain('data-testid="sidebar-agents-heading"');
    expect(markup).not.toContain('data-testid="sidebar-agents-toggle"');
    expect(markup).not.toContain('class="sidebar-agents-resizer"');
    expect(markup).not.toContain('data-agent-tray-placement="inline"');
    expect(markup).not.toContain('class="sidebar-agents ');
  });

  it.each([
    [0, '', ''],
    [1, '1 plugin update available', '1'],
    [3, '3 plugin updates available', '3'],
    [101, '101 plugin updates available', '99+']
  ] as const)('shows %i plugin updates only on the Plugins row', (pluginCount, label, display) => {
    const markup = renderToStaticMarkup(
      <MemoryRouter>
        <PluginUpdateCount.Provider value={pluginCount}>
          <Sidebar />
        </PluginUpdateCount.Provider>
      </MemoryRouter>
    );
    const start = markup.indexOf('data-testid="nav-extensions"');
    const row = markup.slice(start, markup.indexOf('</a>', start));
    expect(row).toContain('>Plugins<');
    expect(markup).not.toContain('data-testid="sidebar-updates"');
    expect(markup).not.toContain('href="/settings/updates"');
    if (!pluginCount) {
      expect(row).not.toContain('nav-badge');
    } else {
      expect(row).toContain('class="nav-badge"');
      expect(row).toContain(`aria-label="${label}"`);
      expect(row).toContain(`>${display}<`);
    }
  });

  it('badges Agents with the live fleet count and reds it when someone is blocked', () => {
    h.state.sidebarCollapsed = false;
    h.modules = [];
    h.agentCounts = { active: 4, blocked: 2 };

    const markup = renderSidebar();
    const agentsStart = markup.indexOf('data-testid="nav-agents"');
    const agentsChunk = markup.slice(agentsStart, markup.indexOf('</a>', agentsStart));

    expect(agentsChunk).toContain('href="/agents"');
    expect(agentsChunk).toContain('>Agents<');
    expect(agentsChunk).toContain('class="nav-badge nav-badge--blocked"');
    expect(agentsChunk).toContain('aria-label="4 active · 2 need you"');
    expect(agentsChunk).toContain('>4<');
    expect(agentsChunk).toContain('class="nav-running-dot"');

    h.agentCounts = { active: 0, blocked: 0 };
  });

  it('mounts plugin sidebar accessories in the global rail', () => {
    h.state.sidebarCollapsed = false;
    h.navPanels = [{
      pluginId: 'pr-monitor',
      path: 'main',
      id: 'main',
      title: 'PR Monitor',
      icon: 'GitPullRequest',
      generation: 1,
      component: () => null,
      experimental_sidebarAccessory: () => <span className="nav-badge">1</span>
    }];

    const markup = renderSidebar();
    const start = markup.indexOf('data-testid="nav-pr-monitor/main"');
    const row = markup.slice(start, markup.indexOf('</a>', start));
    expect(row).toContain('>PR Monitor<');
    expect(row).toContain('class="nav-badge"');
    expect(row).toContain('>1<');

    h.navPanels = [];
  });

  it('mounts contributed collections above Machines and routes their panel and thread links', () => {
    const collection = vi.fn(({ panelLink }: PluginSidebarSectionProps) => <div>{panelLink}</div>);
    const panel = { pluginId: 'sample', path: 'workbench', id: 'main', title: 'Sample', icon: 'Box', generation: 1,
      component: () => null, experimental_sidebarSection: collection };
    h.navPanels = [panel, { ...panel, pluginId: 'other', experimental_sidebarSection: undefined }];
    try {
      const threadMarkup = renderSidebar('/threads/active-thread');
      expect(threadMarkup).toMatch(/<a(?=[^>]+href="\/plugins\/sample\/workbench")[^>]*>Open Sample panel<\/a>/);
      expect(threadMarkup.indexOf('data-testid="nav-other/workbench"')).toBeLessThan(threadMarkup.indexOf('Open Sample panel'));
      expect(threadMarkup.indexOf('Open Sample panel')).toBeLessThan(threadMarkup.indexOf('data-testid="sidebar-projects"'));
      const [section] = collection.mock.calls.at(-1)!;
      expect(section.activeThreadId).toBe('active-thread');
      section.openThread('another-thread');
      expect(h.navigate).toHaveBeenCalledWith('/threads/another-thread');
      const panelMarkup = renderSidebar('/plugins/sample/workbench');
      expect(panelMarkup).toMatch(/<a(?=[^>]+aria-current="page")(?=[^>]+href="\/plugins\/sample\/workbench")[^>]*>Open Sample panel<\/a>/);
    } finally {
      h.navPanels = [];
      h.navigate.mockClear();
    }
  });

  it('badges Agents with a running count when the fleet is live', () => {
    h.state.sidebarCollapsed = false;
    h.modules = [];
    h.agentCounts = { active: 3, blocked: 0 };

    const markup = renderSidebar();
    const agentsStart = markup.indexOf('data-testid="nav-agents"');
    const agentsChunk = markup.slice(agentsStart, markup.indexOf('</a>', agentsStart));

    expect(agentsChunk).toContain('class="nav-badge nav-badge--running"');
    expect(agentsChunk).toContain('aria-label="3 active"');
    expect(agentsChunk).toContain('>3<');
    expect(agentsChunk).toContain('class="nav-running-dot"');

    h.agentCounts = { active: 0, blocked: 0 };
  });

  it('badges Scheduler with the live run count', () => {
    h.state.sidebarCollapsed = false;
    h.modules = [];
    h.runningSchedules = 2;
    h.enabledSchedules = 5;

    const markup = renderSidebar();
    const start = markup.indexOf('data-testid="nav-scheduler"');
    const chunk = markup.slice(start, markup.indexOf('</a>', start));

    expect(chunk).toContain('href="/scheduler"');
    expect(chunk).toContain('>Scheduler<');
    expect(chunk).toContain('class="nav-badge nav-badge--running"');
    expect(chunk).toContain('aria-label="2 running · 5 scheduled"');
    expect(chunk).toContain('>2<');
    expect(chunk).toContain('class="nav-running-dot"');

    h.runningSchedules = 0;
    h.enabledSchedules = 0;
  });

  it('puts installed extension panels in the movable primary navigation list', () => {
    h.state.sidebarCollapsed = false;
    h.modules = [
      {
        id: 'library-surface',
        title: 'Docs',
        icon: 'Library',
        panel: (() => null) as AppModule['panel']
      }
    ];

    const markup = renderSidebar();
    expect(markup).toContain('data-testid="nav-extensions"');
    expect(markup).toContain('>Plugins<');
    expect(markup).toContain('data-testid="nav-library-surface"');
    expect(markup).toContain('>Docs<');
    expect(markup).toContain('data-sortable-nav-id="library-surface"');
    expect(markup).not.toContain('aria-label="Installed extensions"');
    expect(markup.indexOf('data-sortable-nav-id="library-surface"')).toBeLessThan(
      markup.indexOf('data-testid="sidebar-projects"')
    );
    h.modules = [];
  });

  it('keeps Plugins hub pages off the global rail', () => {
    h.state.sidebarCollapsed = false;
    h.modules = [
      {
        id: 'plugin-guide',
        title: 'Plugin Guide',
        icon: 'Puzzle',
        panel: () => null
      } as AppModule
    ];
    h.navPanels = [
      {
        pluginId: 'plugin-guide',
        path: 'plugin-guide',
        id: 'plugin-guide',
        title: 'Plugin Guide',
        icon: 'Puzzle',
        placement: 'extensions',
        generation: 1,
        component: () => null
      }
    ];

    const markup = renderSidebar();
    expect(markup).not.toContain('data-testid="nav-plugin-guide/plugin-guide"');
    expect(markup).not.toContain('data-testid="nav-plugin-guide"');
    expect(markup).not.toContain('>Plugin Guide<');

    h.navPanels = [];
    h.modules = [];
  });

  it('keeps unlisted plugin pages off the global rail', () => {
    h.state.sidebarCollapsed = false;
    h.navPanels = [
      {
        pluginId: 'salesforce',
        path: 'orgs',
        id: 'orgs',
        title: 'Salesforce',
        icon: 'Cloud',
        placement: 'unlisted',
        generation: 1,
        component: () => null
      }
    ];

    const markup = renderSidebar();
    expect(markup).not.toContain('data-testid="nav-salesforce/orgs"');
    expect(markup).not.toContain('>Salesforce<');

    h.navPanels = [];
  });

  it('keeps failed, settings-only, and project-only plugin modules off the rail', () => {
    h.state.sidebarCollapsed = false;
    h.modules = [
      {
        id: 'ask-user-question',
        title: 'Ask user question',
        icon: 'CircleHelp',
        panel: (() => null) as AppModule['panel'],
        loadError: 'Failed to fetch dynamically imported module'
      } as AppModule,
      {
        id: 'custom-instructions',
        title: 'Custom instructions',
        icon: 'ScrollText',
        placement: 'settings',
        panel: (() => null) as AppModule['panel']
      },
      {
        id: 'salesforce',
        title: 'Salesforce',
        icon: 'Cloud',
        panel: (() => null) as AppModule['panel'],
        projectTab: { global: false }
      }
    ];

    const markup = renderSidebar();
    expect(markup).not.toContain('Ask user question');
    expect(markup).not.toContain('Custom instructions');
    expect(markup).not.toContain('Salesforce');
    expect(markup).not.toContain('SOQL');
    expect(markup).not.toContain('data-testid="nav-ask-user-question"');
    expect(markup).not.toContain('data-testid="nav-salesforce/soql"');
    expect(markup).toContain('data-testid="nav-extensions"');
  });

  it('renders no rail when the shell overlay owns sidebar restoration', () => {
    h.state.sidebarCollapsed = true;
    h.modules = [];

    const markup = renderSidebar();

    expect(markup).toBe('');
  });

  it('does not underline destination Links — they are chrome, not hyperlinks', () => {
    const css = readFileSync(new URL('../../styles/global.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\.sidebar a\s*\{[^}]*text-decoration:\s*none/);
    expect(css).toMatch(/\.nav-item\s*\{[^}]*text-decoration:\s*none/);
    expect(css).toMatch(/\.nav-item-label\s*\{[^}]*flex:\s*1 1 auto/);
  });

  it('uses translation-only transforms when compact rows cross collection sections', () => {
    const source = readFileSync(new URL('../sidebarSortable.tsx', import.meta.url), 'utf8');

    expect(source).toContain('CSS.Translate.toString(transform)');
    expect(source).not.toContain('CSS.Transform.toString(transform)');
  });

  it('opens plugin nav panels in the split workspace via cmd-click and drag', () => {
    const source = readFileSync(new URL('../Sidebar.tsx', import.meta.url), 'utf8');
    expect(source).toContain("kind: 'plugin-panel'");
    expect(source).toContain('splitContent:');
    expect(source).toContain('panel.pluginId');
    expect(source).toContain('subPath: \'\'');
  });

  it('lets Home, Inbox, Agents, Scheduler, and module rows drag into a split pane', () => {
    const source = readFileSync(new URL('../Sidebar.tsx', import.meta.url), 'utf8');
    expect(source).toContain("item.id === 'home'");
    expect(source).toContain("kind: 'home'");
    expect(source).toContain("item.id === 'inbox'");
    expect(source).toContain("kind: 'inbox'");
    expect(source).toContain("item.id === 'agents'");
    expect(source).toContain("kind: 'agents'");
    expect(source).toContain("item.id === 'scheduler'");
    expect(source).toContain("kind: 'scheduler'");
    expect(source).toContain('NON_SPLITTABLE_NAV_IDS.has(item.id)');
    expect(source).toContain("kind: 'plugin-panel'");
    expect(source).toContain('DEFAULT_PLUGIN_PANEL_PATH');
  });

  it('targets the split workspace box for view drops, not the display:contents landmark', () => {
    const source = readFileSync(new URL('../sidebar/useThreadRowSplitDrag.ts', import.meta.url), 'utf8');
    expect(source).toContain("const MAIN_CONTENT_SELECTOR = '.split-workspace'");
    expect(source).not.toContain('main.shell-main');
    expect(source).toContain('consumeClick: () => boolean');
    expect(source).toContain('suppressClickRef.current = true');
    expect(source).toContain('onEnd: () => {');
  });
});


describe('Sidebar shortcut tooltips', () => {
  beforeEach(() => {
    h.state.sidebarCollapsed = false;
    stubKeybindingStorage();
    vi.stubGlobal('navigator', { platform: 'Linux' });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the bound shortcut on New Chat and Settings, and keeps accessible names', () => {
    const markup = renderSidebar();
    expect(anchorTag(markup, 'nav-home')).toContain('title="New Chat (Ctrl + N)"');
    expect(markup).toContain('title="Settings (Ctrl + ,)"');
    expect(markup).toContain('aria-label="Settings"');
    // Rows without a command keep their plain tooltip.
    // Fixed (non-remappable) shortcuts wired in shortcuts.ts.
    expect(anchorTag(markup, 'nav-inbox')).toContain('title="Inbox (Ctrl + I)"');
    expect(anchorTag(markup, 'nav-agents')).toContain('title="Agents (Ctrl + O)"');
    expect(anchorTag(markup, 'nav-scheduler')).toContain('title="Scheduler (Ctrl + J)"');
    // Rows with no shortcut keep their plain tooltip.
    expect(anchorTag(markup, 'nav-extensions')).toContain('title="Plugins"');
  });

  it('follows a rebinding and drops the suffix when unbound', () => {
    setCommandShortcutOverride('thread.new', { key: 'j', mod: true, meta: false, control: false, alt: false, shift: true });
    setCommandShortcutOverride('settings.open', null);
    const markup = renderSidebar();
    expect(anchorTag(markup, 'nav-home')).toContain('title="New Chat (Ctrl + Shift + J)"');
    expect(markup).toContain('title="Settings"');
    expect(markup).not.toContain('Settings (');
  });
});

it('opens threads from an imported collection in the active view', () => {
  const collection = vi.fn(({ panelLink }: PluginSidebarSectionProps) => <div>{panelLink}</div>);
  h.navPanels = [{ pluginId: 'sample', path: 'records', id: 'records', title: 'Accounts',
    icon: 'Box', generation: 1, component: () => null, experimental_sidebarSection: collection }];
  function BorrowedSection() {
    const { items } = useSidebarItems('expanded', false, { id: 'sales-desk', ids: new Map([['sample/records', 'accounts']]) });
    const row = items.find(item => item.id === 'sample/records');
    return row?.kind === 'row' ? row.expandedSection : null;
  }
  try {
    const html = renderToStaticMarkup(<MemoryRouter><BorrowedSection /></MemoryRouter>);
    expect(html).toContain('data-sidebar-nav-id="accounts"');
    collection.mock.calls.at(-1)![0].openThread('renewal');
    expect(h.navigate).toHaveBeenCalledWith('/threads/renewal', { state: { viewProfileId: 'sales-desk' } });
  } finally { h.navPanels = []; h.navigate.mockClear(); }
});

it('gives a contributed collection the state saved for its own view', () => {
  const collection = vi.fn((_props: PluginSidebarSectionProps) => <div>Accounts</div>);
  h.navPanels = [{ pluginId: 'sample', path: 'records', id: 'records', title: 'Accounts',
    icon: 'Box', generation: 1, component: () => null, experimental_sidebarSection: collection }];
  h.state.collapsedSections = { 'plugin-section:sales-desk:sample/records': true };
  h.state.pinnedOnlySections = { 'plugin-section:global:sample/records': true };
  function Section({ view }: { view?: string }) {
    const { items } = useSidebarItems('expanded', false, view ? { id: view, ids: new Map() } : undefined);
    const row = items.find(item => item.id === 'sample/records');
    return row?.kind === 'row' ? row.expandedSection : null;
  }
  const stateFor = (view?: string) => {
    renderToStaticMarkup(<MemoryRouter><Section view={view} /></MemoryRouter>);
    return collection.mock.calls.at(-1)![0].sectionState!;
  };
  try {
    expect(stateFor()).toMatchObject({ collapsed: false, pinnedOnly: true });
    const sales = stateFor('sales-desk');
    expect(sales).toMatchObject({ collapsed: true, pinnedOnly: false });
    sales.setCollapsed(false);
    sales.setPinnedOnly(true);
    expect(h.state.setSectionCollapsed).toHaveBeenCalledWith('plugin-section:sales-desk:sample/records', false);
    expect(h.state.setSectionPinnedOnly).toHaveBeenCalledWith('plugin-section:sales-desk:sample/records', true);
  } finally { h.navPanels = []; h.state.collapsedSections = {}; h.state.pinnedOnlySections = {}; }
});

it('replaces a provider bot collection with the active view’s pinned section', () => {
  const collection = vi.fn(() => <div>All provider bots</div>);
  h.navPanels = [{ pluginId: 'directory', path: 'main', id: 'main', title: 'Bot directory', icon: 'Bot', generation: 1,
    component: () => null, experimental_profileBots: {}, experimental_sidebarSection: collection }];
  try {
    const html = renderToStaticMarkup(<MemoryRouter><Sidebar profileBots={<section>Pinned for Sales</section>}
      profileNavigation={{ homeId: 'home', order: [], hidden: [], save: vi.fn(), customize: vi.fn() }} /></MemoryRouter>);
    expect(html).toContain('Pinned for Sales');
    expect(html).not.toContain('Bot directory');
    expect(collection).not.toHaveBeenCalled();
  } finally { h.navPanels = []; }
});

it('places Bots before Projects when the view has saved pins without an installed directory', () => {
  const html = renderToStaticMarkup(<MemoryRouter><Sidebar profileBots={<section>Unavailable bot directory</section>}/></MemoryRouter>);
  expect(html).toContain('Unavailable bot directory');
  const bots = html.indexOf('Unavailable bot directory');
  expect(html.indexOf('data-sortable-sidebar-section-id="sidebar-section:projects"')).toBeGreaterThan(bots);
});

it('dismisses squad details from any nav row and from History', async () => {
  const { useConversationHistory } = await import('../history/history-store.js');
  const open = vi.spyOn(useConversationHistory.getState(), 'open').mockImplementation(() => undefined);
  const onClose = vi.fn();
  // This file runs in the node environment, so give the dispatch a window to target.
  const fakeWindow = new EventTarget();
  vi.stubGlobal('window', fakeWindow);
  fakeWindow.addEventListener('zana:close-squad-details', onClose);
  let rows: ReturnType<typeof useSidebarItems>['items'] = [];
  function Probe() { rows = useSidebarItems('expanded', false).items; return null; }
  try {
    renderToStaticMarkup(<MemoryRouter><Probe /></MemoryRouter>);
    const click = (id: string) => {
      const row = rows.find(item => item.id === id);
      if (row?.kind !== 'row') throw new Error(`missing row ${id}`);
      row.onClick?.({ preventDefault: vi.fn() });
    };
    click('agents');
    expect(onClose).toHaveBeenCalledTimes(1);
    click('home');
    expect(onClose).toHaveBeenCalledTimes(2);
    const preventDefault = vi.fn();
    const history = rows.find(item => item.id === 'conversation-history');
    if (history?.kind !== 'row') throw new Error('missing history row');
    history.onClick?.({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(open).toHaveBeenCalledWith(undefined);
  } finally {
    vi.unstubAllGlobals();
    open.mockRestore();
  }
});
