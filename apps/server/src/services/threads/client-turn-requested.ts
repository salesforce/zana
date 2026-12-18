import { appendConversationThreadEvent } from '@zana-ai/zcc-db';
import {
  encodeClientTurnRequestIdNumber,
  promptInputSchema,
  threadEventSchema,
  threadScope,
  type PermissionMode,
  type MessageSource,
  type PromptInput,
  type ReasoningLevel,
  type ThreadEvent
} from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';

function promptInputForTurn(prompt: readonly string[], promptInput?: unknown): PromptInput[] {
  if (Array.isArray(promptInput)) {
    const parsed: PromptInput[] = [];
    for (const part of promptInput) {
      const result = promptInputSchema.safeParse(part);
      if (result.success) parsed.push(result.data);
    }
    if (parsed.length > 0) return parsed;
  }
  return prompt
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
    .map((text) => ({ type: 'text' as const, text, mentions: [] }));
}

export function appendClientTurnRequested(
  ctx: ProductHttpContext,
  args: {
    threadId: string;
    prompt: readonly string[];
    promptInput?: unknown;
    kind: 'thread-start' | 'new-turn' | 'steer';
    expectedTurnId?: string | null;
    clientRequestId?: string;
    permissionMode?: PermissionMode;
    model?: string;
    reasoningLevel?: ReasoningLevel;
    serviceTier?: string;
    acpMode?: string;
    senderThreadId?: string;
    messageSource?: MessageSource;
  }
): string | undefined {
  const input = promptInputForTurn(args.prompt, args.promptInput);
  if (input.length === 0) return undefined;

  const requestId = args.clientRequestId ?? encodeClientTurnRequestIdNumber({
    value: Date.now() * 1000 + Math.floor(Math.random() * 1000)
  });
  const parsed = threadEventSchema.safeParse({
    type: 'client/turn/requested',
    threadId: args.threadId,
    scope: threadScope(),
    direction: 'outbound',
    requestId,
    source: args.kind === 'thread-start' ? 'spawn' : 'tell',
    initiator: args.senderThreadId ? 'agent' : 'user',
    senderThreadId: args.senderThreadId ?? null,
    ...(args.messageSource ? { messageSource: args.messageSource } : {}),
    input,
    target: args.kind === 'steer'
      ? { kind: 'steer', expectedTurnId: args.expectedTurnId ?? null }
      : { kind: args.kind },
    request: {
      method: args.kind === 'thread-start' ? 'thread/start' : 'turn/start',
      params: {}
    },
    execution: {
      model: args.model?.trim() || 'default',
      serviceTier: args.serviceTier ?? 'default',
      reasoningLevel: args.reasoningLevel ?? 'medium',
      permissionMode: args.permissionMode ?? 'accept-edits',
      source: 'client/turn/requested',
      // Only record a native role when the turn actually carried one, so a
      // thread that never picked reads back null (picker stays neutral).
      ...(args.acpMode?.trim() ? { acpMode: args.acpMode.trim() } : {})
    }
  });
  if (!parsed.success) return undefined;

  const event = parsed.data as ThreadEvent;
  const stored = appendConversationThreadEvent(ctx.db, {
    threadId: args.threadId,
    type: event.type,
    payload: event
  });
  ctx.hub.emit('threads:event', {
    threadId: args.threadId,
    sequence: stored.sequence,
    kind: 'thread.event',
    type: event.type,
    payload: event
  });
  return requestId;
}
