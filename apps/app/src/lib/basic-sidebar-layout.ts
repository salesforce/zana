import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { normalizeSidebarNavOrder } from '../components/sidebarNavOrder.js';

export const basicConversationsSection = { id: 'basic-section:conversations', label: 'Conversations' };

export function basicSidebarPluginSections(panels: readonly PluginNavPanelRegistration[]) {
  return panels.flatMap(panel => {
    const Component = panel.experimental_basicSidebarSection;
    return Component ? [{ id: 'basic-section:' + panel.pluginId + '/' + panel.id, label: panel.title, panel, Component }] : [];
  });
}

export function orderBasicSidebarItems<T extends { id: string }>(items: readonly T[], order?: readonly string[]): T[] {
  const byId = new Map(items.map(item => [item.id, item]));
  return normalizeSidebarNavOrder(order, [...byId.keys()], []).map(id => byId.get(id)!);
}
