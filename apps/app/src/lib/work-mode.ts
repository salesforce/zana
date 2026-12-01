import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { getPluginPanelRoutePath } from './route-paths.js';

export type PluginWorkMode = {
  key: string;
  href: string;
  panel: PluginNavPanelRegistration;
};

export function pluginWorkModes(panels: readonly PluginNavPanelRegistration[]): PluginWorkMode[] {
  return panels.filter(panel => panel.experimental_workMode).map(panel => ({
    key: `${panel.pluginId}/${panel.id}`,
    panel,
    href: getPluginPanelRoutePath({ pluginId: panel.pluginId, path: panel.path ?? panel.id })
  }));
}

export function workModeAt(path: string, modes: readonly PluginWorkMode[]): PluginWorkMode | undefined {
  return modes.find(mode => path === mode.href || path.startsWith(`${mode.href}/`));
}
