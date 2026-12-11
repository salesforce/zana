import type { AppModule } from '@zana-ai/zcc-extension-sdk/renderer';
import type { PluginAppEntry } from '@zana-ai/zcc-domain/product';
import type { PluginNavPanelRegistration, PluginProjectTabRegistration } from '@zana-ai/zcc-plugin-sdk';
import { getNavRoutePath } from '../../lib/route-paths.js';
import { hrefForPluginNavPanel, hrefForPluginProjectTab } from '../../plugins/plugin-nav-href.js';
import { projectTabView } from '../../plugins/plugin-slots.js';
import { pluginPathMatches } from '../../lib/plugin-tab-route.js';
import type { ProjectTabAvailabilityRow } from '../../hooks/useProjectTabAvailability.js';

export type PluginLauncherEntry = {
  pluginName: string;
  title: string;
  icon: string;
  description: string;
  href: string;
};

export function pluginLauncherEntries(
  entries: readonly PluginAppEntry[],
  panels: readonly PluginNavPanelRegistration[],
  tabs: readonly PluginProjectTabRegistration[],
  modules: readonly AppModule[],
  visibleHrefs: readonly string[],
  project?: { id: string; tabAvailability: Readonly<Record<string, ProjectTabAvailabilityRow>> }
): PluginLauncherEntry[] {
  return entries.flatMap((entry) => {
    if (!entry.enabled || (entry.status !== 'running' && entry.status !== 'needs-configuration')) return [];
    const { id: pluginId, name: pluginName, icon, description } = entry;
    const rows: PluginLauncherEntry[] = [];
    const seen = new Set<string>();
    const add = (title: string, href: string, rowIcon = icon) => {
      if (seen.has(href)) return;
      seen.add(href);
      rows.push({ pluginName, title, icon: rowIcon, description, href });
    };
    for (const panel of panels) {
      if (panel.pluginId !== pluginId) continue;
      if (panel.placement === 'unlisted' && !panel.experimental_workMode && !panel.experimental_basicHomeFor) continue;
      add(panel.title, hrefForPluginNavPanel(pluginId, panel.path ?? panel.id), panel.icon);
    }
    if (!rows.length) {
      const module = modules.find(row => row.id === pluginId && row.panel
        && row.placement !== 'settings' && row.projectTab?.global !== false && !('loadError' in row && row.loadError));
      if (module) add(module.title, getNavRoutePath(pluginId), module.icon);
    }
    if (!rows.length && project) {
      for (const tab of tabs) {
        if (tab.pluginId === pluginId && project.tabAvailability[projectTabView(tab, tabs)]?.available) {
          add(tab.label, hrefForPluginProjectTab(pluginId, project.id, tab.id), tab.icon);
        }
      }
    }
    return rows;
  }).filter(row => !visibleHrefs.some(visible => pluginPathMatches(row.href, visible.split(/[?#]/, 1)[0]!)))
    .sort((a, b) => a.title.localeCompare(b.title) || a.pluginName.localeCompare(b.pluginName));
}
