import type { ProfileDestination } from './profile-destinations.js';
import { getPluginsRoutePath, getSettingsRoutePath } from './route-paths.js';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { registeredPluginNavPanelHref } from '../plugins/plugin-nav-href.js';

export function canShowInBasic(row: ProfileDestination): boolean {
  return row.id !== 'app:new' && row.available && !!row.href;
}

export function isBasicShortcut(row: ProfileDestination): boolean {
  return row.basic === true && canShowInBasic(row);
}

export function basicSidebarSections(panels: readonly PluginNavPanelRegistration[], view?: {
  destinations: readonly ProfileDestination[];
  useProfileRail: boolean;
}) {
  const selected = new Map(view?.destinations.filter(isBasicShortcut).map(row => [row.id, row]));
  return panels.flatMap(panel => {
    const Section = panel.experimental_basicSidebarSection;
    const destination = selected.get(`panel:${panel.pluginId}/${panel.id}`);
    return Section && (!view?.useProfileRail || destination) ? [{ panel, Section, destination }] : [];
  });
}

export function isBasicSidebarResourcePath(pathname: string, panel: PluginNavPanelRegistration): boolean {
  const prefix = panel.experimental_basicSidebarPathPrefix;
  if (!prefix) return false;
  const root = registeredPluginNavPanelHref(panel, prefix) + '/';
  return pathname.startsWith(root) && pathname.length > root.length;
}

/** Match the destination before checking its selection so sibling pages stay independent. */
export function basicPageDestination(pathname: string, rows: readonly ProfileDestination[]): ProfileDestination | undefined {
  const pages = rows.filter(row => row.available && row.href);
  const pathOf = (row: ProfileDestination) => row.href!.split(/[?#]/)[0]!;
  const exact = pages.filter(row => pathOf(row) === pathname);
  const checked = exact.find(isBasicShortcut);
  if (checked) return checked;
  const within = (root: string) => pathname === root || pathname.startsWith(root + '/');
  const owner = pages.find(row => row.owner && within(row.owner.href))?.owner;
  if (owner?.panel.experimental_workMode?.destinationForPath) {
    try {
      const subPath = pathname.slice(owner.href.length + 1).split('/').map(decodeURIComponent).join('/');
      const result = owner.panel.experimental_workMode.destinationForPath(subPath);
      if (result) {
        const ids = typeof result === 'string' ? [result] : result;
        const related = ids.flatMap(id => pages.filter(row => row.owner?.key === owner.key && row.localPageId === id));
        return related.find(isBasicShortcut) ?? related[0] ?? exact[0];
      }
    } catch { /* A plugin callback or malformed URL must not break navigation. */ }
  }
  if (exact.length) return exact[0];
  let matched: ProfileDestination | undefined;
  let length = -1;
  for (const row of pages) {
    const path = pathOf(row);
    if (path !== '/' && within(path) && path.length > length) {
      matched = row;
      length = path.length;
    }
  }
  return matched;
}

export function isBasicViewPage(pathname: string, search: string, shell: {
  enabled: boolean;
  destinations: readonly ProfileDestination[];
}): boolean {
  if (pathname === getSettingsRoutePath('experimental')) return true;
  if (!shell.enabled) return false;
  const params = new URLSearchParams(search);
  const plugins = getPluginsRoutePath();
  if (pathname === plugins + '/browse' && params.get('collection') === 'views') return true;
  if (pathname === plugins && (params.has('profileSetup') || params.has('profileDestination'))) return true;
  const page = basicPageDestination(pathname, shell.destinations);
  return !!page && isBasicShortcut(page);
}
