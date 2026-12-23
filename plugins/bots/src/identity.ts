import type { PluginSdkThreadSummary } from '@zana-ai/zcc-plugin-sdk/server';
import type { Bot } from './model.js';
import type { BotJob } from './store.js';

export type ThreadKind = 'home' | 'topic' | 'job' | 'routine' | 'record';

const ROLE_KINDS: Record<string, ThreadKind> = { main: 'home', topic: 'topic', job: 'job', routine: 'routine', record: 'record' };

/** The immutable identity every new bot thread carries in its plugin metadata. */
export function botStamp(bot: Bot): { botId: string; botInstanceId: string } {
  if (!bot.instanceId) throw new Error(`bot ${bot.id} has no instance identity`);
  return { botId: bot.id, botInstanceId: bot.instanceId };
}

/** The kind a thread has for this bot when the registry links it, without reading its metadata. */
export function linkedKind(bot: Bot, jobs: readonly BotJob[], threadId: string): ThreadKind | null {
  if (bot.mainThreadId === threadId) return 'home';
  if (bot.topics?.some(topic => topic.threadId === threadId)) return 'topic';
  if (bot.routines.some(routine => routine.runs?.some(run => run.threadId === threadId))) return 'routine';
  // A job record older than the bot may be left from an earlier bot with the same slug.
  const job = jobs.find(row => row.threadId === threadId && row.botId === bot.id && row.startedAt >= bot.createdAt);
  return job ? job.routineId ? 'routine' : 'job' : null;
}

/**
 * A thread belongs to this bot only through registry linkage, or through metadata
 * this plugin stamped with the bot's current instance. A recreated bot with the
 * same slug has a new instance and an empty registry, so it sees none of the old work.
 */
export function authorizeThread(input: {
  bot: Bot; jobs: readonly BotJob[]; thread: PluginSdkThreadSummary; metadata?: Record<string, unknown>; pluginId: string;
}): ThreadKind | null {
  const { bot, jobs, thread, metadata, pluginId } = input;
  if (thread.originPluginId !== pluginId || thread.deletedAt != null) return null;
  if (metadata?.botId !== undefined && metadata.botId !== bot.id) return null;
  if (metadata?.botInstanceId !== undefined && metadata.botInstanceId !== bot.instanceId) return null;
  const linked = linkedKind(bot, jobs, thread.id);
  if (linked) return linked;
  if (!metadata || !bot.instanceId || thread.originPluginId !== pluginId) return null;
  if (metadata.botId !== bot.id || metadata.botInstanceId !== bot.instanceId || typeof metadata.botRole !== 'string') return null;
  return Object.hasOwn(ROLE_KINDS, metadata.botRole) ? ROLE_KINDS[metadata.botRole]! : null;
}
