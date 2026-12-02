import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import type { BotService } from './service.js';

export type FileSource = { threadId: string; title: string; kind: 'home' | 'topic' | 'job' };
export type BotFilePage = { sources: FileSource[]; threadId: string | null; files: Array<{ name: string; path: string }>; truncated: boolean; filesError?: string };

export function registerBotFiles(zcc: Pick<ZccPluginApi, 'rpc' | 'sdk'>, service: BotService): void {
  async function selection(raw: unknown) {
    if (!raw || typeof raw !== 'object' || !('bot' in raw) || typeof raw.bot !== 'string' || !raw.bot.trim()) {
      throw new Error('Select a bot.');
    }
    const bot = await service.requireBot(raw.bot);
    const sources: FileSource[] = [];
    if (bot.mainThreadId) sources.push({ threadId: bot.mainThreadId, title: 'Home', kind: 'home' });
    for (const topic of bot.topics ?? []) {
      if (topic.threadId) sources.push({ threadId: topic.threadId, title: topic.title, kind: 'topic' });
    }
    const jobs = await service.store.jobs(bot.id);
    for (const job of jobs.sort((a, b) => b.startedAt - a.startedAt)) {
      if (job.startedAt >= bot.createdAt) sources.push({ threadId: job.threadId, title: job.title, kind: 'job' });
    }
    const chosen = 'threadId' in raw ? sources.find(source => source.threadId === raw.threadId) : sources[0];
    if ('threadId' in raw && !chosen) throw new Error('This conversation does not belong to the selected bot.');
    return { sources, threadId: chosen?.threadId ?? null };
  }
  function storage() {
    const files = zcc.sdk.threads.storageFiles;
    if (!files) throw new Error('Update Zana to browse conversation files.');
    return files;
  }
  zcc.rpc.method('files', async (raw): Promise<BotFilePage> => {
    const { sources, threadId } = await selection(raw);
    const page = { sources, threadId, files: [], truncated: false };
    if (!threadId) return page;
    try { return { ...page, ...await storage().list({ threadId }) }; }
    catch (cause) { return { ...page, filesError: cause instanceof Error ? cause.message : 'Could not load files.' }; }
  });
  zcc.rpc.method('openFile', async raw => {
    if (!raw || typeof raw !== 'object' || !('threadId' in raw) || !('path' in raw) || typeof raw.path !== 'string') {
      throw new Error('Select a file to open.');
    }
    const { threadId } = await selection(raw);
    if (!threadId) throw new Error('Select a conversation.');
    await storage().open({ threadId, path: raw.path });
    return { threadId };
  });
}
