import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { MAX_PROFILE_BOT_PINS } from '@zana-ai/zcc-domain';
import type { PluginSidebarSectionProps, PluginViewProfileBinding } from '@zana-ai/zcc-plugin-sdk';
import { copyViewLayout, includesViewProvider, settingsForViewProvider } from '../../lib/compose-view-layout.js';
import { getPluginPanelRoutePath, getRootRoutePath } from '../../lib/route-paths.js';
import { isBasicShortcut, isBasicViewPage } from '../../lib/basic-view-page.js';
import { isBasicUiRouteSupported } from '../../lib/basic-ui.js';
import { useData, useUi } from '../../store.js';
import { useLocation, useNavigate } from 'react-router-dom';
import { useMergedModules } from '../../modules/index.js';
import { listNavPanels, subscribePluginSlots } from '../../plugins/plugin-slots.js';
import { pluginWorkModes, workModeAt } from '../../lib/work-mode.js';
import { desktopProfileHost, syncDesktopProfiles } from '../../lib/desktop-profile-sync.js';
import { botRef, botRefKey, resolveProfileBotPins, useProfileBotDirectory } from '../../lib/profile-bots.js';
import { profileDestinations, profileHome, unavailableDestination, usesNativeEngineeringLayout } from '../../lib/profile-destinations.js';
import {
  ENGINEERING, OPEN_PROFILE_EVENT, PROFILE_SETUP, currentWindowProfile, deleteViewProfile,
  isLocalProfilePath, profileCatalogue, profileLocation, readDefaultProfile, rememberProfileLocation,
  rememberWindowProfile, saveViewProfile, subscribeViewProfiles, type ViewProfile
} from '../../lib/view-profiles.js';

type ViewEditorKind = 'customize' | 'duplicate' | 'pins';

