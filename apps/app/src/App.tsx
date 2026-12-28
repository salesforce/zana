import { SetupPagesHost } from './components/setup/SetupPagesHost.js';
import { SETUP_ROUTE_PATH, useSetupPages } from './components/setup/setup-pages.js';
import { usePersistedTabBucket } from './hooks/usePersistedTabBucket.js';
import { useApplicationTabs } from './lib/application-tabs.js';
import { DEFAULT_VIEW_ID } from '@zana-ai/zcc-domain';
import { pluginPathMatches } from './lib/plugin-tab-route.js';
import { OpenPluginLauncher, PluginLauncher } from './components/plugins/PluginLauncher.js';
import {
  recoverModelCatalogsAfterWake,
  recoverStaleModelCatalogs,
  recoverUnavailableModelCatalogs,
  refreshThreadProviderModelsFromPush
} from './components/thread/pickers/thread-model-catalog.js';
import { HistoryPage } from './components/history/HistoryPage.js';
import '@/lib/monaco-loader';
import './styles/shell-inset.css';
import './styles/macos-floating-chrome.css';
import './styles/macos-floating-agents.css';
import './styles/macos-floating-panes.css';
import { useModalTitleBarDim } from './hooks/useModalTitleBarDim.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Bell, PlayCircle } from 'lucide-react';
import { TitlebarControls } from './components/TitlebarControls.js';
import { HelpProvider } from './components/help/HelpProvider.js';
import { HelpToggle } from './components/help/HelpToggle.js';
import { HelpVideoLibrary } from './components/help/HelpVideoLibrary.js';
import { useHarnessDescriptors } from './hooks/useHarnessDescriptors.js';
import { descriptorsForProject, presentedSessionTitle } from './lib/harness-pickable.js';
import { useHelpVideos } from './components/help/help-videos-store.js';
import { isBasicShortcut, isBasicViewPage, resolveBasicHome } from './lib/basic-view-page.js';
import { Sidebar } from './components/Sidebar.js';
import { profileBotSection, ProfileSetup, WorkModeSidebar, WorkModeMenu, WorkModeEditor, useWorkModes } from './components/work-modes/WorkModes.js';
import { ProfileBinding } from './components/work-modes/profile-binding.js';
import { BasicConversationSidebar, BasicShellHeading, BasicUnsupportedDestination, MobileInterfaceView } from './components/basic/BasicShellChrome.js';
import { isBasicUiRouteSupported, setBasicUiMode, useBasicUi } from './lib/basic-ui.js';
import { MobileAgentNavigation } from './components/MobileAgentNavigation.js';
import {
  MobileNavDrawer,
  MobileShellReporter,
  useMobileNavigation
} from './components/MobileShellChrome.js';
import { SidebarTriggerOverlay } from './components/SidebarTriggerOverlay.js';
import { MobileSettingsBack } from './components/MobileSettingsBack.js';
import { MOBILE_THREAD_ACTIONS_ID, MOBILE_THREAD_CONTROLS_ID, MOBILE_THREAD_TITLE_ID } from './components/useMobileThreadTitleTarget.js';
import { GlobalAgentLauncher } from './components/GlobalAgentLauncher.js';
import { SettingsPane } from './components/listpane/SettingsPane.js';
import { ExtensionsPane } from './components/listpane/ExtensionsPane.js';
import { ProjectView } from '@/views/project/ProjectView';
import { TerminalSurface } from './components/TerminalSurface.js';
import { SplitWorkspaceRoute } from '@/views/SplitWorkspaceRoute';
import { ProjectScopedNav } from './components/ProjectScopedNav.js';
import { LazySettingsView as SettingsView } from '@/views/settings/LazySettingsView';
import { PluginSettingsView } from '@/views/settings/PluginSettingsView';
import { ExtensionsView, FollowUpsView, GoalsPanel } from '@/views/DeferredDestinations';
import { SuggestionsView } from '@/views/suggestions/SuggestionsView';
import { CommandPalette } from './components/CommandPalette.js';
import { QuickOpen } from './components/QuickOpen.js';
import { ResumePicker } from './components/ResumePicker.js';
import { SearchPanel } from './components/SearchPanel.js';
import { ShortcutsHelp } from './components/ShortcutsHelp.js';
import { AgentModalHost } from './components/AgentModalHost.js';
import { ThreadModalHost } from './components/ThreadModalHost.js';
import { SessionMoveDialog } from './components/SessionMoveDialog.js';
import { BotReplyNotifications, useUnreadBotReplies } from './lib/bot-reply-notifications.js';
import { QuickAccessDrawers } from './components/QuickAccessDrawers.js';
import { HostInstallDrawer } from './components/HostInstallDrawer.js';
import { Walkthrough } from './components/Walkthrough.js';
import { OnboardingHost } from './components/onboarding/Onboarding.js';
import { useOnboarding } from './components/onboarding/onboarding-store.js';
import { SetupChecklistHost } from './components/SetupChecklist.js';
import { Toaster } from './components/Toaster.js';
import { ProjectAppearanceMenuHost } from './plugins/project-appearance-menu.js';
import { PendingLaunches } from './components/PendingLaunches.js';
import { HostDialogs } from './components/HostDialogs.js';
import { nextHostDialogId as hostDialogId } from './modules/host.js';
import { UpdateCenterProvider } from './updates/UpdateCenterProvider.js';
import { UpdateBanner } from './components/UpdateBanner.js';
import { SponsorNudge } from './components/SponsorNudge.js';
import { WhatsNewModal } from './components/WhatsNewModal.js';
import { ExtensionConsent } from './components/ExtensionConsent.js';
import { PluginContentScriptsHost } from './plugins/PluginContentScriptsHost.js';
import { PluginThemesHost } from './plugins/PluginThemesHost.js';
import { ModulePanelHost } from './modules/ModulePanelHost.js';
import { ProjectAssetsView } from './views/project/ProjectAssetsView.js';
import { useAssetUpdates } from './lib/project-assets.js';
import { PROJECT_ASSETS_ROUTE_PATH } from './lib/route-paths.js';
import { ModuleBackgroundHost } from './modules/ModuleBackgroundHost.js';
import { useMergedModules } from './modules/index.js';
import { initExtensionModules, reconcileExtensionModules } from './modules/loader.js';
import { initPluginApps, usePluginAppModules } from './plugins/plugin-app-loader.js';
import { watchPluginApps } from './plugins/watch-plugin-apps.js';
import { installDeepLinkBridge } from './plugins/plugin-deep-links.js';
import { listNavPanels } from './plugins/plugin-slots.js';
import {
  CORE_NAV_IDS,
  scheduleGitRefresh,
  useData,
  useUi,
  usePersonas,
  useUnreadInboxCount,
  useInboxScopeProjectId,
  useInbox,
  useInboxRead,
  useUpdates,
  useUpdateBanner,
  isUpdateBannerVisible,
  visibleTerminals,
  installInboxCrossWindowSync,
  installSidebarCollapseBehaviorSync,
  useFavoriteAgents,
  mergeFavoritesFromMain,
  ptyFavoriteKeys,
  type PendingLaunch
} from './store.js';
import { focusInboxEntry } from './lib/inboxNavigation.js';
import { resolveSidebarShellState } from './lib/sidebar-shell-state.js';
import { projectDefaultLaunch } from './lib/launchProfile.js';
import { getScopedProjectId, isScopedWindow } from './lib/windowScope.js';
import { ShellTitlebarTitle } from './components/TitlebarProjectButton.js';
import { ApplicationTabs } from './components/ApplicationTabs.js';
import { keepsProjectFocusRail, resolveShellLayout, shellTitlebarLabel } from './lib/shellLayout.js';
import { installShortcuts } from './shortcuts.js';
import { isLibraryPluginModule } from './lib/libraryPlugin.js';
import { useShellChromeState } from './hooks/useShellChromeState.js';
import { useRouteSync } from './hooks/useRouteSync.js';
import { useRouteState } from './hooks/useRouteState.js';
import { HashNavigationScroll } from './components/HashNavigationScroll.js';
import { isSplitWorkspacePath } from './lib/split-layout/splitThreadNavigation.js';
import { product } from './lib/product-client.js';
import { waitForProductWsOpen } from './lib/product-ws.js';
import { useCliAgentTerminalSignal } from './components/thread/secondary-panel/useThreadOpenTerminalSignal.js';
import { installThreadOpenFileSignals } from './components/thread/secondary-panel/useThreadOpenFileSignal.js';
import { installHtmlPreviewRetentionLifecycle } from './components/thread/secondary-panel/htmlPreviewRetentionLifecycle.js';
import { installAgentBoardMoves } from './stores/agent-board-moves.js';
import {
  AGENTS_ROUTE_PATH,
  APP_ROOT_ROUTE_PATH,
  isSettingsRoutePath,
  FOLLOWUPS_ROUTE_PATH,
  GOALS_ROUTE_PATH,
  HISTORY_ROUTE_PATH,
  PROJECT_HISTORY_ROUTE_PATH,
  INBOX_ROUTE_PATH,
  PLUGIN_PANEL_ROUTE_PATH,
  PLUGIN_PANEL_ROOT_ROUTE_PATH,
  PROJECT_ROUTE_PATH,
  PROJECT_SETTINGS_ROUTE_PATH,
  PROJECT_NEW_THREAD_ROUTE_PATH,
  PROJECT_SESSION_ROUTE_PATH,
  PROJECT_NEW_SCHEDULE_ROUTE_PATH,
  PROJECT_SCHEDULE_ROUTE_PATH,
  PROJECT_THREAD_ROUTE_PATH,
  SESSION_ROUTE_PATH,
  PROJECT_MODE_ROUTE_PATH,
  SCHEDULER_ROUTE_PATH,
  NEW_SCHEDULE_ROUTE_PATH,
  SCHEDULE_ROUTE_PATH,
  SETTINGS_PROJECT_ALIAS_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
  SETTINGS_PLUGIN_ROUTE_PATH,
  legacyPluginSettingsRoute,
  SUGGESTIONS_ROUTE_PATH,
  NEW_THREAD_ROUTE_PATH,
  THREAD_ROUTE_PATH,
  TOOLS_MCP_ROUTE_PATH,
  TOOLS_HUB_PAGE_ROOT_ROUTE_PATH,
  TOOLS_HUB_PAGE_ROUTE_PATH,
  TOOLS_PLUGIN_BROWSE_ROUTE_PATH,
  TOOLS_PLUGIN_DETAIL_ROUTE_PATH,
  TOOLS_PLUGINS_ROUTE_PATH,
  TOOLS_ROUTE_PATH,
  TOOLS_SKILLS_ROUTE_PATH,
  getProjectSettingsRoutePath
} from './lib/route-paths.js';
import { inspectAgentSession, threadOpenListener } from './lib/inspect-session.js';
import { resolveFocusedProject } from './lib/focusedProject.js';

