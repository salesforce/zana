import { useCallback, useContext, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { BasicProjectSidebarItems, BasicViewSidebarItems, type BasicSidebarSection, type BasicSidebarAction, viewBotPins } from '../work-modes/WorkModes.js';
import type { ProfileShell } from '../work-modes/use-view-profiles.js';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Blocks, Check, ChevronRight, Menu, PanelLeft, PanelLeftClose, PanelsTopLeft, Pin, SquarePen, Search, Settings, X } from 'lucide-react';
import { OPEN_PLUGIN_LABEL, OpenPluginLauncher } from '../plugins/PluginLauncher.js';
import { isBasicShortcut } from '../../lib/basic-view-page.js';
import { ZanaIcon } from '../icons/ZanaIcon.js';
import { SidebarResizer } from '../SidebarResizer.js';
import { SidebarFooterSlot } from '../sidebar/SidebarFooterSlot.js';
import { SidebarAccountButton } from '../sidebar/SidebarAccountButton.js';
import { NewWindowButton } from '../sidebar/NewWindowButton.js';
import { hasDesktopBridge } from '../../lib/app-surface.js';
import { useMobileNavDismiss } from '../mobile-nav-context.js';
import { MobileActionSheet } from '../MobilePageHeader.js';
import { useData } from '../../store.js';
import { useThreads, type ThreadListItem } from '../../thread-store.js';
import { useEnsureThreads } from '../../hooks/useEnsureThreads.js';
import { useHosts, primaryHost } from '../../hooks/useHosts.js';
import { getScopedProjectId } from '../../lib/windowScope.js';
import { getNewThreadRoutePath, getRootRoutePath, getSettingsRoutePath, getThreadRoutePath, threadIdFromPath } from '../../lib/route-paths.js';
import { isBasicUiRouteSupported, setBasicUiMode, useBasicUi, type BasicUiMode } from '../../lib/basic-ui.js';
import { basicAssistantId, basicConversationsSection, basicSidebarPluginSections, basicTeamActions } from '../../lib/basic-sidebar-layout.js';
import { threadRailStatus } from '../fleet-item.js';
import { isUnreadThread } from '../../lib/unread-threads.js';
import { basicConversationRows, groupBasicConversationRows, type BasicConversationRow } from './basic-conversation-rows.js';
import { BasicConversationMenu, basicConversationViewSummary } from './BasicConversationMenu.js';
import { BasicConversationRowActions } from './BasicConversationRowActions.js';
import { archiveThreadWithoutConfirm } from '../threadCardActions.js';
import { product } from '../../lib/product-client.js';
import { useBasicConversationView } from './basic-conversation-view.js';
import { useArchivedConversations } from './useArchivedConversations.js';
import { listNavPanels, subscribePluginSlots } from '../../plugins/plugin-slots.js';
import { PluginSlotBoundary } from '../../plugins/PluginSlotBoundary.js';
import { PrimaryAssistantShortcut, usePrimaryAssistant } from '../sidebar/PrimaryAssistantShortcut.js';
import { botRef, botRefKey, useProfileBotDirectory } from '../../lib/profile-bots.js';
import './basic-ui.css';
import { BasicTeamTools, teamTime, useTeamPreviews } from './BasicTeamTools.js';
import { composerProjectLabel } from '../composer-project-default.js';

/** Conversations shown per page in the Basic sidebar. */
const PAGE = 30;

function newChatPath(scopedProjectId: string | null) {
  return scopedProjectId ? getNewThreadRoutePath(scopedProjectId) : getRootRoutePath();
}

function useInterfaceView(currentPageAvailable?: boolean) {
  const basic = useBasicUi();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const view = basic ? 'basic' : 'advanced';
  function changeView(next: BasicUiMode) {
    if (next === view) return;
    if (next === 'basic' && !(currentPageAvailable ?? isBasicUiRouteSupported(pathname))) navigate(newChatPath(getScopedProjectId()));
    setBasicUiMode(next);
  }
  return { view, changeView };
}

