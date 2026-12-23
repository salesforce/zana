import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { field, invalid, natural, object, type History } from './owner-state.js';
import { monitorThread, monitorThreads, sanitizeVisibleText } from './monitor.js';
import type { BotStore } from './store.js';

const kinds = new Set(['home', 'topic', 'job', 'routine', 'record']);
const pageSize = (raw: unknown) => raw === undefined ? 20 : Math.min(50, Math.max(1, natural(raw)));

export function checkedPage(kind: 'threads' | 'thread', raw: unknown): Record<string, unknown> {
  const page = object(raw);
  if (!Array.isArray(page.rows) || page.rows.length > 100) return invalid();
  if (kind === 'threads') {
    return {
      rows: page.rows.map((value) => {
        const r = object(value);
        if (!kinds.has(field(r.kind)) || typeof r.archived !== 'boolean' || typeof r.title !== 'string') invalid();
        return {
          threadId: field(r.threadId),
          kind: r.kind,
          title: sanitizeVisibleText(r.title).slice(0, 220),
          archived: r.archived,
          at: natural(r.at),
          status: field(r.status, 80)
        };
      }),
      nextCursor: page.nextCursor == null ? null : field(page.nextCursor, 512)
    };
  }
  return {
    rows: page.rows.map((value) => {
      const r = object(value);
      if (typeof r.text !== 'string' || !['user', 'assistant', 'bot', 'system', 'update'].includes(field(r.role)))
        return invalid();
      return { seq: natural(r.seq), role: r.role, text: sanitizeVisibleText(r.text) };
    }),
    nextBeforeSeq: page.nextBeforeSeq == null ? null : natural(page.nextBeforeSeq)
  };
}

export function nativeHistory(zcc: Pick<ZccPluginApi, 'sdk' | 'pluginId'>, store: BotStore): History {
  const { sdk: { threads }, pluginId } = zcc;
  return {
    async threads(bot, args) {
      const cursor = args.cursor === undefined ? undefined : field(args.cursor, 512);
      return monitorThreads(threads, pluginId, bot, store.jobsSnapshot(), { cursor, limit: pageSize(args.limit) });
    },
    async thread(bot, args) {
      if (typeof args.threadId !== 'string' || !args.threadId.trim()) return invalid('threadId is required');
      const beforeSeq = args.beforeSeq === undefined ? undefined : natural(args.beforeSeq);
      if (beforeSeq === 0) return invalid();
      return monitorThread(threads, pluginId, bot, store.jobsSnapshot(), {
        threadId: field(args.threadId), beforeSeq, limit: pageSize(args.limit)
      });
    }
  };
}
