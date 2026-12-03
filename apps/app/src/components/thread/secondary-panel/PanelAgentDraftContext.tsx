import { createContext, useContext, useEffect, useRef } from 'react';
import type { PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import type { TimelineRow } from '@zana-ai/zcc-server-contract';
import { z } from 'zod';
import { apiJson } from '../../../lib/fetch-with-app-surface.js';

export interface PanelAgentDraftContextValue {
  capturePromptContext(): string | undefined;
  onAssistantReply(text: string): void;
}

export const PanelAgentDraftContext = createContext<PanelAgentDraftContextValue | null>(null);

const MAX_DRAFT_CONTEXT_LENGTH = 64 * 1024;

/** Capture once at submission. The provider can read this part, but it is not part of the visible user message. */
export function capturePanelAgentPromptContext(context: PanelAgentDraftContextValue | null): PromptInput | undefined {
  const text = context?.capturePromptContext();
  if (!text?.trim()) return undefined;
  if (text.length > MAX_DRAFT_CONTEXT_LENGTH) throw new Error('The page draft is too large to send.');
  return { type: 'text', text, mentions: [], visibility: 'agent-only' };
}

const turnCompletion = z.object({
  threadId: z.string(),
  sequence: z.number().int(),
  payload: z.object({
    type: z.literal('turn/completed'),
    scope: z.object({ kind: z.literal('turn'), turnId: z.string() }),
    parentToolCallId: z.string().nullable().optional(),
    status: z.enum(['completed', 'failed', 'interrupted'])
  })
});

function latestAssistantRow(threadId: string, rows: readonly TimelineRow[]) {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row?.threadId !== threadId || row.kind !== 'conversation') continue;
    // Never fall back to a historical reply if a more recent user request has no reply.
    return row.role === 'assistant' && row.turnId && row.text.trim() ? row : undefined;
  }
}

/**
 * The live timeline contains assistant deltas and the thread may be idle after
 * Stop. Confirm the matching root turn's stored completion before exposing text.
 */
export function usePanelAgentDraftReply(threadId: string, rows: readonly TimelineRow[], timelineSequence: number, ready: boolean) {
  const context = useContext(PanelAgentDraftContext);
  const latest = ready && context ? latestAssistantRow(threadId, rows) : undefined;
  const present = useRef({ context, latest });
  present.current = { context, latest };
  const deliveredSequence = useRef(0);
  const sourceSequence = latest?.sourceSeqEnd;
  const turnId = latest?.turnId;
  const text = latest?.text;

  useEffect(() => {
    if (!turnId || !text || sourceSequence === undefined || sourceSequence <= deliveredSequence.current) return;
    // The completion event must have been included in the canonical timeline snapshot.
    if (timelineSequence <= sourceSequence) return;
    const controller = new AbortController();
    // Adapters persist the host envelope as turn.completed or the canonical provider type.
    void Promise.all(['turn.completed', 'turn/completed'].map(type => {
      const query = new URLSearchParams({ type, afterSeq: String(sourceSequence), waitMs: '0' });
      return apiJson<unknown>(`/threads/${encodeURIComponent(threadId)}/events/wait?${query}`, { signal: controller.signal });
    })).then(events => {
      if (controller.signal.aborted) return;
      const { context: current, latest: row } = present.current;
      if (!current || row?.sourceSeqEnd !== sourceSequence || row.turnId !== turnId || row.text !== text) return;
      const settled = events.map(event => turnCompletion.safeParse(event)).find(event =>
        event.success && event.data.threadId === threadId && event.data.sequence > sourceSequence
        && event.data.sequence <= timelineSequence && event.data.payload.scope.turnId === turnId
        && !event.data.payload.parentToolCallId
      );
      if (!settled?.success) return;
      deliveredSequence.current = sourceSequence;
      if (settled.data.payload.status === 'completed') current.onAssistantReply(text);
    }).catch(() => { /* An unavailable completion is never treated as success. */ });
    return () => controller.abort();
  }, [threadId, timelineSequence, sourceSequence, turnId, text]);
}
