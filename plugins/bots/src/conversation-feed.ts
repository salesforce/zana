import { createHash } from 'node:crypto';
import type { PluginSdkThreadEventRow, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import type { Bot } from './model.js';

export type FeedRoot = { author: 'user' | 'bot'; text: string; imagePaths?: string[] };
export type FeedPost = FeedRoot & {
  id: string;
  at?: number;
  threadId?: string;
  noticeSeq?: number;
  replies?: number;
  lastAnswerSeq?: number;
  partialCount?: boolean;
  participants?: Array<'bot' | 'user'>;
};

type Threads = ZccPluginApi['sdk']['threads'];

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export function noticeKey(homeId: string, seq: number): string {
  const hex = createHash('sha256').update(homeId + '/' + seq).digest('hex').slice(0, 32);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function homeNotices(threads: Threads, bot: Bot, pluginId: string): Promise<FeedPost[]> {
  const home = bot.mainThreadId;
  if (!home) return [];
  const rows = await threads.events.list({ threadId: home, types: ['system/plugin/message'], limit: 500, order: 'desc' });
  return rows.flatMap(row => {
    const p = record(row.payload);
    if (p.pluginId !== pluginId || typeof p.text !== 'string' || !p.text.trim()) return [];
    return [{ id: noticeKey(home, row.seq), noticeSeq: row.seq, author: 'bot', text: p.text,
      at: (row as PluginSdkThreadEventRow & {createdAt?: number}).createdAt, replies: 0 }];
  });
}

export function countReplies(rows: PluginSdkThreadEventRow[]) {
  const participants = new Set<'bot' | 'user'>();
  let messages = 0;
  let lastAnswerSeq = 0;
  const truncated = rows.length === 500;
  // Count in sequence order. The original post is the first message in a complete window.
  for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
    const payload = record(row.payload);
    const item = record(payload.item);
    let author: 'bot' | 'user' | undefined;
    if (row.type === 'turn/input/accepted') author = 'user';
    else if (row.type === 'item/completed' && item.type === 'agentMessage' && item.text && item.phase !== 'commentary') author = 'bot';
    else if (row.type !== 'system/plugin/message') continue;
    // A plugin delivery can come from a job, routine, or another bot. Only
    // show an avatar when this transcript identifies the participant.
    if (messages > 0 && author) participants.add(author);
    if (author === 'bot') lastAnswerSeq = row.seq;
    messages++;
  }
  return { replies: Math.max(0, messages - 1), partialCount: truncated, lastAnswerSeq, participants: [...participants] };
}

export async function conversationFeed(threads: Threads, bot: Bot, pluginId: string, limit: number) {
  const notices = await homeNotices(threads, bot, pluginId);
  const roots = new Map(notices.map(row => [row.id, row]));
  for (const topic of bot.topics ?? []) {
    if (!topic.root || !topic.threadId) continue;
    const existing = roots.get(topic.requestId);
    roots.set(topic.requestId, { ...existing, ...topic.root, id: topic.requestId, threadId: topic.threadId,
      at: existing?.at ?? topic.createdAt });
  }
  const ordered = [...roots.values()].sort((a,b) => (b.at ?? 0) - (a.at ?? 0) || (b.noticeSeq ?? 0) - (a.noticeSeq ?? 0));
  const posts = ordered.slice(0, limit);
  // Bound concurrent reads when a user pages through older messages.
  for (let i = 0; i < posts.length; i += 4) {
    await Promise.all(posts.slice(i, i + 4).map(async post => {
      if (!post.threadId) return;
      const events = await threads.events.list({ threadId: post.threadId, types: ['turn/input/accepted','item/completed','system/plugin/message'], limit: 500, order:'desc' });
      Object.assign(post, countReplies(events));
    }));
  }
  return { posts: posts.reverse(), more: posts.length < ordered.length };
}
