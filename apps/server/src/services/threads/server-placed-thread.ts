import {reconcileDelegations} from '../providers/server-delegation.js';
import {serverTransfersEnabled} from './server-image-input.js';
import {
  getConversationThread,
  listConversationThreadEventsWindow,
  listServerThreadsToRecover,
  SERVER_PLACEMENT_HOST_ID,
  setConversationProviderThreadId,
  type ConversationThreadRow
} from '@zana-ai/zcc-db';
import {
  reasoningLevelSchema,
  type ReasoningLevel,
  threadEventSchema,
  isStandaloneBuiltinCompactCommand,
  type PromptInput
} from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';
import { ThreadCreateError } from '../../http/thread-create.js';
import { serverThreads } from '../providers/server-threads.js';
import { finalizeInterruptedConversation } from './conversation-interrupt.js';
import { withConversationSend, type ConversationSendLease } from './conversation-send-guard.js';
import { conversationThreadView } from './conversation-thread-view.js';
import { failActiveConversationTurn, settleLiveTurnCommandFailure } from './conversation-turn-settlement.js';
import { getThreadProvider } from './thread-provider-catalog.js';
import { assertServerInput, inlineServerImages } from './server-image-input.js';
export { assertServerInput } from './server-image-input.js';

export function isServerPlacedThread(thread: Pick<ConversationThreadRow, 'hostId'>): boolean {
  return thread.hostId === SERVER_PLACEMENT_HOST_ID;
}

export function assertServerProvider(thread: ConversationThreadRow): void {
  const provider = getThreadProvider(thread.providerId);
  if (
    !isServerPlacedThread(thread) ||
    thread.environmentId !== null ||
    provider?.placement !== 'server' ||
    provider.unavailableReason
  ) {
    throw new ThreadCreateError(
      409,
      'provider_unavailable',
      'The server provider for this thread is unavailable.'
    );
  }
}

// Persist the provider's actual defaults. The generic thread event fallback
// ("default", "medium") can be invalid for a model with no reasoning support.
export async function resolveServerExecution(
  ctx: ProductHttpContext,
  providerId: string,
  requested: { model?: string; reasoningLevel?: ReasoningLevel }
): Promise<{ model: string; reasoningLevel: ReasoningLevel; supportsImages: boolean }> {
  const catalog = await serverThreads(ctx).models(providerId);
  const explicit = requested.model !== undefined && requested.model !== 'default';
  const selected = explicit
    ? [...catalog.models, ...catalog.selectedOnlyModels].find(
        (row) => row.id === requested.model || row.model === requested.model
      )
    : catalog.models.find((row) => row.isDefault);
  if (!selected)
    throw new ThreadCreateError(
      400,
      'invalid-model',
      catalog.modelLoadError?.detail ||
        getThreadProvider(providerId)?.models?.unavailableHint ||
        'No matching model is available on the server.'
    );
  const reasoning = reasoningLevelSchema.safeParse(requested.reasoningLevel ?? selected.defaultReasoningEffort);
  if (
    !reasoning.success ||
    !selected.supportedReasoningEfforts.some((effort) => effort.reasoningEffort === reasoning.data)
  ) {
    throw new ThreadCreateError(
      400,
      'invalid-reasoning-level',
      'Choose a supported reasoning level for this model.'
    );
  }
  return { model: selected.model, reasoningLevel: reasoning.data, supportsImages: selected.supportsImageInput === true };
}

export async function dispatchServerTurn(
  ctx: ProductHttpContext,
  args: {
    thread: ConversationThreadRow;
    lease: ConversationSendLease;
    input: readonly PromptInput[];
    clientRequestId: string;
    execution: { model?: string; reasoningLevel?: string; permissionMode?: string };
    initiator?: string;
    compact?: boolean;
  }
): Promise<void> {
  const { thread, lease, clientRequestId } = args;
  try {
    lease.assertCurrent();
    assertServerProvider(thread);
    const runtime = serverThreads(ctx);
    if (args.compact) {
      await runtime.compact(thread, clientRequestId);
      lease.assertCurrent();
    } else {
      const result = await runtime.submit({
        thread,
        clientRequestId,
        input: args.input,
        execution: args.execution,
        initiator: args.initiator
      });
      lease.assertCurrent();
      if (thread.providerThreadId && thread.providerThreadId !== result.providerThreadId) {
        throw new ThreadCreateError(
          409,
          'provider_thread_mismatch',
          'The server opened a different conversation.'
        );
      }
      setConversationProviderThreadId(ctx.db, thread.id, result.providerThreadId);
    }
  } catch (error) {
    const failure = lease.cancelled
      ? new ThreadCreateError(409, 'send_cancelled', 'Send cancelled by Stop or Archive')
      : error;
    settleLiveTurnCommandFailure(ctx, {
      thread,
      clientRequestId,
      commandType: thread.providerThreadId ? 'turn.submit' : 'thread.start',
      error: failure
    });
    const live = getConversationThread(ctx.db, thread.id);
    if (!lease.cancelled && live?.status === 'active') failActiveConversationTurn(ctx, live);
    throw failure;
  }
}

