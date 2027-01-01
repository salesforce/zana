import {serverTransfersEnabled} from './server-image-input.js';
import { serverThreads } from '../providers/server-threads.js';
import { inlineServerImages } from './server-image-input.js';
import { assertServerInput, assertServerProvider, dispatchServerTurn, isServerPlacedThread, resolveServerExecution } from './server-placed-thread.js';
import { squadDeliveryPending, stopDirectSquadDeliveries } from './squad-delivery-queue.js';
import { MODERN_SQUAD_PRIVATE_NAMESPACE, MODERN_SQUAD_THREAD_ORIGIN } from '@zana-ai/zcc-domain/squad-origin';
import { assertPeerDispatch, getPeerReview, markPeerDelivered, quarantineLegacyPeerMessages } from './thread-peer-review.js';
import { assertRecordPageMatches, authorizeRecord, recordConversationInput } from '../../http/record-conversation.js';
import { authorizedServiceTier } from './provider-service-tier.js';
import { normalizePortableAttachments } from '../projects/portable-attachments.js';
import { attachmentPathResolverForHost } from '../projects/host-attachments.js';
import { assertPlanImplementationReady, assertPlanRevision } from './conversation-plan-implementation.js';
import { withConversationSend, withConversationSendCancellation, type ConversationSendLease } from './conversation-send-guard.js';
import {
  archiveConversationThread,
  recordConversationPage,
  bindRecordFork,
  clearConversationSessionOpen,
  clearConversationSessionsOpenForHost,
  consumeDispatchAdmissionOverride,
  createConversationThread,
  getConversationThread,
  getEnvironment,
  getThreadExecutionState,
  getThreadPluginMetadata,
  listConversationThreadEvents,
  listDueDeferredThreadMessages,
  listExecutionHosts,
  listLiveConversationThreadsForHost,
  listOpenSessionConversationThreadsForHost,
  setConversationProviderThreadId,
  unarchiveConversationThread,
  type ConversationThreadRow
} from '@zana-ai/zcc-db';
import { randomUUID } from 'node:crypto';
import {
  buildForkTranscriptSeed,
  canCloneProviderSession,
  copyForkSourceHistory,
  describeCopiedForkStart,
  resolveConversationForkPoint
} from './conversation-fork-history.js';
import {
  awaitsSteerTarget,
  DeferredAdmissionWait,
  DeferredPermissionPolicyWait,
  deferConversationSend,
  dropDeferredConversationMessages,
  flushDeferredConversationMessages,
  flushHeldConversationSteers,
  isSteerSendMode,
  pauseConversationQueue,
  resumeConversationQueue,
  sendDeferredConversationMessage
} from './conversation-deferred-messages.js';
import type { ProductHttpContext } from '../../http/product-context.js';
import type { HostRpcCommand } from '@zana-ai/zcc-contracts/host-rpc';
import type { PermissionMode, ReasoningLevel, PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import { ThreadCreateError } from '../../http/thread-create.js';
import {
  isHostOfflineError,
  isHostRpcTimeout,
  type ThreadSendMode
} from './conversation-dispatch-checkpoint.js';
import { conversationThreadView, flattenThreadInput } from './conversation-create.js';
import {
  isPlanExecutionMode,
  requestedExecutionModeFromTurn,
  claudeCodePermissionModeForTurn
} from './conversation-execution-mode.js';
import { derivedProviderOptionsForCommand } from './derived-provider-options.js';
import { attachmentMarkersFromInput, hostPromptInputFromInput, resolvePromptAttachmentPath } from '../projects/attachments.js';
import { resolveActivePlanTurn } from './conversation-timeline.js';
import { emitDispatchOverrideAudit, emitPluginThreadEvent } from '../../plugins/thread-events.js';
import { appendClientTurnRequested } from './client-turn-requested.js';
import { recoverConversationProviderThreadId } from './conversation-provider-identity.js';
import { scheduleEnvironmentRetire } from '../environments/environment-cleanup.js';
import { revokeThreadDesktopBrowserControl } from '../desktop-browsers.js';
import {
  isUnknownThreadHostError,
  resumeConversationOnHost,
  threadResumeFields
} from './conversation-host-rpc.js';
import {
  settleLiveTurnCommandFailure
} from './conversation-turn-settlement.js';
import { startLiveTurnCommand } from './conversation-live-turn.js';
import { LIVE_TURN_COMMAND_TIMEOUT_MS } from '../../http/host-hub.js';
import { archiveConversationOnHost, unarchiveConversationOnHost } from './thread-host-commands.js';
import { collectConversationArchiveDescendants } from './conversation-child-ops.js';
import { bridgeLaunchForProvider, getThreadProvider, waitForThreadProvider } from './thread-provider-catalog.js';
import { isRemoteToolProxyActive, remoteWorkspacePath, threadLaunchRemote } from './remote-tool-proxy.js';
import { toRemoteStartPathHost } from '../hosts/host-public.js';
import { preparedThreadEvent, readLastThreadExecution } from './thread-last-execution.js';
import { validateProviderModelSelection } from './provider-model-validation.js';
import { threadPermissionMode } from './thread-permission-mode.js';
import {
  copyThreadSkillSelection,
  threadAutomatedSkillIds,
  threadSkillSelection
} from './thread-automated-skill-selection.js';
import { packConversationSessionTooling } from './conversation-session-tools.js';
import { withResolvedPluginMentionContext } from '../../plugins/plugin-mentions.js';
import {
  threadPathMentionReaders,
  withResolvedPathMentionContext
} from '../../plugins/path-mentions.js';
import { appendStopRequestedEvent, finalizeInterruptedConversation } from './conversation-interrupt.js';
import { settleDanglingBackgroundTasksForStoppedThread } from './conversation-background-task-reconciliation.js';
import {
  markOwningThreadPlanTasksInterrupted,
  recordThreadExecutionMode
} from './conversation-plan.js';
import { applyLoggedConversationLifecycleEvent } from './conversation-lifecycle-outcome.js';
import { admissionPromptFromInput } from '../../plugins/admission-prompt.js';
import { admissionRefusal, admitDispatch } from './dispatch-service.js';
import type { DispatchOrigin } from '@zana-ai/zcc-domain';
import type { MessageSource } from '@zana-ai/zcc-domain/thread-runtime';
import { findOpenConversationTurn } from './conversation-host-recovery.js';
import {
  ensureConversationThreadIsWritable,
  ensureRuntimeCanAcceptActiveSend,
  resolveConversationSendMode,
  shouldQueueGhostActiveSend
} from './conversation-send-request.js';
import { isManualCompactionActive } from './conversation-compaction-state.js';
import {
  prependDeferredFirstTurnContext,
  resolveDeferredFirstTurnContext
} from './conversation-deferred-first-turn.js';

export type { ThreadSendMode } from './conversation-dispatch-checkpoint.js';

type ThreadStartCommand = Extract<HostRpcCommand, { type: 'thread.start' }>;
type ExistingEnvironment = NonNullable<ThreadStartCommand['existingEnvironment']>;

export async function sendConversationTurn(
  ctx: ProductHttpContext,
  threadId: string,
  input: unknown,
  mode: ThreadSendMode = 'auto',
  execution?: {
    permissionMode?: PermissionMode;
    model?: string;
    reasoningLevel?: ReasoningLevel;
    serviceTier?: string;
    acpMode?: string;
    claudeCodePermissionMode?: 'plan';
    providerOptions?: Record<string, unknown>;
  },
  options: { recordPageContext?: unknown; squadDeliveryKey?: string; peerReviewId?: string; senderThreadId?: string; messageSource?: MessageSource; drain?: boolean; resumeQueue?: boolean; compact?: boolean; idleEligible?: () => boolean; planRevision?: number; skipAdmission?: boolean; origin?: DispatchOrigin; retainQueuedRow?: boolean; queuedDelivery?: boolean } = {}
): Promise<ConversationThreadRow> {
  return withConversationSend(ctx.db, threadId, lease => {
    if (options.idleEligible && !options.idleEligible()) throw new ThreadCreateError(409, 'not_idle', 'Idle compaction is no longer eligible');
    if (options.senderThreadId) assertPeerDispatch(ctx, threadId, options.senderThreadId, options.peerReviewId, input);
    const current = () => !options.squadDeliveryKey || squadDeliveryPending(ctx.db, threadId, options.squadDeliveryKey);
    const guarded: ConversationSendLease = options.senderThreadId || options.squadDeliveryKey ? {
      get cancelled() { return lease.cancelled || !current(); },
      retain: () => lease.retain(),
      assertCurrent() {
        lease.assertCurrent();
        if (!current()) throw new ThreadCreateError(409, 'send_cancelled', 'Squad assignment has ended');
        if (options.senderThreadId) assertPeerDispatch(ctx, threadId, options.senderThreadId, options.peerReviewId);
      }
    } : lease;
    return sendConversationTurnWithLease(guarded, ctx, threadId, input, mode, execution, options);
  });
}

async function sendConversationTurnWithLease(
  lease: ConversationSendLease,
  ctx: ProductHttpContext,
  threadId: string,
  input: unknown,
  mode: ThreadSendMode = 'auto',
  execution?: {
    permissionMode?: PermissionMode;
    model?: string;
    reasoningLevel?: ReasoningLevel;
    serviceTier?: string;
    acpMode?: string;
    claudeCodePermissionMode?: 'plan';
    providerOptions?: Record<string, unknown>;
  },
  options: { recordPageContext?: unknown; squadDeliveryKey?: string; peerReviewId?: string; senderThreadId?: string; messageSource?: MessageSource; drain?: boolean; resumeQueue?: boolean; compact?: boolean; idleEligible?: () => boolean; planRevision?: number; skipAdmission?: boolean; origin?: DispatchOrigin; retainQueuedRow?: boolean; queuedDelivery?: boolean } = {}
): Promise<ConversationThreadRow> {
  const thread = getConversationThread(ctx.db, threadId);
  if (!thread) {
    throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
  }
  let live = recoverConversationProviderThreadId(ctx.db, thread);
  if (options.planRevision !== undefined) assertPlanImplementationReady(ctx, live, options.planRevision);
  ensureConversationThreadIsWritable(live);
  const record = thread.originPluginId ? recordConversationPage(ctx.db, threadId) : undefined;
  if (record) assertRecordPageMatches(record, options.recordPageContext);
  const recordContent = record ? await authorizeRecord(ctx, record) : undefined;
  lease.assertCurrent();
  if (!options.skipAdmission) {
    const outcome = await admitDispatch(ctx, {
      threadId: live.id,
      projectId: live.projectId,
      surface: 'modern',
      entry: 'reply',
      origin: options.origin ?? 'user',
      prompt: admissionPromptFromInput(input)
    }, () => {
      lease.assertCurrent();
      const current = getConversationThread(ctx.db, threadId);
      if (!current) throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
      ensureConversationThreadIsWritable(current);
    });
    lease.assertCurrent();
    if (outcome.decision.action === 'reject') {
      throw new ThreadCreateError(409, 'dispatch_rejected', outcome.decision.message);
    }
    if (outcome.decision.action === 'wait') {
      if (options.idleEligible) throw new ThreadCreateError(409, 'dispatch_waiting', 'Idle compaction cannot be queued');
      const admission = {
        generation: outcome.generation,
        overrideable: outcome.decision.overrideable,
        reason: outcome.decision.reason,
        pluginId: outcome.pluginId
      };
      if (options.retainQueuedRow) throw new DeferredAdmissionWait(admission);
      deferConversationSend(ctx, {
        threadId: live.id,
        input,
        mode,
        execution,
        admission,
        squadDeliveryKey: options.squadDeliveryKey, peerReviewId: options.peerReviewId, senderThreadId: options.senderThreadId, messageSource: options.messageSource
      });
      ctx.hub.emit('threads:updated', conversationThreadView(ctx, live));
      return live;
    }
  }
  const serverPlaced = isServerPlacedThread(live);
  if (serverPlaced) assertServerProvider(live);
  else if (!live.environmentId) {
    throw new ThreadCreateError(409, 'environment_not_ready', 'thread has no environment');
  }
  if (!serverPlaced) input = await normalizePortableAttachments(ctx, input, live.projectId, live.hostId);
  lease.assertCurrent();
  let deliveryMode = execution?.permissionMode;
  if (options.queuedDelivery) {
    // G8: a queued message runs under the thread's CURRENT applied mode, whatever mode it was
    // queued under (a missing row keeps the payload mode). While a change is applying it stays
    // queued, never dropped; the D8 409 does not apply to queued delivery.
    const resolved = await ctx.threadPermissionPolicy?.resolveQueuedMode(live.id, deliveryMode);
    lease.assertCurrent();
    if (resolved?.kind === 'hold') throw new DeferredPermissionPolicyWait();
    if (resolved) deliveryMode = resolved.mode;
  } else if (ctx.threadPermissionPolicy) {
    // D9: a send or steer waits while a permission change is applying, then sees the settled
    // policy; 409 `settings_applying` after the RPC timeout. Waits outside every lock.
    await ctx.threadPermissionPolicy.waitUntilSettled(live.id);
    lease.assertCurrent();
    // D8 (live sends only): an explicit mode that contradicts the acknowledged policy is refused.
    if (!options.drain && !options.retainQueuedRow && !options.resumeQueue) {
      ctx.threadPermissionPolicy.assertSendModeMatches(live.id, execution?.permissionMode);
    }
  }
  const permissionMode = threadPermissionMode(ctx, live, deliveryMode);
  const lastExecution = readLastThreadExecution(ctx, live.id);
  const explicitServiceTier = execution?.serviceTier !== undefined;
  const switchModel = execution?.model !== undefined && execution.model !== lastExecution.model;
  execution = {
    ...execution,
    model: execution?.model ?? lastExecution.model ?? undefined,
    reasoningLevel: execution?.reasoningLevel ?? (serverPlaced && switchModel ? undefined : lastExecution.reasoningLevel ?? undefined),
    acpMode: execution?.acpMode ?? lastExecution.acpMode ?? undefined,
    serviceTier: execution?.serviceTier ?? lastExecution.serviceTier
  };
  const serviceTier = authorizedServiceTier(ctx, live.providerId, execution.serviceTier, {inherited:!explicitServiceTier});
  execution.serviceTier = serviceTier;
  let packedExecution = { ...execution, permissionMode, serviceTier };
  const requestedMode = requestedExecutionModeFromTurn({ acpMode: execution?.acpMode, input });
  if (!serverPlaced && options.compact !== true) {
    const claudeCodePermissionMode = claudeCodePermissionModeForTurn(live.providerId, requestedMode);
    const providerOptions = await derivedProviderOptionsForCommand({
      providerId: live.providerId,
      threadId: live.id,
      projectId: live.projectId,
      model: execution?.model,
      permissionMode,
      promptMode: requestedMode === 'plan' ? 'plan' : undefined,
      plugins: ctx.plugins,
    skillSelection: threadSkillSelection(ctx.db, live.id)
    });
    lease.assertCurrent();
    packedExecution = {
      ...execution,
      permissionMode,
      serviceTier,
      ...(claudeCodePermissionMode ? { claudeCodePermissionMode } : {}),
      ...(providerOptions ? { providerOptions } : {})
    };
  }
  const pending = ctx.pendingInteractions.hasPendingThreadInteraction(threadId);
  if (pending && mode === 'start') {
    throw new ThreadCreateError(
      409,
      'awaiting_user_interaction',
      'Thread is awaiting user interaction. Resolve the pending interaction before sending another prompt.'
    );
  }
  const threadActive = live.status === 'active' || live.status === 'starting';
  const hostOnline = serverPlaced || ctx.hostHub.connectedHostIds?.().includes(live.hostId) === true;
  if (serverPlaced && threadActive && (options.drain || isSteerSendMode(mode) || mode === 'start')) {
    throw new ThreadCreateError(409, 'already_active', 'Wait for the active server turn to finish.');
  }
  const explicitRootSend = options.drain !== true && !options.squadDeliveryKey && mode !== 'queue-if-active';
  if (!options.idleEligible && (explicitRootSend || options.resumeQueue)) {
    resumeConversationQueue(ctx, live.id);
  }
  const ghostQueue = shouldQueueGhostActiveSend(ctx, live, mode);
  if (options.compact !== true && isManualCompactionActive(ctx, live.id) && options.drain !== true) {
    deferConversationSend(ctx, { threadId: live.id, input, mode, execution, squadDeliveryKey: options.squadDeliveryKey, peerReviewId: options.peerReviewId, senderThreadId: options.senderThreadId, messageSource: options.messageSource });
    ctx.hub.emit('threads:updated', conversationThreadView(ctx, live));
    return live;
  }
  // Direct follow-ups wait only on this thread. The global concurrency cap
  // belongs to host-reconnect fan-out; queuing an idle thread here leaves it
  // without a completion event to trigger its drain.
  const shouldQueue = options.drain !== true && (
    ghostQueue
    || pending
    || !hostOnline
    || ((mode === 'queue-if-active' || serverPlaced) && threadActive)
    // Steering before the host has the session: hold it, then steer once it does.
    || (isSteerSendMode(mode) && awaitsSteerTarget(ctx.db, live))
  );
  if (shouldQueue) {
    if (options.idleEligible) throw new ThreadCreateError(409, 'not_idle', 'Idle compaction cannot be queued');
    deferConversationSend(ctx, { threadId: live.id, input, mode, execution, squadDeliveryKey: options.squadDeliveryKey, peerReviewId: options.peerReviewId, senderThreadId: options.senderThreadId, messageSource: options.messageSource });
    ctx.hub.emit('threads:updated', conversationThreadView(ctx, live));
    return live;
  }
  // Deferred messages retain only their user input. Every queue drain obtains fresh authorization and data.
  const dispatchInput = record ? await recordConversationInput(ctx, input, record, undefined, recordContent) : input;
  let resolvedMode = resolveConversationSendMode(live, mode);
  ensureRuntimeCanAcceptActiveSend(ctx, live, resolvedMode);
  const pluginInput = await withResolvedPluginMentionContext(ctx.plugins, dispatchInput);
  const resolvedInput = prependDeferredFirstTurnContext(
    serverPlaced ? pluginInput : await withResolvedPathMentionContext(pluginInput, threadPathMentionReaders(ctx, live.id)),
    resolveDeferredFirstTurnContext(ctx, live.id)
  );
  lease.assertCurrent();
  if (options.planRevision !== undefined) assertPlanImplementationReady(ctx, getConversationThread(ctx.db, threadId) ?? live, options.planRevision);
  live = recoverConversationProviderThreadId(ctx.db, getConversationThread(ctx.db, threadId) ?? live);
  ensureConversationThreadIsWritable(live);
  if (options.drain !== true && mode === 'queue-if-active' && (live.status === 'active' || live.status === 'starting')) {
    deferConversationSend(ctx, { threadId: live.id, input, mode, execution, squadDeliveryKey: options.squadDeliveryKey, peerReviewId: options.peerReviewId, senderThreadId: options.senderThreadId, messageSource: options.messageSource });
    ctx.hub.emit('threads:updated', conversationThreadView(ctx, live));
    return live;
  }
  resolvedMode = resolveConversationSendMode(live, mode);
  const textPrompt = flattenThreadInput(resolvedInput).map((part) => part.trim()).filter((part) => part.length > 0);
  const prompt = hostPromptInputFromInput(
    resolvedInput,
    textPrompt,
    serverPlaced ? undefined : await attachmentPathResolverForHost(ctx, { hostId: live.hostId, projectId: live.projectId, input: resolvedInput })
  );
  lease.assertCurrent();
  if (prompt.length === 0) {
    throw new ThreadCreateError(400, 'invalid-input', 'input is required');
  }
  if (serverPlaced) {
    assertServerInput(prompt,serverTransfersEnabled(ctx,live.providerId));
    if (options.compact && !live.providerThreadId) {
      throw new ThreadCreateError(409, 'not_resumable', 'This conversation has no provider session to compact.');
    }
  }
  const environment = live.environmentId ? getEnvironment(ctx.db, live.environmentId) : undefined;
  let existingEnvironment: ExistingEnvironment | undefined;
  // A launch that failed before the host reported a session (status `error`, no
  // providerThreadId) never had a first turn: start it fresh instead of resuming.
  if (!serverPlaced && !live.providerThreadId && (live.originKind === 'fork'
    || live.status === 'error'
    || (live.originPluginId && preparedThreadEvent(ctx, live.id)))) {
    if (!environment?.path || environment.status !== 'ready'
      || environment.projectId !== live.projectId || environment.hostId !== live.hostId) {
      throw new ThreadCreateError(409, 'environment_not_ready', 'The conversation workspace is unavailable');
    }
    existingEnvironment = { path: environment.path, workspaceProvisionType: environment.workspaceProvisionType };
  }
  let runtimeInput: readonly PromptInput[] = prompt;
  if (serverPlaced) {
    const {supportsImages, ...selected} = await resolveServerExecution(ctx, live.providerId, execution);
    runtimeInput = await inlineServerImages(ctx, live.projectId, live.providerId, prompt, supportsImages);
    execution = { ...execution, ...selected };
    packedExecution = { ...packedExecution, ...selected };
  } else await validateProviderModelSelection(ctx, {
    hostId: live.hostId,
    providerId: live.providerId,
    ...(environment?.path ? { cwd: environment.path } : {}),
    ...(execution.model ? { model: execution.model } : {}),
    ...(execution.reasoningLevel ? { reasoningLevel: execution.reasoningLevel } : {})
  });
  lease.assertCurrent();
  if (serverPlaced) {
    live = getConversationThread(ctx.db, live.id) ?? live;
    ensureConversationThreadIsWritable(live);
    if (live.status === 'active' || live.status === 'starting') {
      throw new ThreadCreateError(409, 'already_active', 'The server conversation already has an active turn.');
    }
  }
  const steerTurnId = resolvedMode === 'steer'
    ? findOpenConversationTurn(ctx.db, live.id)?.turnId ?? null
    : null;
  if (options.compact !== true) {
    recordThreadExecutionMode(ctx.db, { threadId: live.id, requestedMode, effectiveMode: requestedMode });
  }
  if (options.idleEligible && !options.idleEligible()) throw new ThreadCreateError(409, 'not_idle', 'Idle compaction was superseded');
  const clientRequestId = appendClientTurnRequested(ctx, {
    threadId: live.id,
    prompt: textPrompt,
    promptInput: resolvedInput,
    kind: steerTurnId ? 'steer' : 'new-turn',
    expectedTurnId: steerTurnId,
    permissionMode,
    model: execution?.model,
    reasoningLevel: execution?.reasoningLevel,
    serviceTier,
    acpMode: execution?.acpMode,
    senderThreadId: options.senderThreadId,
    messageSource: options.messageSource
  });
  if (serverPlaced && !clientRequestId) {
    throw new ThreadCreateError(400, 'invalid-input', 'Could not record server conversation input');
  }
  const started = applyLoggedConversationLifecycleEvent(ctx, {
    threadId: live.id,
    event: { type: 'run.started' }
  });
  // Follow-ups on an already-active thread have no run.started cell; still submit.
  if (!started.applied && live.status !== 'active') {
    return getConversationThread(ctx.db, live.id) ?? live;
  }
  if (serverPlaced) {
    await dispatchServerTurn(ctx, {
      thread: live, lease, input: runtimeInput, clientRequestId: clientRequestId!,
      execution: packedExecution, initiator: options.origin ?? 'user', compact: options.compact
    });
    if (options.peerReviewId) markPeerDelivered(ctx, getPeerReview(ctx, options.peerReviewId)!);
  } else await dispatchTurnSubmit(ctx, {
    lease: options.planRevision === undefined ? lease : {
      get cancelled() { return lease.cancelled; },
      retain: () => lease.retain(),
      assertCurrent: () => { lease.assertCurrent(); assertPlanRevision(ctx, threadId, options.planRevision!); }
    },
    thread: live,
    prompt,
    mode: resolvedMode,
    execution: packedExecution,
    clientRequestId,
    input,
    existingEnvironment,
    squadDeliveryKey: options.squadDeliveryKey,
    messageSource: options.messageSource,
    senderThreadId: options.senderThreadId,
    peerReviewId: options.peerReviewId,
    ...(options.peerReviewId ? { onAccepted: () => markPeerDelivered(ctx, getPeerReview(ctx, options.peerReviewId!)!) } : {}),
    drain: options.drain === true
  });
  const next = getConversationThread(ctx.db, live.id) ?? live;
  ctx.hub.emit('threads:updated', conversationThreadView(ctx, next));
  // Name from what people see, not an agent-only sender header.
  const titleSeed = flattenThreadInput(visiblePromptParts(resolvedInput)).map((part) => part.trim()).find((part) => part.length > 0);
  if (titleSeed && next.originKind !== 'fork') ctx.threadTitleNamer?.request(next.id, titleSeed);
  // Presence-only signal for plugins (never the marker text/paths themselves).
  const hadAttachments = attachmentMarkersFromInput(
    resolvedInput,
    (path) => resolvePromptAttachmentPath(ctx.dataDir, live.projectId, path)
  ).length > 0;
  if (!serverPlaced || next.status === 'active') emitPluginThreadEvent(ctx, {
    name: 'thread.active',
    threadId: next.id,
    projectId: next.projectId,
    providerId: next.providerId,
    ...(packedExecution?.model ? { model: packedExecution.model } : {}),
    ...(packedExecution?.reasoningLevel ? { reasoningLevel: packedExecution.reasoningLevel } : {}),
    hadAttachments
  });
  return next;
}

async function dispatchTurnSubmit(
  ctx: ProductHttpContext,
  args: {
    lease: ConversationSendLease;
    thread: ConversationThreadRow;
    prompt: PromptInput[];
    mode: ThreadSendMode;
    execution?: {
      permissionMode?: PermissionMode;
      model?: string;
      reasoningLevel?: ReasoningLevel;
      serviceTier?: string;
      acpMode?: string;
    };
    clientRequestId?: string;
    input: unknown;
    existingEnvironment?: ExistingEnvironment;
    onAccepted?: () => void;
    squadDeliveryKey?: string;
    messageSource?: MessageSource;
    senderThreadId?: string;
    peerReviewId?: string;
    drain: boolean;
  }
): Promise<void> {
  // Direct sends return promptly; a durable queue claim must wait for acceptance.
  const dispatch = async (command: Parameters<typeof startLiveTurnCommand>[1]['command'], onSuccess?: (result: unknown) => void) => {
    args.lease.assertCurrent();
    if (!args.drain) {
      const release = args.lease.retain();
      try {
        startLiveTurnCommand(ctx, {
          hostId: args.thread.hostId, command,
          onSuccess: result => { try { args.onAccepted?.(); if (!args.lease.cancelled) onSuccess?.(result); } finally { release(); } },
          onError: (error) => {
            void recoverOrSettleTurnSubmit(ctx, args, error, command.type as 'thread.start' | 'turn.submit').catch(() => undefined).finally(release);
          }
        });
      } catch (error) {
        release();
        throw error;
      }
      return;
    }
    try {
      const result = await ctx.hostHub.callHostOnlineRpc({
        hostId: args.thread.hostId, command, timeoutMs: LIVE_TURN_COMMAND_TIMEOUT_MS
      });
      args.onAccepted?.();
      if (!args.lease.cancelled) onSuccess?.(result);
    } catch (error) {
      await recoverOrSettleTurnSubmit(ctx, args, error, command.type as 'thread.start' | 'turn.submit');
    }
  };
  try {
    if (args.existingEnvironment) {
      const command = await threadStartCommandForFirstMessage(
        ctx,
        args.thread,
        args.existingEnvironment,
        args.prompt,
        args.execution,
        args.clientRequestId
      );
      await dispatch(command, (result) => {
        const started = result as { providerThreadId?: string };
        if (started?.providerThreadId) setConversationProviderThreadId(ctx.db, args.thread.id, started.providerThreadId);
      });
      return;
    }
    const command = await turnSubmitCommand(
      ctx,
      args.thread,
      args.prompt,
      args.mode,
      args.execution,
      args.clientRequestId,
      args.drain
    );
    await dispatch(command);
  } catch (error) {
    const failure = args.lease.cancelled
      ? new ThreadCreateError(409, 'send_cancelled', 'Send cancelled by Stop or Archive')
      : error;
    if (args.lease.cancelled || (error instanceof ThreadCreateError && error.code === 'stale_plan')) {
      settleLiveTurnCommandFailure(ctx, {
        thread: args.thread, commandType: 'turn.submit', clientRequestId: args.clientRequestId,
        error: failure
      });
    }
    throw failure;
  }
}

async function recoverOrSettleTurnSubmit(
  ctx: ProductHttpContext,
  args: {
    lease: ConversationSendLease;
    thread: ConversationThreadRow;
    prompt: PromptInput[];
    mode: ThreadSendMode;
    execution?: {
      permissionMode?: PermissionMode;
      model?: string;
      reasoningLevel?: ReasoningLevel;
      serviceTier?: string;
      acpMode?: string;
    };
    clientRequestId?: string;
    input: unknown;
    onAccepted?: () => void;
    squadDeliveryKey?: string;
    messageSource?: MessageSource;
    senderThreadId?: string;
    peerReviewId?: string;
    drain: boolean;
  },
  error: unknown,
  commandType: 'thread.start' | 'turn.submit'
): Promise<void> {
  // Recovery awaits can race Stop/Archive too; classify at settlement time.
  const settleFailure = (failure: unknown) => {
    const cancelled = args.lease.cancelled;
    settleLiveTurnCommandFailure(ctx, {
      thread: args.thread, commandType, clientRequestId: args.clientRequestId,
      error: cancelled
        ? new ThreadCreateError(409, 'send_cancelled', 'Send cancelled by Stop or Archive')
        : failure
    });
    if (args.drain && !cancelled) throw failure;
  };
  if (args.lease.cancelled) {
    settleFailure(error);
    return;
  }
  if (isHostOfflineError(error) && !isHostRpcTimeout(error) && !args.drain) {
    deferConversationSend(ctx, {
      threadId: args.thread.id,
      input: args.input,
      mode: args.mode,
      execution: args.execution,
      squadDeliveryKey: args.squadDeliveryKey,
      messageSource: args.messageSource,
      senderThreadId: args.senderThreadId,
      peerReviewId: args.peerReviewId
    });
    return;
  }
  if (isUnknownThreadHostError(error)) {
    try {
      const current = recoverConversationProviderThreadId(
        ctx.db,
        getConversationThread(ctx.db, args.thread.id) ?? args.thread
      );
      await resumeConversationOnHost(ctx, current, () => args.lease.assertCurrent());
      const command = await turnSubmitCommand(ctx, current, args.prompt, args.mode, args.execution, args.clientRequestId, args.drain);
      args.lease.assertCurrent();
      await ctx.hostHub.callHostOnlineRpc({
        hostId: current.hostId,
        command,
        timeoutMs: LIVE_TURN_COMMAND_TIMEOUT_MS
      });
      args.onAccepted?.();
      return;
    } catch (resumeError) {
      settleFailure(resumeError);
      return;
    }
  }
  settleFailure(error);
}

export async function stopConversation(
  ctx: ProductHttpContext,
  threadId: string,
  options: { requireHostRelease?: boolean; reason?: 'squad-stop' } = {}
): Promise<ConversationThreadRow> {
  return withConversationSendCancellation(ctx.db, threadId, () => stopConversationInternal(ctx, threadId, options));
}

async function stopConversationInternal(
  ctx: ProductHttpContext,
  threadId: string,
  options: { requireHostRelease?: boolean; reason?: 'squad-stop' } = {}
): Promise<ConversationThreadRow> {
  const thread = getConversationThread(ctx.db, threadId);
  if (!thread) {
    throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
  }
  if (thread.originPluginId === MODERN_SQUAD_THREAD_ORIGIN && options.reason !== 'squad-stop') {
    stopDirectSquadDeliveries(ctx.db, thread.id);
  }
  pauseConversationQueue(ctx, thread.id);
  // Server jobs outlive a foreground interruption. Their provider owns the recovery mark.
  const server = isServerPlacedThread(thread) ? serverThreads(ctx) : null;
  const releaseAll = options.requireHostRelease || options.reason === 'squad-stop';
  if (!server) clearConversationSessionOpen(ctx.db, thread.id);
  await revokeThreadDesktopBrowserControl(ctx, thread.id).catch(() => {});
  const openTurn = findOpenConversationTurn(ctx.db, thread.id);
  const hasLiveRuntime = thread.status === 'active'
    || thread.status === 'starting'
    || (thread.status === 'stopping' && (openTurn != null || isServerPlacedThread(thread)));

  if (!hasLiveRuntime) {
    try {
      if (server) {
        if (releaseAll) await server.stopAllBackgroundTasks(thread);
        if (releaseAll || !server.hasBackgroundWork(thread)) {
          await server.close(thread);
          clearConversationSessionOpen(ctx.db, thread.id);
        }
      } else await ctx.hostHub.callHostOnlineRpc({
        hostId: thread.hostId,
        command: { type: 'thread.stop', threadId: thread.id }
      });
    } catch (error) {
      if (server && releaseAll) throw new ThreadCreateError(503, 'stop_pending', 'Background tasks could not be stopped. Retry when the provider is available.');
      if (options.requireHostRelease && !isUnknownThreadHostError(error)) throw error;
      /* Release is best-effort: idle/error stop must not pretend a turn was interrupted. */
    }
    if (options.requireHostRelease) {
      ctx.pendingInteractions.interruptPendingInteractionsForThreadIds({
        threadIds: [thread.id], reason: 'thread-stopped'
      });
      settleDanglingBackgroundTasksForStoppedThread({ db: ctx.db, hub: ctx.hub }, { threadId });
    }
    return getConversationThread(ctx.db, thread.id) ?? thread;
  }

  appendStopRequestedEvent(ctx.db, ctx.hub, thread.id);
  ctx.pendingInteractions.interruptPendingInteractionsForThreadIds({
    threadIds: [thread.id],
    reason: 'thread-stopped'
  });
  markOwningThreadPlanTasksInterrupted(ctx.db, thread.id);
  applyLoggedConversationLifecycleEvent(ctx, {
    threadId: thread.id,
    event: { type: 'stop.requested' }
  });
  const startingWithoutTurn = thread.status === 'starting' && openTurn == null;
  try {
    if (server) {
      const stopping = getConversationThread(ctx.db, thread.id) ?? thread;
      if (releaseAll) await server.stopAllBackgroundTasks(stopping);
      await server.stop(stopping);
      if (releaseAll) {
        await server.close(thread);
        clearConversationSessionOpen(ctx.db, thread.id);
      }
    } else await ctx.hostHub.callHostOnlineRpc({
      hostId: thread.hostId,
      command: { type: 'thread.stop', threadId: thread.id }
    });
  } catch (error) {
    // A failed server stop leaves the durable request pending. Keep the
    // stopping state so a retry or restart aborts it before any work resumes.
    if (isServerPlacedThread(thread)) throw new ThreadCreateError(503, 'stop_pending', 'Server stop is pending. Retry Stop when the provider is available.');
    if (options.requireHostRelease && !isUnknownThreadHostError(error)) throw error;
    if (isHostRpcTimeout(error) && !startingWithoutTurn) {
      const stopping = {
        ...(getConversationThread(ctx.db, thread.id) ?? thread),
        status: 'stopping' as const
      };
      ctx.hub.emit('threads:updated', conversationThreadView(ctx, stopping));
      return stopping;
    }
    if (!isUnknownThreadHostError(error) && !isHostOfflineError(error) && !startingWithoutTurn) {
      /* Fall through and finalize locally so history is not stuck on stopping. */
    }
  }
  const next = finalizeInterruptedConversation(ctx.db, ctx.hub, {
    threadId: thread.id,
    reason: options.reason ?? 'manual-stop'
  }) ?? thread;
  ctx.hub.emit('threads:updated', conversationThreadView(ctx, next));
  emitPluginThreadEvent(ctx, {
    name: 'thread.idle',
    threadId: next.id,
    projectId: next.projectId,
    providerId: next.providerId
  });
  void import('./conversation-child-notifications.js')
    .then(({ notifyParentOfChildTurn }) => notifyParentOfChildTurn(ctx, next))
    .catch(() => undefined);
  return next;
}

export async function cancelConversationPlan(
  ctx: ProductHttpContext,
  threadId: string
): Promise<{ ok: true }> {
  const thread = getConversationThread(ctx.db, threadId);
  if (!thread) {
    throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
  }
  const activePlanTurn = resolveActivePlanTurn(ctx, thread);
  if (!activePlanTurn) {
    throw new ThreadCreateError(409, 'invalid_request', 'Plan mode is not active');
  }
  const result = await ctx.hostHub.callHostOnlineRpc<{ threadId: string; cancelled: boolean }>({
    hostId: thread.hostId,
    command: { type: 'thread.plan.cancel', threadId: thread.id, expectedTurnId: activePlanTurn.turnId }
  });
  const refreshed = getConversationThread(ctx.db, thread.id) ?? thread;
  if (!result.cancelled || result.threadId !== thread.id || resolveActivePlanTurn(ctx, refreshed)) {
    throw new ThreadCreateError(409, 'invalid_request', 'The provider did not confirm that Plan mode exited');
  }
  clearConversationSessionOpen(ctx.db, thread.id);
  recordThreadExecutionMode(ctx.db, {
    threadId: thread.id,
    requestedMode: 'agent',
    effectiveMode: 'agent'
  });
  const next = getConversationThread(ctx.db, thread.id) ?? thread;
  ctx.hub.emit('threads:updated', conversationThreadView(ctx, next));
  return { ok: true };
}

export async function resumeConversation(
  ctx: ProductHttpContext,
  threadId: string
): Promise<ConversationThreadRow> {
  return withConversationSend(ctx.db, threadId, async lease => {
    const thread = getConversationThread(ctx.db, threadId);
    if (!thread) {
      throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
    }
    const live = recoverConversationProviderThreadId(ctx.db, thread);
    ensureConversationThreadIsWritable(live);
    if ((!isServerPlacedThread(live) && !live.environmentId) || !live.providerThreadId) {
      throw new ThreadCreateError(409, 'not_resumable', 'thread has no provider session to resume');
    }
    await resumeConversationOnHost(ctx, live, lease.assertCurrent);
    const next = getConversationThread(ctx.db, live.id) ?? live;
    ctx.hub.emit('threads:updated', conversationThreadView(ctx, next));
    return next;
  });
}

export async function archiveConversation(
  ctx: ProductHttpContext,
  threadId: string,
  options: { skipEnvironmentCleanup?: boolean } = {}
): Promise<boolean> {
  return withConversationSendCancellation(ctx.db, threadId, () => archiveConversationInternal(ctx, threadId, options));
}

async function archiveConversationInternal(
  ctx: ProductHttpContext,
  threadId: string,
  options: { skipEnvironmentCleanup?: boolean } = {}
): Promise<boolean> {
  const thread = getConversationThread(ctx.db, threadId);
  if (!thread) return false;
  if (thread.originPluginId === MODERN_SQUAD_THREAD_ORIGIN) stopDirectSquadDeliveries(ctx.db, thread.id);
  await revokeThreadDesktopBrowserControl(ctx, thread.id).catch(() => {});
  if (!options.skipEnvironmentCleanup) {
    const descendants = collectConversationArchiveDescendants(ctx, thread);
    for (const child of descendants) {
      await archiveConversation(ctx, child.id, { skipEnvironmentCleanup: true });
    }
  }
  ctx.pendingInteractions.interruptPendingInteractionsForThreadIds({
    threadIds: [thread.id],
    reason: 'thread-deleted'
  });
  dropDeferredConversationMessages(ctx, thread.id);
  if (!isServerPlacedThread(thread)) clearConversationSessionOpen(ctx.db, thread.id);
  try {
    if (isServerPlacedThread(thread)) {
      const server = serverThreads(ctx);
      const stopping = thread.status === 'idle' ? thread : { ...thread, status: 'stopping' as const };
      await server.stopAllBackgroundTasks(stopping);
      await server.stop(stopping);
      await server.close(thread);
      clearConversationSessionOpen(ctx.db, thread.id);
    } else await ctx.hostHub.callHostOnlineRpc({
      hostId: thread.hostId,
      command: { type: 'thread.stop', threadId }
    });
  } catch {
    if (isServerPlacedThread(thread)) throw new ThreadCreateError(503, 'stop_pending', 'The server could not stop the conversation before archive.');
    /* already gone */
  }
  // Archive ends the provider session, which takes its background shells with
  // it; close their rows so the archived thread stops reporting them running.
  settleDanglingBackgroundTasksForStoppedThread({ db: ctx.db, hub: ctx.hub }, { threadId });
  const archived = archiveConversationThread(ctx.db, threadId) ?? thread;
  // Release the per-thread mutex entry, TTL timer and waiters of the permission policy.
  ctx.threadPermissionPolicy?.release(threadId);
  ctx.hub.emit('threads:updated', conversationThreadView(ctx, archived));
  emitPluginThreadEvent(ctx, {
    name: 'thread.archived',
    threadId: archived.id,
    projectId: archived.projectId,
    providerId: archived.providerId
  });
  emitPluginThreadEvent(ctx, {
    name: 'thread.deleted',
    threadId: archived.id,
    projectId: archived.projectId,
    providerId: archived.providerId
  });
  await archiveConversationOnHost(ctx, archived);
  if (!options.skipEnvironmentCleanup && thread.environmentId) {
    scheduleEnvironmentRetire(ctx, thread.environmentId);
  }
  return true;
}

export async function unarchiveConversation(
  ctx: ProductHttpContext,
  threadId: string
): Promise<ConversationThreadRow> {
  const thread = getConversationThread(ctx.db, threadId);
  if (!thread) {
    throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
  }
  if (!thread.archivedAt) {
    throw new ThreadCreateError(409, 'not_archived', 'thread is not archived');
  }
  const environment = thread.environmentId ? getEnvironment(ctx.db, thread.environmentId) : null;
  if (!isServerPlacedThread(thread) && (!environment || ['destroyed', 'destroying', 'failed'].includes(environment.status))) {
    throw new ThreadCreateError(409, 'environment_not_ready', 'environment is not registered');
  }
  const restored = unarchiveConversationThread(ctx.db, threadId) ?? thread;
  await unarchiveConversationOnHost(ctx, restored);
  ctx.hub.emit('threads:updated', conversationThreadView(ctx, restored));
  return restored;
}

export async function forkConversation(
  ctx: ProductHttpContext,
  threadId: string,
  options?: {
    sourceSeqEnd?: number;
    visibility?: ConversationThreadRow['visibility'];
    originPluginId?: string | null;
    agentContextSeed?: unknown[];
    title?: string;
    origin?: DispatchOrigin;
  }
): Promise<ConversationThreadRow> {
  const thread = getConversationThread(ctx.db, threadId);
  if (!thread) {
    throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
  }
  if (!thread.environmentId) {
    throw new ThreadCreateError(409, 'environment_not_ready', 'thread has no environment');
  }
  const record = thread.originPluginId ? recordConversationPage(ctx.db, thread.id) : undefined;
  if (record) await authorizeRecord(ctx, record);
  // A fork starts a new line of work from the source thread. It cannot be held
  // for later, so a wait is a refusal and nothing is created.
  const refusal = admissionRefusal(await admitDispatch(ctx, {
    threadId: thread.id,
    projectId: thread.projectId,
    surface: 'modern',
    entry: 'fork',
    origin: options?.origin ?? 'user'
  }));
  if (refusal) throw new ThreadCreateError(409, refusal.code, refusal.message);
  const forkCapability = getThreadProvider(thread.providerId)?.capabilities.fork;
  resolveConversationForkPoint({
    events: listConversationThreadEvents(ctx.db, thread.id, { omitPayloadTypes: ['turn/diff/updated'] }),
    forkCapability,
    sourceProviderThreadId: thread.providerThreadId,
    sourceSeqEnd: options?.sourceSeqEnd
  });
  const environmentId = thread.environmentId;
  const createFork = () => createConversationThread(ctx.db, {
    projectId: thread.projectId,
    hostId: thread.hostId,
    environmentId,
    providerId: thread.providerId,
    title: options?.title
      ?? (thread.title ? `${thread.title} (fork)` : 'Forked thread'),
    status: 'idle',
    parentThreadId: thread.id,
    originKind: 'fork',
    originPluginId: options?.originPluginId ?? (record ? thread.originPluginId : null),
    visibility: options?.visibility ?? 'visible'
  });
  const forked = record ? ctx.db.transaction(() => {
    const row = createFork();
    bindRecordFork(ctx.db, thread.id, row.id);
    return row;
  }) : createFork();
  const copied = copyForkSourceHistory(ctx.db, {
    sourceThreadId: thread.id,
    targetThreadId: forked.id,
    sourceSeqEnd: options?.sourceSeqEnd
  });
  copyThreadSkillSelection(ctx.db, thread.id, forked.id);
  const pluginSeed = Array.isArray(options?.agentContextSeed) ? options.agentContextSeed : [];
  const transcript = canCloneProviderSession(forkCapability)
    ? null
    : buildForkTranscriptSeed(copied);
  const seed = transcript ? [transcript, ...pluginSeed] : pluginSeed;
  if (seed.length > 0) {
    const inherited = readLastThreadExecution(ctx, thread.id);
    appendClientTurnRequested(ctx, {
      model: inherited.model ?? undefined,
      reasoningLevel: inherited.reasoningLevel ?? undefined,
      acpMode: inherited.acpMode ?? undefined,
      serviceTier: inherited.serviceTier,
      threadId: forked.id,
      prompt: [],
      promptInput: seed,
      permissionMode: threadPermissionMode(ctx, forked),
      kind: 'thread-start'
    });
  }
  ctx.hub.emit('threads:updated', conversationThreadView(ctx, forked));
  emitPluginThreadEvent(ctx, {
    name: 'thread.created',
    threadId: forked.id,
    projectId: forked.projectId,
    providerId: forked.providerId
  });
  // Forks already have an explicit "… (fork)" title; pin the id so a later
  // follow-up cannot overwrite it via the retry path on sendConversationTurn.
  ctx.threadTitleNamer?.reserve(forked.id);
  return forked;
}

/** Steer held sends into the live turn; ordinary follow-ups keep waiting for idle. */
export async function flushHeldConversationSteerSends(ctx: ProductHttpContext, threadId: string): Promise<void> {
  quarantineLegacyPeerMessages(ctx, threadId);
  const flushed = await flushHeldConversationSteers(ctx, threadId, async (payload) => {
    await sendConversationTurn(ctx, threadId, payload.input, 'steer', payload.execution, { drain: true, retainQueuedRow: true, queuedDelivery: true, squadDeliveryKey: payload.squadDeliveryKey, peerReviewId: payload.peerReviewId, senderThreadId: payload.senderThreadId, messageSource: payload.messageSource });
  });
  const thread = flushed > 0 ? getConversationThread(ctx.db, threadId) : null;
  if (thread) ctx.hub.emit('threads:updated', conversationThreadView(ctx, thread));
}

export async function flushHeldConversationSends(
  ctx: ProductHttpContext,
  threadId: string,
  options: { force?: boolean; enforceConcurrencyCap?: boolean } = {}
): Promise<void> {
  if (options.force) resumeConversationQueue(ctx, threadId);
  try {
    await flushHeldConversationSteerSends(ctx, threadId);
    await flushDeferredConversationMessages(ctx, threadId, async (payload) => {
      await sendConversationTurn(ctx, threadId, payload.input, payload.mode, payload.execution, { drain: true, retainQueuedRow: true, queuedDelivery: true, squadDeliveryKey: payload.squadDeliveryKey, peerReviewId: payload.peerReviewId, senderThreadId: payload.senderThreadId, messageSource: payload.messageSource });
    }, options);
  } finally {
    const thread = getConversationThread(ctx.db, threadId);
    if (thread) ctx.hub.emit('threads:updated', conversationThreadView(ctx, thread));
  }
}

/**
 * A queued-message editor just saved or cancelled. The queue may have been
 * waiting on that one row, so re-attempt it now rather than at the next sweep.
 * Best effort: a busy thread simply stays queued for the idle drain.
 */
export async function wakeConversationQueueAfterEdit(ctx: ProductHttpContext, threadId: string): Promise<void> {
  try {
    await flushHeldConversationSends(ctx, threadId);
  } catch {
    // The periodic sweep and the idle drain retry.
  }
}

/**
 * The HTTP route verifies a single-use approval from desktop main or the
 * authenticated phone gateway before entering this override path. Agent
 * session credentials cannot authorize it; the renderer never holds the signer.
 */
export async function sendHeldConversationMessage(
  ctx: ProductHttpContext,
  threadId: string,
  itemId: string,
  overriddenBy: string = 'desktop-ui',
  expectedUpdatedAt?: number
): Promise<void> {
  try {
    await sendDeferredConversationMessage(ctx, threadId, itemId, async (payload) => {
      if (!payload.admission) {
        await sendConversationTurn(ctx, threadId, payload.input, payload.mode, payload.execution, { drain: true, skipAdmission: true, queuedDelivery: true, squadDeliveryKey: payload.squadDeliveryKey, peerReviewId: payload.peerReviewId, senderThreadId: payload.senderThreadId, messageSource: payload.messageSource });
        return;
      }
      if (!payload.admission.overrideable) {
        throw new ThreadCreateError(409, 'dispatch_not_overrideable', 'This queued message cannot be sent now');
      }
      const admission = payload.admission;
      const consumed = consumeDispatchAdmissionOverride(ctx.db, { threadId, generation: admission.generation });
      const thread = getConversationThread(ctx.db, threadId);
      if (thread) {
        emitDispatchOverrideAudit(ctx, {
          dispatchId: randomUUID(),
          threadId,
          projectId: thread.projectId,
          overriddenBy,
          pluginId: admission.pluginId,
          reason: admission.reason,
          priorGeneration: admission.generation,
          timestamp: Date.now(),
          outcome: consumed ? 'accepted' : 'stale'
        });
      }
      if (!consumed) {
        throw new ThreadCreateError(
          409,
          'dispatch_generation_stale',
          'This queued message is stale; a newer wait superseded it'
        );
      }
      await sendConversationTurn(ctx, threadId, payload.input, payload.mode, payload.execution, { drain: true, skipAdmission: true, queuedDelivery: true, squadDeliveryKey: payload.squadDeliveryKey, peerReviewId: payload.peerReviewId, senderThreadId: payload.senderThreadId, messageSource: payload.messageSource });
    }, expectedUpdatedAt);
  } finally {
    const thread = getConversationThread(ctx.db, threadId);
    if (thread) ctx.hub.emit('threads:updated', conversationThreadView(ctx, thread));
  }
}

/** Drain due next-turn rows for every thread on a host that just came online. */
export async function flushDueConversationSendsForHost(
  ctx: ProductHttpContext,
  hostId: string
): Promise<void> {
  const seen = new Set<string>();
  for (const row of listDueDeferredThreadMessages(ctx.db)) {
    if (seen.has(row.threadId)) continue;
    const thread = getConversationThread(ctx.db, row.threadId);
    if (!thread || thread.hostId !== hostId || thread.archivedAt) continue;
    seen.add(row.threadId);
    await flushHeldConversationSends(ctx, row.threadId, { enforceConcurrencyCap: true });
  }
}

/** Most sessions one host restart brings back; resumes run one at a time. */
export const RESTART_SESSION_RESUME_LIMIT = 32;

/**
 * With idle release set to never, reopen the provider sessions a host daemon
 * restart cut loose, so those threads are live again without a new message.
 * Under any other setting, forget the host's marks instead.
 */
export async function resumeOpenConversationSessionsAfterHostRestart(
  ctx: ProductHttpContext,
  hostId: string
): Promise<number> {
  let open: ConversationThreadRow[];
  try {
    if (ctx.config.getConfig().threadSessionReleaseMinutes !== 0) {
      // The restart ended these sessions and nothing reopens them, so a later
      // switch to Never must not bring them back.
      clearConversationSessionsOpenForHost(ctx.db, hostId);
      return 0;
    }
    open = listOpenSessionConversationThreadsForHost(ctx.db, hostId, RESTART_SESSION_RESUME_LIMIT);
  } catch (error) {
    console.warn(`[threads] could not read open sessions after host ${hostId} restarted:`, error instanceof Error ? error.message : String(error));
    return 0;
  }
  let resumed = 0;
  for (const thread of open) {
    // The daemon reconnects before plugins finish registering providers at launch.
    await waitForThreadProvider(thread.providerId);
    const current = getConversationThread(ctx.db, thread.id);
    // A queued send or a user message may already have resumed it.
    if (!current || current.archivedAt || (current.status !== 'idle' && current.status !== 'error')) continue;
    try {
      await resumeConversation(ctx, current.id);
      resumed += 1;
    } catch (error) {
      if (error instanceof ThreadCreateError && error.code === 'not_resumable') {
        clearConversationSessionOpen(ctx.db, current.id);
        continue;
      }
      // One failed resume must not block the rest; the mark stays and the next turn retries lazily.
      console.warn(`[threads] resume after host ${hostId} restarted failed for thread ${current.id}:`, error instanceof Error ? error.message : String(error));
    }
  }
  return resumed;
}

/** Re-dispatch stop for stopping threads still live after a host reconnect. */
export async function reconcileStoppingConversationThreadsOnHostConnect(
  ctx: ProductHttpContext,
  hostId: string
): Promise<void> {
  for (const thread of listLiveConversationThreadsForHost(ctx.db, hostId)) {
    if (thread.status !== 'stopping') continue;
    try {
      await ctx.hostHub.callHostOnlineRpc({
        hostId: thread.hostId,
        command: { type: 'thread.stop', threadId: thread.id }
      });
    } catch (error) {
      if (isHostRpcTimeout(error)) continue;
    }
    const next = finalizeInterruptedConversation(ctx.db, ctx.hub, {
      threadId: thread.id,
      reason: thread.originPluginId === MODERN_SQUAD_THREAD_ORIGIN
        && getThreadPluginMetadata(ctx.db, thread.id, MODERN_SQUAD_PRIVATE_NAMESPACE).metadata.squadStopRequested === true
        ? 'squad-stop' : 'manual-stop'
    });
    if (next) {
      ctx.hub.emit('threads:updated', conversationThreadView(ctx, next));
      emitPluginThreadEvent(ctx, {
        name: 'thread.idle',
        threadId: next.id,
        projectId: next.projectId,
        providerId: next.providerId
      });
      void import('./conversation-child-notifications.js')
        .then(({ notifyParentOfChildTurn }) => notifyParentOfChildTurn(ctx, next))
        .catch(() => undefined);
    }
  }
}

async function turnSubmitCommand(
  ctx: ProductHttpContext,
  thread: ConversationThreadRow,
  prompt: PromptInput[],
  mode: ThreadSendMode,
  execution?: {
    permissionMode?: PermissionMode;
    model?: string;
    reasoningLevel?: ReasoningLevel;
    serviceTier?: string;
    acpMode?: string;
    claudeCodePermissionMode?: 'plan';
    providerOptions?: Record<string, unknown>;
  },
  clientRequestId?: string,
  drain = false
): Promise<Parameters<ProductHttpContext['hostHub']['callHostOnlineRpc']>[0]['command']> {
  if (!thread.environmentId) {
    throw new ThreadCreateError(409, 'environment_not_ready', 'thread has no environment');
  }
  const resume = await threadResumeFields(ctx, thread, execution?.permissionMode);
  return {
    type: 'turn.submit',
    threadId: thread.id,
    environmentId: thread.environmentId,
    input: prompt,
    mode,
    ...(resume ? { resume } : {}),
    ...(execution?.model ? { model: execution.model } : {}),
    ...(execution?.reasoningLevel ? { reasoningLevel: execution.reasoningLevel } : {}),
    ...(execution?.serviceTier ? { serviceTier: execution.serviceTier } : {}),
    ...(execution?.acpMode ? { acpMode: execution.acpMode } : {}),
    ...(execution?.claudeCodePermissionMode
      ? { claudeCodePermissionMode: execution.claudeCodePermissionMode }
      : {}),
    ...(execution?.providerOptions ? { providerOptions: execution.providerOptions } : {}),
    ...(clientRequestId ? { clientRequestId } : {}),
    permissionEscalation: drain ? 'deny' : 'ask',
    ...(mode === 'steer' || mode === 'steer-if-active'
      ? (() => {
        const expectedTurnId = findOpenConversationTurn(ctx.db, thread.id)?.turnId;
        return expectedTurnId ? { expectedTurnId } : {};
      })()
      : {})
  };
}

async function threadStartCommandForFirstMessage(
  ctx: ProductHttpContext,
  thread: ConversationThreadRow,
  existingEnvironment: ExistingEnvironment,
  prompt: PromptInput[],
  execution?: {
    permissionMode?: PermissionMode;
    model?: string;
    reasoningLevel?: ReasoningLevel;
    serviceTier?: string;
    acpMode?: string;
    claudeCodePermissionMode?: 'plan';
    providerOptions?: Record<string, unknown>;
  },
  clientRequestId?: string
): Promise<ThreadStartCommand> {
  if (!thread.environmentId) {
    throw new ThreadCreateError(409, 'environment_not_ready', 'thread has no environment');
  }
  const permissionMode = threadPermissionMode(ctx, thread, execution?.permissionMode);
  const automatedSkillIds = threadAutomatedSkillIds(ctx.db, thread.id);
  const sessionTooling = await packConversationSessionTooling(ctx, {
    automatedSkillIds,
    threadId: thread.id,
    projectId: thread.projectId
  });
  const fork = thread.originKind === 'fork' ? describeCopiedForkStart(
    listConversationThreadEvents(ctx.db, thread.id, { omitPayloadTypes: ['turn/diff/updated'] }),
    getThreadProvider(thread.providerId)?.capabilities.fork
  ) : null;
  const project = thread.originKind !== 'fork' ? ctx.toProjects().find(row => row.id === thread.projectId) : undefined;
  const remoteToolProxy = project && isRemoteToolProxyActive(project, thread.hostId);
  return {
    type: 'thread.start',
    threadId: thread.id,
    environmentId: thread.environmentId,
    projectId: thread.projectId,
    providerId: thread.providerId,
    input: prompt,
    cwd: project?.remote && !remoteToolProxy ? undefined : existingEnvironment.path,
    existingEnvironment,
    ...(remoteToolProxy ? { remoteToolProxy: true, remote: threadLaunchRemote(project, remoteWorkspacePath(
      project, true, ctx.config.getConfig().remoteDefaultPath, listExecutionHosts(ctx.db).map(toRemoteStartPathHost)
    )) } : {}),
    title: thread.title ?? undefined,
    bridgeLaunch: bridgeLaunchForProvider(thread.providerId, ctx.pluginHostArtifacts),
    permissionMode,
    ...(execution?.model ? { model: execution.model } : {}),
    ...(execution?.reasoningLevel ? { reasoningLevel: execution.reasoningLevel } : {}),
    ...(execution?.serviceTier ? { serviceTier: execution.serviceTier } : {}),
    ...(execution?.acpMode ? { acpMode: execution.acpMode } : {}),
    ...(execution?.claudeCodePermissionMode
      ? { claudeCodePermissionMode: execution.claudeCodePermissionMode }
      : {}),
    ...(execution?.providerOptions ? { providerOptions: execution.providerOptions } : {}),
    ...(clientRequestId ? { clientRequestId } : {}),
    ...(fork?.sourceProviderThreadId ? { providerThreadId: fork.sourceProviderThreadId } : {}),
    ...(fork?.sourceProviderCheckpointId ? { providerCheckpointId: fork.sourceProviderCheckpointId } : {}),
    ...(automatedSkillIds !== undefined ? { automatedSkillIds } : {}),
    ...sessionTooling
  };
}

function visiblePromptParts(input: unknown): unknown {
  return Array.isArray(input)
    ? input.filter((part) => !(part && typeof part === 'object' && (part as { visibility?: unknown }).visibility === 'agent-only'))
    : input;
}
