import { createContext, useEffect, useRef, useState } from 'react';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { useThreads } from '../thread-store.js';
import { appNavigate } from './app-navigate.js';
import { inspectRouteProjectId } from './inspect-session.js';
import { getThreadRoutePath } from './route-paths.js';

export interface BotReply {
  homeId: string;
  threadId: string;
  projectId: string;
  name: string;
  title: string;
  lastAnswerSeq: number;
  sourceSeq?: number;
}

export const BotReplyNotifications = createContext<BotReply[]>([]);
export const resolveBotReply = (threadId: string) =>
  callPluginRpc('bots', 'conversationReply', { threadId }) as Promise<BotReply | null>;

export function openBotReply(reply: BotReply) {
  const path = getThreadRoutePath(reply.homeId, inspectRouteProjectId(reply.projectId));
  return appNavigate(path + '?replyThread=' + encodeURIComponent(reply.threadId));
}

export function useUnreadBotReplies(projectId: string | null) {
  // Streaming chunks advance maxSeq continuously. Inspect completed turns only.
  const keys = useThreads(state => JSON.stringify(state.threads.filter(t =>
    t.originPluginId === 'bots' && !t.archivedAt && (!projectId || projectId === t.projectId) &&
    (t.maxSeq ?? 0) > (t.lastReadSeq ?? 0) && t.status !== 'active' && t.status !== 'starting'
  ).sort((a,b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).map(t => [t.id, t.maxSeq, t.lastReadSeq ?? 0])));
  const cache = useRef(new Map<string, { seq: number; reply: BotReply | null }>());
  const [entries, setEntries] = useState<BotReply[]>([]);
  useEffect(() => {
    let cancelled = false;
    const records = JSON.parse(keys) as [string, number, number][];
    const candidates = new Set(records.map(([id]) => id));
    for (const id of cache.current.keys()) if (!candidates.has(id)) cache.current.delete(id);
    async function load() {
      const result: BotReply[] = [];
      for (let i = 0; i < records.length && !cancelled; i += 8) {
        const batch = await Promise.all(records.slice(i,i+8).map(async ([id, seq, read]) => {
          let entry = cache.current.get(id);
          if (entry?.seq !== seq) {
            const reply = await resolveBotReply(id);
            entry = {seq, reply};
            if (!cancelled) cache.current.set(id, entry);
          }
          return entry.reply && entry.reply.lastAnswerSeq > read ? entry.reply : null;
        }).map(p => p.catch(() => null)));
        result.push(...batch.filter((r): r is BotReply => !!r));
      }
      if (!cancelled) setEntries(result);
    }
    void load();
    return () => { cancelled = true; };
  }, [keys]);
  return entries;
}
