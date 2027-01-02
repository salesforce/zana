import {inboundSources} from './inbound-activity.js';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import type { BotService } from './service.js';
import { botMemoryTag, type Bot } from './model.js';
import { consumeContinuityGrant } from './continuity-memory.js';
import { botScopeKey } from './vault/items.js';

function identity(bot: Bot) {
  // This key predates topic UUIDs and stays stable when an existing bot opens its first topic.
  return { key: botScopeKey(bot), tag: botMemoryTag(bot), projectId: bot.projectId, createdAt: bot.createdAt };
}

/** Native plugin service only. Renderer requests resolve the current registry entry on the host. */
export function registerProfileMemory(zcc: ZccPluginApi, bots: BotService) {
  zcc.services?.provide({
    registerInboundActivity:inboundSources(zcc,bots),
    consumeContinuityGrant,
    registerBotHostProvider(pluginId: string) { bots.hosts.register(pluginId); },
    listBotHosts() { return bots.hosts.list(); },
    inboundDestination(name: string) {
      const bot = bots.store.snapshot().find(row => row.name === name && !row.isHelper && !row.isPrimaryAssistant);
      return bot?.instanceId ? { instanceId: bot.instanceId, projectId: bot.projectId } : null;
    },
    async createInboundBot(input: { name: string; personality: string; projectId: string }) {
      const bot = await bots.create({ name: input.name, personality: input.personality, projectId: input.projectId });
      return { instanceId: bot.instanceId, projectId: bot.projectId };
    },
    supportsInboundContinuation() { return true; },
    continueInboundTopic(input: Parameters<BotService['deliverInboundTopic']>[0] & {full:boolean}) {
      return bots.deliverInboundTopic(input, input.full?'full':'accept-edits', true);
    },
    deliverInboundTopic(input: Parameters<BotService['deliverInboundTopic']>[0]) {
      return bots.deliverInboundTopic(input);
    },
    deliverFullAccessInboundTopic(input: Parameters<BotService['deliverInboundTopic']>[0]) {
      return bots.deliverInboundTopic(input, 'full');
    },
    memoryOwnerForThread(threadId: string) {
      const role = bots.roleOf(threadId);
      if (role.kind === 'thread') return null;
      if (role.kind === 'routine' || role.kind === 'job') {
        const currentJob = bots.store.jobsSnapshot().some(job =>
          job.threadId === threadId && job.botId === role.bot.id && job.startedAt >= role.bot.createdAt);
        if (!currentJob) return null;
      }
      return identity(role.bot);
    },
    memoryScopeForBot(id: string) {
      const bot = bots.store.snapshot().find(row => row.id === id);
      if (!bot) throw new Error('This bot no longer exists.');
      const chats = bot.mainThreadId ? [{ id: bot.mainThreadId, title: 'Home' }] : [];
      for (const topic of bot.topics ?? []) {
        if (topic.threadId) chats.push({ id: topic.threadId, title: topic.title });
      }
      const jobs = bots.store.jobsSnapshot().filter(job => job.botId === bot.id && job.startedAt >= bot.createdAt);
      return { ...identity(bot), chats, members: [...chats.map(row => row.id), ...jobs.map(job => job.threadId)] };
    }
  });
}
