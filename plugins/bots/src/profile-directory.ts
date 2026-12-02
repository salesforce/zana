import { callPluginRpc, type PluginProfileBot, type PluginProfileBotDirectory } from '@zana-ai/zcc-plugin-sdk/app';

export const profileDirectory: PluginProfileBotDirectory = {
  changeChannel: 'bots:changed',
  inlineSidebarPins: true,
  list: async pluginId => await callPluginRpc(pluginId, 'profileDirectory') as PluginProfileBot[],
  open: async (pluginId, bot) => await callPluginRpc(pluginId, 'openProfileBot', { bot }) as string,
  recordThread: async (pluginId, bot, page, send) => await callPluginRpc(pluginId, 'recordThread', { bot, page, send }) as string | null,
};
