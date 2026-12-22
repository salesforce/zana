import { apiJson } from '../../lib/fetch-with-app-surface.js';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import type { PluginViewProfileBinding } from '@zana-ai/zcc-plugin-sdk';
import { copyViewLayout, includesViewProvider, settingsForViewProvider } from '../../lib/compose-view-layout.js';
import { legacyPluginSettingsRoute, getPluginPanelRoutePath, getRootRoutePath } from '../../lib/route-paths.js';
import { isBasicShortcut, isBasicViewPage, resolveBasicHome } from '../../lib/basic-view-page.js';
import { basicSidebarPluginSections, orderBasicSidebarItems } from '../../lib/basic-sidebar-layout.js';
import { isBasicUiRouteSupported, isBootLanding, markBootLanding } from '../../lib/basic-ui.js';
import { useData, useUi } from '../../store.js';
import { useLocation, useNavigate } from 'react-router-dom';
import { useMergedModules } from '../../modules/index.js';
import { listNavPanels, subscribePluginSlots } from '../../plugins/plugin-slots.js';
import { pluginWorkModes, workModeAt } from '../../lib/work-mode.js';
import { desktopProfileHost, syncDesktopProfiles } from '../../lib/desktop-profile-sync.js';
import { botRef, botRefKey, resolveProfileBotPins, useProfileBotDirectory } from '../../lib/profile-bots.js';
import { layoutDestinations, profileDestinations, profileHome, unavailableDestination } from '../../lib/profile-destinations.js';
import {
  DEFAULT_VIEW, OPEN_PROFILE_EVENT, PROFILE_SETUP, currentWindowProfile, deleteViewProfile, hasLegacyWindowProfile, hasSavedProfile, hiddenViewIds,
  isLocalProfilePath, profileCatalogue, profileLocation, readDefaultProfile, rememberProfileLocation,
  rememberWindowProfile, saveViewProfile, subscribeViewProfiles, type ViewProfile
} from '../../lib/view-profiles.js';