export function useWorkModes(displayProfiles: boolean, providersReady: boolean, basic = false) {
  const host = desktopProfileHost();
  const [hydrated, setHydrated] = useState(!host);
  const enabled = displayProfiles && hydrated;
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const botDirectory = useProfileBotDirectory(enabled);
  const modules = useMergedModules();
  const modes = useMemo(() => pluginWorkModes(panels), [panels]);
  const [revision, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => displayProfiles ? subscribeViewProfiles(refresh) : undefined, [displayProfiles]);
  const profiles = useMemo(() => displayProfiles ? profileCatalogue(modes) : [ENGINEERING], [displayProfiles, modes, revision]);
  const [requested, setRequested] = useState(currentWindowProfile);
  const [editing, setEditing] = useState<{ kind: ViewEditorKind; profileId: string; href: string; locationKey: string }>();
  useEffect(() => {
    if (!displayProfiles) {
      setEditing(undefined);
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
  const owner = workModeAt(location.pathname, modes);
  const historyId: unknown = location.state?.viewProfileId ?? historyEntries.current.get(location.key);
  const historical = profiles.find(row => row.id === historyId);
  const desired = historical ?? profiles.find(row => row.id === requested);
  const activeProfile = (owner && !historical && (!desired || !includesViewProvider(desired, owner.key, basic))
    ? profiles.find(row => row.id === owner.key) : desired) ?? profiles[0]!;
  const mode = modes.find(row => row.key === activeProfile.provider);
  const suggestions = useData(state => state.suggestionsEnabled);
  const followUps = useData(state => state.followUpsEnabled);
  const nativeOrder = useUi(state => state.sidebarNavOrder);
  const nativeHidden = useUi(state => state.sidebarNavHidden);
  const rowsFor = useCallback((profile: ViewProfile) => profileDestinations(profile,
    modes.find(row => row.key === profile.provider), panels, modules, {
      suggestions, followUps, nativeOrder, nativeHidden: usesNativeEngineeringLayout(profile) ? nativeHidden : undefined,
    }), [modes, panels, modules, suggestions, followUps, nativeOrder, nativeHidden]);
  const destinations = useMemo(() => rowsFor(activeProfile), [activeProfile, rowsFor]);
  const knownRoots = useRef(new Map<string, string>());
  useEffect(() => {
    for (const item of modes) knownRoots.current.set(item.key, item.href);
  }, [modes]);
  // A plugin can unload while its page is open, including when its registered path differs from its id.
  const missingContributor = !owner && location.pathname.startsWith('/plugins/') && destinations.find(row => {
    if (row.available || !(row.visible || basic && row.basic)) return false;
    const key = /^(?:mode:|section:|panel:)([\w-]+\/[\w-]+)(?:\/|$)/.exec(row.id)?.[1];
    if (!key) return false;
    const [pluginId, path] = key.split('/');
    const root = knownRoots.current.get(key) ?? getPluginPanelRoutePath({ pluginId: pluginId!, path: path! });
    return location.pathname === root || location.pathname.startsWith(root + '/');
  });
  const href = location.pathname + location.search + location.hash;
  const editor = enabled && editing && editing.profileId === activeProfile.id
    && editing.href === href && editing.locationKey === location.key ? editing.kind : undefined;
  useEffect(() => {
    if (editing && !editor) setEditing(undefined);
  }, [editing, editor]);
  function setEditor(kind: ViewEditorKind | undefined) {
    setEditing(kind && enabled ? { kind, profileId: activeProfile.id, href, locationKey: location.key } : undefined);
  }
  const missingId = location.pathname === '/extensions/plugins' && new URLSearchParams(location.search).get('profileDestination');
  const missingDestination = missingId ? destinations.find(row => row.id === missingId) : undefined;

  const homeOf = useCallback((profile: ViewProfile) => profileHome(profile, rowsFor(profile)), [rowsFor]);
  const select = useCallback((profile: ViewProfile, route?: string) => {
    let target: string;
    if (basic) {
      const rows = rowsFor(profile);
      target = rows.find(row => row.id === profile.basicHome && isBasicShortcut(row))?.href ?? rows.find(isBasicShortcut)?.href ?? getRootRoutePath();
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
    setEditing(undefined);
    rememberWindowProfile(profile.id);
    setRequested(profile.id);
    void navigate(target, { state: { viewProfileId: profile.id } });
  }, [navigate, modes, homeOf, panels, modules, basic, rowsFor]);

  // Opening Basic at its home entry honors an explicitly chosen cockpit.
  // Once there, New Chat and direct links keep their normal navigation.
  const enteredBasic = useRef(false);
  const boot = useRef(true);
  useEffect(() => {
    if (!enabled) return;
    if (!providersReady && (location.pathname.startsWith('/plugins/') || requested !== ENGINEERING.id)) return;
    if (!basic) enteredBasic.current = false;
    else if (providersReady && !enteredBasic.current) {
      enteredBasic.current = true;
      const first = destinations.find(row => row.id === activeProfile.basicHome && isBasicShortcut(row));
      if (first?.href && location.pathname === getRootRoutePath()) {
        void navigate(first.href, { replace: true, state: { viewProfileId: activeProfile.id } });
        return;
      }
    }
    if (historical && owner && !includesViewProvider(historical, owner.key, basic)) {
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
      if (!basic && location.pathname === '/' && !location.search && !location.hash && !historyId) {
        const target = profileLocation(activeProfile.id) ?? homeOf(activeProfile);
        if (target !== href) {
          void navigate(target, { replace: true, state: { viewProfileId: activeProfile.id } });
          return;
        }
      }
    }
    // Direct links and native pushState calls may share React Router's fallback key.
    // Stamp those entries individually so returning to Settings keeps the selected view.
    if (location.key === 'default' && !location.state?.viewProfileId) {
      void navigate(href, { replace: true, state: { ...location.state, viewProfileId: activeProfile.id } });
    } else {
      historyEntries.current.set(location.key, activeProfile.id);
      if (historyEntries.current.size > 128) historyEntries.current.delete(historyEntries.current.keys().next().value!);
    }
    if (requested !== activeProfile.id) setRequested(activeProfile.id);
    rememberWindowProfile(activeProfile.id);
    if (!basic && href !== PROFILE_SETUP && !missingDestination) rememberProfileLocation(activeProfile.id, href);
  }, [basic, activeProfile, destinations, historical, mode, owner, missingContributor, missingDestination, enabled, providersReady, location, href, historyId, homeOf, navigate, requested]);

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
  const resolvedPins = useMemo(() => resolveProfileBotPins(activeProfile, botDirectory), [activeProfile, botDirectory]);
  const pinnedBots = useMemo(() => {
    const available = new Map(botDirectory.bots.map(bot => [botRefKey(botRef(bot)), bot]));
    return resolvedPins.flatMap(ref => {
      const bot = available.get(botRefKey(ref));
      return bot ? [{ ...ref, name: bot.name, projectId: bot.projectId, recordKinds: bot.recordKinds }] : [];
    });
  }, [resolvedPins, botDirectory]);
  function viewBotPinsFor(contributorId: string): PluginSidebarSectionProps['viewBotPins'] {
    if (!enabled) return undefined;
    return {
      ids: resolvedPins.filter(ref => ref.contributorId === contributorId).map(ref => ref.botId),
      edit: () => setEditor('pins'),
      toggle(botId) {
        const latest = profileCatalogue(modes).find(profile => profile.id === activeProfile.id);
        if (!latest) return;
        try {
          if (latest.pinnedBots === undefined && botDirectory.loading) throw new Error('Wait for the view’s bot suggestions to finish loading.');
          const bot = botDirectory.bots.find(row => row.contributorId === contributorId && row.id === botId);
          if (!bot) throw new Error('This bot is no longer available.');
          const ref = botRef(bot);
          const current = resolveProfileBotPins(latest, botDirectory);
          const key = botRefKey(ref);
          const remaining = current.filter(pin => botRefKey(pin) !== key);
          if (remaining.length === current.length) {
            if (current.length >= MAX_PROFILE_BOT_PINS) throw new Error(`This view already has ${MAX_PROFILE_BOT_PINS} pinned bots.`);
            remaining.push(ref);
          }
          saveViewProfile({ ...latest, pinnedBots: remaining });
        } catch (error) {
          useUi.getState().pushToast(error instanceof Error ? error.message : 'Could not save this view’s bot pins.', 'error');
        }
      }
    };
  }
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
    contributors: new Map([...bindings].filter(([key]) => includesViewProvider(activeProfile, key, basic))),
  }), [activeProfile, bindings, rowsFor, basic]);
  const layoutSources = profiles.filter(profile => profile.id !== activeProfile.id);
  function copyLayout(sourceId: string) {
    const source = profiles.find(profile => profile.id === sourceId);
    if (!source) throw new Error('This view is no longer available.');
    return copyViewLayout(source, activeProfile, rowsFor, botDirectory);
  }
  return {
    enabled, basic, modes, mode, profiles, profile: activeProfile, destinations, botDirectory, viewBotPinsFor, binding, bindingFor, copyLayout, layoutSources, select, editor, setEditor,
    defaultId: readDefaultProfile(), home: profileHome(activeProfile, destinations),
    useProfileRail: enabled && !usesNativeEngineeringLayout(activeProfile),
    missingDestination, missingContributor,
    showSetup: enabled && (Boolean(missingDestination) || activeProfile.provider !== ENGINEERING.id && href === PROFILE_SETUP),
    edit(value: ViewProfile, makeDefault: boolean) {
      const duplicate = editor === 'duplicate';
      const next = duplicate ? { ...value, id: 'local-' + crypto.randomUUID(), source: undefined } : value;
      saveViewProfile(next, makeDefault);
      setEditing(undefined);
      const before = { enabled, destinations };
      const after = { enabled, destinations: rowsFor(next) };
      if (duplicate) {
        select(next, basic ? undefined : homeOf(next));
      } else if (basic && next.basicHome && next.basicHome !== activeProfile.basicHome) {
        select(next);
      } else if (basic && isBasicViewPage(location.pathname, location.search, before)
        && !isBasicViewPage(location.pathname, location.search, after)) {
        select(next, getRootRoutePath());
      } else if (!basic && (next.home !== activeProfile.home || (owner && !includesViewProvider(next, owner.key)))) {
        select(next, homeOf(next));
      } else if (owner && settingsForViewProvider(next, owner.key).connectionId !== settingsForViewProvider(activeProfile, owner.key).connectionId) {
        // A record URL may embed the previous connection. Re-open the matching page in the new one.
        const prior = destinations.find(row => row.owner?.key === owner.key && row.href === location.pathname);
        const pages = after.destinations.filter(row => row.owner?.key === owner.key
          && (basic ? isBasicShortcut(row) : row.visible && row.href && row.available));
        select(next, pages.find(row => row.id === prior?.id)?.href ?? pages[0]?.href ?? homeOf(next));
      }
    },
    remove() {
      deleteViewProfile(activeProfile.id);
      select(profiles.find(row => row.id === ENGINEERING.id)!);
    }
  };
}
export type ProfileShell = ReturnType<typeof useWorkModes>;
