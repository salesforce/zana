import {
  isThreadQueueAutoSendPaused,
  listDeferredThreadMessages,
  type DeferredThreadMessageRow
} from '@zana-ai/zcc-db';
import { MODERN_SQUAD_PRIVATE_NAMESPACE } from '@zana-ai/zcc-domain/squad-origin';
import { messageSourceSchema } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';

function parsedDeferredPayload(payload: string): { input?: unknown; senderThreadId?: unknown; messageSource?: unknown } | null {
  try {
    const parsed = JSON.parse(payload) as { input?: unknown; senderThreadId?: unknown; messageSource?: unknown };
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function textFromDeferredPayload(parsed: ReturnType<typeof parsedDeferredPayload>): string {
  try {
    const input = parsed?.input;
    if (typeof input === 'string') return input.trim();
    if (!Array.isArray(input)) return '';
    return input
      .flatMap((part) => {
        if (!part || typeof part !== 'object') return [];
        if ((part as { visibility?: unknown }).visibility === 'agent-only') return [];
        if ((part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string') {
          return [(part as { text: string }).text];
        }
        return [];
      })
      .join('\n')
      .trim();
  } catch {
    return '';
  }
}

export function conversationNextTurnItemView(row: DeferredThreadMessageRow) {
  const parsed = parsedDeferredPayload(row.payload);
  const source = parsed?.messageSource ? messageSourceSchema.safeParse(parsed.messageSource) : null;
  const notice = source && source.success && source.data.pluginId === MODERN_SQUAD_PRIVATE_NAMESPACE
    && source.data.kind === 'job' && source.data.squadNotice;
  return {
    id: row.id,
    status: row.status,
    paused: row.paused,
    sendAfter: row.sendAfter,
    failureReason: row.failureReason,
    retryAt: row.retryAt ?? null,
    failureCount: row.failureCount ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    text: textFromDeferredPayload(parsed),
    senderThreadId: typeof parsed?.senderThreadId === 'string' ? parsed.senderThreadId.trim() || null : null,
    ...(notice ? { squadNotice: notice } : {})
  };
}

export function conversationNextTurnView(ctx: Pick<ProductHttpContext, 'db'>, threadId: string) {
  const items = listDeferredThreadMessages(ctx.db, threadId)
    .map(conversationNextTurnItemView);
  return {
    paused: isThreadQueueAutoSendPaused(ctx.db, threadId),
    items
  };
}
