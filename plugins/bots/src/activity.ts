import type { PluginSdkThreadSummary } from '@zana-ai/zcc-plugin-sdk/server';
import type { Bot } from './model.js';
import type { BotJob } from './store.js';

export const ACTIVE_STATUSES = new Set(['active', 'starting', 'stopping']);
const ROW_LIMIT = 5;
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

export interface BotActivityRow {
  id: string;
  bot: Pick<Bot, 'id' | 'name' | 'color'>;
  title: string;
  kind: 'chat' | 'job' | 'routine';
  state: 'working' | 'finished' | 'posted' | 'failed';
  threadId?: string;
  at: number;
}

export interface BotActivity {
  hasBots: boolean;
  workingCount: number;
  working: BotActivityRow[];
  recent: BotActivityRow[];
}

export async function readBotActivity(
  bots: readonly Bot[],
  jobs: readonly BotJob[],
  lookup: (id: string) => Promise<PluginSdkThreadSummary | null | 'unknown'>,
  now: number,
  projectId: string | null
): Promise<BotActivity> {
  const botById = new Map(bots.filter(bot => !projectId || bot.projectId === projectId).map(bot => [bot.id, bot]));
  const ids = new Set<string>();
  const recent: BotActivityRow[] = [];
  const working = new Map<string, BotActivityRow>();
  const targets = new Map<string, BotActivityRow>();
  const recentSince = now - RECENT_MS;
  const remember = (row: BotActivityRow) => {
    if (!row.threadId) return;
    ids.add(row.threadId);
    targets.set(row.threadId, row);
  };
  const identity = ({ id, name, color }: Bot) => ({ id, name, color });

  for (const bot of botById.values()) {
    if (bot.mainThreadId) {
      remember({ id: bot.mainThreadId, bot: identity(bot), title: 'Chat', kind: 'chat', state: 'working', threadId: bot.mainThreadId, at: 0 });
    }
    for (const topic of bot.topics ?? []) {
      if (topic.threadId) remember({ id: topic.threadId, bot: identity(bot), title: topic.title, kind: 'chat',
        state: 'working', threadId: topic.threadId, at: topic.createdAt });
    }
    for (const routine of bot.routines) {
      const row = { bot: identity(bot), title: routine.name, kind: 'routine' as const };
      const running = routine.runs?.find(run => run.status === 'running');
      if (running?.threadId) {
        remember({ ...row, id: running.threadId, at: running.at, state: 'working', threadId: running.threadId });
      }
      const last = routine.runs?.find(run => run.status === 'posted' || run.status === 'failed');
      if (last && (last.status === 'posted' || last.status === 'failed') && last.at >= recentSince) {
        const threadId = last.status === 'posted' ? routine.topicThreadId ?? bot.mainThreadId : last.threadId;
        recent.push({ ...row, id: `${bot.id}:${routine.id}:${last.at}`, at: last.at, state: last.status, threadId });
      }
    }
  }
  for (const job of jobs) {
    const bot = botById.get(job.botId);
    if (!bot || job.routineId) continue;
    remember({ id: job.threadId, bot: identity(bot), title: job.title, kind: 'job', state: 'working', threadId: job.threadId, at: job.startedAt });
  }
  recent.sort((a, b) => b.at - a.at).splice(ROW_LIMIT);
  for (const row of recent) {
    if (row.threadId) ids.add(row.threadId);
  }

  const threads = await lookupLiveThreads(ids, lookup, projectId);
  for (const [threadId, row] of targets) {
    const thread = threads.get(threadId);
    if (!thread) continue;
    const at = thread.updatedAt ?? row.at;
    if (ACTIVE_STATUSES.has(thread.status)) {
      const previous = working.get(row.bot.id);
      if (!previous || at >= previous.at) working.set(row.bot.id, { ...row, at });
    } else if (row.kind === 'job' && at >= recentSince && (thread.status === 'idle' || thread.status === 'error')) {
      recent.push({ ...row, at, state: thread.status === 'error' ? 'failed' : 'finished' });
    }
  }

  return {
    hasBots: botById.size > 0,
    workingCount: working.size,
    working: [...working.values()].sort((a, b) => b.at - a.at).slice(0, ROW_LIMIT),
    recent: recent.sort((a, b) => b.at - a.at).slice(0, ROW_LIMIT).map(row =>
      row.threadId && !threads.has(row.threadId) ? { ...row, threadId: undefined } : row)
  };
}

export async function lookupLiveThreads(
  ids: Set<string>,
  lookup: (id: string) => Promise<PluginSdkThreadSummary | null | 'unknown'>,
  projectId: string | null = null
) {
  const threads = new Map<string, PluginSdkThreadSummary>();
  const threadIds = [...ids];
  // Registry history is capped. Batch lookups so a large registry cannot flood the host.
  for (let index = 0; index < threadIds.length; index += 32) {
    const batch = await Promise.all(threadIds.slice(index, index + 32).map(lookup));
    for (const thread of batch) {
      if (!thread || thread === 'unknown' || thread.deletedAt != null || thread.archivedAt != null) continue;
      if (!projectId || thread.projectId === projectId) threads.set(thread.id, thread);
    }
  }

  return threads;
}