export function BasicUiModeSwitch({ onSelect, currentPageAvailable }: { onSelect?: () => void; currentPageAvailable?: boolean }) {
  const { view, changeView } = useInterfaceView(currentPageAvailable);
  return <div className="basic-ui-mode-switch" role="group" aria-label="Interface view">
    <button type="button" className="composer-control-tooltip" data-testid="basic-ui-mode-basic" aria-label="Basic view" aria-pressed={view === 'basic'} onClick={() => { changeView('basic'); onSelect?.(); }}>
      <ZanaIcon size={19} />
      <span className="basic-ui-mode-label" aria-hidden="true">Basic</span>
    </button>
    <button type="button" className="composer-control-tooltip" data-testid="basic-ui-mode-advanced" aria-label="Advanced view" aria-pressed={view === 'advanced'} onClick={() => { changeView('advanced'); onSelect?.(); }}>
      <PanelsTopLeft size={15} aria-hidden="true" />
      <span className="basic-ui-mode-label" aria-hidden="true">Advanced</span>
    </button>
  </div>;
}

export function MobileInterfaceView({ onChange, currentPageAvailable }: { onChange: () => void; currentPageAvailable?: boolean }) {
  const { view, changeView } = useInterfaceView(currentPageAvailable);
  const [open, setOpen] = useState(false);
  const choose = (next: BasicUiMode) => {
    if (next === view) return;
    changeView(next);
    onChange();
  };
  return <>
    <button type="button" className="mobile-nav-notifications mobile-interface-view" aria-haspopup="dialog" aria-expanded={open}
      onClick={(event) => { event.currentTarget.focus(); setOpen(true); }}>
      <PanelsTopLeft size={18} aria-hidden="true" /> Interface view
      <span>{view === 'basic' ? 'Basic' : 'Advanced'}</span>
    </button>
    {open && <MobileActionSheet title="Interface view" onClose={() => setOpen(false)}>
      <button type="button" aria-pressed={view === 'basic'} onClick={() => choose('basic')}>
        <ZanaIcon size={18} /> Basic {view === 'basic' && <Check className="mobile-sheet-selection" size={18} aria-hidden="true" />}
      </button>
      <button type="button" aria-pressed={view === 'advanced'} onClick={() => choose('advanced')}>
        <PanelsTopLeft size={18} aria-hidden="true" /> Advanced {view === 'advanced' && <Check className="mobile-sheet-selection" size={18} aria-hidden="true" />}
      </button>
    </MobileActionSheet>}
  </>;
}