function stayOnAgentsBoard(
  session: { id: string },
  projectId: string,
  navigate: (to: string) => void
) {
  inspectAgentSession(session.id, projectId, navigate);
}

function PluginDetailRoute() {
  const location = useLocation();
  const settings = legacyPluginSettingsRoute(location);
  return settings ? <Navigate to={settings} replace /> : <ExtensionsView />;
}

function ExtensionsLandingRedirect() {
  return <Navigate to={TOOLS_PLUGINS_ROUTE_PATH} replace />;
}

function SettingsProjectAliasRedirect() {
  const projectId = useUi((s) => s.focusedProjectId ?? s.selectedProjectId);
  if (projectId) return <Navigate to={getProjectSettingsRoutePath(projectId)} replace />;
  return <SettingsView />;
}

function AppRoutes({ suggestionsEnabled, profileSetup }: { suggestionsEnabled: boolean; profileSetup?: ReactNode }) {
  const route = useRouteState();
  const location = useLocation();
  const splitWorkspace = isSplitWorkspacePath(location.pathname);
  const showProjectShell =
    route.nav === 'projects' && !!route.focusedProjectId && !splitWorkspace;
  return (
    <>
      <Routes>
        <Route path={PROJECT_ASSETS_ROUTE_PATH} element={<ProjectAssetsView />} />
        <Route path={APP_ROOT_ROUTE_PATH} element={null} />
        <Route path={SETUP_ROUTE_PATH} element={null} />
        <Route path={INBOX_ROUTE_PATH} element={null} />
        <Route path={AGENTS_ROUTE_PATH} element={null} />
        <Route path={NEW_THREAD_ROUTE_PATH} element={null} />
        <Route path={THREAD_ROUTE_PATH} element={null} />
        <Route path={SESSION_ROUTE_PATH} element={null} />
        <Route path={HISTORY_ROUTE_PATH} element={<HistoryPage />} />
        <Route path={PROJECT_HISTORY_ROUTE_PATH} element={<HistoryPage />} />
        <Route path={FOLLOWUPS_ROUTE_PATH} element={<FollowUpsView />} />
        <Route
          path={SUGGESTIONS_ROUTE_PATH}
          element={suggestionsEnabled ? <SuggestionsView /> : <Navigate to={APP_ROOT_ROUTE_PATH} replace />}
        />
        <Route path={SCHEDULER_ROUTE_PATH} element={null} />
        <Route path={NEW_SCHEDULE_ROUTE_PATH} element={null} />
        <Route path={SCHEDULE_ROUTE_PATH} element={null} />
        <Route path={GOALS_ROUTE_PATH} element={<GoalsPanel />} />
        <Route path={TOOLS_ROUTE_PATH} element={<ExtensionsLandingRedirect />} />
        <Route path={TOOLS_PLUGINS_ROUTE_PATH} element={profileSetup ?? <ExtensionsView />} />
        <Route path={TOOLS_PLUGIN_BROWSE_ROUTE_PATH} element={<ExtensionsView />} />
        <Route path={TOOLS_PLUGIN_DETAIL_ROUTE_PATH} element={<PluginDetailRoute />} />
        <Route path={TOOLS_SKILLS_ROUTE_PATH} element={<ExtensionsView />} />
        <Route path={TOOLS_MCP_ROUTE_PATH} element={<ExtensionsView />} />
        <Route path={TOOLS_HUB_PAGE_ROOT_ROUTE_PATH} element={<ExtensionsView />} />
        <Route path={TOOLS_HUB_PAGE_ROUTE_PATH} element={<ExtensionsView />} />
        <Route path={SETTINGS_PLUGIN_ROUTE_PATH} element={<PluginSettingsView />} />
        <Route path={SETTINGS_ROUTE_PATH} element={<SettingsView />} />
        <Route path={SETTINGS_PROJECT_ALIAS_ROUTE_PATH} element={<SettingsProjectAliasRedirect />} />
        <Route path={SETTINGS_SECTION_ROUTE_PATH} element={<SettingsView />} />
        <Route path={PROJECT_SETTINGS_ROUTE_PATH} element={<SettingsView />} />
        <Route path={PROJECT_NEW_THREAD_ROUTE_PATH} element={null} />
        <Route path={PROJECT_THREAD_ROUTE_PATH} element={null} />
        <Route path={PROJECT_SESSION_ROUTE_PATH} element={null} />
        <Route path={PROJECT_NEW_SCHEDULE_ROUTE_PATH} element={null} />
        <Route path={PROJECT_SCHEDULE_ROUTE_PATH} element={null} />
        <Route path={PROJECT_ROUTE_PATH} element={null} />
        <Route path={PROJECT_MODE_ROUTE_PATH} element={null} />
        <Route path={PLUGIN_PANEL_ROOT_ROUTE_PATH} element={null} />
        <Route path={PLUGIN_PANEL_ROUTE_PATH} element={null} />
        <Route path="*" element={<Navigate to={APP_ROOT_ROUTE_PATH} replace />} />
      </Routes>
      <SplitWorkspaceRoute />
      <ModulePanelHost />
      <div className={`project-slot ${showProjectShell ? 'show' : 'hide'}`}>
        <ProjectView />
      </div>
      <TerminalSurface />
      <SetupPagesHost />
    </>
  );
}

