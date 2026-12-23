import { listVisibleConversationThreads, visibleConversationThreadsById, type ConversationThreadRow } from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { conversationHistoryAsync } from './conversation-history.js';
import { conversationThreadViews, type ConversationThreadView } from './conversation-thread-view.js';

const THREAD_SEARCH_SCAN_CAP = 200;
const THREAD_SEARCH_RESULT_CAP = 25;

function haystackForThread(thread: ConversationThreadRow): string {
  return [thread.title, thread.id, thread.providerId, thread.projectId].filter(Boolean).join(' ').toLowerCase();
}

export function searchConversationThreads(ctx: ProductHttpContext, query: string, projectId?: string | null) {
  const needle = query.trim().toLowerCase();
  if (!needle) return { threads: [] as ConversationThreadView[] };
  // Search fields already exist on the raw row. Fetch badges, read markers
  // and environment details only for the matches we will actually return.
  const matches = listVisibleConversationThreads(ctx.db, { limit: THREAD_SEARCH_SCAN_CAP })
    .filter(row => (!projectId || row.projectId === projectId) && haystackForThread(row).includes(needle))
    .slice(0, THREAD_SEARCH_RESULT_CAP);
  return { threads: matches.length ? conversationThreadViews(ctx, matches) : [] };
}

export function resolveConversationMentions(ctx: ProductHttpContext, query: string, projectId?: string | null) {
  return searchConversationThreads(ctx, query, projectId);
}

/** Search saved messages across all history, independent of the live roster cap. */
export async function searchConversationThreadsWithHistory(ctx: ProductHttpContext, query: string, projectId?: string | null) {
  if (!query.trim()) return { threads: [] };
  const page = await conversationHistoryAsync(ctx.db, { query, ...(projectId ? { projectId } : {}) });
  const matches = page.rows.slice(0, THREAD_SEARCH_RESULT_CAP);
  const rows = visibleConversationThreadsById(ctx.db, matches.map(row => row.id), projectId || null);
  if (!rows.length) return { threads: [] };
  const snippets = new Map(matches.map(row => [row.id, row.matchingMessage]));
  const threads = conversationThreadViews(ctx, rows).map(thread => {
    const matchingMessage = snippets.get(thread.id);
    return matchingMessage ? { ...thread, matchingMessage } : thread;
  });
  return { threads };
}
