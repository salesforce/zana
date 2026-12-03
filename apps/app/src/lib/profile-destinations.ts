import { navPanelListsInSidebar, type PluginNavPanelRegistration, type PluginWorkModeRegistration } from '@zana-ai/zcc-plugin-sdk';
import { viewDestinationPluginId } from '@zana-ai/zcc-domain';
import type { AppModule } from '@zana-ai/zcc-extension-sdk/renderer';
import { getAgentsRoutePath, getExtensionsHubPageRoutePath, getInboxRoutePath, getNavRoutePath, getNewThreadRoutePath, getPluginDetailRoutePath, getPluginPanelRoutePath, getPluginsRoutePath, getSchedulerRoutePath } from './route-paths.js';
import { defaultGlobalSidebarOrder, NATIVE_PINNED_BOTS_ID, normalizeSidebarNavOrder, PINNED_SIDEBAR_NAV_IDS, PROFILE_PROJECTS_ID, PROJECTS_SECTION_SORT_ID } from '../components/sidebarNavOrder.js';
import { STARTER_VIEW_PROFILES } from './starter-view-profiles.js';
import { ENGINEERING, PROFILE_SETUP, type ViewProfile } from './view-profiles.js';
import { pluginWorkModes, type PluginWorkMode } from './work-mode.js';

export const PROFILE_BOTS_ID = 'collection:bots';
const PROFILE_BOT_FALLBACK_ID = 'collection:bot-shortcuts';

/** Pin preferences can be saved while Engineering continues using the native rail layout. */
export function usesNativeEngineeringLayout(profile: ViewProfile): boolean {
  return profile.id === ENGINEERING.id && profile.provider === ENGINEERING.provider
    && profile.name === ENGINEERING.name && profile.home === ENGINEERING.home && !profile.basicHome
    && profile.showContext === ENGINEERING.showContext
    && !profile.connectionId && !profile.providerSettings && !profile.source
    && profile.destinations.length === ENGINEERING.destinations.length
    && profile.destinations.every((row, index) => {
      const original = ENGINEERING.destinations[index]!;
      return row.id === original.id && row.visible === original.visible && row.label === undefined && row.basic === undefined;
    });
}

/** A directory and its sidebar must come from the same panel. */
export function inlineProfileBotPanels(panels: readonly PluginNavPanelRegistration[]) {
  const seen = new Set<string>();
  return panels.filter(panel => {
    const directory = panel.experimental_profileBots;
    if (!directory || seen.has(panel.pluginId)) return false;
    seen.add(panel.pluginId);
    return directory.inlineSidebarPins === true && !!panel.experimental_sidebarSection && navPanelListsInSidebar(panel.placement);
  });
}

export function modeDestinationId(viewProvider: string, ownerKey: string, localId: string) {
  return viewProvider === ownerKey ? localId : 'mode:' + ownerKey + '/' + localId;
}
export function modeSectionId(ownerKey: string) { return 'section:' + ownerKey; }

export function hasModeSidebar(mode: PluginWorkModeRegistration): boolean {
  return !!mode.sidebarLabel || mode.supportsRecordContext !== false || !mode.destinations;
}

/** Plugin callbacks build only subpaths inside their own page. */
function pluginDestination(mode: PluginWorkMode, id: string, connection?: string) {
  try {
    const subPath = mode.panel.experimental_workMode?.destinationPath?.(id, connection) ?? id;
    if (typeof subPath !== 'string' || subPath.length > 2048 || subPath.split('/').some(part => part === '.' || part === '..')) return undefined;
    return getPluginPanelRoutePath({ pluginId: mode.panel.pluginId, path: mode.panel.path ?? mode.panel.id, subPath });
  } catch { return undefined; }
}
export const unavailableDestination = (id: string) => '/extensions/plugins?profileDestination=' + encodeURIComponent(id);

export interface ProfileDestination {
  id: string;
  label: string;
  icon: string;
  href?: string;
  visible: boolean;
  basic?: boolean;
  localPageId?: string;
  fixedVisible?: boolean;
  available: boolean;
  nativeId?: string;
  owner?: PluginWorkMode;
  section?: 'provider' | 'bots';
  group?: string;
  defaultVisible?: boolean;
}

function modePages(profile: ViewProfile, owner: PluginWorkMode): ProfileDestination[] {
  const own = owner.key === profile.provider;
  const registration = owner.panel.experimental_workMode!;
  const connection = own ? profile.connectionId : profile.providerSettings?.[owner.key]?.connectionId;
  const declared = registration.destinations ?? [{ id: 'overview', label: owner.panel.title }];
  return declared.map(page => {
    const id = modeDestinationId(profile.provider, owner.key, page.id);
    const href = registration.destinations ? pluginDestination(owner, page.id, connection) : owner.href;
    return { id, label: page.label, icon: page.icon ?? owner.panel.icon, href: href ?? unavailableDestination(id),
      available: !!href, visible: own && page.visible !== false, group: owner.panel.title, owner, localPageId: page.id };
  });
}