async function recoverThread(ctx: ProductHttpContext, id: string, lease: ConversationSendLease): Promise<void> {
  const thread = getConversationThread(ctx.db, id);
  if (!thread || thread.archivedAt || !isServerPlacedThread(thread)) return;
  try {
    assertServerProvider(thread);
    if (thread.status === 'idle' || thread.status === 'error') {
      if (thread.providerThreadId) await serverThreads(ctx).resume(thread);
      return;
    }
    if (thread.status === 'stopping') {
      await serverThreads(ctx).stop(thread);
    } else if (thread.providerThreadId) {
      // Filter by event type in SQLite. Token deltas cannot hide the admission.
      const [latest] = listConversationThreadEventsWindow(ctx.db, id, {
        limit: 1,
        type: ['client/turn/requested', 'turn/completed', 'client/turn/rejected', 'system/thread/interrupted']
      });
      const parsed = threadEventSchema.safeParse(latest?.payload);
      if (parsed.success && parsed.data.type === 'client/turn/requested') {
        const request = parsed.data;
        if (request.threadId !== id || isStandaloneBuiltinCompactCommand(request.input))
          throw new Error('Stale request');
        assertServerInput(request.input,serverTransfersEnabled(ctx,thread.providerId));
        const runtime = serverThreads(ctx);
        const { pendingRequestId } = await runtime.resume(thread);
        lease.assertCurrent();
        if (pendingRequestId === request.requestId) return;
        if (pendingRequestId !== null) throw new Error('Provider request mismatch');
        const live = getConversationThread(ctx.db, id);
        if (!live || live.archivedAt || live.status !== thread.status) return;
        const images = request.input.some(part => part.type === 'localImage');
        const supported = images && (await runtime.models(thread.providerId)).models.some(
          row => row.model === request.execution.model && row.supportsImageInput === true
        );
        const input = await inlineServerImages(ctx, thread.projectId, thread.providerId, request.input, supported);
        lease.assertCurrent();
        // A crash can separate the durable engine's answer from the product event.
        // Re-admit only to that exact session under its original idempotency key.
        await dispatchServerTurn(ctx, {
          thread: live,
          lease,
          clientRequestId: request.requestId,
          input,
          execution: request.execution,
          initiator: request.initiator
        });
        return;
      }
    }
  } catch {
    if (lease.cancelled) return;
    await serverThreads(ctx)
      .close(thread)
      .catch(() => undefined);
    if (thread.status === 'stopping') return;
  }
  const live = getConversationThread(ctx.db, id);
  if (!live || live.archivedAt || !['starting', 'active', 'stopping'].includes(live.status)) return;
  const next = finalizeInterruptedConversation(ctx.db, ctx.hub, {
    threadId: id,
    reason: thread.status === 'stopping' ? 'manual-stop' : 'host-daemon-restarted'
  });
  if (next) ctx.hub.emit('threads:updated', conversationThreadView(ctx, next));
}

/** Run once after provider registration. Recovery never claims a machine or provisions a checkout. */
export async function recoverServerPlacedThreads(ctx: ProductHttpContext): Promise<void> {
  serverThreads(ctx).idleCompaction?.start();
  if (typeof ctx.db?.sqlite?.prepare !== 'function') return;
  let after = '';
  for (;;) {
    const ids = listServerThreadsToRecover(ctx.db, after);
    if (!ids.length) return reconcileDelegations(ctx);
    for (const id of ids) {
      await withConversationSend(ctx.db, id, (lease) => recoverThread(ctx, id, lease)).catch(() => undefined);
      after = id;
    }
  }
}