export function App() {
  const location = useLocation();
  return <HelpProvider pageKey={`${location.pathname}${location.search}`}><UpdateCenterProvider><AppShell /></UpdateCenterProvider></HelpProvider>;
}

function AppShell() {
  useAssetUpdates();
  const basicUi = useBasicUi();
  const [basicSidebarCollapsed, setBasicSidebarCollapsed] = useState(false);
  const [pluginLauncher, setPluginLauncher] = useState<{ opener: HTMLElement; visibleHrefs: string[] }>();
  const hasSetupPages = useSetupPages(s => s.pages.length > 0);
  const hasPluginTabs = useApplicationTabs(s => s.open.some(tab => tab.kind === 'plugin-page'
    || (tab.kind === 'plugin' && (!getScopedProjectId() || tab.projectId === getScopedProjectId()))));
  const onboardingActive = useOnboarding(s => !s.loaded || s.open);
  const threadTabsEnabled = useData((s) => s.threadTabsEnabled);
  const glassModeEnabled = useData((s) => s.glassModeEnabled);
  useRouteSync();
  useEffect(installAgentBoardMoves, []);
  useModalTitleBarDim();
  const init = useData((s) => s.init);
  const route = useRouteState();
  const location = useLocation();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const splitWorkspaceShowing = isSplitWorkspacePath(location.pathname);
  const nav = route.nav;
  const sidebarMode = useUi((s) => s.sidebarMode);
  const mobileNavigation = useMobileNavigation();
  const sidebarCollapsed = mobileNavigation.isCompact
    ? !mobileNavigation.drawerOpen
    : basicUi ? basicSidebarCollapsed : sidebarMode === 'hidden';
  const storeFocusedProjectId = useUi((s) => s.focusedProjectId);
  // URL project wins; the store keeps sticky focus for Inbox / Next Steps /
  // Settings so the project rail stays while those destinations have no
  // `/projects/:id` segment.
  const focusedProjectId = route.focusedProjectId ?? storeFocusedProjectId;
  const launcherOpen = useUi((s) => s.launcherOpen);
  const selectedProjectId = useUi((s) => s.selectedProjectId);
  const selectedTabId = useUi((s) => s.selectedTabId);
  const projects = useData((s) => s.projects);
  const projectsLoaded = useData((s) => s.configLoaded);
  const terminals = useData((s) => s.terminals);
  const suggestionsEnabled = useData((s) => s.suggestionsEnabled);
  useEffect(() => {
    if (nav === 'suggestions' && !suggestionsEnabled) useUi.getState().setNav('home');
  }, [nav, suggestionsEnabled]);
  const unreadInbox = useUnreadInboxCount();
  const replyNotifications = useUnreadBotReplies(useInboxScopeProjectId());
  const unreadNotifications = unreadInbox + replyNotifications.length;
  const notificationsOpen = useUi((s) => s.notificationsDrawerOpen);
  // Whether the update banner is showing — adds a grid row to the shell so the
  // full-width banner sits below the titlebar without overlap. Uses the SAME
  // shared predicate as the banner's own render gate so the two can't diverge.
  const updateKind = useUpdates((s) => s.status.kind);
  const updateDismissed = useUpdateBanner((s) => s.dismissed);
  const updateBannerVisible = isUpdateBannerVisible(updateKind, updateDismissed);
  const modules = useMergedModules();
  const pluginAppsReconciled = usePluginAppModules(state => state.reconciled);
  const scopedProjectId = getScopedProjectId();
  const launchedPluginPage = useApplicationTabs(s => {
    const viewId = location.state?.viewProfileId;
    if (viewId && viewId !== (s.initializedProfile ?? DEFAULT_VIEW_ID)) return false;
    return s.open.some(tab => tab.kind === 'plugin-page' && pluginPathMatches(tab.href, location.pathname));
  });
  const workModes = useWorkModes(!scopedProjectId, pluginAppsReconciled, basicUi, launchedPluginPage);
  const basicPageAvailable = launchedPluginPage || isBasicUiRouteSupported(location.pathname) || (!scopedProjectId && isBasicViewPage(location.pathname, location.search, workModes));
  // Settings needs its full navigation. Keep the handoff local to this visit,
  // even when the user visits several settings sections before going back.
  const returnToBasic = useRef(false);
  useEffect(() => {
    if (isSettingsRoutePath(location.pathname)) {
      if (location.state?.fromBasic) returnToBasic.current = true;
    } else if (returnToBasic.current) {
      returnToBasic.current = false;
      if (basicPageAvailable) setBasicUiMode('basic');
    }
  }, [location.pathname, location.state, basicPageAvailable]);
  const editingView = workModes.enabled && !!workModes.editor;
  const basicUnsupported = basicUi && !basicPageAvailable && !editingView;
  const { isCompact, setDrawerOpen } = mobileNavigation;
  useEffect(() => {
    if (isCompact && workModes.editor) setDrawerOpen(false);
  }, [isCompact, setDrawerOpen, workModes.editor]);
  // Dangling-nav guard: if `nav` points at an app-module id that is no longer
  // loaded (extension disabled / uninstalled / crash-dropped from the merged
  // registry) while its panel was focused, ModulePanelHost renders null and no
  // core panel matches — the content area goes blank with no way back except
  // the sidebar. Bounce home whenever `nav` is neither a core id nor a live
  // module id. 'goals' and 'followups' are BOTH project-scoped workspace modes
  // AND top-level panels, so they must not bounce.
  useEffect(() => {
    if (nav === 'library') {
      const libraryModule = modules.find(isLibraryPluginModule);
      if (!libraryModule && !pluginAppsReconciled) return;
      useUi.getState().setNav(libraryModule?.id ?? 'home');
      return;
    }
    if (CORE_NAV_IDS.has(nav as never)) return;
    if (modules.some((m) => m.id === nav)) return;
    if (listNavPanels().some((panel) => panel.pluginId === nav)) return;
    // A plugin deep link can arrive before the initial app bundles register.
    if (route.pluginPanelPath && (!pluginAppsReconciled || workModes.enabled
      && (workModes.missingContributor || workModes.profile.provider.split('/')[0] === nav))) return;
    useUi.getState().setNav('home');
  }, [nav, modules, route.pluginPanelPath, pluginAppsReconciled, workModes.enabled, workModes.profile.provider, workModes.missingContributor]);
  const shellChrome = useShellChromeState();
  useCliAgentTerminalSignal();
  useEffect(installThreadOpenFileSignals, []);
  useEffect(installHtmlPreviewRetentionLifecycle, []);

  // Server-owned plugins publish a redacted app snapshot through the supervised
  // runtime. Their bundles load from the same-origin static host, not the legacy
  // extension filesystem bridge.
  useEffect(() => {
    const off = watchPluginApps(recoverUnavailableModelCatalogs);
    void initPluginApps();
    return off;
  }, []);
  // A plugin view window has no shell of its own; main routes its links here.
  useEffect(() => product.windows.onNavigate((path) => void navigateRef.current(path)), []);
  // In a per-project window, the project this window is locked to (else null).
  // Drives scoped rendering of the Agents board (and is the anchor the other
  // panels filter against via getScopedProjectId).
  const scopedProject = scopedProjectId
    ? projects.find((p) => p.id === scopedProjectId) ?? null
    : null;

  // A stale persisted focus must not strand the main workspace after a project
  // is removed in another window. Before the list loads every project looks
  // removed: a project window's route lock and this exit would bounce forever.
  useEffect(() => {
    if (projectsLoaded && focusedProjectId && !projects.some((project) => project.id === focusedProjectId)) {
      useUi.getState().exitProjectFocus();
    }
  }, [focusedProjectId, projects, projectsLoaded]);

  const harnessDescriptors = useHarnessDescriptors();
  // Reflect the current project + active tab into the OS window title so
  // ⌘-Tab / Mission Control disambiguates Zana across projects.
  useEffect(() => {
    const base = import.meta.env.DEV ? 'Zana [DEV]' : 'Zana';
    const inboxBadge = unreadInbox > 0 && nav !== 'inbox' ? `(${unreadInbox}) ` : '';
    // A per-project window always leads with its project so the OS window
    // chrome / ⌘-Tab tells you which project it is, whatever sub-view is open.
    if (scopedProject) {
      const tabs = visibleTerminals(terminals[scopedProject.id]);
      const active = tabs.find((t) => t.id === selectedTabId[scopedProject.id]);
      const view = nav === 'conversation-history' ? 'History' : nav === 'inbox' ? 'Inbox' : active && presentedSessionTitle(active.title, active.profile, descriptorsForProject(harnessDescriptors, scopedProject));
      document.title = `${inboxBadge}${scopedProject.name}${view ? ` · ${view}` : ''} — ${base}`;
      return;
    }
    if (nav === 'settings') {
      document.title = `${inboxBadge}Settings · ${base}`;
      return;
    }
    if (nav === 'inbox') {
      document.title = `Inbox · ${base}`;
      return;
    }
    if (nav === 'conversation-history') {
      document.title = `${inboxBadge}History · ${base}`;
      return;
    }
    if (nav === 'scheduler') {
      document.title = `${inboxBadge}Scheduler · ${base}`;
      return;
    }
    if (nav === 'extensions') {
      document.title = `${inboxBadge}Extensions · ${base}`;
      return;
    }
    const activeModule = modules.find((m) => m.id === nav);
    if (activeModule) {
      document.title = `${inboxBadge}${activeModule.titleLabel ?? activeModule.title} · ${base}`;
      return;
    }
    const project = projects.find((p) => p.id === selectedProjectId);
    if (!project) {
      document.title = `${inboxBadge}${base}`;
      return;
    }
    const tabs = visibleTerminals(terminals[project.id]);
    const activeId = selectedTabId[project.id];
    const active = tabs.find((t) => t.id === activeId);
    document.title = active
      ? `${inboxBadge}${presentedSessionTitle(active.title, active.profile, descriptorsForProject(harnessDescriptors, project))} · ${project.name} — ${base}`
      : `${inboxBadge}${project.name} — ${base}`;
  }, [nav, selectedProjectId, selectedTabId, projects, terminals, unreadInbox, modules, scopedProject, harnessDescriptors]);

  // Tell main which session is the foreground/active tab so auto-close-idle can
  // spare it. Advisory only (main can never authorize a close off this) — so a
  // simple derivation is fine: the active project's currently-selected tab, or
  // null when the user is on a non-terminal view (Inbox/Settings/etc.). Emitted
  // on every change; fire-and-forget.
  useEffect(() => {
    const activeProjectId = scopedProject?.id ?? selectedProjectId;
    // Only a project's terminal views put a specific session in the foreground;
     // on Inbox/Scheduler/etc. no agent tab is "being viewed", so clear it.
    const viewingTerminals = nav === 'agents' || nav === 'projects';
    const activeSessionId =
      viewingTerminals && activeProjectId ? selectedTabId[activeProjectId] ?? null : null;
    product.terminals.setActiveSession(activeSessionId).catch(() => {});
  }, [nav, scopedProject, selectedProjectId, selectedTabId]);

  // Tell main which agents the user has starred so auto-close-idle can spare
  // them (a pinned agent is never reclaimed by the idle timer — only an explicit
  // close may). Advisory only, so a plain report of the persisted key set is
  // enough; every window mirrors the same set (cross-window synced), so
  // last-write-wins on main is idempotent. Fire-and-forget on every change.
  const favoriteIds = useFavoriteAgents((s) => s.favoriteIds);
  useEffect(() => {
    product.terminals.setFavorites(ptyFavoriteKeys(favoriteIds)).catch(() => {});
  }, [favoriteIds]);

  // The menu-bar popover can toggle a pin (favorite) from main. Reflect main's
  // resulting key set back into the persisted star set so the sidebar star and
  // the popover pin stay one concept. Guard against a redundant write (same set)
  // to avoid a ping-pong with the report effect above.
  useEffect(() => {
    return product.app.onFavoritesChanged((keys) => {
      const current = useFavoriteAgents.getState().favoriteIds;
      const next = mergeFavoritesFromMain(current, keys);
      const currentKeys = Object.keys(current);
      const nextKeys = Object.keys(next);
      const same =
        currentKeys.length === nextKeys.length && nextKeys.every((k) => current[k]);
      if (!same) useFavoriteAgents.setState({ favoriteIds: next });
    });
  }, []);

  // Discover + load runtime extension panels at startup, then re-reconcile on
  // every `extensions:onChanged` push (enable/disable/install/remove). The
  // loaded set lands in the extension-modules store, which feeds the merged
  // module set the shell renders from. Renderer-only / already-loaded
  // extensions reconcile live; enabling a not-yet-loaded main side still needs
  // a relaunch (per P1-B), and that relaunch re-runs this init.
  useEffect(() => {
    let cancelled = false;
    // initExtensionModules() may async-update the extension store; guard it so
    // an unmount mid-init doesn't trigger state writes on a stale component.
    void initExtensionModules().then(() => {
      if (cancelled) return;
      // initExtensionModules itself writes to the extension-modules store, which
      // is fine (it's a separate store); this guard just prevents any follow-on
      // work (like reconciliation callbacks) from firing after unmount.
    });
    const off = product.extensions.onChanged((entries) => {
      // Reconciliation is an external store write (extension-modules store), so
      // it's safe even if this component unmounts — but guard the call itself to
      // avoid invoking a stale closure if the component remounts quickly.
      if (!cancelled) void reconcileExtensionModules(entries);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    init();
    const offShortcuts = installShortcuts();
    // Keep inbox read/answered/saved/kept state live across windows: these are
    // localStorage-backed and shared by every window, but only read at boot —
    // this re-hydrates them when another window writes (e.g. a per-project
    // window marks an entry read, the main window reflects it immediately).
    const offInboxSync = installInboxCrossWindowSync();
    const offCollapseBehaviorSync = installSidebarCollapseBehaviorSync();
    const offData = product.terminals.onData((id) => {
      const ui = useUi.getState();
      const data = useData.getState();
      // find which project owns this session
      let owningProjectId: string | null = null;
      for (const pid of Object.keys(data.terminals)) {
        if (data.terminals[pid].some((t) => t.id === id)) {
          owningProjectId = pid;
          break;
        }
      }
      if (!owningProjectId) return;
      // `onData` fans out to every window. A scoped project window only shows
      // its one project, so it ignores other projects' output — otherwise each
      // open window would fire a redundant `git status` spawn per burst.
      const scoped = getScopedProjectId();
      if (scoped && owningProjectId !== scoped) return;
      const isActive =
        ui.selectedProjectId === owningProjectId &&
        ui.selectedTabId[owningProjectId] === id;
      if (!isActive) ui.markUnread(id);
      // Coalesce bursts of terminal output into a single git status refresh
      // so commits/pulls/branch swaps inside a tab show up promptly.
      scheduleGitRefresh(owningProjectId);
    });
    const onFocus = () => {
      recoverStaleModelCatalogs();
      useData.getState().refreshVisibleGitStatus();
    };
    window.addEventListener('focus', onFocus);
    // A window that stayed focused through sleep gets no focus event, so wake
    // and becoming visible again are recovery triggers too.
    const onVisibility = () => { if (document.visibilityState === 'visible') recoverStaleModelCatalogs(); };
    document.addEventListener('visibilitychange', onVisibility);
    const offWake = product.terminals.onWake(recoverModelCatalogsAfterWake);
    // Bridge native menu items (File / View / Help submenus) back to the
    // same store actions the in-renderer keyboard shortcuts use.
    const offMenu = product.app.onMenuEvent((event) => {
      const ui = useUi.getState();
      const data = useData.getState();
      const projectId = ui.selectedProjectId;
      switch (event) {
        case 'app:openSettings':
          ui.toggleSettings();
          return;
        case 'app:openHome':
          // Command Center "+": land on home, where a new agent starts.
          ui.setNav('home');
          return;
        case 'app:toggleInbox':
          ui.toggleInbox();
          return;
        case 'app:openPalette':
          ui.setPaletteOpen(true);
          return;
        case 'app:openShortcuts':
          ui.setShortcutsOpen(!ui.shortcutsOpen);
          return;
        case 'app:toggleProjectView':
          if (projectId) ui.toggleProjectView(projectId);
          return;
        case 'app:newClaudeTab':
          if (projectId) {
            const project = data.projects.find((p) => p.id === projectId);
            // One-click default: the project's pinned persona (on its
            // baseProfile) or the profile default. Shared resolver so the menu,
            // the "+" button, and ⌘T all agree.
            const launch = project
              ? projectDefaultLaunch(project, usePersonas.getState().personas)
              : { profile: 'claude' as const };
            data.createTerminal(projectId, launch.profile, 80, 24, {
              personaId: launch.personaId
            }).then((s) => {
              if (s) ui.selectTab(projectId, s.id);
            });
          }
          return;
        case 'app:reopenTab':
          if (projectId) {
            // Mirror ⌘⇧T: resume the newest detached session first, else
            // reopen the last closed tab.
            data.restoreLastDetached(projectId).then((restored) => {
              if (restored) return;
              data.reopenLastClosed(projectId).then((s) => {
                if (s) ui.selectTab(projectId, s.id);
              });
            });
          }
          return;
        case 'app:closeTab': {
          if (!projectId) return;
          const activeId = ui.selectedTabId[projectId];
          if (!activeId) return;
          const tab = (data.terminals[projectId] ?? []).find((t) => t.id === activeId);
          if (tab?.pinned) return;
          // ⌘W hides the active tab (does NOT kill the process): a live session
          // detaches to the background, an exited tombstone is dismissed.
          // Terminating is only via the tab's right-click → Archive (Delete for
          // a plain shell). ⌘⇧T reopens.
          if (tab && tab.status !== 'exited') {
            data.hideTerminal(activeId, projectId);
          } else {
            data.closeTerminal(activeId, projectId);
          }
          return;
        }
      }
    });
    const offFocusSession = product.app.onFocusSession((sessionId, projectId) => {
      const ui = useUi.getState();
      ui.enterProjectFocus(projectId);
      // restoreTerminal un-hides a headless session (e.g. a scheduled run)
      // AND selects it. selectTab alone silently no-ops for a headless id, so
      // the tray "focus session" click would otherwise focus nothing. Safe for
      // already-visible sessions too.
      void useData.getState().restoreTerminal(sessionId, projectId);
      // Open the live terminal: inspector overlay by default, or the session
      // page when Classic session view is on.
      inspectAgentSession(sessionId, projectId, navigateRef.current);
    });
    const offOpenThread = product.threads.onOpen(threadOpenListener(navigateRef));
    const offModelCatalogChanged = product.threads.onModelCatalogChanged(({ hostId, providerId }) => {
      refreshThreadProviderModelsFromPush(hostId, providerId);
    });
    // Plugin deep links: main pushes validated (pluginId, route, payload); subscribe
    // before the readiness ack below so a cold-start link is never sent to nobody.
    const offDeepLinks = installDeepLinkBridge();
    // Main may be waiting to deliver a cold-start menu-bar Thread open. Ack only
    // after this listener exists and its ProductHub WebSocket can receive it.
    void waitForProductWsOpen()
      .then(() => mounted ? product.app.rendererReady() : undefined)
      .catch(() => {});
    // Tray "Open Scheduler" / per-schedule "Show in Scheduler". With a task id
    // we jump to that schedule's scope and reveal the row; without one we land
    // on the overview (matching the plain menu item).
    const offOpenScheduler = product.app.onOpenScheduler((taskId) => {
      const ui = useUi.getState();
      if (taskId) ui.revealSchedule(taskId);
      else ui.setNav('scheduler');
    });
    // Menu-bar popover footer "Agents" — land on the global Agents board.
    const offOpenAgents = product.app.onOpenAgents(() => {
      useUi.getState().setNav('agents');
    });
    // A native loud-tier notification was clicked (Phase D) — resolve the
    // click destination via the shared resolver (default: the SPECIFIC Inbox
    // entry, not just the overview; an extension-targeted entry may redirect
    // elsewhere — see inboxNavigation.ts). Main only sends the id pair, so look
    // the full entry up from the already-loaded inbox store; if it's not
    // loaded yet (e.g. a fresh window), fall back to the plain project+nav
    // landing rather than dropping the click.
    const offFocusInboxEntry = product.app.onFocusInboxEntry((entryId, projectId) => {
      const entry = useInbox.getState().entries.find((e) => e.id === entryId);
      if (entry) {
        focusInboxEntry(entry);
        return;
      }
      const ui = useUi.getState();
      ui.selectProject(projectId);
      ui.setNav('inbox');
      useInboxRead.getState().markRead(entryId);
    });
    return () => {
      mounted = false;
      offShortcuts();
      offData();
      offMenu();
      offFocusSession();
      offOpenThread();
      offModelCatalogChanged();
      offOpenScheduler();
      offOpenAgents();
      offFocusInboxEntry();
      offDeepLinks();
      offInboxSync();
      offCollapseBehaviorSync();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      offWake();
    };
  }, [init]);

  // W1-4 trust inversion: react to shell commands a MAIN extension module issued
  // via `ctx.host.*`. toast/navigate/selectProject are ephemeral and applied
  // immediately; a `launch` (built-in immediate) or `launchParked` (durable
  // queue) routes into the pendingLaunches confirm surface. We DRAIN main's
  // durable park queue on mount AND on each launchParked nudge, so a launch
  // requested while this listener wasn't attached is picked up on the next
  // attach — never dropped (the orchestrator's fail-closed fold-in).
  useEffect(() => {
    const drainParked = () => {
      void product.modules
        .drainParkedLaunches()
        .then((parked) => useUi.getState().addPendingLaunches(parked))
        .catch(() => {});
    };
    const off = product.modules.onHostCommand((cmd) => {
      const p = (cmd.payload ?? {}) as Record<string, unknown>;
      switch (cmd.kind) {
        case 'toast':
          useUi
            .getState()
            .pushToast(String(p.message ?? ''), p.kind === 'error' ? 'error' : 'info');
          return;
        case 'navigate':
          if (typeof p.target === 'string' && p.target) useUi.getState().setNav(p.target);
          return;
        case 'selectProject':
          useUi.getState().selectProject((p.projectId as string | null) ?? null);
          return;
        case 'launch':
          // Built-in immediate: still surfaced for confirm (main never spawns).
          if (p.requestId && p.spec) {
            useUi.getState().addPendingLaunches([
              {
                requestId: String(p.requestId),
                moduleId: cmd.moduleId,
                spec: p.spec as PendingLaunch['spec'],
                parkedAt: new Date().toISOString()
              }
            ]);
          }
          return;
        case 'launchParked':
          // Durable: pull the full queue (this nudge only signals "something's
          // waiting"; the spec lives in main until drained).
          drainParked();
          return;
        case 'confirm': {
          // W1-5 main-reachable confirm. Render the SAME host dialog as a
          // renderer host.confirm and reply the human's answer back to main so
          // the requesting main module's Promise resolves.
          const requestId = p.requestId ? String(p.requestId) : '';
          const spec = (p.spec ?? {}) as Record<string, unknown>;
          if (!requestId) return;
          useUi.getState().pushHostDialog({
            id: hostDialogId(),
            moduleId: cmd.moduleId,
            kind: 'confirm',
            opts: {
              title: String(spec.title ?? ''),
              body: spec.body as string | undefined,
              confirmLabel: spec.confirmLabel as string | undefined,
              cancelLabel: spec.cancelLabel as string | undefined,
              danger: !!spec.danger
            },
            resolve: (answer) => void product.modules.replyHostDialog(requestId, answer)
          });
          return;
        }
        case 'alert': {
          // W1-5 main-reachable alert. Reply the picked action id (or null).
          const requestId = p.requestId ? String(p.requestId) : '';
          const spec = (p.spec ?? {}) as Record<string, unknown>;
          if (!requestId) return;
          useUi.getState().pushHostDialog({
            id: hostDialogId(),
            moduleId: cmd.moduleId,
            kind: 'alert',
            opts: {
              title: String(spec.title ?? ''),
              body: spec.body as string | undefined,
              kind: spec.kind === 'error' ? 'error' : 'info',
              actions: Array.isArray(spec.actions)
                ? (spec.actions as Array<{ id: string; label: string }>).map((a) => ({
                    id: String(a.id),
                    label: String(a.label)
                  }))
                : undefined
            },
            resolve: (answer) => void product.modules.replyHostDialog(requestId, answer)
          });
          return;
        }
      }
    });
    // Catch anything parked before this listener attached.
    drainParked();
    return () => {
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The shell is always nav + one full content track. Settings/Extensions
  // swap the left rail; a focused project keeps ProjectScopedNav so workspace
  // modes live in the side panel instead of a horizontal tab strip.
  const focusedProject = resolveFocusedProject(focusedProjectId, projects);
  const projectRailLocked =
    !!scopedProject || keepsProjectFocusRail(nav, focusedProjectId);
  const shellLayout = resolveShellLayout(nav, projectRailLocked);
  const titlebarProject = scopedProject ?? (projectRailLocked ? focusedProject : null);
  const { useProfileRail, enabled: profilesEnabled } = workModes;
  const desktopViewMenu = profilesEnabled && !isCompact ? <WorkModeMenu {...workModes} /> : undefined;
  // Settings, plugin management and project focus have their own working navigation.
  // A plugin's content page in the Extensions hub can itself be a view destination.
  const showViewRail = useProfileRail && !scopedProject && !(focusedProject && projectRailLocked)
    && (shellLayout.rail === 'primary' || !!route.pluginPanelPath || workModes.showSetup);
  const showTabs = !mobileNavigation.isCompact && (threadTabsEnabled || hasSetupPages || hasPluginTabs);
  usePersistedTabBucket(scopedProjectId, profilesEnabled ? workModes.profile.id : undefined, !showTabs);
  const desktopTitle = shellTitlebarLabel(titlebarProject?.name, projectRailLocked);
  const mobileTitles: Record<string, string> = { agents: 'Agents', inbox: 'Inbox', 'conversation-history': 'History', scheduler: 'Schedules', settings: 'Settings', suggestions: 'Next steps', followups: 'Follow-ups', goals: 'Goals', projects: titlebarProject?.name ?? 'Projects' };
  const titlebarLabel = mobileNavigation.isCompact
    ? (nav === 'extensions' ? (({ skills: 'Skills', mcp: 'MCP servers', marketplace: 'Browse plugins' } as Record<string, string>)[route.extensionsTab ?? ''] ?? 'Plugins') : mobileTitles[nav] ?? modules.find((module) => module.id === nav)?.title ?? desktopTitle)
    : desktopTitle;

  // Settings / Plugins show rail expanded; compact never gets rail (see helper).
  const { effectiveMode, railVariant, railClass, overlayCollapsed } = resolveSidebarShellState({
    isCompact: mobileNavigation.isCompact,
    sidebarMode: basicUi ? 'expanded' : sidebarMode,
    shellRail: showViewRail ? 'primary' : shellLayout.rail,
    sidebarCollapsed
  });

  return (
    <div
      className={`app-shell nav-${nav} shell-rail-${shellLayout.rail} ${sidebarCollapsed ? 'sidebar-is-collapsed' : ''} ${railClass} scoped-no-list ${
        updateBannerVisible ? 'has-update-banner' : ''
      }${!mobileNavigation.isCompact ? ' shell-inset' : ''}${basicUi ? ' basic-ui' : ''}${basicUnsupported ? ' basic-ui-has-unsupported-route' : ''}`}
      data-ui-mode={basicUi ? 'basic' : 'advanced'}
      data-mobile={mobileNavigation.isCompact}
      data-platform={shellChrome.platform}
      data-surface={shellChrome.surface}
      data-glass-mode={glassModeEnabled && shellChrome.surface === 'desktop' && shellChrome.platform === 'macos'}
      data-fullscreen={shellChrome.isFullScreen}
      data-traffic-lights={shellChrome.reserveMacosTrafficLights}
      data-windows-caption={shellChrome.reserveWindowsCaptionButtons}
    >
      <div className="titlebar">
        {basicUi && <BasicShellHeading compact={mobileNavigation.isCompact} collapsed={sidebarCollapsed}
          onToggleNavigation={mobileNavigation.isCompact
            ? () => mobileNavigation.setDrawerOpen(!mobileNavigation.drawerOpen)
            : () => setBasicSidebarCollapsed(value => !value)} />}
        {basicUi && desktopViewMenu}
        {mobileNavigation.isCompact && <MobileSettingsBack hidden={mobileNavigation.drawerOpen} />}
        {/* Keep portal targets mounted while independent viewport subscribers update. */}
        <div id={MOBILE_THREAD_TITLE_ID} className="mobile-thread-title-slot" />
        {showTabs ? (
          <ApplicationTabs
            includeThreads={threadTabsEnabled}
            pluginPagesOnly={basicUi}
            project={titlebarProject}
            profileHome={basicUi ? resolveBasicHome(workModes.destinations, workModes.profile.basicHome)?.href ?? APP_ROOT_ROUTE_PATH
              : profilesEnabled ? workModes.home : undefined}
            profileId={profilesEnabled ? workModes.profile.id : undefined}
            leading={basicUi ? undefined : desktopViewMenu}
          />
        ) : (<>
          {!basicUi && desktopViewMenu}
          <ShellTitlebarTitle
            project={titlebarProject}
            label={titlebarLabel}
            compact={mobileNavigation.isCompact}
          />
        </>)}
        {!mobileNavigation.isCompact && <TitlebarControls basic={basicUi} currentPageAvailable={basicPageAvailable} unread={unreadNotifications}
          notificationsOpen={notificationsOpen}
          discoveryEnabled={projectsLoaded && !onboardingActive && !isScopedWindow()} />}
        <div id={MOBILE_THREAD_CONTROLS_ID} className="mobile-thread-controls-slot" />
        <div id={MOBILE_THREAD_ACTIONS_ID} className="mobile-thread-actions-slot" />
      </div>
      {/* Full-width update banner, in its own grid row below the titlebar (the
          `has-update-banner` class above adds that row). Renders null when no
          newer release / dismissed, so it costs nothing when up to date. */}
      <UpdateBanner />
      {/* A dedicated project window stays hard-scoped. Opening a project in the
          main window swaps the global rail for ProjectScopedNav so Agents /
          Terminals / Scheduler / … live in the side panel, with Back returning
          to the cross-project home. */}
      <OpenPluginLauncher.Provider value={(opener, visibleHrefs) => {
        mobileNavigation.setDrawerOpen(false);
        setPluginLauncher({ opener, visibleHrefs });
      }}>
      <MobileNavDrawer
        enabled={mobileNavigation.isCompact}
        open={!sidebarCollapsed}
        onClose={() => mobileNavigation.setDrawerOpen(false)}
        shortcuts={<>
          <MobileInterfaceView currentPageAvailable={basicPageAvailable} onChange={() => mobileNavigation.setDrawerOpen(false)} />
          {!basicUi && <>
            <button type="button" className="mobile-nav-notifications" onClick={() => {
              mobileNavigation.setDrawerOpen(false);
              useUi.getState().toggleNotificationsDrawer();
            }} aria-label={unreadNotifications > 0 ? `Notifications — ${unreadNotifications} unread` : 'Notifications'}>
              <Bell size={18} aria-hidden="true" /> Notifications
              {unreadNotifications > 0 && <span className="nav-badge" aria-hidden="true">{unreadNotifications > 99 ? '99+' : unreadNotifications}</span>}
            </button>
            <HelpToggle />
            <button type="button" className="mobile-nav-notifications" data-testid="mobile-help-videos" onClick={() => {
              mobileNavigation.setDrawerOpen(false);
              useHelpVideos.getState().open();
            }}>
              <PlayCircle size={18} aria-hidden="true" /> Videos
            </button>
          </>}
        </>}
        headerStart={!basicUi && nav === 'settings' ? <MobileSettingsBack onNavigate={() => mobileNavigation.setDrawerOpen(false)} />
          : profilesEnabled && isCompact ? <WorkModeMenu {...workModes} onNavigate={() => mobileNavigation.setDrawerOpen(false)} /> : undefined}
      >
      {basicUi ? <BasicConversationSidebar views={profilesEnabled ? workModes : undefined} compact={isCompact}
        hidden={sidebarCollapsed} reveal={() => setBasicSidebarCollapsed(false)} onNavigate={() => mobileNavigation.setDrawerOpen(false)} /> : <>
      <MobileAgentNavigation
        enabled={mobileNavigation.isCompact && !showViewRail && shellLayout.rail === 'primary'}
        projectId={scopedProject?.id}
      >
      {sidebarCollapsed ? null : scopedProject ? (
        <ProjectScopedNav project={scopedProject} variant="window" railVariant={railVariant} />
      ) : showViewRail ? (
        <WorkModeSidebar shell={workModes} railVariant={railVariant} />
      ) : focusedProject && keepsProjectFocusRail(nav, focusedProjectId) ? (
        <ProjectScopedNav
          project={focusedProject}
          variant="focus"
          railVariant={railVariant}
        />
      ) : shellLayout.rail === 'settings' ? (
        <SettingsPane />
      ) : shellLayout.rail === 'extensions' ? (
        <ExtensionsPane />
      ) : (
        <Sidebar railVariant={railVariant} profileBots={profileBotSection(workModes)}
          viewProfileId={profilesEnabled ? workModes.profile.id : undefined} />
      )}
      </MobileAgentNavigation>
      </>}
      </MobileNavDrawer>
      </OpenPluginLauncher.Provider>
      {pluginLauncher && <PluginLauncher {...pluginLauncher}
        visibleHrefs={profilesEnabled && (basicUi || !projectRailLocked)
          ? workModes.destinations.flatMap(row => (
            (basicUi ? isBasicShortcut(row) : row.available && row.visible) && row.href ? [row.href] : []
          ))
          : pluginLauncher.visibleHrefs}
        projectId={(scopedProject ?? focusedProject ?? projects.find(project => project.id === selectedProjectId))?.id}
        onClose={() => setPluginLauncher(undefined)}
        onOpen={entry => {
          setPluginLauncher(undefined);
          const tabs = useApplicationTabs.getState();
          if (launchedPluginPage && pluginPathMatches(entry.href, location.pathname)
            && tabs.open.some(tab => tab.kind === 'plugin-page' && tab.href === entry.href)) return;
          tabs.openTab({
            kind: 'plugin-page', href: entry.href, title: entry.title, icon: entry.icon,
          });
          void navigate(entry.href, { state: { viewProfileId: profilesEnabled ? workModes.profile.id : undefined } });
        }} />}
      <MobileShellReporter unread={unreadInbox} />
      {/* Panels remain direct children so the collapsed grid and sheet styles still apply.
          Keep them mounted while editing to preserve their content and native browser tabs. */}
      <main className="shell-main" hidden={editingView} inert={basicUnsupported || editingView || (mobileNavigation.isCompact && mobileNavigation.drawerOpen)}>
        <HashNavigationScroll />
        <ProfileBinding.Provider value={profilesEnabled ? workModes.binding : undefined}>
          <AppRoutes suggestionsEnabled={suggestionsEnabled} profileSetup={workModes.showSetup ? <ProfileSetup shell={workModes} /> : undefined} />
        </ProfileBinding.Provider>
      </main>
      {editingView && <div className="profile-editor-main" role="main" inert={mobileNavigation.isCompact && mobileNavigation.drawerOpen}>
        <WorkModeEditor {...workModes} />
      </div>}
      {basicUnsupported && <BasicUnsupportedDestination />}
      {/* The global Agents sidebar can open the shared launcher while no project
          workspace is mounted. Keep one host here for every non-project route;
          Workspace continues to own project-scoped launches — but only while
          that slot is shown, so a CSS-hidden workspace cannot portal a second
          dialog on top of this one. */}
      {launcherOpen && (nav !== 'projects' || !focusedProjectId || splitWorkspaceShowing) && (
        <GlobalAgentLauncher
          open
          project={focusedProject}
          onClose={() => useUi.getState().setLauncherOpen(false)}
          onLaunched={(session, projectId) => stayOnAgentsBoard(session, projectId, navigate)}
        />
      )}
      {!basicUi && <SidebarTriggerOverlay
        collapsed={overlayCollapsed}
        // Display the mode actually rendered (Settings/Plugins show rail expanded);
        // the click still cycles from the stored mode.
        mode={effectiveMode}
        onToggle={mobileNavigation.isCompact
          ? () => mobileNavigation.setDrawerOpen(!mobileNavigation.drawerOpen)
          : undefined}
      />}
      {/* Headless, always-mounted module backgrounds. Runtime activation results
          retain valid background components, which mount here outside nav-conditional
          views so long-lived work keeps running when a panel is not selected. */}
      <ModuleBackgroundHost />
      <PluginContentScriptsHost />
      <PluginThemesHost />
      <CommandPaletteHost />
      <ProjectAppearanceMenuHost />
      <QuickOpenHost />
      <ResumePickerHost />
      <SearchPanelHost />
      <ShortcutsHelpHost />
      <AgentModalHost />
      <ThreadModalHost />
      <SessionMoveDialog />
      <BotReplyNotifications.Provider value={replyNotifications}><QuickAccessDrawers /></BotReplyNotifications.Provider>
      <HostInstallDrawer />
      <OnboardingHost />
      {!onboardingActive && <WalkthroughHost />}
      {!onboardingActive && <SetupChecklistHost />}
      {!onboardingActive && <WhatsNewModal />}
      <HelpVideoLibrary />
      <PendingLaunches />
      <HostDialogs />
      <Toaster />
      <ExtensionConsent />
      {!onboardingActive && !isScopedWindow() && <SponsorNudge />}
    </div>
  );
}

function CommandPaletteHost() {
  const open = useUi((s) => s.paletteOpen);
  const close = () => useUi.getState().setPaletteOpen(false);
  if (!open) return null;
  return <CommandPalette onClose={close} />;
}

function QuickOpenHost() {
  const open = useUi((s) => s.quickOpenOpen);
  const selectedProjectId = useUi((s) => s.selectedProjectId);
  const projects = useData((s) => s.projects);
  const close = () => useUi.getState().setQuickOpenOpen(false);
  if (!open) return null;
  const project = projects.find((p) => p.id === selectedProjectId);
  if (!project) return null;
  return <QuickOpen project={project} onClose={close} />;
}

function ResumePickerHost() {
  const open = useUi((s) => s.resumeOpen);
  const selectedProjectId = useUi((s) => s.selectedProjectId);
  const projects = useData((s) => s.projects);
  const close = () => useUi.getState().setResumeOpen(false);
  if (!open) return null;
  const project = projects.find((p) => p.id === selectedProjectId);
  if (!project) return null;
  return <ResumePicker project={project} onClose={close} />;
}

function SearchPanelHost() {
  const open = useUi((s) => s.searchOpen);
  const selectedProjectId = useUi((s) => s.selectedProjectId);
  const projects = useData((s) => s.projects);
  const close = () => useUi.getState().setSearchOpen(false);
  if (!open) return null;
  const project = projects.find((p) => p.id === selectedProjectId);
  if (!project) return null;
  return <SearchPanel project={project} onClose={close} />;
}

function WalkthroughHost() {
  const open = useUi((s) => s.walkthroughOpen);
  // Closing the walkthrough (finished OR skipped) marks it done so it never
  // auto-opens again. Persisted to AppConfig; failure is non-fatal — at worst
  // it shows once more next launch.
  const close = () => {
    useUi.getState().setWalkthroughOpen(false);
    product.config.set({ walkthroughCompleted: true }).catch(() => {});
  };
  if (!open) return null;
  return <Walkthrough onClose={close} />;
}

function ShortcutsHelpHost() {
  const open = useUi((s) => s.shortcutsOpen);
  const ctrlVPasteEnabled = useData((s) => s.terminalCtrlVPasteEnabled);
  const close = () => useUi.getState().setShortcutsOpen(false);
  if (!open) return null;
  return <ShortcutsHelp onClose={close} ctrlVPasteEnabled={ctrlVPasteEnabled} />;
}
