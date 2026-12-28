import { navPanelListsInSidebar, type PluginNavPanelRegistration, type PluginWorkModeRegistration } from '@zana-ai/zcc-plugin-sdk';
import { viewDestinationPluginId } from '@zana-ai/zcc-domain';
import type { AppModule } from '@zana-ai/zcc-extension-sdk/renderer';
import { getAgentsRoutePath, getExtensionsHubPageRoutePath, getInboxRoutePath, getNavRoutePath, getNewThreadRoutePath, getPluginDetailRoutePath, getPluginPanelRoutePath, getPluginsRoutePath, getSchedulerRoutePath } from './route-paths.js';
import { defaultGlobalSidebarOrder, NATIVE_PINNED_BOTS_ID, normalizeSidebarNavOrder, PROFILE_PROJECTS_ID, PROJECTS_SECTION_SORT_ID } from '../components/sidebarNavOrder.js';
import { STARTER_VIEW_PROFILES } from './starter-view-profiles.js';
import { DEFAULT_VIEW, PROFILE_SETUP, type ViewProfile } from './view-profiles.js';
import { pluginWorkModes, type PluginWorkMode } from './work-mode.js';

export const PROFILE_BOTS_ID = 'collection:bots';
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
  defaultBasicHome?: boolean;
}

function modePages(profile: ViewProfile, owner: PluginWorkMode): ProfileDestination[] {
  const own = owner.key === profile.provider;
  const registration = owner.panel.experimental_workMode!;
  const connection = own ? profile.connectionId : profile.providerSettings?.[owner.key]?.connectionId;
  const declared = registration.destinations ?? [{ id: 'overview', label: owner.panel.title }];
  return declared.map(page => {
    const id = modeDestinationId(profile.provider, owner.key, page.id);
    const href = registration.destinations ? pluginDestination(owner, page.id, connection) : owner.href;
    const defaultBasicHome = own && page.id === registration.basicHome;
    return { id, label: page.label, icon: page.icon ?? owner.panel.icon, href: href ?? unavailableDestination(id),
      available: !!href, visible: own && page.visible !== false, group: owner.panel.title, owner, localPageId: page.id,
      ...(defaultBasicHome && { basic: true, defaultBasicHome }) };
  });
}

/** Hidden discovery entries need no saved position when the catalogue outgrows a layout. */
export function layoutDestinations(rows: readonly ProfileDestination[], home: string): ViewProfile['destinations'] {
  const retained = rows.length > 128
    ? rows.filter(row => row.visible || row.id === home || row.defaultVisible || (!row.available && row.defaultVisible === undefined))
    : rows;
  if (retained.length > 128) throw new RangeError('A view can save up to 128 sidebar choices. Remove some items to save this view.');
  return retained.map(row => ({ id: row.id, label: row.label.slice(0, 80), visible: row.visible || row.id === home,
    ...(row.basic !== undefined ? { basic: row.basic } : {}) }));
}

