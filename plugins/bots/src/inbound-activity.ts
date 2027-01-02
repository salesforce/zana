import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import type { BotService } from './service.js';

type Target = { instanceId: string; projectId: string };
type Source = {
  inboundFollowup(target: Target, input: unknown): Promise<unknown>;
  inboundActivity(target: Target, localOnly: boolean): Promise<unknown>;
};
type Api = Pick<ZccPluginApi, 'rpc' | 'services' | 'pluginId'>;
export function inboundSources(api: Api, bots: BotService) {
  const links = new Map<string, { plugin: string; until: number }>();
  const expire = () => {
    for (const [key, value] of links) if (value.until <= Date.now()) links.delete(key);
  };
  function registerInboundActivity(plugin: string, dest: Target) {
    expire();
    if (
      typeof plugin !== 'string' ||
      plugin === api.pluginId ||
      !/^[a-z0-9][a-z0-9-]{0,99}$/.test(plugin) ||
      !dest?.instanceId ||
      !dest.projectId
    )
      throw Error('Invalid activity registration.');
    const bot = bots.store
      .snapshot()
      .find((b) => b.instanceId === dest.instanceId && b.projectId === dest.projectId);
    if (!bot || bot.isHelper || bot.isPrimaryAssistant) throw Error('Unavailable bot.');
    const old = links.get(dest.instanceId);
    if (old ? old.plugin !== plugin : links.size >= 32) throw Error('Activity source unavailable.');
    links.set(dest.instanceId, { plugin, until: Date.now() + 150000 });
  }
  const resolve = async (input: unknown, follow: boolean) => {
    expire();
    const r = input as { bot: string; cached?: boolean };
    if (!r || typeof r.bot !== 'string') return null;
    const bot = bots.store.snapshot().find((b) => b.id === r.bot);
    if (!bot?.instanceId || bot.isHelper || bot.isPrimaryAssistant) return null;
    const link = links.get(bot.instanceId);
    if (!link || !(await api.services.has(link.plugin))) return null;
    const source = api.services.use<Source>(link.plugin);
    const dest = { instanceId: bot.instanceId, projectId: bot.projectId };
    const data = follow
      ? await source.inboundFollowup(dest, r)
      : await source.inboundActivity(dest, r.cached === true);
    if (
      links.get(bot.instanceId)?.plugin !== link.plugin ||
      !bots.store
        .snapshot()
        .some((b) => b.id === bot.id && b.projectId === bot.projectId && b.instanceId === bot.instanceId)
    )
      return null;
    return follow ? { plugin: link.plugin, result: data } : data;
  };
  api.rpc?.method('inboundActivity', (raw) => resolve(raw, false));
  api.rpc?.method('inboundFollowup', (raw) => resolve(raw, true));
  return registerInboundActivity;
}
