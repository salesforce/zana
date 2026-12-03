import { paneContentForPathname } from '../lib/split-layout/splitThreadNavigation.js';
import {
  getExtensionsHubPageRoutePath,
  getPluginPanelRoutePath,
  getProjectModeRoutePath,
  getProjectRoutePath
} from '../lib/route-paths.js';
import type {
  PluginCreateProjectActionContext,
  PluginNavPanelRegistration,
  PluginProjectMenuActionContext,
  PluginProjectStatusbarItemContext,
  PluginProjectStatusbarMenuItem
} from '@zana-ai/zcc-plugin-sdk';
import type { JsonValue } from '@zana-ai/zcc-domain/thread-runtime';
import { listNavPanels, listProjectTabs, projectTabView } from './plugin-slots.js';

export function hrefForPluginNavPanel(
  pluginId: string,
  path: string,
  subPath?: string
): string {
  const panel = listNavPanels().find(
    (row) => row.pluginId === pluginId && (row.path ?? row.id) === path
  );
  return panel
    ? registeredPluginNavPanelHref(panel, subPath)
    : getPluginPanelRoutePath({ pluginId, path, subPath });
}

export function registeredPluginNavPanelHref(panel: PluginNavPanelRegistration, subPath?: string): string {
  const { pluginId } = panel;
  const path = panel.path ?? panel.id;
  return panel.placement === 'extensions'
    ? getExtensionsHubPageRoutePath({ pluginId, pageId: path, subPath })
    : getPluginPanelRoutePath({ pluginId, path, subPath });
}

/** Resource links stay in the contributing panel's own route. */
export function pluginSidebarPanelHref(panel: PluginNavPanelRegistration, subPath: string): string | undefined {
  if (typeof subPath !== 'string' || !subPath || subPath.length > 2048
    || subPath.split('/').some(part => !part || part === '.' || part === '..')) return undefined;
  return registeredPluginNavPanelHref(panel, subPath);
}

/** Project workspace URL for a plugin `projectTab`, or the project home when none is registered. */
export function hrefForPluginProjectTab(pluginId: string, projectId: string, tabId?: string, resourceId?: string): string {
  const tabs = listProjectTabs();
  const forPlugin = tabs.filter((row) => row.pluginId === pluginId);
  const tab = (tabId ? forPlugin.find((row) => row.id === tabId) : undefined) ?? forPlugin[0];
  if (!tab) return getProjectRoutePath(projectId);
  const path = getProjectModeRoutePath(projectId, projectTabView(tab, tabs));
  return resourceId === undefined ? path : `${path}?${new URLSearchParams({ pluginResourceId: resourceId })}`;
}

export function projectMenuNavigateContext(
  pluginId: string,
  projectId: string | null,
  navigate: (to: string) => void
): PluginProjectMenuActionContext {
  return {
    projectId,
    toProject(id, options) {
      navigate(hrefForPluginProjectTab(pluginId, id, options?.tabId));
    }
  };
}

export function createProjectActionContext(
  pluginId: string,
  deps: {
    pickDirectory(): Promise<string | null>;
    addProject(path: string): Promise<{ id: string } | null>;
    cloneRoot(): Promise<string | null>;
    navigate(to: string): void;
    openDialog(options?: { title?: string; params?: JsonValue }): boolean;
  }
): PluginCreateProjectActionContext {
  return {
    pickDirectory: deps.pickDirectory,
    addProject: deps.addProject,
    cloneRoot: deps.cloneRoot,
    toProject(id, options) {
      deps.navigate(hrefForPluginProjectTab(pluginId, id, options?.tabId));
    },
    openDialog: deps.openDialog
  };
}

export function projectStatusbarItemContext(
  pluginId: string,
  deps: {
    projectId: string;
    navigate: (to: string, options?: { replace?: boolean }) => void;
    openDialog(options?: { title?: string; params?: JsonValue }): boolean;
    openMenu(items: readonly PluginProjectStatusbarMenuItem[]): boolean;
  }
): PluginProjectStatusbarItemContext {
  return {
    projectId: deps.projectId,
    toProject(id, options) {
      deps.navigate(hrefForPluginProjectTab(pluginId, id, options?.tabId));
      return true;
    },
    toPluginPanel(path, options) {
      const resolved =
        path ??
        listNavPanels().find((row) => row.pluginId === pluginId)?.path ??
        listNavPanels().find((row) => row.pluginId === pluginId)?.id;
      if (!resolved) return false;
      deps.navigate(hrefForPluginNavPanel(pluginId, resolved, options?.subPath), {
        replace: options?.replace
      });
      return true;
    },
    openDialog: deps.openDialog,
    openMenu: deps.openMenu
  };
}

/** Hub URL when a split `/plugins/...` path belongs to an extensions-placed panel. */
export function extensionsHubRedirectForPath(pathname: string): string | null {
  const content = paneContentForPathname(pathname);
  if (content?.kind !== 'plugin-panel') return null;
  const forPlugin = listNavPanels().filter((row) => row.pluginId === content.pluginId);
  const panel =
    forPlugin.find((row) => (row.path ?? row.id) === content.panelPath) ?? forPlugin[0] ?? null;
  if (panel?.placement !== 'extensions') return null;
  return hrefForPluginNavPanel(content.pluginId, content.panelPath, content.subPath || undefined);
}

/** Display-only resource selection in the current plugin project tab; never authorizes access. */
export function pluginProjectResourceFromSearch(pluginId: string, projectId: string | null, pathname: string, search: string): string | undefined {
  if (!projectId) return undefined;
  const ownTab = listProjectTabs().find((tab) => tab.pluginId === pluginId && hrefForPluginProjectTab(pluginId, projectId, tab.id) === pathname);
  if (!ownTab) return undefined;
  const resourceId = new URLSearchParams(search).get('pluginResourceId');
  if (!resourceId || !resourceId.trim() || resourceId.length > 2048 || /[\x00-\x1f\x7f]/.test(resourceId)) return undefined;
  return resourceId;
}