export function useWorkModes(displayProfiles: boolean, providersReady: boolean, basic = false, launchedPage = false) {
  const host = desktopProfileHost();
  const [hydrated, setHydrated] = useState(!host);
  const enabled = displayProfiles && hydrated;
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const botDirectory = useProfileBotDirectory(enabled);
  const modules = useMergedModules();
  const modes = useMemo(() => pluginWorkModes(panels), [panels]);
  const [revision, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => displayProfiles ? subscribeViewProfiles(refresh) : undefined, [displayProfiles]);
  const profiles = useMemo(() => displayProfiles ? profileCatalogue(modes) : [DEFAULT_VIEW], [displayProfiles, modes, revision]);
  const hiddenProfiles = useMemo(() => displayProfiles ? hiddenViewIds() : new Set<string>(), [displayProfiles, revision]);
  const [requested, setRequested] = useState(currentWindowProfile);
  const [editSession, setEditSession] = useState<{
    kind: 'manage' | 'customize' | 'duplicate' | 'pins';
    locationKey: string;
    activeId: string;
    targetId?: string;
  }>();
  const managerNavigation = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!displayProfiles) {
      setEditSession(undefined);
      setHydrated(!host);
      return;
    }
    if (!host) return;
    return syncDesktopProfiles(host, () => {
      setRequested(currentWindowProfile()); setHydrated(true);
    }, () => useUi.getState().pushToast('Could not sync view settings with this desktop.', 'error'));
  }, [host, displayProfiles]);
  const location = useLocation();
  const navigate = useNavigate();
  const historyEntries = useRef(new Map<string, string>());
  const upgradingWindow = useRef(hasLegacyWindowProfile());
  const owner = workModeAt(location.pathname, modes);
  const historyId: unknown = location.state?.viewProfileId ?? historyEntries.current.get(location.key);
  const historical = profiles.find(row => row.id === historyId);
  const desired = historical ?? profiles.find(row => row.id === requested);
  const activeProfile = upgradingWindow.current ? profiles.find(row => row.id === DEFAULT_VIEW.id)! :
    (owner && !launchedPage && !historical && (!desired || !includesViewProvider(desired, owner.key))
    ? profiles.find(row => row.id === owner.key) : desired) ?? profiles[0]!;
  const session = editSession?.locationKey === location.key && editSession.activeId === activeProfile.id
    ? editSession : undefined;
  const targetProfile = profiles.find(row => row.id === session?.targetId);
  const returningToManager = managerNavigation.current !== undefined && location.state?.viewManager === managerNavigation.current;
  const editor = returningToManager || (session?.targetId && !targetProfile) ? 'manage' : session?.kind;
  const editorProfile = targetProfile ?? activeProfile;
  const fromManager = !!targetProfile;

  function setEditor(kind?: NonNullable<typeof editSession>['kind'], targetId?: string) {
    setEditSession(kind && { kind, locationKey: location.key, activeId: activeProfile.id, targetId });
  }
  function closeEditor() {
    setEditor(fromManager ? 'manage' : undefined);
  }
  useEffect(() => {
    if (!enabled) {
      managerNavigation.current = undefined;
      return;
    }
    if (returningToManager) {
      managerNavigation.current = undefined;
      setEditSession({ kind: 'manage', locationKey: location.key, activeId: activeProfile.id });
    } else if (editSession && !session) {
      setEditSession(undefined);
    }
  }, [activeProfile.id, editSession, enabled, location.key, returningToManager, session]);
  const mode = modes.find(row => row.key === activeProfile.provider);
  const suggestions = useData(state => state.suggestionsEnabled);
  const followUps = useData(state => state.followUpsEnabled);
  const nativeOrder = useUi(state => state.sidebarNavOrder);
  const nativeHidden = useUi(state => state.sidebarNavHidden);
  const rowsFor = useCallback((profile: ViewProfile) => profileDestinations(profile,
    modes.find(row => row.key === profile.provider), panels, modules, {
      suggestions, followUps, nativeOrder, nativeHidden: profile === DEFAULT_VIEW ? nativeHidden : undefined,
    }), [modes, panels, modules, suggestions, followUps, nativeOrder, nativeHidden]);
  useEffect(() => {
    if (!enabled || !host || !providersReady) return;
    const controller = new AbortController();
    const publish = () => {
      const views = profiles.slice(0, 128).map(profile => {
        const { id, ...layout } = profile;
        try { return { id, layout: { ...layout, destinations: layoutDestinations(rowsFor(profile), layout.home) } }; }
        catch { return { id, layout }; }
      });
      void apiJson('/views/catalogue', { method: 'POST', body: JSON.stringify({ views }), signal: controller.signal }).catch(() => {});
    };
    const timer = window.setTimeout(publish, 150);
    window.addEventListener('focus', publish);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener('focus', publish);
    };
  }, [enabled, host, providersReady, profiles, rowsFor]);
  const destinations = useMemo(() => rowsFor(activeProfile), [activeProfile, rowsFor]);
  const editorDestinations = useMemo(() => rowsFor(editorProfile), [editorProfile, rowsFor]);
  const knownRoots = useRef(new Map<string, string>());
  useEffect(() => {
    for (const item of modes) knownRoots.current.set(item.key, item.href);
  }, [modes]);
  // A plugin can unload while its page is open, including when its registered path differs from its id.
  const missingContributor = !owner && location.pathname.startsWith('/plugins/') && destinations.find(row => {
    if (row.available || !row.visible) return false;
    const key = /^(?:mode:|section:|panel:)([\w-]+\/[\w-]+)(?:\/|$)/.exec(row.id)?.[1];
    if (!key) return false;
    const [pluginId, path] = key.split('/');
    const root = knownRoots.current.get(key) ?? getPluginPanelRoutePath({ pluginId: pluginId!, path: path! });
    return location.pathname === root || location.pathname.startsWith(root + '/');
  });
  const href = location.pathname + location.search + location.hash;
  const missingId = location.pathname === '/extensions/plugins' && new URLSearchParams(location.search).get('profileDestination');
  const missingDestination = missingId ? destinations.find(row => row.id === missingId) : undefined;

  const homeOf = useCallback((profile: ViewProfile) => profileHome(profile, rowsFor(profile)), [rowsFor]);
  const select = useCallback((profile: ViewProfile, route?: string, returnToManager = false) => {
    let target: string;
    if (basic) {
      const rows = rowsFor(profile);
      target = resolveBasicHome(rows, profile.basicHome)?.href
        ?? orderBasicSidebarItems(rows.filter(isBasicShortcut), profile.basicSidebarOrder)[0]?.href ?? getRootRoutePath();
      if (route && isLocalProfilePath(route)) {
        const url = new URL(route, window.location.origin);
        if (isBasicUiRouteSupported(url.pathname) || isBasicViewPage(url.pathname, url.search, { enabled: true, destinations: rows })) target = route;
      }
    } else {
      target = route ?? profileLocation(profile.id) ?? homeOf(profile);
      if (!isLocalProfilePath(target)) target = homeOf(profile);
      const pathname = target.split(/[?#]/)[0]!;
      const priorOwner = workModeAt(pathname, modes);
      if (priorOwner && !includesViewProvider(profile, priorOwner.key)) target = homeOf(profile);
      if (!route && !priorOwner && pathname.startsWith('/plugins/')) {
        const installed = panels.some(panel => {
          const root = getPluginPanelRoutePath({ pluginId: panel.pluginId, path: panel.path ?? panel.id });
          return pathname === root || pathname.startsWith(root + '/');
        });
        if (!installed && !modules.some(module => module.panel && pathname === getPluginPanelRoutePath({ pluginId: module.id, path: 'panel' }))) target = homeOf(profile);
      }
    }
    // Consumers outside this React tree may read the window's selection before providers finish loading.
    // The renderer reads the new selection from the navigation entry once it commits.
    const viewManager = returnToManager ? crypto.randomUUID() : undefined;
    managerNavigation.current = viewManager;
    rememberWindowProfile(profile.id);
    void navigate(target, { state: { viewProfileId: profile.id, viewManager } });
  }, [navigate, modes, homeOf, panels, modules, basic, rowsFor]);

  // Opening Basic at its home entry honors the View's cockpit.
  // Once there, New Chat and direct links keep their normal navigation.
  const enteredBasic = useRef(false);
  const boot = useRef(true);
  useEffect(() => {
    if (!enabled || legacyPluginSettingsRoute(location)) return;
    if (!providersReady) {
      if (historical && requested !== historical.id && !upgradingWindow.current) setRequested(historical.id);
      // A partial catalogue can confirm a registered Home but cannot establish
      // that a saved View or deep link is missing. Keep selection and history
      // intact until the last provider settles, including on startup retries.
      if (!boot.current || upgradingWindow.current || !desired || desired !== activeProfile
        || historyId || launchedPage || location.pathname !== getRootRoutePath()) return;
      if (!basic && (activeProfile === DEFAULT_VIEW || location.search || location.hash)) return;
      const home = basic ? resolveBasicHome(destinations, activeProfile.basicHome)
        : destinations.find(row => row.id === activeProfile.home);
      const saved = basic ? undefined : profileLocation(activeProfile.id);
      if (!home?.available || !home.href?.startsWith('/plugins/') || (saved && saved !== home.href)) return;
      boot.current = false;
      if (basic) enteredBasic.current = true;
      else markBootLanding(home.href.split(/[?#]/)[0]);
      void navigate(home.href, { replace: true, state: { viewProfileId: activeProfile.id } });
      return;
    }
    if (upgradingWindow.current) {
      upgradingWindow.current = false;
      boot.current = false;
      rememberWindowProfile(DEFAULT_VIEW.id);
      setRequested(DEFAULT_VIEW.id);
      void navigate(href, { replace: true, state: { ...location.state, viewProfileId: DEFAULT_VIEW.id } });
      return;
    }
    if (basic && isBootLanding(location.pathname) && !isBasicUiRouteSupported(location.pathname)) {
      // First-run setup chose Basic after the boot redirect left the root; Basic has no page for that landing.
      markBootLanding(undefined);
      void navigate(getRootRoutePath(), { replace: true, state: { viewProfileId: activeProfile.id } });
      return;
    }
    if (!basic) enteredBasic.current = false;
    else if (providersReady && !enteredBasic.current) {
      const first = resolveBasicHome(destinations, activeProfile.basicHome);
      if (location.pathname === getRootRoutePath()) {
        if (first?.href) {
          void navigate(first.href, { replace: true, state: { viewProfileId: activeProfile.id } });
          return;
        }
      } else if (launchedPage || isBasicUiRouteSupported(location.pathname) || isBasicViewPage(location.pathname, location.search, { enabled, destinations })) {
        enteredBasic.current = true;
      }
    }
    if (!launchedPage && historical && historical.id !== DEFAULT_VIEW.id && owner && !includesViewProvider(historical, owner.key)) {
      void navigate(homeOf(historical), { replace: true, state: { viewProfileId: historical.id } });
      return;
    }
    const [pluginId, panelId] = activeProfile.provider.split('/');
    const primaryPath = knownRoots.current.get(activeProfile.provider) ?? (panelId && getPluginPanelRoutePath({ pluginId: pluginId!, path: panelId }));
    if (!mode && providersReady && primaryPath && !owner
      && (location.pathname === primaryPath || location.pathname.startsWith(primaryPath + '/'))) {
      void navigate(PROFILE_SETUP, { replace: true, state: { viewProfileId: activeProfile.id } });
      return;
    }
    if (missingContributor) {
      void navigate(unavailableDestination(missingContributor.id), { replace: true, state: { viewProfileId: activeProfile.id } });
      return;
    }
    if (missingDestination?.available) {
      const restored = missingDestination.href ?? missingDestination.owner?.href ?? homeOf(activeProfile);
      void navigate(restored, { replace: true, state: { viewProfileId: activeProfile.id } });
      return;
    }
    if (href === PROFILE_SETUP && homeOf(activeProfile) !== PROFILE_SETUP) {
      boot.current = false;
      void navigate(homeOf(activeProfile), { replace: true, state: { viewProfileId: activeProfile.id } });
      return;
    }
    if (boot.current) {
      boot.current = false;
      if (!basic && activeProfile !== DEFAULT_VIEW && location.pathname === '/' && !location.search && !location.hash && !historyId) {
        const target = profileLocation(activeProfile.id) ?? homeOf(activeProfile);
        if (target !== href) {
          markBootLanding(target.split(/[?#]/)[0]);
          void navigate(target, { replace: true, state: { viewProfileId: activeProfile.id } });
          return;
        }
      }
    }
    // Native pushState calls can share the fallback React Router key.
    if (location.key !== 'default') {
      historyEntries.current.set(location.key, activeProfile.id);
      if (historyEntries.current.size > 128) historyEntries.current.delete(historyEntries.current.keys().next().value!);
    }
    if (requested !== activeProfile.id) setRequested(activeProfile.id);
    rememberWindowProfile(activeProfile.id);
    if (!basic && !launchedPage && href !== PROFILE_SETUP && !missingDestination) rememberProfileLocation(activeProfile.id, href);
  }, [basic, activeProfile, desired, destinations, historical, mode, owner, missingContributor, missingDestination, enabled, providersReady, launchedPage, location, href, historyId, homeOf, navigate, requested]);

  useEffect(() => {
    if (!enabled) return;
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: unknown; href?: unknown }>).detail;
      // An install may synchronously request activation before the registration rerender.
      const target = detail && profileCatalogue(modes).find(row => row.id === detail.id);
      if (target) { event.preventDefault(); select(target, isLocalProfilePath(detail.href) ? detail.href : undefined); }
    };
    window.addEventListener(OPEN_PROFILE_EVENT, open);
    return () => window.removeEventListener(OPEN_PROFILE_EVENT, open);
  }, [enabled, modes, select]);
  const pinnedBots = useMemo(() => {
    const available = new Map(botDirectory.bots.map(bot => [botRefKey(botRef(bot)), bot]));
    return resolveProfileBotPins(activeProfile, botDirectory).flatMap(ref => {
      const bot = available.get(botRefKey(ref));
      return bot ? [{ ...ref, name: bot.name, projectId: bot.projectId, recordKinds: bot.recordKinds }] : [];
    });
  }, [activeProfile, botDirectory]);
  const bindings = useMemo(() => {
    const result = new Map<string, PluginViewProfileBinding>();
    for (const provider of new Set([activeProfile.provider, ...modes.map(item => item.key)])) {
      const settings = settingsForViewProvider(activeProfile, provider);
      const registration = modes.find(item => item.key === provider)?.panel.experimental_workMode;
      result.set(provider, {
        id: activeProfile.id, pinnedBots, connectionId: settings.connectionId,
        showContext: (settings.showContext ?? true) && registration?.supportsRecordContext !== false,
        setConnection(connectionId) {
          // Two sections may change their connections before React renders either update.
          const latest = profileCatalogue(modes).find(profile => profile.id === activeProfile.id);
          if (!latest || settingsForViewProvider(latest, provider).connectionId === connectionId) return;
          if (latest.provider === provider) saveViewProfile({ ...latest, connectionId });
          else saveViewProfile({ ...latest, providerSettings: { ...latest.providerSettings,
            [provider]: { ...latest.providerSettings?.[provider], connectionId } } });
        },
      });
    }
    return result;
  }, [activeProfile, pinnedBots, modes]);
  const bindingFor = (provider: string) => bindings.get(provider)!;
  const binding = useMemo(() => ({
    provider: activeProfile.provider, binding: bindings.get(activeProfile.provider)!,
    destinationsFor: rowsFor,
    contributors: new Map([...bindings].filter(([key]) => includesViewProvider(activeProfile, key) || (launchedPage && key === owner?.key))),
  }), [activeProfile, bindings, launchedPage, owner, rowsFor]);
  const layoutSources = profiles.filter(profile => profile.id !== editorProfile.id);
  function copyLayout(sourceId: string) {
    const source = profiles.find(profile => profile.id === sourceId);
    if (!source) throw new Error('This view is no longer available.');
    return copyViewLayout(source, editorProfile, rowsFor, botDirectory);
  }
  function removedCurrentPage(nextRows: ReturnType<typeof rowsFor>) {
    const href = location.pathname + location.search;
    const currentIds = destinations.filter(row => row.visible && row.href === href).map(row => row.id);
    return currentIds.length > 0 && !nextRows.some(row => row.visible && currentIds.includes(row.id));
  }
  const useProfileRail = enabled && (activeProfile.provider !== DEFAULT_VIEW.provider || activeProfile.id !== DEFAULT_VIEW.id || hasSavedProfile(activeProfile.id));
  return {
    enabled, basic, modes, mode, profiles, hiddenProfiles, profile: activeProfile, destinations, botDirectory, binding, bindingFor, copyLayout, layoutSources, select, editor, setEditor, closeEditor, editorProfile, editorDestinations, fromManager,
    basicSections: basicSidebarPluginSections(panels).filter(({ panel }) =>
      !useProfileRail || !!panel.experimental_profileBots && destinations.some(row => row.section === 'bots' && row.visible)),
    saveSidebar(next: ViewProfile) {
      saveViewProfile(next);
      const after = rowsFor(next);
      if (removedCurrentPage(after)) select(next, profileHome(next, after));
    },
    saveBasicSidebarOrder(order: string[]) {
      const latest = profileCatalogue(modes).find(profile => profile.id === activeProfile.id);
      if (!latest) return;
      try {
        const destinations = latest === DEFAULT_VIEW ? layoutDestinations(rowsFor(latest), latest.home) : latest.destinations;
        saveViewProfile({ ...latest, destinations, basicSidebarOrder: order });
      } catch {
        useUi.getState().pushToast('Could not save the Basic sidebar order.', 'error');
      }
    },
    defaultId: readDefaultProfile(), home: profileHome(activeProfile, destinations),
    useProfileRail,
    missingDestination, missingContributor,
    showSetup: enabled && (Boolean(missingDestination) || activeProfile.provider !== DEFAULT_VIEW.provider && href === PROFILE_SETUP),
    edit(value: ViewProfile, makeDefault: boolean) {
      const duplicate = editor === 'duplicate';
      const next = duplicate ? { ...value, id: 'local-' + crypto.randomUUID(), source: undefined } : value;
      saveViewProfile(next, makeDefault);
      closeEditor();
      if (fromManager && (duplicate || next.id !== activeProfile.id)) return;
      const navigateAfterEdit = (profile: ViewProfile, route?: string) => select(profile, route, fromManager);
      const before = { enabled, destinations };
      const after = { enabled, destinations: rowsFor(next) };
      if (duplicate) {
        navigateAfterEdit(next, basic ? undefined : homeOf(next));
      } else if (basic && next.basicHome && next.basicHome !== activeProfile.basicHome) {
        navigateAfterEdit(next);
      } else if (basic && isBasicViewPage(location.pathname, location.search, before)
        && !isBasicViewPage(location.pathname, location.search, after)) {
        navigateAfterEdit(next, getRootRoutePath());
      } else if (!basic && (removedCurrentPage(after.destinations) || next.home !== activeProfile.home || (owner && !includesViewProvider(next, owner.key)))) {
        navigateAfterEdit(next, homeOf(next));
      } else if (owner && settingsForViewProvider(next, owner.key).connectionId !== settingsForViewProvider(activeProfile, owner.key).connectionId) {
        // A record URL may embed the previous connection. Re-open the matching page in the new one.
        const prior = destinations.find(row => row.owner?.key === owner.key && row.href === location.pathname);
        const pages = rowsFor(next).filter(row => row.owner?.key === owner.key && row.visible && row.href && row.available);
        navigateAfterEdit(next, pages.find(row => row.id === prior?.id)?.href ?? pages[0]?.href ?? homeOf(next));
      }
    },
    remove(id = activeProfile.id) {
      deleteViewProfile(id);
      if (id === activeProfile.id) {
        const keepManaging = editor === 'manage' || fromManager;
        if (!keepManaging) setEditor(undefined);
        select(profiles.find(row => row.id === DEFAULT_VIEW.id)!, undefined, keepManaging);
      }
    }
  };
}
export type ProfileShell = ReturnType<typeof useWorkModes>;