/** Hidden discovery entries need no saved position when the catalogue outgrows a layout. */
export function layoutDestinations(rows: readonly ProfileDestination[], home: string): ViewProfile['destinations'] {
  const retained = rows.length > 128
    ? rows.filter(row => row.visible || row.basic || row.id === home || row.defaultVisible || (!row.available && row.defaultVisible === undefined))
    : rows;
  if (retained.length > 128) throw new RangeError('A view can save up to 128 sidebar choices. Remove some items to save this view.');
  return retained.map(row => ({ id: row.id, label: row.label.slice(0, 80), visible: row.visible || row.id === home,
    ...(row.basic !== undefined ? { basic: row.basic } : {}) }));
}

export function profileDestinations(
  profile: ViewProfile, mode: PluginWorkMode | undefined, panels: readonly PluginNavPanelRegistration[], modules: readonly AppModule[],
  options?: { followUps: boolean; suggestions: boolean; nativeOrder?: unknown; nativeHidden?: readonly string[] },
): ProfileDestination[] {
  const engineering = profile.provider === ENGINEERING.id;
  const supplied: ProfileDestination[] = [];
  const nativeEngineering = profile.id === ENGINEERING.id;
  function add(id: string, label: string, icon: string, href?: string, visible = nativeEngineering, nativeId?: string, group = 'App') {
    supplied.push({ id, label, icon, href, visible, nativeId, available: true, group });
  }
  if (mode) supplied.push(...modePages(profile, mode));
  add('app:new', 'New Chat', 'SquarePen', getNewThreadRoutePath(), nativeEngineering, 'home');
  add('app:inbox', 'Inbox', 'Inbox', getInboxRoutePath(), nativeEngineering, 'inbox');
  add('app:agents', 'Agents', 'Bot', getAgentsRoutePath(), nativeEngineering, 'agents');
  add('app:history', 'History', 'History', undefined, nativeEngineering, 'conversation-history');
  add('app:scheduler', 'Scheduler', 'Clock', getSchedulerRoutePath(), nativeEngineering, 'scheduler');
  add('app:plugins', 'Plugins', 'Blocks', getPluginsRoutePath(), nativeEngineering, 'extensions');
  if (options?.followUps) add('app:followups', 'Follow-ups', 'MessageCircleQuestion', getNavRoutePath('followups'), nativeEngineering, 'followups');
  if (options?.suggestions) add('app:suggestions', 'Next steps', 'Sparkles', getNavRoutePath('suggestions'), nativeEngineering, 'suggestions');
  const registered = new Set(panels.map(panel => panel.pluginId));
  const pluginNames = new Map(modules.map(module => [module.id, module.title]));
  const modes = pluginWorkModes(panels);
  const inlineBotPanels = new Set(inlineProfileBotPanels(panels));
  const inlineBotContributors = new Set([...inlineBotPanels].map(panel => panel.pluginId));
  const legacyBots = profile.destinations.find(row => row.id === PROFILE_BOTS_ID);
  const legacyDestinations = new Map(profile.destinations.map(row => [row.id, row]));
  const fallbackId = inlineBotPanels.size || legacyDestinations.has(PROFILE_BOT_FALLBACK_ID) ? PROFILE_BOT_FALLBACK_ID : PROFILE_BOTS_ID;
  const movedBotRows: ViewProfile['destinations'] = [];
  const movedBotIds = new Set<string>();
  for (const module of modules) {
    if (!module.panel || module.placement === 'settings' || module.projectTab?.global === false || registered.has(module.id) || 'loadError' in module && module.loadError) continue;
    add('module:' + module.id, module.title, module.icon || 'Blocks', getNavRoutePath(module.id), nativeEngineering, module.id, 'Plugins');
  }
  for (const panel of panels) {
    if (panel.experimental_workMode && panel.placement === 'unlisted') continue;
    const path = panel.path ?? panel.id;
    const native = navPanelListsInSidebar(panel.placement);
    const href = panel.placement === 'extensions' ? getExtensionsHubPageRoutePath({ pluginId: panel.pluginId, pageId: path })
      : getPluginPanelRoutePath({ pluginId: panel.pluginId, path });
    const id = 'panel:' + panel.pluginId + '/' + panel.id;
    const inlineBots = inlineBotPanels.has(panel);
    const savedPanel = legacyDestinations.get(id);
    if (inlineBots && legacyBots?.visible && !savedPanel?.visible && !savedPanel?.basic) {
      movedBotRows.push({ ...savedPanel, id, visible: true });
      movedBotIds.add(id);
    }
    supplied.push({ id, label: panel.title, icon: panel.icon, href,
      visible: (nativeEngineering && native) || (inlineBots && legacyBots?.visible !== false),
      available: true, nativeId: native ? panel.pluginId + '/' + path : undefined,
      group: pluginNames.get(panel.pluginId) || 'Plugins', owner: modes.find(item => item.panel === panel) });
  }
  // Older saved views have no tree preference. Use their provider's starter default.
  const starter = STARTER_VIEW_PROFILES.find(template => template.provider === profile.provider);
  const showProjects = engineering || !!starter?.destinations.find(row => row.id === PROFILE_PROJECTS_ID)?.visible;
  supplied.push({ id: PROFILE_PROJECTS_ID, label: 'Machines and Projects', icon: 'Monitor', available: true,
    visible: showProjects, nativeId: PROJECTS_SECTION_SORT_ID, group: 'App' });
  const others = modes.filter(owner => owner.key !== mode?.key);
  for (const owner of mode ? [mode, ...others] : others) {
    if (owner.key !== mode?.key) supplied.push(...modePages(profile, owner));
    const registration = owner.panel.experimental_workMode!;
    if (hasModeSidebar(registration)) {
      supplied.push({ id: modeSectionId(owner.key), label: registration.sidebarLabel ?? owner.panel.title + ' sidebar',
        icon: owner.panel.icon, available: true, visible: owner.key === profile.provider,
        owner, group: owner.panel.title, section: 'provider' });
    }
  }
  const fallbackBots = panels.some(panel => panel.experimental_profileBots && !inlineBotContributors.has(panel.pluginId))
    || profile.pinnedBots?.some(ref => !inlineBotContributors.has(ref.contributorId));
  if (fallbackBots) {
    supplied.push({ id: fallbackId, label: 'Pinned bots', icon: 'Pin', available: true,
      visible: true, group: 'App', section: 'bots', nativeId: NATIVE_PINNED_BOTS_ID });
  }
  for (const row of supplied) row.defaultVisible = row.visible;
  const catalogue = new Map(supplied.map(row => [row.id, row]));
  const preferences = profile.destinations.flatMap(row => {
    if (row.id === PROFILE_BOTS_ID) {
      if (fallbackBots && !legacyDestinations.has(PROFILE_BOT_FALLBACK_ID)) {
        return [{ ...row, id: fallbackId }, ...movedBotRows];
      }
      return movedBotRows;
    }
    if (row.id === PROFILE_BOT_FALLBACK_ID && !fallbackBots) return [];
    return movedBotIds.has(row.id) ? [] : [row];
  });
  const configured = preferences.map(({ id, visible, label, basic }) => {
    const row = catalogue.get(id);
    catalogue.delete(id);
    const missingPlugin = viewDestinationPluginId(id);
    return row ? { ...row, visible, basic } : { id, label: label ?? id, icon: 'Blocks', visible, basic, available: false,
      href: missingPlugin ? getPluginDetailRoutePath(missingPlugin) : mode || engineering ? unavailableDestination(id) : PROFILE_SETUP };
  });
  const result = [...configured, ...catalogue.values()];
  if (usesNativeEngineeringLayout(profile) || (nativeEngineering && options?.nativeHidden)) {
    const native = new Map(result.filter(row => row.nativeId).map(row => [row.nativeId!, row]));
    const moduleIds = supplied.flatMap(row => row.id.startsWith('module:') && row.nativeId ? [row.nativeId] : []);
    const available = defaultGlobalSidebarOrder(moduleIds, panels).filter(id => native.has(id));
    const order = normalizeSidebarNavOrder(options?.nativeOrder, available, PINNED_SIDEBAR_NAV_IDS, [NATIVE_PINNED_BOTS_ID]);
    const pinned = new Set<string>(PINNED_SIDEBAR_NAV_IDS);
    const displayed = [...order.filter(id => pinned.has(id)), ...order.filter(id => !pinned.has(id))];
    return [...displayed.map(id => ({ ...native.get(id)!, visible: !options?.nativeHidden?.includes(id)
      || id === PROJECTS_SECTION_SORT_ID || id === NATIVE_PINNED_BOTS_ID || native.get(id)!.id === profile.home })),
      ...result.filter(row => !row.nativeId)];
  }
  return result;
}

export function profileHome(profile: ViewProfile, destinations: readonly ProfileDestination[]): string {
  return destinations.find(row => row.id === profile.home)?.href ?? PROFILE_SETUP;
}