export function profileDestinations(
  profile: ViewProfile, mode: PluginWorkMode | undefined, panels: readonly PluginNavPanelRegistration[], modules: readonly AppModule[],
  options?: { followUps: boolean; suggestions: boolean; nativeOrder?: unknown; nativeHidden?: readonly string[] },
): ProfileDestination[] {
  const usesBuiltInPages = profile.provider === DEFAULT_VIEW.provider;
  const supplied: ProfileDestination[] = [];
  const nativeDefault = profile.id === DEFAULT_VIEW.id;
  function add(id: string, label: string, icon: string, href?: string, visible = nativeDefault, nativeId?: string, group = 'App') {
    supplied.push({ id, label, icon, href, visible, nativeId, available: true, group });
  }
  if (mode) supplied.push(...modePages(profile, mode));
  supplied.push({ id: 'app:new', label: 'New Chat', icon: 'SquarePen', href: getNewThreadRoutePath(), nativeId: 'home',
    visible: true, fixedVisible: true, available: true, group: 'App' });
  add('app:inbox', 'Inbox', 'Inbox', getInboxRoutePath(), nativeDefault, 'inbox');
  add('app:agents', 'Agents', 'Bot', getAgentsRoutePath(), nativeDefault, 'agents');
  add('app:history', 'History', 'History', getNavRoutePath('conversation-history'), nativeDefault, 'conversation-history');
  add('app:scheduler', 'Scheduler', 'Clock', getSchedulerRoutePath(), nativeDefault, 'scheduler');
  add('app:plugins', 'Plugins', 'Blocks', getPluginsRoutePath(), nativeDefault, 'extensions');
  if (options?.followUps) add('app:followups', 'Follow-ups', 'MessageCircleQuestion', getNavRoutePath('followups'), nativeDefault, 'followups');
  if (options?.suggestions) add('app:suggestions', 'Next steps', 'Sparkles', getNavRoutePath('suggestions'), nativeDefault, 'suggestions');
  const registered = new Set(panels.map(panel => panel.pluginId));
  const pluginNames = new Map(modules.map(module => [module.id, module.title]));
  const modes = pluginWorkModes(panels);
  for (const module of modules) {
    if (!module.panel || module.placement === 'settings' || module.projectTab?.global === false || registered.has(module.id) || 'loadError' in module && module.loadError) continue;
    add('module:' + module.id, module.title, module.icon || 'Blocks', getNavRoutePath(module.id), nativeDefault, module.id, 'Plugins');
  }
  for (const panel of panels) {
    if (panel.experimental_workMode && panel.placement === 'unlisted') continue;
    const path = panel.path ?? panel.id;
    const native = navPanelListsInSidebar(panel.placement);
    const defaultBasicHome = panel.experimental_basicHomeFor === profile.id
      || profile.id !== DEFAULT_VIEW.id && panel.experimental_basicHomeFor === profile.provider;
    const href = panel.placement === 'extensions' ? getExtensionsHubPageRoutePath({ pluginId: panel.pluginId, pageId: path })
      : getPluginPanelRoutePath({ pluginId: panel.pluginId, path });
    supplied.push({ id: 'panel:' + panel.pluginId + '/' + panel.id, label: panel.experimental_profileBots ? panel.title + ' directory' : panel.title, icon: panel.icon, href,
      visible: defaultBasicHome || (nativeDefault && native), available: true, nativeId: native ? panel.pluginId + '/' + path : undefined,
      ...(defaultBasicHome ? { basic: true, defaultBasicHome } : {}),
      group: pluginNames.get(panel.pluginId) || 'Plugins', owner: modes.find(item => item.panel === panel) });
  }
  // Older saved views have no tree preference. Use their provider's starter default.
  const starter = STARTER_VIEW_PROFILES.find(template => template.provider === profile.provider);
  const showProjects = usesBuiltInPages || !!starter?.destinations.find(row => row.id === PROFILE_PROJECTS_ID)?.visible;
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
  if (panels.some(panel => panel.experimental_profileBots) || profile.pinnedBots?.length) {
    supplied.splice(supplied.findIndex(row => row.id === PROFILE_PROJECTS_ID), 0, { id: PROFILE_BOTS_ID, label: 'Bots', icon: 'Bot', available: true,
      visible: true, group: 'App', section: 'bots', nativeId: NATIVE_PINNED_BOTS_ID });
  }
  for (const row of supplied) row.defaultVisible = row.visible;
  const catalogue = new Map(supplied.map(row => [row.id, row]));
  const saved: ViewProfile['destinations'] = profile.destinations.some(row => row.id === 'app:new' && row.visible)
    ? profile.destinations
    : [{ id: 'app:new', visible: true }, ...profile.destinations.filter(row => row.id !== 'app:new')];
  const configured = saved.map(({ id, visible, label, basic }) => {
    const row = catalogue.get(id);
    catalogue.delete(id);
    const missingPlugin = viewDestinationPluginId(id);
    return row ? { ...row, visible, basic: basic ?? row.basic } : { id, label: label ?? id, icon: 'Blocks', visible, basic, available: false,
      href: missingPlugin ? getPluginDetailRoutePath(missingPlugin) : mode || usesBuiltInPages ? unavailableDestination(id) : PROFILE_SETUP };
  });
  const result = [...configured, ...catalogue.values()];
  if (!profile.destinations.some(row => row.id === PROFILE_BOTS_ID)) {
    const bots = result.findIndex(row => row.id === PROFILE_BOTS_ID);
    const projects = result.findIndex(row => row.id === PROFILE_PROJECTS_ID);
    if (projects >= 0 && bots > projects) result.splice(projects, 0, ...result.splice(bots, 1));
  }
  if (profile === DEFAULT_VIEW || (nativeDefault && options?.nativeHidden)) {
    const native = new Map(result.filter(row => row.nativeId).map(row => [row.nativeId!, row]));
    const moduleIds = supplied.flatMap(row => row.id.startsWith('module:') && row.nativeId ? [row.nativeId] : []);
    const available = defaultGlobalSidebarOrder(moduleIds, panels).filter(id => native.has(id));
    const displayed = normalizeSidebarNavOrder(options?.nativeOrder, available);
    return [...displayed.map(id => ({ ...native.get(id)!, visible: !options?.nativeHidden?.includes(id)
      || id === PROJECTS_SECTION_SORT_ID || id === NATIVE_PINNED_BOTS_ID || native.get(id)!.fixedVisible || native.get(id)!.id === profile.home })),
      ...result.filter(row => !row.nativeId)];
  }
  return result;
}

export function profileHome(profile: ViewProfile, destinations: readonly ProfileDestination[]): string {
  return destinations.find(row => row.id === profile.home)?.href ?? PROFILE_SETUP;
}
