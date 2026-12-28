import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { normalizeSidebarNavOrder } from '../components/sidebarNavOrder.js';

export const basicTeamActions = {
  newChat: { id: 'basic-action:new-chat', label: 'New chat' },
  needsYou: { id: 'basic-action:needs-you', label: 'Needs you' },
  files: { id: 'basic-action:files', label: 'Files' },
};
export const basicAssistantId = 'basic-action:assistant';

export const basicConversationsSection = { id: 'basic-section:conversations', label: 'Conversations' };

export function basicSidebarPluginSections(panels: readonly PluginNavPanelRegistration[]) {
  return panels.flatMap(panel => {
    const Component = panel.experimental_basicSidebarSection;
    return Component ? [{ id: 'basic-section:' + panel.pluginId + '/' + panel.id, label: panel.title, panel, Component }] : [];
  });
}

export function orderBasicSidebarItems<T extends { id: string }>(items: readonly T[], order?: readonly string[]): T[] {
  const byId = new Map(items.map(item => [item.id, item]));
  // Existing saved orders predate the movable actions. Keep them above the
  // user's reordered pages until they explicitly move an action.
  const actions = [...byId.keys()].filter(id => id.startsWith('basic-action:'));
  const saved = order?.some(id => id.startsWith('basic-action:')) ? order : [...actions, ...(order ?? [])];
  return normalizeSidebarNavOrder(saved, [...byId.keys()], []).map(id => byId.get(id)!);
}