export function BasicShellHeading({ compact, collapsed, onToggleNavigation }: { compact: boolean; collapsed: boolean; onToggleNavigation(): void }) {
  const label = compact ? 'Open conversations' : collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  return <div className="basic-ui-shell-heading">
    <div className="sidebar-trigger-overlay">
      <button type="button" className="sidebar-expand-control" aria-label={label} title={label}
        aria-expanded={!collapsed} aria-controls="basic-conversation-sidebar" onClick={onToggleNavigation}>
        {compact ? <Menu size={18} aria-hidden="true" /> : collapsed ? <PanelLeft size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
      </button>
    </div>
  </div>;
}

function BasicConversationProjectGroup({ name, expanded, searching, onToggle, children }: {
  name: string; expanded: boolean; searching: boolean; onToggle(): void; children: ReactNode;
}) {
  const id = useId();
  return <section className="basic-ui-project-group" aria-labelledby={`${id}-name`}>
    <h3 id={`${id}-name`}>
      <button type="button" aria-expanded={expanded} aria-controls={id} disabled={searching} onClick={onToggle}>
        <ChevronRight size={13} aria-hidden="true" /><span title={name}>{name}</span>
      </button>
    </h3>
    <div id={id} hidden={!expanded}>{children}</div>
  </section>;
}

/** Reuses the existing live roster; no second history or execution source. */
export function BasicConversationSidebar({ hidden = false, compact = false, views, onNavigate, reveal }: { reveal?(): void; hidden?: boolean; compact?: boolean; views?: ProfileShell; onNavigate(): void }) {
  const dismissMobileNav = useMobileNavDismiss();
  const openPluginLauncher = useContext(OpenPluginLauncher);
  const threads = useThreads(s => s.threads);
  const loading = useThreads(s => s.loading);
  const projects = useData(s => s.projects);
  const hosts = useHosts();
  const primaryHostId = primaryHost(hosts)?.id;
  const location = useLocation();
  const pathname = useRef(location.pathname);
  pathname.current = location.pathname;
  const activeId = threadIdFromPath(location.pathname) ?? null;
  const scopedProjectId = getScopedProjectId();
  const assistant = usePrimaryAssistant(!scopedProjectId);
  const assistantShortcut = assistant && <PrimaryAssistantShortcut key={botRefKey(botRef(assistant.bot))} {...assistant}
    viewId={views?.profile.id} onNavigate={onNavigate} />;
  const newChat = <Link className="basic-ui-new-chat basic-team-action" to={newChatPath(scopedProjectId)}
    state={views ? { viewProfileId: views.profile.id } : undefined} onClick={event => {
      if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        if (view.status === 'archived') useBasicConversationView.getState().update({ status: 'active' });
        if (searchOpen) closeSearch();
        onNavigate();
      }
    }}>
    <SquarePen size={16} aria-hidden="true" />New chat
  </Link>;
  const showDesktopWindowControls = !compact && !dismissMobileNav && hasDesktopBridge();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const navigate = useNavigate();
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const scopedProjects = useMemo(() => scopedProjectId ? projects.filter(project => project.id === scopedProjectId) : projects,
    [projects, scopedProjectId]);
  const botProjectIds = useMemo(() => scopedProjects.map(project => project.id), [scopedProjects]);
  const localProjectIds = useMemo(() => scopedProjects.filter(project =>
    !project.remote && (!project.hostId || project.hostId === primaryHostId)).map(project => project.id),
  [scopedProjects, primaryHostId]);
  const directory = useProfileBotDirectory();
  const { bots } = directory;
  const projectLabels = useMemo(() => new Map(scopedProjects.map(project => [project.id, composerProjectLabel(project)])), [scopedProjects]);
  const previews = useTeamPreviews(threads, scopedProjectId, hidden);
  const contributorPreviews = useMemo(() => {
    const groups = new Map<string, Map<string, { text: string; at: number }>>();
    for (const row of previews.values()) {
      if (!row.originPluginId || !row.preview || !projectLabels.has(row.projectId)) continue;
      const group = groups.get(row.originPluginId) ?? new Map();
      group.set(row.id, { text: row.preview, at: row.updatedAt });
      groups.set(row.originPluginId, group);
    }
    return groups;
  }, [previews, projectLabels]);
  const botConversations = useMemo(() => {
    const byContributor = new Map<string, Set<string>>();
    for (const bot of bots) {
      const ids = byContributor.get(bot.contributorId) ?? new Set<string>();
      if (bot.mainThreadId) ids.add(bot.mainThreadId);
      for (const id of bot.conversationThreadIds ?? []) ids.add(id);
      byContributor.set(bot.contributorId, ids);
    }
    return byContributor;
  }, [bots]);
  const [sectionThreads, setSectionThreads] = useState<ReadonlySet<readonly string[]>>(() => new Set());
  const registerThreads = useCallback((ids: readonly string[]) => {
    setSectionThreads(previous => new Set(previous).add(ids));
    return () => setSectionThreads(previous => {
      const next = new Set(previous);
      next.delete(ids);
      return next;
    });
  }, []);
  const openThread = (id: string, sequence?: number) => {
    navigate(getThreadRoutePath(id, scopedProjectId) + (sequence ? '?message=' + sequence : ''), views ? { state: { viewProfileId: views.profile.id } } : undefined);
    onNavigate();
  };
  const searchRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchId = useId();
  const conversationsId = useId();
  const conversationsCollapsed = useBasicConversationView(s => s.conversationsCollapsed);
  const toggleConversations = useBasicConversationView(s => s.toggleConversations);
  const [limit, setLimit] = useState(PAGE);
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(() => new Set());
  const updateQuery = (value: string) => {
    setQuery(value);
    setLimit(PAGE);
  };
  const closeSearch = () => {
    setSearchOpen(false);
    if (query) updateQuery('');
    searchButtonRef.current?.focus();
  };
  useEnsureThreads();
  const view = useBasicConversationView(s => s.view);
  const archived = useArchivedConversations(view.status !== 'active', scopedProjectId, primaryHostId);
  const archiveConversation = (thread: ThreadListItem) => archiveThreadWithoutConfirm(thread, {
    get pathname() { return pathname.current; },
    projectId: scopedProjectId,
    archive: product.threads.archive,
    remove: id => {
      const roster = useThreads.getState();
      // The archive response can arrive before the roster update that refreshes history.
      if (roster.threads.some(row => row.id === id)) archived.reload();
      roster.remove(id);
    },
    navigate
  }, newChatPath(scopedProjectId));
  const conversations = useMemo(() => {
    const represented = new Set([...sectionThreads].flat());
    if (assistant?.bot.mainThreadId) represented.add(assistant.bot.mainThreadId);
    const live = new Set(threads.map(thread => thread.id));
    // The live roster wins over a stale archived history row for the same thread.
    const rows = view.status === 'active' ? threads : [...threads, ...archived.rows.filter(row => !live.has(row.id))];
    return basicConversationRows(rows.filter(thread => !represented.has(thread.id)), projects, primaryHostId, query,
      scopedProjectId, view, Date.now(), botConversations);
  }, [threads, archived.rows, projects, primaryHostId, query, scopedProjectId, sectionThreads, assistant?.bot.mainThreadId, view, botConversations]);
  const viewSummary = basicConversationViewSummary(view);
  const listLoading = loading || archived.loading;
  const visible = conversations.slice(0, limit);
  // Keep the selected conversation reachable even when it is older than the loaded page.
  const active = conversations.find(row => row.thread.id === activeId);
  if (active && !visible.includes(active)) visible.push(active);
  // Projects only label rows; a dedicated project window already names its one project.
  const showProject = !scopedProjectId;
  const grouped = view.layout === 'project';
  const searching = Boolean(query.trim());
  const conversationsExpanded = searching || !conversationsCollapsed;
  const toggleProject = (id: string) => setCollapsedProjects(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const renderRow = ({ thread, projectName }: BasicConversationRow) => {
    const status = threadRailStatus(thread);
    const title = thread.title || 'New conversation';
    // A live status already signals new activity. The unread dot covers finished, unseen replies.
    const unread = status === 'Idle' && activeId !== thread.id && !thread.archivedAt && isUnreadThread(thread);
    const pinned = !thread.archivedAt && thread.pinnedAt != null;
    const liveStatus = status === 'Needs you' ? 'Needs review' : status === 'Idle' ? null : status;
    const label = [title, showProject ? projectName : null, pinned ? 'pinned' : null, thread.archivedAt ? 'Archived' : null, unread ? 'unread' : liveStatus].filter(Boolean).join(', ');
    const preview = !thread.archivedAt && previews.get(thread.id)?.preview;
    const at = thread.updatedAt ?? thread.createdAt;
    const showProjectLabel = showProject && !grouped;
    const hasStatus = liveStatus || thread.archivedAt || unread;
    return <BasicConversationRowActions key={thread.id} thread={thread} title={title} onArchive={archiveConversation}>
      <Link className={`basic-ui-chat-row${activeId === thread.id ? ' is-active' : ''}${unread ? ' is-unread' : ''}`}
        to={getThreadRoutePath(thread.id, scopedProjectId)} onClick={onNavigate} aria-current={activeId === thread.id ? 'page' : undefined}
        aria-label={label} data-row-status={thread.archivedAt ? 'Archived' : unread ? 'Unread' : status}
        data-testid={`basic-chat-row-${thread.id}`}>
        <span className="basic-ui-chat-title">{pinned && <Pin size={12} aria-hidden="true" />}<span className="basic-ui-chat-name" title={title}>{title}</span>
          {!hasStatus && <time title={new Date(at).toLocaleString()}>{teamTime(at)}</time>}
        </span>
        {(showProjectLabel || hasStatus || preview) && <span className="basic-ui-chat-meta">
          {hasStatus && <span className="basic-ui-chat-statuses">
            {thread.archivedAt ? <span className="basic-ui-chat-status">Archived</span> : null}
            {unread && <span className="basic-ui-chat-status status-unread" data-testid={`basic-chat-unread-${thread.id}`}><span>Unread</span></span>}
            {liveStatus && <span className={`basic-ui-chat-status status-${status === 'Working' ? 'working' : 'attention'}`}>{liveStatus}</span>}
          </span>}
          {(showProjectLabel || preview) && <span className="basic-team-caption" title={preview || projectName}>
            {showProjectLabel && <span className="basic-ui-chat-project">{projectName}</span>}{showProjectLabel && preview && ' · '}{preview}
          </span>}
        </span>}
      </Link>
    </BasicConversationRowActions>;
  };
  const pluginSections = (views?.basicSections ?? basicSidebarPluginSections(panels)).map(({ id, panel, Component }): BasicSidebarSection => ({
    id,
    render: interaction => <PluginSlotBoundary key={panel.generation} pluginId={panel.pluginId} generation={panel.generation}>
      <Component viewPins={views && panel.experimental_profileBots ? viewBotPins(views, panel.pluginId) : undefined} searchQuery={query} compact={Boolean(dismissMobileNav)} activeThreadId={activeId}
        conversationPreviews={contributorPreviews.get(panel.pluginId)}
        projectIds={panel.experimental_profileBots ? botProjectIds : localProjectIds}
        openThread={openThread} registerThreads={registerThreads} {...interaction} />
    </PluginSlotBoundary>,
  }));
  const sections: BasicSidebarSection[] = [...pluginSections, {
    id: basicConversationsSection.id,
    render: ({ dragHandle, onNavigate } = {}) => <nav aria-label="Recent conversations" aria-busy={listLoading}
        data-sidebar-collection-fill={basicConversationsSection.label}>
        {searchOpen && <div id={searchId} className="basic-ui-chat-search list-filter" onKeyDown={event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          closeSearch();
        }}>
          <Search size={14} className="list-filter-icon" aria-hidden="true" />
          <input ref={searchRef} autoFocus type="search" aria-label="Search chats" placeholder="Search chats" value={query}
            onChange={event => updateQuery(event.target.value)} />
          {query && <button type="button" className="list-filter-clear" aria-label="Clear chat search"
            onClick={() => { updateQuery(''); searchRef.current?.focus(); }}><X size={12} aria-hidden="true" /></button>}
        </div>}
        <div className="basic-ui-conversations-heading">
          <h2><button {...dragHandle} type="button" className="basic-ui-conversations-toggle" aria-expanded={conversationsExpanded}
            aria-controls={conversationsId} disabled={searching} onClick={event => {
              onNavigate?.(event);
              if (!event.defaultPrevented) toggleConversations();
            }}>
            <ChevronRight size={14} aria-hidden="true" />Conversations
          </button></h2>
          {viewSummary && <button className="basic-ui-conversations-filter" type="button" title="Clear filters"
            aria-label={'Clear filters: ' + viewSummary} data-testid="basic-conversation-filter"
            onClick={() => useBasicConversationView.getState().update({ status: 'active', window: 'all', automations: true })}>
            {viewSummary}<X size={11} aria-hidden />
          </button>}
          <button ref={searchButtonRef} type="button" className="basic-ui-chat-search-button"
            aria-label={searchOpen ? 'Close chat search' : 'Search chats'}
            title={searchOpen ? 'Close chat search' : 'Search chats'}
            aria-expanded={searchOpen} aria-controls={searchOpen ? searchId : undefined}
            onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}>
            <Search size={15} aria-hidden="true" />
          </button>
          <BasicConversationMenu compact={Boolean(dismissMobileNav)} />
        </div>
        <div id={conversationsId} className="basic-ui-conversation-list" data-sidebar-collection-body hidden={!conversationsExpanded}>
          {conversationsExpanded && <>
            {archived.error && <p className="basic-ui-sidebar-empty" role="alert">Archived conversations could not be loaded.</p>}
            {grouped ? [...groupBasicConversationRows(visible)].map(([projectId, rows]) =>
              <BasicConversationProjectGroup key={projectId} name={rows[0].projectName} searching={searching}
                expanded={searching || !collapsedProjects.has(projectId)} onToggle={() => toggleProject(projectId)}>
                {rows.map(renderRow)}
              </BasicConversationProjectGroup>) : visible.map(renderRow)}
            {!conversations.length && <p className="basic-ui-sidebar-empty" role="status">{listLoading ? 'Loading conversations…' : searching || viewSummary ? 'No matching conversations.' : 'Your conversations will appear here.'}</p>}
          </>}
        </div>
        {conversationsExpanded && conversations.length > visible.length &&
          <button type="button" className="basic-ui-more-chats" onClick={() => setLimit(value => value + PAGE)}>Show more conversations</button>}
      </nav>,
  }];
  return <aside id="basic-conversation-sidebar" className="sidebar basic-ui-sidebar" data-testid="basic-ui-sidebar" aria-label="Conversations" hidden={hidden}>
    {scopedProjectId && showDesktopWindowControls && <button type="button" className="settings-app-back"
      data-testid="project-nav-back" aria-label="Back to all projects" title="Back to all projects"
      onClick={() => void product.windows.leaveProject('home')}>
      <ArrowLeft size={17} aria-hidden="true" />Back
    </button>}
    <BasicTeamTools scope={scopedProjectId} threads={threads} projects={projectLabels} directory={directory}
      openThread={openThread} reveal={reveal}>
      {({ needsYou, files }) => {
        const actions: BasicSidebarAction[] = [
          { id: basicTeamActions.newChat.id, node: newChat, role: 'link' },
          { id: basicTeamActions.needsYou.id, node: needsYou },
          { id: basicTeamActions.files.id, node: files },
        ];
        if (assistantShortcut) actions.push({ id: basicAssistantId, node: assistantShortcut });
        return views
          ? <BasicViewSidebarItems shell={views} searching={searching} sections={sections} actions={actions} />
          : <BasicProjectSidebarItems key={scopedProjectId} projectId={scopedProjectId} searching={searching} sections={sections} actions={actions} />;
      }}
    </BasicTeamTools>
    <SidebarFooterSlot />
    {(!scopedProjectId || showDesktopWindowControls || openPluginLauncher) && <div className="basic-ui-account-actions">
      {!scopedProjectId && <>
        <SidebarAccountButton />
        <Link className="sidebar-utility-button sidebar-utility-button--settings" to={getSettingsRoutePath()} state={{ fromBasic: true }}
          aria-label="Settings" title="Settings" onClick={event => {
            if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            setBasicUiMode('advanced');
            onNavigate();
          }}>
          <Settings size={16} strokeWidth={1.7} aria-hidden="true" />
        </Link>
      </>}
      {openPluginLauncher && <button className="sidebar-utility-button" type="button" aria-label={OPEN_PLUGIN_LABEL} title={OPEN_PLUGIN_LABEL}
        onClick={event => openPluginLauncher(event.currentTarget,
          views?.destinations.filter(isBasicShortcut).flatMap(row => row.href ? [row.href] : []) ?? [])}>
        <Blocks size={16} strokeWidth={1.7} aria-hidden="true" />
      </button>}
      {showDesktopWindowControls && <NewWindowButton projectId={scopedProjectId ?? undefined} />}
    </div>}
    {!views && <p className="basic-ui-sidebar-note">More tools are available in Advanced.</p>}
    {!dismissMobileNav && <SidebarResizer />}
  </aside>;
}

export function BasicUnsupportedDestination() {
  return <section className="basic-ui-unsupported" data-testid="basic-ui-unsupported" role="main" aria-labelledby="basic-ui-unsupported-title">
    <ZanaIcon size={36} />
    <h1 id="basic-ui-unsupported-title">Continue in Advanced</h1>
    <p>This page uses the full workspace. Your conversation and draft stay with you when you switch views.</p>
    <button type="button" className="basic-ui-open-advanced" onClick={() => setBasicUiMode('advanced')}>Open in Advanced<ArrowRight size={16} aria-hidden="true" /></button>
  </section>;
}
