import { historyQueryWorker } from './history-query-worker.js';
import { conversationHistoryQuery, THREAD_HISTORY_PAGE_SIZE, type ZccDatabase } from '@zana-ai/zcc-db';
import type { ThreadHistoryPage, ThreadHistoryQuery, ThreadHistoryRow } from '@zana-ai/zcc-domain/product';

export { THREAD_HISTORY_PAGE_SIZE };

function formatHistory(rows: Array<ThreadHistoryRow & { unavailableReason: string | null; matchingPayload?: string | null }>, offset: number, providers: readonly { id: string; displayName: string }[], query?: string): ThreadHistoryPage {
  return {
    rows: rows.slice(0, THREAD_HISTORY_PAGE_SIZE).map(({ unavailableReason, matchingPayload, preview, ...row }) => ({
      ...row, ...(preview ? { preview: preview.replace(/\s+/g, ' ').trim() } : {}), ...(matchingPayload ? matchedMessage(matchingPayload, query ?? '') : {}), providerLabel: providers.find((provider) => provider.id === row.providerId)?.displayName, ...(unavailableReason ? { unavailableReason } : {})
    })),
    ...(rows.length > THREAD_HISTORY_PAGE_SIZE ? { nextOffset: offset + THREAD_HISTORY_PAGE_SIZE } : {})
  };
}

export function conversationHistory(db: ZccDatabase, query: ThreadHistoryQuery, providers: readonly { id: string; displayName: string }[] = []): ThreadHistoryPage {
  const { sql, params, offset } = conversationHistoryQuery(query);
  const rows = db.sqlite.prepare(sql).all(...params) as Array<ThreadHistoryRow & { unavailableReason: string | null }>;
  return formatHistory(rows, offset, providers, query.query);
}

/** Expensive search uses a read-only connection in a bounded worker, with identical filters. */
export async function conversationHistoryAsync(db: ZccDatabase, query: ThreadHistoryQuery, providers: readonly { id: string; displayName: string }[] = []): Promise<ThreadHistoryPage> {
  if ((!query.query?.trim() && !query.includePreview) || db.file === ':memory:') return conversationHistory(db, query, providers);
  const { sql, params, offset } = conversationHistoryQuery(query);
  const rows = await historyQueryWorker<ThreadHistoryRow & { unavailableReason: string | null }>(db.file, sql, params);
  return formatHistory(rows, offset, providers, query.query);
}

function matchedMessage(serialized: string, query: string): Pick<ThreadHistoryRow,'matchingMessage'> {
  try {
    const {sequence, payload} = JSON.parse(serialized);
    const texts = (value: unknown): string[] => {
      if (typeof value === 'string') return [value];
      if (Array.isArray(value)) return value.flatMap(texts);
      if (value && typeof value === 'object') {
        const part = value as {text?:unknown;content?:unknown};
        return [...texts(part.text), ...texts(part.content)];
      }
      return [];
    };
    const text = texts(payload.input ?? payload.prompt ?? payload.event?.item ?? payload.item ?? payload.text).join('\n');
    const at = text.toLowerCase().indexOf(query.toLowerCase());
    if (at < 0 || !Number.isSafeInteger(sequence)) return {};
    const start = Math.max(0, at - 80);
    return {matchingMessage:{sequence, text:(start ? '…' : '') + text.slice(start,start+240) + (text.length > start+240 ? '…' : '')}};
  } catch { return {}; }
}
