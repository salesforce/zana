import { homeUpdate } from './reply-options.js';
import { createHash } from 'node:crypto';
import type { PluginSdkThreadEventRow, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { BotValidationError, type Bot, type BotTopic } from './model.js';

export type FeedRoot = NonNullable<BotTopic['root']>;
export type FeedPost = FeedRoot & {
  id: string;
  at?: number;
  threadId?: string;
  noticeSeq?: number;
  replyOptions?: string[];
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

function eventPayload(row: PluginSdkThreadEventRow) {
  const data = record(row.payload);
  return record(data.event ?? data);
}

export function replyTitle(text: string) {
  return text.replace(/\*\*([^*\r\n]+)\*\*/gu, '$1').replace(/\s+/gu, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, '').trim().slice(0, 80) || 'Bot conversation';
}

export async function homeReplySource(threads: Threads, bot: Bot, pluginId: string, sourceSeq: number) {
  const home = bot.mainThreadId;
  if (!home) throw new BotValidationError('Open the bot conversation first.');
  const requestId = noticeKey(home, sourceSeq);
  const existing = bot.topics?.find(topic => topic.requestId === requestId && topic.root?.author === 'bot');
  if (existing?.root) return { root: existing.root, requestId, at: existing.createdAt, threadId: existing.threadId };

  const [row] = await threads.events.list({ threadId: home, beforeSeq: sourceSeq + 1,
    types: ['item/completed', 'system/plugin/message'], limit: 1, order: 'desc' });
  if (row?.seq !== sourceSeq) throw new BotValidationError('This bot message is no longer available.');
  const payload = eventPayload(row);
  const item = record(payload.item);
  const notice = row.type === 'system/plugin/message' && payload.pluginId === pluginId;
  const answer = row.type === 'item/completed' && item.type === 'agentMessage' && item.phase !== 'commentary';
  const text = notice ? payload.text : answer ? item.text : undefined;
  if (typeof text !== 'string' || !text.trim()) throw new BotValidationError('Choose a bot answer or update to continue.');
  const turnId = record(payload.scope).turnId;
  const question = answer && typeof turnId === 'string'
    ? await originalQuestion(threads, home, sourceSeq, turnId) : undefined;
  const root: FeedRoot = { author: 'bot', text: (notice ? homeUpdate(text).text : text).slice(0, 16_000), sourceSeq, ...(question && { question }) };
  return { root, requestId, at: row.createdAt, threadId: undefined };
}

async function originalQuestion(threads: Threads, threadId: string, beforeSeq: number, turnId: string) {
  const events = await threads.events.list({ threadId, beforeSeq, limit: 500, order: 'desc',
    types: ['turn/input/accepted', 'client/turn/requested'] });
  const accepted = events.filter(row => row.type === 'turn/input/accepted').map(eventPayload)
    .filter(data => record(data.scope).turnId === turnId);
  const first = accepted.at(-1)?.clientRequestId;
  if (typeof first !== 'string') return undefined;
  const request = events.filter(row => row.type === 'client/turn/requested').map(eventPayload)
    .find(data => data.requestId === first);
  if (!Array.isArray(request?.input)) return undefined;
  return request.input.map(record).flatMap(part =>
    part.type === 'text' && part.visibility !== 'agent-only' && typeof part.text === 'string' ? [part.text] : []
  ).join('\n').trim().slice(0, 8000) || undefined;
}

export async function homeNotices(threads: Threads, bot: Bot, pluginId: string): Promise<FeedPost[]> {
  const home = bot.mainThreadId;
  if (!home) return [];
  const rows = await threads.events.list({ threadId: home, types: ['system/plugin/message'], limit: 500, order: 'desc' });
  return rows.flatMap(row => {
    const p = record(row.payload);
    if (p.pluginId !== pluginId || typeof p.text !== 'string' || !p.text.trim()) return [];
    return [{ id: noticeKey(home, row.seq), noticeSeq: row.seq, author: 'bot', ...homeUpdate(p.text),
      at: (row as PluginSdkThreadEventRow & {createdAt?: number}).createdAt, replies: 0 }];
  });
}

export async function findingSource(threads: Threads, homeId: string, pluginId: string, deliveryHash: string) {
  const rows = await threads.events.list({ threadId: homeId, types: ['system/plugin/message'], limit: 500, order: 'desc' });
  return rows.find(row => {
    const payload = eventPayload(row);
    return payload.pluginId === pluginId && payload.deliveryHash === deliveryHash;
  })?.seq;
}

export const REPLY_EVENTS = ['turn/input/accepted', 'item/completed', 'system/plugin/message'];

export function countReplies(rows: PluginSdkThreadEventRow[], pluginId?: string) {
  const participants = new Set<'bot' | 'user'>();
  const botTurns = new Set<string>();
  let messages = 0;
  let lastAnswerSeq = 0;
  const truncated = rows.length === 500;
  // Count in sequence order. The original post is the first message in a complete window.
  for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
    const payload = eventPayload(row);
    const item = record(payload.item);
    let author: 'bot' | 'user' | undefined;
    let sameBotTurn = false;
    if (row.type === 'turn/input/accepted') author = 'user';
    else if (row.type === 'item/completed' && item.type === 'agentMessage' && item.text && item.phase !== 'commentary') {
      author = 'bot';
      const turnId = record(payload.scope).turnId;
      if (typeof turnId === 'string' && turnId) {
        sameBotTurn = botTurns.has(turnId);
        botTurns.add(turnId);
      }
    }
    else if (row.type !== 'system/plugin/message') continue;
    else if (messages > 0 && pluginId && payload.pluginId === pluginId && payload.text) author = 'bot';
    // A plugin delivery can come from a job, routine, or another bot. Only
    // show an avatar when this transcript identifies the participant.
    if (author === 'bot') lastAnswerSeq = row.seq;
    if (sameBotTurn) continue;
    if (messages > 0 && author) participants.add(author);
    messages++;
  }
  return { replies: Math.max(0, messages - 1), partialCount: truncated, lastAnswerSeq, participants: [...participants] };
}

export async function conversationFeed(threads: Threads, bot: Bot, pluginId: string, limit: number) {
  const notices = await homeNotices(threads, bot, pluginId);
  const roots = new Map(notices.map(row => [row.id, row]));
  const threadsBySource: Array<{ sourceSeq: number; threadId: string }> = [];
  for (const topic of bot.topics ?? []) {
    if (!topic.root || !topic.threadId) continue;
    const existing = roots.get(topic.requestId);
    if (topic.root.sourceSeq !== undefined) {
      if (bot.mainThreadId && noticeKey(bot.mainThreadId, topic.root.sourceSeq) === topic.requestId) {
        threadsBySource.push({ sourceSeq: topic.root.sourceSeq, threadId: topic.threadId });
      }
      if (!existing) continue;
    }
    roots.set(topic.requestId, { ...existing, ...topic.root, id: topic.requestId, threadId: topic.threadId,
      at: existing?.at ?? topic.createdAt });
  }
  const ordered = [...roots.values()].sort((a,b) => (b.at ?? 0) - (a.at ?? 0) || (b.noticeSeq ?? 0) - (a.noticeSeq ?? 0));
  const posts = ordered.slice(0, limit);
  // Topics can appear both as a feed post and as a link from a native timeline row.
  const threadIds = [...new Set([...posts, ...threadsBySource].flatMap(row => row.threadId ? [row.threadId] : []))];
  const counts = new Map<string, ReturnType<typeof countReplies>>();
  for (let i = 0; i < threadIds.length; i += 4) {
    await Promise.all(threadIds.slice(i, i + 4).map(async threadId => {
      const events = await threads.events.list({ threadId, types: REPLY_EVENTS, limit: 500, order:'desc' });
      counts.set(threadId, countReplies(events, pluginId));
    }));
  }
  return {
    posts: posts.reverse().map(post => post.threadId ? { ...post, ...counts.get(post.threadId) } : post),
    more: posts.length < ordered.length,
    ...(threadsBySource.length > 0 && { threadsBySource: threadsBySource.map(topic => ({ ...topic, ...counts.get(topic.threadId) })) })
  };
}
