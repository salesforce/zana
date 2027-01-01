import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getThreadProvider,
  registerThreadProvider,
  THREAD_PROVIDER_STARTUP_WAIT_MS,
  trackThreadProviderStartup
} from './thread-provider-catalog.js';
import { PluginHostArtifactRegistry } from '../../plugins/plugin-host-artifact-registry.js';
import type { ProductHttpContext } from '../../http/product-context.js';
import { ThreadCreateError } from '../../http/thread-create.js';
import { archiveConversation, cancelConversationPlan, flushHeldConversationSteerSends, forkConversation, RESTART_SESSION_RESUME_LIMIT, resumeConversation, resumeOpenConversationSessionsAfterHostRestart, sendConversationTurn, sendHeldConversationMessage, stopConversation, unarchiveConversation } from './conversation-lifecycle.js';
import { DeferredPermissionPolicyWait } from './conversation-deferred-messages.js';
import { conversationTimeline } from './conversation-timeline.js';
import { publishConversationLifecycleOutcome } from './conversation-lifecycle-outcome.js';
import {
  hasLatestRootTurnCompleted,
  hasTerminalClientTurnRequestEvent,
  settleLiveTurnCommandFailure
} from './conversation-turn-settlement.js';
import { LIVE_TURN_COMMAND_TIMEOUT_MS } from '../../http/host-hub.js';
import * as providerValidation from './provider-model-validation.js';
import * as peerReview from './thread-peer-review.js';
import { settleDanglingBackgroundTasksForStoppedThread } from './conversation-background-task-reconciliation.js';

// Lifecycle projection is independent of the indexed marker persistence seam,
// which has its own real-SQLite tests. Keep this mocked database fixture in memory.
vi.mock('./conversation-background-task-reconciliation.js', async (orig) => ({
  ...(await orig<object>()),
  settleDanglingBackgroundTasksForStoppedThread: vi.fn()
}));
vi.mock('./thread-reads.js', () => ({
  peekThreadReadSeq: () => null,
  getThreadReadSeq: () => 0,
  loadThreadReads: () => ({})
}));

const thread = {
  id: '11111111-1111-4111-8111-111111111111',
  projectId: 'proj-1',
  hostId: 'host-1',
  environmentId: '22222222-2222-4222-8222-222222222222',
  providerId: 'claude-code',
  status: 'idle' as const,
  originKind: null,
  originPluginId: null,
  visibility: 'visible' as const,
  title: 'Hello',
  providerThreadId: 'prov-1',
  parentThreadId: null,
  archivedAt: null,
  pinnedAt: null,
  pinOrder: null,
  createdAt: 1,
  updatedAt: 1
};

const environment = {
  id: thread.environmentId,
  projectId: thread.projectId,
  hostId: thread.hostId,
  path: '/tmp/proj',
  status: 'ready' as const,
  workspaceProvisionType: 'unmanaged' as const
};

vi.mock('@zana-ai/zcc-db', () => {
  const listConversationThreadEvents = vi.fn(() => [{
    id: 'evt-1',
    threadId: thread.id,
    sequence: 1,
    type: 'turn/completed',
    payload: {
        type: 'turn/completed',
        threadId: thread.id,
        scope: { kind: 'turn', turnId: 'turn-1' }
      },
    createdAt: 1
  }]);
  return {
  SERVER_PLACEMENT_HOST_ID: 'server-placement',
  DEFERRED_THREAD_MESSAGE_CAP: 50,
  getPrimaryHost: vi.fn(() => ({ id: 'host-1' })),
  getLatestConversationCheckpoint: vi.fn(() => null),
  listConversationActiveTurnInputs: vi.fn((_db, _id, before = Infinity) => {
    const events = listConversationThreadEvents();
    const sequence = Math.max(0, ...events.map(row => row.sequence));
    return sequence > 0 && sequence < before ? [{ sequence, events }] : [];
  }),
  getConversationThread: vi.fn(() => thread),
  getConversationLaunchParent: vi.fn(() => null),
  applyConversationThreadLifecycleEvent: vi.fn((_db, args) => {
    const nextStatus = args.event.type === 'run.started' ? 'active'
      : args.event.type === 'run.failed' ? 'error'
        : args.event.type === 'stop.requested' ? 'stopping'
          : args.event.type === 'stop.settled' || args.event.type === 'run.succeeded' ? 'idle'
            : thread.status;
    return { applied: true, thread: { ...thread, id: args.threadId, status: nextStatus } };
  }),
  getLatestSessionForHost: vi.fn(() => null),
  listLiveConversationThreadsForHost: vi.fn(() => []),
  listOpenSessionConversationThreadsForHost: vi.fn(() => []),
  clearConversationSessionOpen: vi.fn(),
  clearConversationSessionsOpenForHost: vi.fn(),
  setConversationProviderThreadId: vi.fn(),
  archiveConversationThread: vi.fn(),
  recordConversationPage: vi.fn(() => undefined),
  unarchiveConversationThread: vi.fn((_db, id) => ({ ...thread, id, archivedAt: null })),
  appendConversationThreadEvent: vi.fn((_db, input) => ({
    id: 'evt-client',
    threadId: input.threadId,
    sequence: 2,
    type: input.type,
    payload: input.payload,
    createdAt: 2
  })),
  createConversationThread: vi.fn((_db, input) => ({
    ...thread,
    id: '33333333-3333-4333-8333-333333333333',
    originKind: input.originKind ?? null,
    originPluginId: input.originPluginId ?? null,
    visibility: input.visibility ?? 'visible',
    parentThreadId: input.parentThreadId ?? null,
    title: input.title,
    status: input.status ?? 'starting'
  })),
  copyConversationThreadEvents: vi.fn((_db, input) => input.rows.map((row: { type: string }, index: number) => ({
    ...row,
    id: `fork-evt-${index + 1}`,
    threadId: input.targetThreadId,
    sequence: index + 1
  }))),
  countDeferredThreadMessages: vi.fn(() => 0),
  countActiveConversationTurns: vi.fn(() => 0),
  createDeferredThreadMessage: vi.fn((_db, input) => ({
    id: 'dmsg_1',
    threadId: input.threadId,
    kind: input.kind,
    payload: input.payload,
    createdAt: 1,
    status: 'queued',
    paused: false,
    sendAfter: null,
    failureReason: null,
    groupBoundaryId: null,
    updatedAt: 1
  })),
  deleteDeferredThreadMessagesForThread: vi.fn(() => 0),
  pauseDeferredThreadMessagesForThread: vi.fn(() => 0),
  resumeDeferredThreadMessagesForThread: vi.fn(() => 0),
  isThreadQueueAutoSendPaused: vi.fn(() => false),
  listDueDeferredThreadMessages: vi.fn(() => []),
  markDeferredThreadMessageDispatching: vi.fn(() => true),
  markDeferredThreadMessageFailed: vi.fn(() => true),
  listDeferredThreadMessages: vi.fn(() => []),
  deleteDeferredThreadMessage: vi.fn(() => false),
  getDeferredThreadMessage: vi.fn(() => null),
   getEnvironment: vi.fn(() => environment),
   getThreadPluginMetadata: vi.fn(() => ({ metadata: {}, corrupt: false })),
   patchThreadPluginMetadata: vi.fn(() => ({ ok: true })),
  getThreadPlanByRootThread: vi.fn(() => null),
  getThreadExecutionState: vi.fn(() => null),
  getThreadPermissionPolicy: vi.fn(() => null),
  latestThreadPlanRevision: vi.fn(() => null),
  listThreadPlanTasks: vi.fn(() => []),
  listThreadPlanReferences: vi.fn(() => []),
  upsertThreadExecutionState: vi.fn(),
  createThreadPlan: vi.fn((_db, input) => ({
    id: 'plan-1',
    rootThreadId: input.rootThreadId,
    status: 'draft',
    filePath: null,
    createdAt: 1,
    updatedAt: 1
  })),
  addThreadPlanReference: vi.fn(),
  hasPendingInteractionForThread: vi.fn(() => false),
  hasPendingPeerReviewForThread: vi.fn(() => false),
  countLiveThreadsForEnvironment: vi.fn(() => 1),
  countConversationThreadEvents: vi.fn(() => listConversationThreadEvents().length),
  conversationTimelineWindowStart: vi.fn(() => 1),
  hasConversationEventsBefore: vi.fn(() => false),
  conversationTimelineHeadEvents: vi.fn(() => []),
  listConversationThreadEventsWindow: vi.fn(() => listConversationThreadEvents()),
  nextConversationEventSequence: vi.fn(() => 1),
  maxConversationEventSequenceByThreadIds: vi.fn(() => ({})),
  listConversationThreadsForHost: vi.fn(() => []),
  listConversationThreadsByProject: vi.fn(() => []),
  getHost: vi.fn(() => ({ id: 'host-1', maxPermissionMode: 'full' })),
  listConversationThreadEvents,
  getDispatchAdmissionGeneration: vi.fn(() => null),
  recordDispatchAdmissionWait: vi.fn(() => ({ generation: 1 })),
  clearDispatchAdmissionGeneration: vi.fn(),
  consumeDispatchAdmissionOverride: vi.fn(() => true)
  };
});

import {
  appendConversationThreadEvent,
  copyConversationThreadEvents,
  createConversationThread,
  createDeferredThreadMessage,
  countActiveConversationTurns,
  deleteDeferredThreadMessagesForThread,
  getConversationThread,
  getEnvironment,
  getThreadPluginMetadata,
  archiveConversationThread,
  listConversationThreadEvents,
  listConversationThreadEventsWindow,
  getHost,
  getPrimaryHost,
  listConversationThreadsByProject,
  pauseDeferredThreadMessagesForThread,
  setConversationProviderThreadId,
  unarchiveConversationThread,
  applyConversationThreadLifecycleEvent,
  getThreadExecutionState,
  getThreadPermissionPolicy,
  upsertThreadExecutionState,
  getDispatchAdmissionGeneration,
  recordDispatchAdmissionWait,
  clearDispatchAdmissionGeneration,
  consumeDispatchAdmissionOverride,
  patchThreadPluginMetadata,
  getDeferredThreadMessage,
  listDueDeferredThreadMessages,
  listOpenSessionConversationThreadsForHost,
  clearConversationSessionOpen,
  clearConversationSessionsOpenForHost
} from '@zana-ai/zcc-db';

function lifecycleCall(type: 'run.started' | 'run.failed' | 'stop.requested' | 'stop.settled' | 'run.succeeded') {
  return [expect.anything(), expect.objectContaining({ threadId: thread.id, event: { type } })];
}

function pendingInteractionsStub(overrides?: {
  hasPendingThreadInteraction?: boolean;
}): ProductHttpContext['pendingInteractions'] {
  return {
    hasPendingThreadInteraction: () => overrides?.hasPendingThreadInteraction ?? false,
    interruptPendingInteractionsForThreadIds: vi.fn(() => [])
  } as unknown as ProductHttpContext['pendingInteractions'];
}

function ctx(callHostOnlineRpc: (input: unknown) => Promise<unknown>, config: Record<string, unknown> = {}): ProductHttpContext {
  const pluginHostArtifacts = new PluginHostArtifactRegistry();
  pluginHostArtifacts.set('test', {
    path: '/tmp/host.js',
    digest: 'a'.repeat(64),
    byteLength: 12,
    generation: 'g1'
  });
  return {
    db: { transaction: (fn: () => unknown) => fn() },
    dataDir: '/tmp/zcc-data',
    hub: { emit: vi.fn() },
    hostHub: { callHostOnlineRpc, connectedHostIds: () => ['host-1'] },
    config: { getConfig: () => config },
    modelCatalogs: { read: vi.fn(async () => ({
      models: ['claude-sonnet-5', 'chosen-model'].map(id => ({
        id, model: id, displayName: id,
        supportedReasoningEfforts: [{ reasoningEffort: 'high' }]
      })),
      selectedOnlyModels: []
    })) },
    pluginHostArtifacts,
    plugins: {
      admitDispatch: vi.fn(async () => ({ action: 'proceed' })),
      emitThreadEvent: vi.fn().mockResolvedValue(undefined),
      sessionTools: vi.fn(async () => undefined)
    },
    pendingInteractions: pendingInteractionsStub()
  } as unknown as ProductHttpContext;
}

const providerHandles: Array<{ unregister(): void }> = [];

beforeEach(() => {
  vi.mocked(applyConversationThreadLifecycleEvent).mockClear();
  providerHandles.push(
    registerThreadProvider('test', {
      id: 'claude-code',
      displayName: 'Claude Code',
      capabilities: {
        supportsServiceTier: false,
        fork: 'checkpoint',
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ['full']
      },
      composerActions: ['plan']
    })
  );
  vi.mocked(getConversationThread).mockReturnValue(thread);
  vi.mocked(applyConversationThreadLifecycleEvent).mockImplementation((_db, args) => {
    const nextStatus = args.event.type === 'run.started' ? 'active'
      : args.event.type === 'run.failed' ? 'error'
        : args.event.type === 'stop.requested' ? 'stopping'
          : args.event.type === 'stop.settled' || args.event.type === 'run.succeeded' ? 'idle'
            : thread.status;
    return { applied: true, thread: { ...thread, id: args.threadId, status: nextStatus } };
  });
  vi.mocked(listConversationThreadEventsWindow).mockImplementation(() => listConversationThreadEvents());
  vi.mocked(getHost).mockReturnValue({ id: 'host-1', maxPermissionMode: 'full' } as never);
  vi.mocked(getThreadPluginMetadata).mockReturnValue({ metadata: {}, corrupt: false } as never);
  vi.mocked(setConversationProviderThreadId).mockReset();
  vi.mocked(createDeferredThreadMessage).mockClear();
  vi.mocked(countActiveConversationTurns).mockReturnValue(0);
  vi.mocked(pauseDeferredThreadMessagesForThread).mockClear();
  vi.mocked(deleteDeferredThreadMessagesForThread).mockClear();
  vi.mocked(clearConversationSessionOpen).mockClear();
});

afterEach(() => {
  for (const handle of providerHandles.splice(0)) handle.unregister();
});

describe('durable queue acknowledgment', () => {
  it.each(['accepted', 'rejected'])('records actual peer acceptance when an in-flight RPC is %s after Stop', async outcome => {
    const approval = { id: 'peer_1' } as peerReview.PeerReview;
    const policy = vi.spyOn(peerReview, 'assertPeerDispatch').mockReturnValue(approval);
    const lookup = vi.spyOn(peerReview, 'getPeerReview').mockReturnValue(approval);
    const delivered = vi.spyOn(peerReview, 'markPeerDelivered').mockImplementation(() => {});
    let accept!: (value: unknown) => void, reject!: (error: Error) => void;
    const rpc = vi.fn(({ command }: { command: { type: string } }) => command.type === 'turn.submit'
      ? new Promise((resolve, fail) => { accept = resolve; reject = fail; }) : Promise.resolve({}));
    try {
      const context = ctx(rpc);
      const sending = sendConversationTurn(context, thread.id, 'reviewed peer message', 'auto', undefined,
        { drain: true, senderThreadId: 'source', peerReviewId: 'peer_1' }).catch(() => undefined);
      await vi.waitFor(() => expect(accept).toBeTypeOf('function'));
      await stopConversation(context, thread.id);
      if (outcome === 'accepted') accept({ accepted: true }); else reject(new Error('interrupted before acceptance'));
      await sending;
      expect(delivered).toHaveBeenCalledTimes(outcome === 'accepted' ? 1 : 0);
    } finally { policy.mockRestore(); lookup.mockRestore(); delivered.mockRestore(); }
  });
  it('does not record a prompt when Stop arrives during model validation', async () => {
    let release!: () => void;
    const validation = vi.spyOn(providerValidation, 'validateProviderModelSelection').mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    try {
      const rpc = vi.fn(async (_input: { command: { type: string } }) => ({}));
      const context = ctx(rpc);
      vi.mocked(appendConversationThreadEvent).mockClear();
      const sending = sendConversationTurn(context, thread.id, 'held during validation');
      const rejected = expect(sending).rejects.toMatchObject({ code: 'send_cancelled' });
      await vi.waitFor(() => expect(validation).toHaveBeenCalled());
      await stopConversation(context, thread.id);
      release(); await rejected;
      expect(vi.mocked(appendConversationThreadEvent).mock.calls.some(([, event]) => event.type === 'client/turn/requested')).toBe(false);
      expect(rpc.mock.calls.some(([call]) => (call as { command: { type: string } }).command.type === 'turn.submit')).toBe(false);
    } finally { validation.mockRestore(); }
  });
  it('waits for acceptance and propagates host rejection to the queue owner', async () => {
    let reject!: (error: Error) => void;
    const rpc = vi.fn(() => new Promise((_, fail) => { reject = fail; }));
    let settled = false;
    const send = sendConversationTurn(ctx(rpc), thread.id, 'queued', 'queue-if-active', undefined, { drain: true });
    const observed = send.then(() => { settled = true; }, error => { settled = true; return error; });
    await vi.waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(settled).toBe(false);
    const failure = Object.assign(new Error('busy'), { code: 'busy', delivery: 'rejected' });
    reject(failure);
    expect(await observed).toBe(failure);
    expect(createDeferredThreadMessage).not.toHaveBeenCalled();
  });
  it('awaits unknown-session recovery instead of dropping a rejected queued message', async () => {
    const rpc = vi.fn().mockRejectedValueOnce(Object.assign(new Error('unknown'), { code: 'unknown_thread' }))
      .mockResolvedValueOnce({ providerThreadId: 'prov-1' }).mockRejectedValueOnce(new Error('resume send failed'));
    await expect(sendConversationTurn(ctx(rpc), thread.id, 'queued', 'queue-if-active', undefined, { drain: true }))
      .rejects.toThrow('resume send failed');
    expect(rpc).toHaveBeenCalledTimes(3);
  });
});

describe('thread permission persistence', () => {
  it.each(['accept-edits', 'auto', 'full'] as const)('carries %s into the follow-up event and host runtime', async (permissionMode) => {
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([{
      payload: { type: 'client/turn/requested', execution: { permissionMode } }
    }] as never);
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, 'second message');
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      payload: expect.objectContaining({ type: 'client/turn/requested', execution: expect.objectContaining({ permissionMode }) })
    }));
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({ type: 'turn.submit', resume: expect.objectContaining({ permissionMode }) })
    }));
  });

  it('applies an explicit change and clamps it again to the host ceiling', async () => {
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([{
      payload: { type: 'client/turn/requested', execution: { permissionMode: 'full' } }
    }] as never);
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, 'change', 'auto', { permissionMode: 'auto' });
    expect(callHostOnlineRpc).toHaveBeenLastCalledWith(expect.objectContaining({
      command: expect.objectContaining({ resume: expect.objectContaining({ permissionMode: 'auto' }) })
    }));
    vi.mocked(getHost).mockReturnValue({ maxPermissionMode: 'accept-edits' } as never);
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, 'clamp', 'auto', { permissionMode: 'full' });
    expect(callHostOnlineRpc).toHaveBeenLastCalledWith(expect.objectContaining({
      command: expect.objectContaining({ resume: expect.objectContaining({ permissionMode: 'accept-edits' }) })
    }));
  });

  it('keeps an explicit queued choice in the deferred payload', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'active' });
    await sendConversationTurn(ctx(vi.fn()), thread.id, 'queued', 'queue-if-active', { permissionMode: 'full' });
    const stored = vi.mocked(createDeferredThreadMessage).mock.calls.at(-1)![1];
    expect(JSON.parse(stored.payload).execution.permissionMode).toBe('full');
  });
});

describe('permission policy hold and queued reconcile (zana#772)', () => {
  type PolicyStub = {
    waitUntilSettled: ReturnType<typeof vi.fn>;
    assertSendModeMatches: ReturnType<typeof vi.fn>;
    resolveQueuedMode: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  };
  const stub = (): PolicyStub => ({
    waitUntilSettled: vi.fn(async () => undefined),
    assertSendModeMatches: vi.fn(),
    resolveQueuedMode: vi.fn(async (_id: string, payloadMode: string | undefined) => ({ kind: 'mode', mode: payloadMode })),
    release: vi.fn()
  });
  const withPolicy = (rpc: (input: unknown) => Promise<unknown>, policy: PolicyStub) =>
    ({ ...ctx(rpc), threadPermissionPolicy: policy }) as unknown as ProductHttpContext;
  const accepted = () => vi.fn(async () => ({ threadId: thread.id, accepted: true }));
  const submitted = (rpc: ReturnType<typeof accepted>) =>
    rpc.mock.calls.map(([call]) => (call as { command: { type: string; resume?: { permissionMode?: string } } }).command)
      .filter((command) => command.type === 'turn.submit');

  it('holds a live send while a change applies, then proceeds with the settled policy', async () => {
    const policy = stub();
    let settle!: () => void;
    policy.waitUntilSettled.mockImplementationOnce(() => new Promise<void>((resolve) => { settle = resolve; }));
    const rpc = accepted();
    const sending = sendConversationTurn(withPolicy(rpc, policy), thread.id, 'held');
    await vi.waitFor(() => expect(policy.waitUntilSettled).toHaveBeenCalledWith(thread.id));
    expect(submitted(rpc)).toHaveLength(0);
    settle();
    await sending;
    expect(submitted(rpc)).toHaveLength(1);
    expect(policy.assertSendModeMatches).toHaveBeenCalledWith(thread.id, undefined);
    expect(policy.resolveQueuedMode).not.toHaveBeenCalled();
  });

  it('rejects a held live send with 409 settings_applying after the timeout and sends nothing', async () => {
    const policy = stub();
    policy.waitUntilSettled.mockRejectedValueOnce(new ThreadCreateError(409, 'settings_applying', 'still applying'));
    const rpc = accepted();
    await expect(sendConversationTurn(withPolicy(rpc, policy), thread.id, 'held'))
      .rejects.toMatchObject({ status: 409, code: 'settings_applying' });
    expect(submitted(rpc)).toHaveLength(0);
  });

  it('rejects an explicit mode that contradicts the applied policy with 409', async () => {
    const policy = stub();
    policy.assertSendModeMatches.mockImplementationOnce(() => { throw new ThreadCreateError(409, 'permission_mode_mismatch', 'mismatch'); });
    const rpc = accepted();
    await expect(sendConversationTurn(withPolicy(rpc, policy), thread.id, 'x', 'auto', { permissionMode: 'full' }))
      .rejects.toMatchObject({ status: 409, code: 'permission_mode_mismatch' });
    expect(policy.assertSendModeMatches).toHaveBeenCalledWith(thread.id, 'full');
    expect(submitted(rpc)).toHaveLength(0);
  });

  it('applies the mode check to live sends only; drain and resume sends still hold', async () => {
    for (const options of [{ drain: true }, { resumeQueue: true }]) {
      const policy = stub();
      await sendConversationTurn(withPolicy(accepted(), policy), thread.id, 'x', 'auto', { permissionMode: 'full' }, options);
      expect(policy.waitUntilSettled).toHaveBeenCalledWith(thread.id);
      expect(policy.assertSendModeMatches).not.toHaveBeenCalled();
    }
  });

  it('works without a policy service on the context', async () => {
    const rpc = accepted();
    await sendConversationTurn(ctx(rpc), thread.id, 'plain');
    expect(submitted(rpc)).toHaveLength(1);
  });

  it.each([
    ['narrowing does not leak through the queue', 'full', 'accept-edits', 'full', 'accept-edits'],
    ['widening applies to a waiting message', 'accept-edits', 'full', 'full', 'full'],
    ['a missing row keeps the payload mode', 'auto', undefined, 'full', 'auto'],
    ['the host ceiling still re-clamps', 'accept-edits', 'full', 'accept-edits', 'accept-edits']
  ] as const)('queued delivery: %s', async (_name, queuedAs, applied, ceiling, expected) => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', maxPermissionMode: ceiling } as never);
    const policy = stub();
    policy.resolveQueuedMode.mockResolvedValueOnce({ kind: 'mode', mode: applied ?? queuedAs });
    const rpc = accepted();
    await sendConversationTurn(withPolicy(rpc, policy), thread.id, 'queued', 'queue-if-active',
      { permissionMode: queuedAs }, { drain: true, retainQueuedRow: true, queuedDelivery: true });
    expect(policy.resolveQueuedMode).toHaveBeenCalledWith(thread.id, queuedAs);
    expect(policy.waitUntilSettled).not.toHaveBeenCalled();
    expect(policy.assertSendModeMatches).not.toHaveBeenCalled();
    expect(submitted(rpc).at(-1)?.resume?.permissionMode).toBe(expected);
  });

  it('queued delivery during applying stays queued: DeferredPermissionPolicyWait, nothing sent', async () => {
    const policy = stub();
    policy.resolveQueuedMode.mockResolvedValueOnce({ kind: 'hold', view: null });
    const rpc = accepted();
    await expect(sendConversationTurn(withPolicy(rpc, policy), thread.id, 'queued', 'queue-if-active', undefined,
      { drain: true, retainQueuedRow: true, queuedDelivery: true })).rejects.toBeInstanceOf(DeferredPermissionPolicyWait);
    expect(submitted(rpc)).toHaveLength(0);
  });

  it('queued delivery without a policy service keeps the payload mode', async () => {
    const rpc = accepted();
    await sendConversationTurn(ctx(rpc), thread.id, 'queued', 'queue-if-active', { permissionMode: 'auto' },
      { drain: true, retainQueuedRow: true, queuedDelivery: true });
    expect(submitted(rpc).at(-1)?.resume?.permissionMode).toBe('auto');
  });
});

describe('conversation lifecycle', () => {
  it('submits manual compaction without deriving ordinary turn options', async () => {
    const deriveProviderOptions = vi.fn(() => ({ fixtureOption: true }));
    providerHandles.push(registerThreadProvider('test', {
      ...getThreadProvider(thread.providerId)!,
      deriveProviderOptions
    }));
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    const context = ctx(callHostOnlineRpc);
    context.plugins.getSettings = vi.fn(() => ({ descriptors: {}, values: {} }));
    await sendConversationTurn(context, thread.id, '/compact', 'auto', undefined, { compact: true });

    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        input: [{ type: 'text', text: '/compact', mentions: [] }]
      })
    }));
    const command = callHostOnlineRpc.mock.calls[0][0] as { command: Record<string, unknown> };
    expect(command.command).not.toHaveProperty('providerOptions');
    expect(command.command).not.toHaveProperty('claudeCodePermissionMode');
    // Resume still carries startup options; the compaction prompt gets no
    // ordinary turn derivation that could override the active session's mode.
    expect(command.command.resume).toEqual(expect.objectContaining({ providerOptions: { fixtureOption: true } }));
    expect(deriveProviderOptions).toHaveBeenCalledTimes(1);
  });

  it.each([8, 20])('starts an idle follow-up with %i unrelated active threads', async (activeCount) => {
    vi.mocked(countActiveConversationTurns).mockReturnValue(activeCount);
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));

    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, 'did you test it?', 'queue-if-active');

    expect(createDeferredThreadMessage).not.toHaveBeenCalled();
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        mode: 'start',
        input: [{ type: 'text', text: 'did you test it?', mentions: [] }]
      })
    }));
  });

  it('starts the first turn with thread.start when the launch failed before a provider session existed', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'error', providerThreadId: null });
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, providerThreadId: 'prov-new' }));
    const product = ctx(callHostOnlineRpc);
    product.toProjects = (() => []) as unknown as ProductHttpContext['toProjects'];
    await sendConversationTurn(product, thread.id, [{ type: 'text', text: 'retry' }], 'queue-if-active');
    await vi.waitFor(() => expect(callHostOnlineRpc).toHaveBeenCalled());
    const types = callHostOnlineRpc.mock.calls.map(([call]) => (call as { command: { type: string } }).command.type);
    expect(types).toContain('thread.start');
    expect(types).not.toContain('turn.submit');
    expect(types).not.toContain('thread.resume');
  });

  it.each([
    ['not ready', { ...environment, status: 'failed' as const }],
    ['missing', null]
  ])('keeps environment_not_ready when an errored thread without a session has an environment that is %s', async (_label, env) => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'error', providerThreadId: null });
    vi.mocked(getEnvironment).mockReturnValueOnce(env as ReturnType<typeof getEnvironment>);
    const callHostOnlineRpc = vi.fn(async () => ({}));
    await expect(sendConversationTurn(ctx(callHostOnlineRpc), thread.id, [{ type: 'text', text: 'retry' }], 'queue-if-active'))
      .rejects.toMatchObject({ code: 'environment_not_ready' });
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
  });

  it('sends a follow-up through turn.submit using the provider permission default', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, [{ type: 'text', text: 'follow up' }], 'queue-if-active');
    expect(applyConversationThreadLifecycleEvent).toHaveBeenCalledWith(...lifecycleCall('run.started'));
    expect(applyConversationThreadLifecycleEvent).not.toHaveBeenCalledWith(...lifecycleCall('run.failed'));
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: thread.id,
        type: 'client/turn/requested'
      })
    );
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      timeoutMs: LIVE_TURN_COMMAND_TIMEOUT_MS,
      command: expect.objectContaining({
        type: 'turn.submit',
        input: [{ type: 'text', text: 'follow up', mentions: [] }],
        mode: 'start',
        clientRequestId: expect.stringMatching(/^creq_/),
        resume: expect.objectContaining({
          providerThreadId: 'prov-1',
          providerId: 'claude-code',
          cwd: '/tmp/proj',
          permissionMode: 'full'
        }),
        permissionEscalation: 'ask'
      })
    }));
    expect(upsertThreadExecutionState).toHaveBeenCalledWith(expect.anything(), {
      threadId: thread.id,
      requestedMode: 'agent',
      effectiveMode: 'agent'
    });
  });

  it('appends agent-only plugin mention context before turn.submit', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    const resolveMention = vi.fn(async () => ({ ok: true as const, context: 'Issue body' }));
    const context = {
      ...ctx(callHostOnlineRpc),
      plugins: { ...ctx(callHostOnlineRpc).plugins, resolveMention, emitThreadEvent: vi.fn(async () => undefined) }
    } as unknown as ProductHttpContext;
    await sendConversationTurn(context, thread.id, [{
      type: 'text',
      text: 'fix @bug',
      mentions: [{
        start: 4,
        end: 8,
        resource: { kind: 'plugin', pluginId: 'github', itemId: 'issue:acme/app#1', label: 'bug' }
      }]
    }]);
    expect(resolveMention).toHaveBeenCalledWith({ pluginId: 'github', itemId: 'issue:acme/app#1' });
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        input: expect.arrayContaining([
          expect.objectContaining({ type: 'text', text: 'fix @bug' }),
          expect.objectContaining({
            type: 'text',
            visibility: 'agent-only',
            text: expect.stringContaining('Issue body')
          })
        ])
      })
    }));
  });

  it.each(['stop', 'archive'])('%s cancels a send still resolving a plugin mention', async action => {
    let resolve!: (value: { ok: true; context: string }) => void;
    const resolveMention = vi.fn(() => new Promise<{ ok: true; context: string }>(done => { resolve = done; }));
    const rpc = vi.fn(async (_input: { command: { type: string } }) => ({ threadId: thread.id }));
    const context = { ...ctx(rpc), plugins: { ...ctx(rpc).plugins, resolveMention, emitThreadEvent: vi.fn(async () => {}) } } as unknown as ProductHttpContext;
    const pending = sendConversationTurn(context, thread.id, [{ type: 'text', text: '@slow', mentions: [{
      start: 0, end: 5, resource: { kind: 'plugin', pluginId: 'test', itemId: 'slow', label: 'slow' }
    }] }]);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'send_cancelled' });
    await vi.waitFor(() => expect(resolveMention).toHaveBeenCalled());
    if (action === 'stop') await stopConversation(context, thread.id);
    else await archiveConversation(context, thread.id, { skipEnvironmentCleanup: true });
    resolve({ ok: true, context: 'late context' });
    await rejected;
    expect(rpc.mock.calls.some(([call]) => (call as { command: { type: string } }).command.type === 'turn.submit')).toBe(false);
  });

  it('rechecks queue-if-active admission after async mention resolution', async () => {
    let resolve!: (value: { ok: true; context: string }) => void;
    const resolveMention = vi.fn(() => new Promise<{ ok: true; context: string }>(done => { resolve = done; }));
    const rpc = vi.fn(async () => ({}));
    const context = { ...ctx(rpc), plugins: { ...ctx(rpc).plugins, resolveMention, emitThreadEvent: vi.fn(async () => {}) } } as unknown as ProductHttpContext;
    const pending = sendConversationTurn(context, thread.id, [{ type: 'text', text: '@slow', mentions: [{
      start: 0, end: 5, resource: { kind: 'plugin', pluginId: 'test', itemId: 'slow', label: 'slow' }
    }] }], 'queue-if-active');
    vi.mocked(upsertThreadExecutionState).mockClear();
    await vi.waitFor(() => expect(resolveMention).toHaveBeenCalled());
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'active' });
    resolve({ ok: true, context: 'context' });
    await pending;
    expect(createDeferredThreadMessage).toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(upsertThreadExecutionState).not.toHaveBeenCalled();
  });

  it('does not resume a stopped thread after a late unknown-thread response', async () => {
    let reject!: (error: unknown) => void;
    const acceptance = new Promise<unknown>((_resolve, fail) => { reject = fail; });
    const rpc = vi.fn((input: { command: { type: string } }) => input.command.type === 'turn.submit' ? acceptance : Promise.resolve({}));
    const context = ctx(rpc);
    await sendConversationTurn(context, thread.id, 'follow up');
    await stopConversation(context, thread.id);
    reject(Object.assign(new Error('released'), { code: 'unknown_thread' }));
    await vi.waitFor(() => expect(appendConversationThreadEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      type: 'client/turn/rejected', payload: expect.objectContaining({ reason: 'send_cancelled' })
    })));
    expect(rpc.mock.calls.map(([input]) => input.command.type)).toEqual(['turn.submit', 'thread.stop']);
  });

  it.each([
    ['stop', 'resume', false], ['stop', 'retry', false],
    ['archive', 'resume', false], ['archive', 'retry', false],
    ['stop', 'resume', true], ['stop', 'retry', true]
  ] as const)('classifies %s during %s recovery as cancellation (drain=%s)', async (action, phase, drain) => {
    vi.mocked(appendConversationThreadEvent).mockClear();
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([]);
    let reject!: (error: unknown) => void;
    const pending = new Promise<unknown>((_resolve, fail) => { reject = fail; });
    let submits = 0;
    const rpc = vi.fn(async (input: { command: { type: string } }): Promise<unknown> => {
      if (input.command.type === 'turn.submit') {
        if (++submits === 1) throw Object.assign(new Error('released'), { code: 'unknown_thread' });
        return pending;
      }
      if (input.command.type === 'thread.resume') {
        return phase === 'resume' ? pending : { providerThreadId: 'prov-1' };
      }
      return {};
    });
    const context = ctx(rpc);
    const sending = sendConversationTurn(context, thread.id, 'cancel this', 'start', undefined, { drain });
    await vi.waitFor(() => expect(rpc.mock.calls.filter(([call]) => call.command.type === (phase === 'resume' ? 'thread.resume' : 'turn.submit'))).toHaveLength(phase === 'resume' ? 1 : 2));
    if (action === 'stop') await stopConversation(context, thread.id);
    else await archiveConversation(context, thread.id, { skipEnvironmentCleanup: true });
    reject(new Error('session closed during recovery'));
    await sending;
    await vi.waitFor(() => expect(appendConversationThreadEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      type: 'client/turn/rejected', payload: expect.objectContaining({ reason: 'send_cancelled' })
    })));
    expect(appendConversationThreadEvent).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'system/error' }));
    expect(applyConversationThreadLifecycleEvent).not.toHaveBeenCalledWith(...lifecycleCall('run.failed'));
    expect(submits).toBe(phase === 'resume' ? 1 : 2);
  });

  it('normalizes a preparation error arriving after Stop for both history and the caller', async () => {
    vi.mocked(appendConversationThreadEvent).mockClear();
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([]);
    let reject!: (error: unknown) => void;
    const pending = new Promise<undefined>((_resolve, fail) => { reject = fail; });
    const rpc = vi.fn(async () => ({}));
    const context = ctx(rpc);
    vi.mocked(context.plugins.sessionTools).mockReturnValueOnce(pending);
    const sending = sendConversationTurn(context, thread.id, 'cancel preparation');
    const rejected = expect(sending).rejects.toMatchObject({ code: 'send_cancelled' });
    await vi.waitFor(() => expect(context.plugins.sessionTools).toHaveBeenCalled());
    await stopConversation(context, thread.id);
    reject(new Error('plugin closed during Stop'));
    await rejected;
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      type: 'client/turn/rejected', payload: expect.objectContaining({ reason: 'send_cancelled' })
    }));
    expect(appendConversationThreadEvent).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'system/error' }));
    expect(applyConversationThreadLifecycleEvent).not.toHaveBeenCalledWith(...lifecycleCall('run.failed'));
  });

  it('appends agent-only path mention context before turn.submit', async () => {
    const callHostOnlineRpc = vi.fn(async (input: { command?: { type?: string; relPath?: string } }) => {
      if (input.command?.type === 'host.read_file') {
        return { content: 'export const x = 1;\n', encoding: 'utf8' };
      }
      return { threadId: thread.id, accepted: true };
    });
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, [{
      type: 'text',
      text: 'see @src/foo.ts',
      mentions: [{
        start: 4,
        end: 15,
        resource: {
          kind: 'path',
          source: 'workspace',
          entryKind: 'file',
          path: 'src/foo.ts',
          label: 'foo.ts'
        }
      }]
    }]);
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'host.read_file',
        relPath: 'src/foo.ts'
      })
    }));
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        input: expect.arrayContaining([
          expect.objectContaining({ type: 'text', text: 'see @src/foo.ts' }),
          expect.objectContaining({
            type: 'text',
            visibility: 'agent-only',
            text: expect.stringContaining('export const x = 1')
          })
        ])
      })
    }));
  });

  it('sends an image-only follow-up as a localImage host prompt part', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(
      ctx(callHostOnlineRpc),
      thread.id,
      [{ type: 'localImage', path: 'shot.png' }]
    );
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        input: [
          { type: 'localImage', path: resolve('/tmp/zcc-data/attachments/proj-1/shot.png') }
        ]
      })
    }));
  });

  it('copies a stored attachment onto a remote host before turn.submit', async () => {
    const { mkdir, rm, writeFile } = await import('node:fs/promises');
    const name = `remote-shot-${process.pid}-${Date.now()}.png`;
    await mkdir('/tmp/zcc-data/attachments/proj-1', { recursive: true });
    await writeFile(`/tmp/zcc-data/attachments/proj-1/${name}`, Buffer.from([7, 8]));
    vi.mocked(getPrimaryHost).mockReturnValueOnce({ id: 'laptop' } as never);
    const callHostOnlineRpc = vi.fn(async (input: unknown) => {
      const command = (input as { command: { type: string } }).command;
      if (command.type === 'project.clone_default_path') return { path: '/home/me/.zcc/checkouts/probe' };
      if (command.type === 'host.write_file') return { outcome: 'written', sha256: 'x', sizeBytes: 2 };
      return { threadId: thread.id, accepted: true };
    });
    try {
      await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, [{ type: 'localImage', path: name }]);
    } finally {
      await rm(`/tmp/zcc-data/attachments/proj-1/${name}`, { force: true });
    }
    const types = callHostOnlineRpc.mock.calls.map(([input]) => (input as { command: { type: string } }).command.type);
    expect(types.indexOf('host.write_file')).toBeGreaterThan(-1);
    expect(types.indexOf('host.write_file')).toBeLessThan(types.indexOf('turn.submit'));
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'host.write_file',
        path: `/home/me/.zcc/attachments/proj-1/${name}`,
        content: Buffer.from([7, 8]).toString('base64')
      })
    }));
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        input: [{ type: 'localImage', path: `/home/me/.zcc/attachments/proj-1/${name}` }]
      })
    }));
  });

  it('forwards model and reasoningLevel on follow-up turn.submit', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(
      ctx(callHostOnlineRpc),
      thread.id,
      [{ type: 'text', text: 'follow up' }],
      'auto',
      { model: 'claude-sonnet-5', reasoningLevel: 'high' }
    );
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        model: 'claude-sonnet-5',
        reasoningLevel: 'high'
      })
    }));
  });

  it('retains model, reasoning and native mode for a follow-up and explicit resume', async () => {
    const execution = { model: 'chosen-model', reasoningLevel: 'high', acpMode: 'agent', serviceTier: 'fast' };
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([{
      type: 'client/turn/requested', payload: { type: 'client/turn/requested', execution }
    }] as never);
    const rpc = vi.fn(async () => ({}));
    const context = ctx(rpc);
    await sendConversationTurn(context, thread.id, 'keep settings');
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ command: expect.objectContaining({
      type: 'turn.submit', ...execution, resume: expect.objectContaining(execution)
    }) }));
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      payload: expect.objectContaining({ execution: expect.objectContaining(execution) })
    }));
    await resumeConversation(context, thread.id);
    expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ command: expect.objectContaining({ type: 'thread.resume', ...execution }) }));
  });

  it('rejects resume of an archived thread before contacting its host', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, archivedAt: 123 });
    const rpc = vi.fn(async () => ({}));
    await expect(resumeConversation(ctx(rpc), thread.id)).rejects.toMatchObject({ code: 'archived' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([undefined, 'default'] as const)('retains a preset service tier unless explicitly changed to %s', async (serviceTier) => {
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([{
      type: 'client/turn/requested',
      payload: { type: 'client/turn/requested', execution: { serviceTier: 'fast' } }
    }] as never);
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, [{ type: 'text', text: 'task notification' }], 'auto', { serviceTier });
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({ type: 'turn.submit', serviceTier: serviceTier ?? 'fast' })
    }));
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      payload: expect.objectContaining({ execution: expect.objectContaining({ serviceTier: serviceTier ?? 'fast' }) })
    }));
  });

  it('resumes then resubmits when the host no longer has the thread', async () => {
    let submits = 0;
    const callHostOnlineRpc = vi.fn(async (input: { command: { type: string } }) => {
      if (input.command.type === 'turn.submit') {
        submits += 1;
        if (submits === 1) {
          throw Object.assign(new Error('thread is not running on this host'), { code: 'unknown_thread' });
        }
        return { threadId: thread.id, accepted: true };
      }
      return { threadId: thread.id, resumed: true, providerThreadId: 'prov-1' };
    });
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, [{ type: 'text', text: 'follow up' }]);
    await vi.waitFor(() => {
      expect(callHostOnlineRpc.mock.calls.map((call) => call[0].command.type)).toEqual([
        'turn.submit',
        'thread.resume',
        'turn.submit'
      ]);
    });
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'thread.resume',
        providerThreadId: 'prov-1'
      })
    }));
  });

  it('does not resume a follow-up when the host has no provider session to restore', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, providerThreadId: null });
    const callHostOnlineRpc = vi.fn(async () => {
      throw Object.assign(new Error('thread is not running on this host'), { code: 'unknown_thread' });
    });
    const product = ctx(callHostOnlineRpc);
    const sent = await sendConversationTurn(product, thread.id, [{ type: 'text', text: 'follow up' }]);
    expect(sent.id).toBe(thread.id);
    await vi.waitFor(() => {
      expect(applyConversationThreadLifecycleEvent).toHaveBeenCalledWith(...lifecycleCall('run.failed'));
    });
    expect(callHostOnlineRpc).toHaveBeenCalledTimes(1);
    expect(product.hub.emit).toHaveBeenCalledWith(
      'threads:updated',
      expect.objectContaining({ id: thread.id, status: 'error' })
    );
  });

  it('recovers a provider session from stored events before sending a follow-up', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, providerThreadId: null });
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([
      {
        id: 'evt-identity',
        threadId: thread.id,
        sequence: 1,
        type: 'thread/identity',
        payload: { type: 'thread/identity', providerThreadId: 'prov-from-event' },
        createdAt: 1
      }
    ]);
    vi.mocked(setConversationProviderThreadId).mockReturnValue({
      ...thread,
      providerThreadId: 'prov-from-event'
    });
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, [{ type: 'text', text: 'follow up' }]);
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        resume: expect.objectContaining({ providerThreadId: 'prov-from-event' })
      })
    }));
  });

  it('resumes with the stored providerThreadId', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, resumed: true, providerThreadId: 'prov-1' }));
    await resumeConversation(ctx(callHostOnlineRpc), thread.id);
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'thread.resume',
        providerThreadId: 'prov-1',
        providerId: 'claude-code'
      })
    }));
  });

  it('reloads main-authorized skill selection for resume and copies it to forks', async () => {
    const automatedSkillIds = ['zcc:built-in/test'];
    vi.mocked(getThreadPluginMetadata).mockReturnValue({ metadata: { automatedSkillIds }, corrupt: false } as never);
    const rpc = vi.fn(async () => ({ threadId: thread.id, resumed: true, providerThreadId: 'prov-1' }));
    await resumeConversation(ctx(rpc), thread.id);
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ command: expect.objectContaining({
      type: 'thread.resume', automatedSkillIds
    }) }));
    await forkConversation(ctx(async () => ({})), thread.id);
    expect(patchThreadPluginMetadata).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      set: { automatedSkillIds }
    }));
  });

  it('keeps an empty automated skill selection through resume and forks', async () => {
    const automatedSkillIds: string[] = [];
    vi.mocked(getThreadPluginMetadata).mockReturnValue({ metadata: { automatedSkillIds }, corrupt: false } as never);
    const rpc = vi.fn(async () => ({ threadId: thread.id, resumed: true, providerThreadId: 'prov-1' }));
    await resumeConversation(ctx(rpc), thread.id);
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ command: expect.objectContaining({
      type: 'thread.resume', automatedSkillIds
    }) }));
    await forkConversation(ctx(async () => ({})), thread.id);
    expect(patchThreadPluginMetadata).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      set: { automatedSkillIds }
    }));
  });

  it('fails closed when persisted automated skill selection is corrupt', async () => {
    vi.mocked(getThreadPluginMetadata).mockReturnValue({ metadata: {}, corrupt: true } as never);
    await expect(resumeConversation(ctx(vi.fn()), thread.id)).rejects.toThrow('automated skill metadata is corrupt');
    await expect(forkConversation(ctx(vi.fn()), thread.id)).rejects.toThrow('automated skill metadata is corrupt');
  });

  it('packs plugin tools onto thread.resume and turn.submit resume', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, resumed: true, providerThreadId: 'prov-1' }));
    const product = ctx(callHostOnlineRpc);
    product.plugins = {
      ...product.plugins,
      sessionTools: async () => ({
        tools: [{ name: 'sf_soql', description: 'SOQL', inputSchema: { type: 'object' } }],
        instructions: 'Use sf_soql.'
      }),
      emitThreadEvent: vi.fn(async () => undefined)
    } as ProductHttpContext['plugins'];
    await resumeConversation(product, thread.id);
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'thread.resume',
        dynamicTools: expect.arrayContaining([
          expect.objectContaining({ name: 'preview_file' }),
          expect.objectContaining({ name: 'sf_soql' })
        ]),
        instructions: expect.stringContaining('Use sf_soql.')
      })
    }));
    callHostOnlineRpc.mockClear();
    callHostOnlineRpc.mockResolvedValue({ threadId: thread.id, accepted: true });
    await sendConversationTurn(product, thread.id, [{ type: 'text', text: 'follow up' }]);
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        resume: expect.objectContaining({
          dynamicTools: expect.arrayContaining([
            expect.objectContaining({ name: 'preview_file' }),
            expect.objectContaining({ name: 'sf_soql' })
          ]),
          instructions: expect.stringContaining('Use sf_soql.')
        })
      })
    }));
  });

  it('still resumes when plugin sessionTools throws', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, resumed: true, providerThreadId: 'prov-1' }));
    const product = ctx(callHostOnlineRpc);
    product.plugins = {
      sessionTools: async () => {
        throw new Error('configure failed');
      },
      emitThreadEvent: vi.fn(async () => undefined)
    } as ProductHttpContext['plugins'];
    await resumeConversation(product, thread.id);
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'thread.resume',
        providerThreadId: 'prov-1'
      })
    }));
    const command = callHostOnlineRpc.mock.calls[0]?.[0] as { command: { dynamicTools?: Array<{ name?: string }> } };
    expect(command.command.dynamicTools?.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['preview_file', 'inbox_push'])
    );
    expect(command.command.dynamicTools?.[0]?.name).toBe('preview_file');
  });

  it('forks a child conversation thread without mixing PTY rows', async () => {
    const namer = { request: vi.fn(), reserve: vi.fn() };
    const product = ctx(async () => ({}));
    product.threadTitleNamer = namer as unknown as ProductHttpContext['threadTitleNamer'];
    const forked = await forkConversation(product, thread.id);
    expect(createConversationThread).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        parentThreadId: thread.id,
        originKind: 'fork'
      })
    );
    expect(forked.originKind).toBe('fork');
    expect(forked.parentThreadId).toBe(thread.id);
    expect(namer.reserve).toHaveBeenCalledWith(forked.id);
    expect(namer.request).not.toHaveBeenCalled();
  });

  it('forks a hidden plugin-owned child with an agent-only seed', async () => {
    const product = ctx(async () => ({}));
    const forked = await forkConversation(product, thread.id, {
      visibility: 'hidden',
      originPluginId: 'side-chat',
      agentContextSeed: [{
        type: 'text',
        text: 'Replying to this earlier message in the conversation:\n\nhello',
        mentions: [],
        visibility: 'agent-only'
      }]
    });
    expect(createConversationThread).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        parentThreadId: thread.id,
        originKind: 'fork',
        originPluginId: 'side-chat',
        visibility: 'hidden'
      })
    );
    expect(forked.visibility).toBe('hidden');
    expect(forked.originPluginId).toBe('side-chat');
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: forked.id,
        type: 'client/turn/requested'
      })
    );
  });

  it('prepends a transcript seed when the provider cannot clone the session', async () => {
    providerHandles.push(
      registerThreadProvider('test', {
        id: 'acp-cursor',
        displayName: 'Cursor',
        capabilities: {
          supportsServiceTier: false,
          fork: 'none',
          supportsThreadArchive: false,
          supportsThreadRename: false,
          permissionModes: ['full']
        },
        composerActions: []
      })
    );
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, providerId: 'acp-cursor' });
    vi.mocked(listConversationThreadEvents).mockReturnValue([
      {
        id: 'evt-1',
        threadId: thread.id,
        sequence: 1,
        type: 'client/turn/requested',
        payload: {
          type: 'client/turn/requested',
          requestId: 'creq_1',
          input: [{ type: 'text', text: 'Hello' }]
        },
        createdAt: 1
      },
      {
        id: 'evt-2',
        threadId: thread.id,
        sequence: 2,
        type: 'turn/input/accepted',
        payload: {
          type: 'turn/input/accepted',
          clientRequestId: 'creq_1',
          scope: { kind: 'turn', turnId: 't1' }
        },
        createdAt: 2
      },
      {
        id: 'evt-3',
        threadId: thread.id,
        sequence: 3,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          scope: { kind: 'turn', turnId: 't1' },
          providerThreadId: 'prov-1'
        },
        createdAt: 3
      },
      {
        id: 'evt-4',
        threadId: thread.id,
        sequence: 4,
        type: 'item/completed',
        payload: {
          type: 'item/completed',
          item: { type: 'agentMessage', text: 'Hi there' },
          scope: { kind: 'turn', turnId: 't1' }
        },
        createdAt: 4
      },
      {
        id: 'evt-5',
        threadId: thread.id,
        sequence: 5,
        type: 'turn/completed',
        payload: {
          type: 'turn/completed',
          scope: { kind: 'turn', turnId: 't1' },
          providerThreadId: 'prov-1'
        },
        createdAt: 5
      }
    ]);
    const product = ctx(async () => ({}));
    const forked = await forkConversation(product, thread.id, {
      agentContextSeed: [{
        type: 'text',
        text: 'Replying to this earlier message in the conversation:\n\nHello',
        mentions: [],
        visibility: 'agent-only'
      }]
    });
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threadId: forked.id,
        type: 'client/turn/requested',
        payload: expect.objectContaining({
          input: [
            expect.objectContaining({
              type: 'text',
              visibility: 'agent-only',
              text: expect.stringContaining('User:\nHello')
            }),
            expect.objectContaining({
              type: 'text',
              visibility: 'agent-only',
              text: 'Replying to this earlier message in the conversation:\n\nHello'
            })
          ]
        })
      })
    );
  });

  it('archives hidden children when the source thread is archived', async () => {
    const child = {
      ...thread,
      id: '44444444-4444-4444-8444-444444444444',
      parentThreadId: thread.id,
      originKind: 'fork' as const,
      originPluginId: 'side-chat',
      visibility: 'hidden' as const,
      title: 'Side'
    };
    vi.mocked(getConversationThread).mockImplementation((_db, id) => {
      if (id === child.id) return child;
      return { ...thread };
    });
    vi.mocked(listConversationThreadsByProject).mockImplementation((_db, _projectId, _archived, opts) => (
      opts?.includeHidden ? [child] : []
    ));
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, stopped: true }));
    const context = ctx(callHostOnlineRpc);
    await archiveConversation(context, thread.id);
    expect(archiveConversationThread).toHaveBeenCalledWith(expect.anything(), child.id);
    expect(archiveConversationThread).toHaveBeenCalledWith(expect.anything(), thread.id);
  });

  it('settles background tasks once the session is stopped, before the archived row is written', async () => {
    vi.mocked(getConversationThread).mockImplementation(() => ({ ...thread }));
    vi.mocked(listConversationThreadsByProject).mockImplementation(() => []);
    const order: string[] = [];
    const callHostOnlineRpc = vi.fn(async (args: { command: { type: string } }) => {
      order.push(args.command.type);
      if (args.command.type === 'thread.stop') throw new Error('host offline');
      return { threadId: thread.id, stopped: true };
    });
    vi.mocked(settleDanglingBackgroundTasksForStoppedThread).mockImplementation(() => { order.push('settle'); });
    vi.mocked(archiveConversationThread).mockImplementation(() => { order.push('archive-row'); return undefined as never; });
    await archiveConversation(ctx(callHostOnlineRpc), thread.id, { skipEnvironmentCleanup: true });
    expect(settleDanglingBackgroundTasksForStoppedThread).toHaveBeenCalledWith(expect.objectContaining({ db: expect.anything(), hub: expect.anything() }), { threadId: thread.id });
    // Settling still happens when the host is gone; it must precede the archived row.
    expect(order.slice(0, 3)).toEqual(['thread.stop', 'settle', 'archive-row']);
  });

  it('archives nested descendants before the parent and leaves visible forks live', async () => {
    vi.mocked(archiveConversationThread).mockClear();
    const child = {
      ...thread,
      id: 'child-1',
      parentThreadId: thread.id,
      originKind: null,
      visibility: 'visible' as const
    };
    const grandchild = {
      ...thread,
      id: 'grandchild-1',
      parentThreadId: child.id,
      originKind: null,
      visibility: 'visible' as const
    };
    const hiddenFork = {
      ...thread,
      id: 'hidden-fork-1',
      parentThreadId: child.id,
      originKind: 'fork' as const,
      visibility: 'hidden' as const
    };
    const forkChild = {
      ...thread,
      id: 'fork-child-1',
      parentThreadId: hiddenFork.id,
      originKind: null,
      visibility: 'visible' as const
    };
    const visibleFork = {
      ...thread,
      id: 'visible-fork-1',
      parentThreadId: child.id,
      originKind: 'fork' as const,
      visibility: 'visible' as const
    };
    const byId = new Map([
      [thread.id, thread],
      [child.id, child],
      [grandchild.id, grandchild],
      [hiddenFork.id, hiddenFork],
      [forkChild.id, forkChild],
      [visibleFork.id, visibleFork]
    ]);
    vi.mocked(getConversationThread).mockImplementation((_db, id) => byId.get(id) ?? null);
    vi.mocked(listConversationThreadsByProject).mockReturnValue([
      child,
      grandchild,
      hiddenFork,
      forkChild,
      visibleFork
    ]);
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, stopped: true }));
    await archiveConversation(ctx(callHostOnlineRpc), thread.id);
    const archivedIds = vi.mocked(archiveConversationThread).mock.calls.map((call) => call[1]);
    expect(archivedIds).toEqual([
      grandchild.id,
      forkChild.id,
      hiddenFork.id,
      child.id,
      thread.id
    ]);
    expect(archivedIds).not.toContain(visibleFork.id);
  });

  it('copies completed source history into a fork and leaves the source untouched', async () => {
    const sourceEvents = [
      {
        id: 'evt-1',
        threadId: thread.id,
        sequence: 1,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          threadId: thread.id,
          scope: { kind: 'turn', turnId: 'turn-1' }
        },
        createdAt: 1
      },
      {
        id: 'evt-2',
        threadId: thread.id,
        sequence: 2,
        type: 'turn/completed',
        payload: {
          type: 'turn/completed',
          threadId: thread.id,
          scope: { kind: 'turn', turnId: 'turn-1' }
        },
        createdAt: 2
      },
      {
        id: 'evt-identity',
        threadId: thread.id,
        sequence: 3,
        type: 'thread/identity',
        payload: { type: 'thread/identity', threadId: thread.id, scope: { kind: 'thread' } },
        createdAt: 3
      }
    ];
    vi.mocked(listConversationThreadEvents).mockReturnValue(sourceEvents);
    const product = ctx(async () => ({}));
    const forked = await forkConversation(product, thread.id);
    expect(copyConversationThreadEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        targetThreadId: forked.id
      })
    );
    const copied = vi.mocked(copyConversationThreadEvents).mock.calls.at(-1)?.[1] as {
      rows: Array<{ type: string }>;
    };
    expect(copied.rows.map((row) => row.type)).toEqual(['turn/started', 'turn/completed']);
    expect(listConversationThreadEvents).toHaveBeenCalledWith(expect.anything(), thread.id, { omitPayloadTypes: ['turn/diff/updated'] });
  });

  it('copies no events when the source thread is empty', async () => {
    vi.mocked(listConversationThreadEvents).mockReturnValue([]);
    vi.mocked(copyConversationThreadEvents).mockClear();
    await forkConversation(ctx(async () => ({})), thread.id);
    expect(copyConversationThreadEvents).not.toHaveBeenCalled();
  });

  it('rejects a mid-session fork when the provider cannot rewind', async () => {
    providerHandles.push(
      registerThreadProvider('tip-only', {
        id: 'acp-cursor',
        displayName: 'Cursor',
        capabilities: {
          supportsServiceTier: false,
          fork: 'tip',
          supportsThreadArchive: false,
          supportsThreadRename: false,
          permissionModes: ['full']
        },
        composerActions: []
      })
    );
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, providerId: 'acp-cursor' });
    vi.mocked(listConversationThreadEvents).mockReturnValue([
      {
        id: 'evt-1',
        threadId: thread.id,
        sequence: 1,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          threadId: thread.id,
          scope: { kind: 'turn', turnId: 't1' },
          providerThreadId: 'prov-1'
        },
        createdAt: 1
      },
      {
        id: 'evt-2',
        threadId: thread.id,
        sequence: 2,
        type: 'turn/completed',
        payload: {
          type: 'turn/completed',
          threadId: thread.id,
          scope: { kind: 'turn', turnId: 't1' },
          providerThreadId: 'prov-1',
          providerCheckpointId: 'cp-1'
        },
        createdAt: 2
      },
      {
        id: 'evt-3',
        threadId: thread.id,
        sequence: 3,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          threadId: thread.id,
          scope: { kind: 'turn', turnId: 't2' },
          providerThreadId: 'prov-1'
        },
        createdAt: 3
      },
      {
        id: 'evt-4',
        threadId: thread.id,
        sequence: 4,
        type: 'turn/completed',
        payload: {
          type: 'turn/completed',
          threadId: thread.id,
          scope: { kind: 'turn', turnId: 't2' },
          providerThreadId: 'prov-1',
          providerCheckpointId: 'cp-2'
        },
        createdAt: 4
      }
    ]);
    await expect(forkConversation(ctx(async () => ({})), thread.id, { sourceSeqEnd: 2 }))
      .rejects.toMatchObject({ code: 'fork_source_session_unavailable', status: 409 });
  });

  it('starts a fork from the copied checkpoint instead of a blank turn.submit', async () => {
    const forkId = '33333333-3333-4333-8333-333333333333';
    const forked = {
      ...thread,
      id: forkId,
      originKind: 'fork' as const,
      parentThreadId: thread.id,
      providerThreadId: null,
      title: 'Hello (fork)',
      status: 'idle' as const
    };
    vi.mocked(getConversationThread).mockReturnValue(forked);
    vi.mocked(listConversationThreadEvents).mockReturnValue([
      {
        id: 'fork-evt-1',
        threadId: forkId,
        sequence: 1,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          threadId: forkId,
          scope: { kind: 'turn', turnId: 'turn-1' },
          providerThreadId: 'prov-source'
        },
        createdAt: 1
      },
      {
        id: 'fork-evt-2',
        threadId: forkId,
        sequence: 2,
        type: 'turn/completed',
        payload: {
          type: 'turn/completed',
          threadId: forkId,
          scope: { kind: 'turn', turnId: 'turn-1' },
          providerThreadId: 'prov-source',
          providerCheckpointId: 'cp-9'
        },
        createdAt: 2
      }
    ]);
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: forkId, started: true, providerThreadId: 'prov-fork' }));
    await sendConversationTurn(ctx(callHostOnlineRpc), forkId, [{ type: 'text', text: 'continue from here' }]);
    await Promise.resolve();
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'thread.start',
        environmentId: thread.environmentId,
        existingEnvironment: { path: environment.path, workspaceProvisionType: 'unmanaged' },
        providerThreadId: 'prov-source',
        providerCheckpointId: 'cp-9',
        input: [{ type: 'text', text: 'continue from here', mentions: [] }]
      })
    }));
    expect(setConversationProviderThreadId).toHaveBeenCalledWith(expect.anything(), forkId, 'prov-fork');
  });

  it.each([
    null,
    { ...environment, path: null },
    { ...environment, status: 'destroyed' },
    { ...environment, projectId: 'another-project' },
    { ...environment, hostId: 'another-host' }
  ])('rejects an unavailable or mismatched fork environment before dispatch (%j)', async (workspace) => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, originKind: 'fork', providerThreadId: null });
    vi.mocked(getEnvironment).mockReturnValueOnce(workspace as ReturnType<typeof getEnvironment>);
    const rpc = vi.fn();
    await expect(sendConversationTurn(ctx(rpc), thread.id, 'continue'))
      .rejects.toMatchObject({ code: 'environment_not_ready', status: 409 });
    expect(rpc).not.toHaveBeenCalled();
    expect(applyConversationThreadLifecycleEvent).not.toHaveBeenCalled();
  });

  it('starts a fork with an empty automated skill selection', async () => {
    const forkId = '33333333-3333-4333-8333-333333333333';
    vi.mocked(getConversationThread).mockReturnValue({
      ...thread,
      id: forkId,
      originKind: 'fork' as const,
      parentThreadId: thread.id,
      providerThreadId: null,
      status: 'idle' as const
    });
    vi.mocked(getThreadPluginMetadata).mockReturnValue({ metadata: { automatedSkillIds: [] }, corrupt: false } as never);
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: forkId, started: true, providerThreadId: 'prov-fork' }));
    await sendConversationTurn(ctx(callHostOnlineRpc), forkId, [{ type: 'text', text: 'continue' }]);
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({ command: expect.objectContaining({
      type: 'thread.start', automatedSkillIds: []
    }) }));
  });

  it('starts a fork:none thread without cloning the source session', async () => {
    providerHandles.push(
      registerThreadProvider('test', {
        id: 'acp-cursor',
        displayName: 'Cursor',
        capabilities: {
          supportsServiceTier: false,
          fork: 'none',
          supportsThreadArchive: false,
          supportsThreadRename: false,
          permissionModes: ['full']
        },
        composerActions: []
      })
    );
    const forkId = '33333333-3333-4333-8333-333333333333';
    const forked = {
      ...thread,
      id: forkId,
      providerId: 'acp-cursor',
      originKind: 'fork' as const,
      parentThreadId: thread.id,
      providerThreadId: null,
      title: 'Hello (fork)',
      status: 'idle' as const
    };
    vi.mocked(getConversationThread).mockReturnValue(forked);
    vi.mocked(listConversationThreadEvents).mockReturnValue([
      {
        id: 'fork-evt-1',
        threadId: forkId,
        sequence: 1,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          threadId: forkId,
          scope: { kind: 'turn', turnId: 'turn-1' },
          providerThreadId: 'prov-source'
        },
        createdAt: 1
      },
      {
        id: 'fork-evt-2',
        threadId: forkId,
        sequence: 2,
        type: 'turn/completed',
        payload: {
          type: 'turn/completed',
          threadId: forkId,
          scope: { kind: 'turn', turnId: 'turn-1' },
          providerThreadId: 'prov-source',
          providerCheckpointId: 'cp-9'
        },
        createdAt: 2
      }
    ]);
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: forkId, started: true, providerThreadId: 'prov-fresh' }));
    await sendConversationTurn(ctx(callHostOnlineRpc), forkId, [{ type: 'text', text: 'Hello' }]);
    await Promise.resolve();
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'thread.start',
        input: [{ type: 'text', text: 'Hello', mentions: [] }]
      })
    }));
    const command = (callHostOnlineRpc.mock.calls[0]?.[0] as { command: Record<string, unknown> }).command;
    expect(command).not.toHaveProperty('providerThreadId');
    expect(command).not.toHaveProperty('providerCheckpointId');
  });

  it('settles a failed fork start as thread.start', async () => {
    const forkId = '33333333-3333-4333-8333-333333333333';
    const forked = {
      ...thread,
      id: forkId,
      originKind: 'fork' as const,
      parentThreadId: thread.id,
      providerThreadId: null,
      title: 'Hello (fork)',
      status: 'idle' as const
    };
    vi.mocked(getConversationThread).mockReturnValue(forked);
    vi.mocked(listConversationThreadEvents).mockReturnValue([]);
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([]);
    const callHostOnlineRpc = vi.fn(async () => {
      throw Object.assign(new Error('Provider "acp-cursor" does not support forking a thread'), {
        code: 'live_command_failed'
      });
    });
    await sendConversationTurn(ctx(callHostOnlineRpc), forkId, [{ type: 'text', text: 'Hello' }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'system/error',
        payload: expect.objectContaining({
          type: 'system/error',
          message: 'Command thread.start failed'
        })
      })
    );
  });

  it('retries the tab namer from a later prompt on a still-unnamed thread', async () => {
    const namer = { request: vi.fn(), reserve: vi.fn() };
    const product = ctx(async () => ({ threadId: thread.id, accepted: true }));
    product.threadTitleNamer = namer as unknown as ProductHttpContext['threadTitleNamer'];
    await sendConversationTurn(product, thread.id, [{ type: 'text', text: 'follow up' }]);
    expect(namer.request).toHaveBeenCalledWith(thread.id, 'follow up');
  });

  it('does not rename a forked thread from a later prompt', async () => {
    const namer = { request: vi.fn(), reserve: vi.fn() };
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, originKind: 'fork', title: 'Hello (fork)' });
    const product = ctx(async () => ({ threadId: thread.id, accepted: true }));
    product.threadTitleNamer = namer as unknown as ProductHttpContext['threadTitleNamer'];
    await sendConversationTurn(product, thread.id, [{ type: 'text', text: 'follow up' }]);
    expect(namer.request).not.toHaveBeenCalled();
  });

  it('projects stored events into a timeline', () => {
    vi.mocked(listConversationThreadEvents).mockReturnValue([
      {
        id: 'evt-1',
        threadId: thread.id,
        sequence: 1,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          threadId: thread.id,
          providerThreadId: 'prov-1',
          scope: { kind: 'turn', turnId: 'turn-1' }
        },
        createdAt: 1
      },
      {
        id: 'evt-2',
        threadId: thread.id,
        sequence: 2,
        type: 'turn/completed',
        payload: {
          type: 'turn/completed',
          threadId: thread.id,
          providerThreadId: 'prov-1',
          status: 'completed',
          scope: { kind: 'turn', turnId: 'turn-1' }
        },
        createdAt: 2
      }
    ]);
    const timeline = conversationTimeline(ctx(async () => ({})), thread.id);
    expect(timeline.threadId).toBe(thread.id);
    expect(timeline.events).toHaveLength(2);
    expect(timeline).toMatchObject({
      activeThinking: null,
      pendingTodos: null,
      goal: null,
      activePromptMode: null,
      activeWorkflows: []
    });
  });

  it('relativizes file-change paths against the environment workspace root', () => {
    vi.mocked(listConversationThreadEvents).mockReturnValue([
      {
        id: 'evt-start',
        threadId: thread.id,
        sequence: 1,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          threadId: thread.id,
          providerThreadId: 'prov-1',
          scope: { kind: 'turn', turnId: 'turn-1' }
        },
        createdAt: 1
      },
      {
        id: 'evt-fc',
        threadId: thread.id,
        sequence: 2,
        type: 'item/completed',
        payload: {
          type: 'item/completed',
          threadId: thread.id,
          providerThreadId: 'prov-1',
          scope: { kind: 'turn', turnId: 'turn-1' },
          item: {
            type: 'fileChange',
            id: 'fc-1',
            changes: [{ path: '/tmp/proj/README.md', kind: 'update' }],
            status: 'completed',
            approvalStatus: null
          }
        },
        createdAt: 2
      }
    ]);
    const timeline = conversationTimeline(ctx(async () => ({})), thread.id);
    const paths: string[] = [];
    const walk = (rows: Array<{ kind?: string; workKind?: string; change?: { path?: string }; children?: unknown; childRows?: unknown }>) => {
      for (const row of rows) {
        if (row.kind === 'work' && row.workKind === 'file-change' && row.change?.path) {
          paths.push(row.change.path);
        }
        if (Array.isArray(row.children)) walk(row.children as typeof rows);
        if (Array.isArray(row.childRows)) walk(row.childRows as typeof rows);
      }
    };
    walk(timeline.rows as typeof paths extends never ? never : Parameters<typeof walk>[0]);
    expect(paths).toContain('README.md');
  });

  it('projects completed Read and command work inside a turn', () => {
    const scope = { kind: 'turn', turnId: 'turn-1' };
    vi.mocked(listConversationThreadEvents).mockReturnValue([
      {
        id: 'evt-start',
        threadId: thread.id,
        sequence: 1,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          threadId: thread.id,
          providerThreadId: 'prov-1',
          scope
        },
        createdAt: 1
      },
      {
        id: 'evt-read',
        threadId: thread.id,
        sequence: 2,
        type: 'item/completed',
        payload: {
          type: 'item/completed',
          threadId: thread.id,
          providerThreadId: 'prov-1',
          scope,
          item: {
            type: 'toolCall',
            id: 'read-1',
            tool: 'Read',
            arguments: { file_path: '/tmp/proj/README.md' },
            status: 'completed',
            result: 'ok'
          }
        },
        createdAt: 2
      },
      {
        id: 'evt-ls',
        threadId: thread.id,
        sequence: 3,
        type: 'item/completed',
        payload: {
          type: 'item/completed',
          threadId: thread.id,
          providerThreadId: 'prov-1',
          scope,
          item: {
            type: 'commandExecution',
            id: 'cmd-1',
            command: 'ls -la',
            cwd: '/tmp/proj',
            status: 'completed',
            approvalStatus: null,
            aggregatedOutput: 'README.md'
          }
        },
        createdAt: 3
      },
      {
        id: 'evt-done',
        threadId: thread.id,
        sequence: 4,
        type: 'turn/completed',
        payload: {
          type: 'turn/completed',
          threadId: thread.id,
          providerThreadId: 'prov-1',
          status: 'completed',
          scope
        },
        createdAt: 4
      }
    ]);
    const timeline = conversationTimeline(ctx(async () => ({})), thread.id, {
      includeNestedRows: 'true',
      summaryOnly: 'false'
    });
    const work: string[] = [];
    const walk = (rows: Array<{ kind?: string; workKind?: string; command?: string; toolName?: string; children?: unknown; childRows?: unknown }>) => {
      for (const row of rows) {
        if (row.kind === 'work' && row.workKind) work.push(row.workKind);
        if (Array.isArray(row.children)) walk(row.children as typeof rows);
        if (Array.isArray(row.childRows)) walk(row.childRows as typeof rows);
      }
    };
    walk(timeline.rows as Parameters<typeof walk>[0]);
    expect(work).toEqual(expect.arrayContaining(['file-read', 'command']));
  });

  it('queues a send while a pending interaction is open', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    const { createDeferredThreadMessage } = await import('@zana-ai/zcc-db');
    const context = {
      ...ctx(callHostOnlineRpc),
      pendingInteractions: pendingInteractionsStub({ hasPendingThreadInteraction: true })
    };
    await expect(sendConversationTurn(context, thread.id, [{ type: 'text', text: 'follow up' }]))
      .resolves.toMatchObject({ id: thread.id });
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
    expect(createDeferredThreadMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ threadId: thread.id, kind: 'send' })
    );
  });

  it('still 409s a start send while a pending interaction is open', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    const context = {
      ...ctx(callHostOnlineRpc),
      pendingInteractions: pendingInteractionsStub({ hasPendingThreadInteraction: true })
    };
    await expect(sendConversationTurn(context, thread.id, [{ type: 'text', text: 'follow up' }], 'start'))
      .rejects.toMatchObject({ status: 409, code: 'awaiting_user_interaction' });
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
  });

  it('interrupts pending interactions when stopping a thread', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'active' });
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, stopped: true }));
    const context = ctx(callHostOnlineRpc);
    await stopConversation(context, thread.id);
    expect(context.pendingInteractions.interruptPendingInteractionsForThreadIds).toHaveBeenCalledWith({
      threadIds: [thread.id],
      reason: 'thread-stopped'
    });
    expect(clearConversationSessionOpen).toHaveBeenCalledWith(context.db, thread.id);
  });

  it('interrupts pending interactions when archiving a thread', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, stopped: true }));
    const context = ctx(callHostOnlineRpc);
    await archiveConversation(context, thread.id);
    expect(context.pendingInteractions.interruptPendingInteractionsForThreadIds).toHaveBeenCalledWith({
      threadIds: [thread.id],
      reason: 'thread-deleted'
    });
    expect(deleteDeferredThreadMessagesForThread).toHaveBeenCalledWith(context.db, thread.id);
    expect(clearConversationSessionOpen).toHaveBeenCalledWith(context.db, thread.id);
    expect(context.plugins?.emitThreadEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({
      name: 'thread.archived',
      threadId: thread.id,
      projectId: thread.projectId
    }));
    expect(context.plugins?.emitThreadEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      name: 'thread.deleted',
      threadId: thread.id,
      projectId: thread.projectId
    }));
  });

  it('carries providerId/model/reasoningLevel/hadAttachments on the thread.active plugin event for a follow-up turn', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    const context = ctx(callHostOnlineRpc);
    await sendConversationTurn(
      context,
      thread.id,
      [{ type: 'text', text: 'follow up' }, { type: 'localImage', path: 'shot.png' }],
      'auto',
      { model: 'claude-sonnet-5', reasoningLevel: 'high' }
    );
    expect(context.plugins?.emitThreadEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'thread.active',
        threadId: thread.id,
        projectId: thread.projectId,
        providerId: thread.providerId,
        model: 'claude-sonnet-5',
        reasoningLevel: 'high',
        hadAttachments: true
      })
    );
  });

  it('reports hadAttachments: false on a plain text follow-up turn (never the marker text itself)', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    const context = ctx(callHostOnlineRpc);
    await sendConversationTurn(context, thread.id, [{ type: 'text', text: 'follow up' }]);
    expect(context.plugins?.emitThreadEvent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'thread.active', hadAttachments: false })
    );
  });

  it('carries providerId on the thread.created plugin event for a fork', async () => {
    const product = ctx(async () => ({}));
    const forked = await forkConversation(product, thread.id);
    expect(product.plugins?.emitThreadEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'thread.created',
        threadId: forked.id,
        projectId: forked.projectId,
        providerId: forked.providerId
      })
    );
  });

  it('409s cancelPlan when plan mode is not active', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ cancelled: true }));
    await expect(cancelConversationPlan(ctx(callHostOnlineRpc), thread.id))
      .rejects.toMatchObject({ status: 409, code: 'invalid_request', message: 'Plan mode is not active' });
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
  });

  it('cancels an active plan turn through thread.plan.cancel', async () => {
    const requestId = 'creq_23456789ab';
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'active' });
    vi.mocked(listConversationThreadEvents).mockReturnValue([
      {
        id: 'evt-req',
        threadId: thread.id,
        sequence: 1,
        type: 'client/turn/requested',
        payload: {
          type: 'client/turn/requested',
          threadId: thread.id,
          scope: { kind: 'thread' },
          direction: 'outbound',
          requestId,
          source: 'tell',
          initiator: 'user',
          senderThreadId: null,
          input: [{
            type: 'text',
            text: '/plan inspect the failing command',
            mentions: [{
              start: 0,
              end: 5,
              resource: {
                kind: 'command',
                trigger: '/',
                name: 'plan',
                source: 'command',
                origin: 'user',
                label: 'plan',
                argumentHint: null
              }
            }]
          }],
          target: { kind: 'new-turn' },
          request: { method: 'turn/start', params: {} },
          execution: {
            model: 'default',
            serviceTier: 'default',
            reasoningLevel: 'medium',
            permissionMode: 'accept-edits',
            source: 'client/turn/requested'
          }
        },
        createdAt: 1
      },
      {
        id: 'evt-accepted',
        threadId: thread.id,
        sequence: 2,
        type: 'turn/input/accepted',
        payload: {
          type: 'turn/input/accepted',
          threadId: thread.id,
          providerThreadId: 'prov-1',
          clientRequestId: requestId,
          scope: { kind: 'turn', turnId: 'turn-plan-1' }
        },
        createdAt: 2
      }
    ] as never);
    const callHostOnlineRpc = vi.fn(async () => {
      vi.mocked(listConversationThreadEvents).mockReturnValue([]);
      return { threadId: thread.id, cancelled: true };
    });
    callHostOnlineRpc.mockResolvedValueOnce({ threadId: thread.id, cancelled: false });
    await expect(cancelConversationPlan(ctx(callHostOnlineRpc), thread.id)).rejects.toMatchObject({ status: 409 });
    // A claimed success is insufficient while the provider still exposes the same plan turn.
    callHostOnlineRpc.mockResolvedValueOnce({ threadId: thread.id, cancelled: true });
    await expect(cancelConversationPlan(ctx(callHostOnlineRpc), thread.id)).rejects.toMatchObject({ status: 409 });
    await expect(cancelConversationPlan(ctx(callHostOnlineRpc), thread.id)).resolves.toEqual({ ok: true });
    expect(callHostOnlineRpc).toHaveBeenCalledWith({
      hostId: thread.hostId,
      command: {
        type: 'thread.plan.cancel',
        threadId: thread.id,
        expectedTurnId: 'turn-plan-1'
      }
    });
    expect(upsertThreadExecutionState).toHaveBeenCalledWith(expect.anything(), {
      threadId: thread.id,
      requestedMode: 'agent',
      effectiveMode: 'agent'
    });
    // Only the confirmed cancel released the provider session.
    expect(clearConversationSessionOpen).toHaveBeenCalledTimes(1);
  });

  it('records slash plan mode on send and ACP plan from execution.acpMode', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, [{
      type: 'text',
      text: '/plan inspect the failing command',
      mentions: [{
        start: 0,
        end: 5,
        resource: {
          kind: 'command',
          trigger: '/',
          name: 'plan',
          source: 'command',
          origin: 'builtin',
          label: 'plan',
          argumentHint: null
        }
      }]
    }]);
    expect(upsertThreadExecutionState).toHaveBeenCalledWith(expect.anything(), {
      threadId: thread.id,
      requestedMode: 'plan',
      effectiveMode: 'plan'
    });
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        input: [{
          type: 'text',
          text: '/plan inspect the failing command',
          mentions: [{
            start: 0,
            end: 5,
            resource: {
              kind: 'command',
              trigger: '/',
              name: 'plan',
              source: 'command',
              origin: 'builtin',
              label: 'plan',
              argumentHint: null
            }
          }]
        }],
        claudeCodePermissionMode: 'plan'
      })
    }));

    vi.mocked(upsertThreadExecutionState).mockClear();
    await sendConversationTurn(
      ctx(callHostOnlineRpc),
      thread.id,
      [{ type: 'text', text: 'follow up' }],
      'auto',
      { acpMode: 'plan' }
    );
    expect(upsertThreadExecutionState).toHaveBeenCalledWith(expect.anything(), {
      threadId: thread.id,
      requestedMode: 'plan',
      effectiveMode: 'plan'
    });
  });

  it('does not claim to cancel a plan without an identifiable live turn', async () => {
    vi.mocked(upsertThreadExecutionState).mockClear();
    vi.mocked(getThreadExecutionState).mockReturnValue({ threadId: thread.id, requestedMode: 'plan', effectiveMode: 'plan', updatedAt: 1 });
    const callHostOnlineRpc = vi.fn(async () => ({ cancelled: true }));
    await expect(cancelConversationPlan(ctx(callHostOnlineRpc), thread.id)).rejects.toMatchObject({ status: 409 });
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
    expect(upsertThreadExecutionState).not.toHaveBeenCalled();
  });

  it('unarchives a conversation thread when the environment still exists', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, archivedAt: 9 });
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, unarchived: true }));
    const restored = await unarchiveConversation(ctx(callHostOnlineRpc), thread.id);
    expect(unarchiveConversationThread).toHaveBeenCalled();
    expect(restored.archivedAt).toBeNull();
  });

  it('409s unarchive when the environment is gone', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, archivedAt: 9 });
    vi.mocked(getEnvironment).mockReturnValueOnce(null);
    await expect(unarchiveConversation(ctx(vi.fn()), thread.id))
      .rejects.toMatchObject({ status: 409, code: 'environment_not_ready' });
  });

  it('queues a send when the host is offline', async () => {
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    const context = ctx(callHostOnlineRpc);
    context.hostHub.connectedHostIds = () => [];
    await sendConversationTurn(context, thread.id, [{ type: 'text', text: 'offline' }]);
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
    expect(createDeferredThreadMessage).toHaveBeenCalled();
  });

  it('queues queue-if-active while active and publishes the queue change without submitting to the host', async () => {
    vi.mocked(appendConversationThreadEvent).mockClear();
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'active' });
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    const context = ctx(callHostOnlineRpc);
    await sendConversationTurn(
      context,
      thread.id,
      [{ type: 'text', text: 'later' }],
      'queue-if-active'
    );
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
    expect(createDeferredThreadMessage).toHaveBeenCalled();
    expect(context.hub.emit).toHaveBeenCalledWith('threads:updated', expect.objectContaining({ id: thread.id }));
    expect(appendConversationThreadEvent).not.toHaveBeenCalled();
  });

  it('drains queue-if-active onto an active thread as auto', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'active' });
    vi.mocked(applyConversationThreadLifecycleEvent).mockReturnValueOnce({
      applied: false,
      reason: 'illegal-transition',
      detail: 'no transition for run.started from status active'
    });
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(
      ctx(callHostOnlineRpc),
      thread.id,
      [{ type: 'text', text: 'now' }],
      'queue-if-active',
      undefined,
      { drain: true }
    );
    expect(createDeferredThreadMessage).not.toHaveBeenCalled();
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'turn.submit',
        input: [{ type: 'text', text: 'now', mentions: [] }],
        mode: 'auto',
        permissionEscalation: 'deny'
      })
    }));
  });

  it.each([
    ['steer', { status: 'starting' }],
    ['steer-if-active', { status: 'starting' }],
    ['steer', { status: 'active', providerThreadId: null }]
  ] as const)('holds %s while the first turn is still starting instead of rejecting (%o)', async (mode, state) => {
    vi.mocked(createDeferredThreadMessage).mockClear();
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, ...state });
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    await sendConversationTurn(ctx(callHostOnlineRpc), thread.id, [{ type: 'text', text: 'nudge' }], mode);
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
    expect(createDeferredThreadMessage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      payload: expect.stringContaining(`"mode":"${mode}"`)
    }));
  });

  it.each(['flush', 'turn-live event'] as const)('steers a held message into the turn once it is live (%s)', async (via) => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'active' });
    vi.mocked(applyConversationThreadLifecycleEvent).mockReturnValueOnce({
      applied: false, reason: 'illegal-transition', detail: 'already active'
    });
    vi.mocked(listDueDeferredThreadMessages).mockReturnValueOnce([{
      id: 'dmsg-1', threadId: thread.id, kind: 'send', status: 'queued', paused: false, sendAfter: null,
      editHeldUntil: null, groupBoundaryId: null, createdAt: 1, updatedAt: 1,
      payload: JSON.stringify({ kind: 'send', mode: 'steer-if-active', input: [{ type: 'text', text: 'nudge', mentions: [] }] })
    }] as never);
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, accepted: true }));
    const context = ctx(callHostOnlineRpc);
    if (via === 'flush') await flushHeldConversationSteerSends(context, thread.id);
    else publishConversationLifecycleOutcome(context, { threadId: thread.id, event: { type: 'run.started' } }, {
      applied: true, thread: { ...thread, status: 'active' }
    } as never);
    await vi.waitFor(() => expect(callHostOnlineRpc).toHaveBeenCalled());
    expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({ type: 'turn.submit', mode: 'steer', input: [{ type: 'text', text: 'nudge', mentions: [] }] })
    }));
    expect(context.hub.emit).toHaveBeenCalledWith('threads:updated', expect.objectContaining({ id: thread.id }));
  });

  it('publishes a queued message held behind manual compaction', async () => {
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([{
      id: 'compact-start',
      threadId: thread.id,
      sequence: 1,
      type: 'item/started',
      createdAt: 1,
      payload: {
        type: 'item/started',
        scope: { kind: 'turn', turnId: 'turn-compact' },
        item: { id: 'compact-1', type: 'contextCompaction' }
      }
    }] as never);
    const callHostOnlineRpc = vi.fn();
    const context = ctx(callHostOnlineRpc);
    try {
      await sendConversationTurn(context, thread.id, [{ type: 'text', text: 'after compaction' }], 'queue-if-active');
      expect(createDeferredThreadMessage).toHaveBeenCalled();
      expect(context.hub.emit).toHaveBeenCalledWith('threads:updated', expect.objectContaining({ id: thread.id }));
      expect(callHostOnlineRpc).not.toHaveBeenCalled();
    } finally {
      vi.mocked(listConversationThreadEventsWindow).mockImplementation(() => listConversationThreadEvents());
    }
  });

  it('pauses queued sends on stop instead of dropping them', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'active' });
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, stopped: true }));
    const context = ctx(callHostOnlineRpc);
    await stopConversation(context, thread.id);
    expect(pauseDeferredThreadMessagesForThread).toHaveBeenCalledWith(context.db, thread.id);
    expect(deleteDeferredThreadMessagesForThread).not.toHaveBeenCalled();
  });

  it('stays stopping when the host stop RPC times out', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status: 'active' });
    const { HostUnavailableError } = await import('../../http/host-hub.js');
    const callHostOnlineRpc = vi.fn(async () => {
      throw new HostUnavailableError('host host-1 RPC timed out');
    });
    const next = await stopConversation(ctx(callHostOnlineRpc), thread.id);
    expect(next.status).toBe('stopping');
    expect(applyConversationThreadLifecycleEvent).toHaveBeenCalledWith(...lifecycleCall('stop.requested'));
  });

  it('releases an idle thread without interrupt events', async () => {
    vi.mocked(applyConversationThreadLifecycleEvent).mockClear();
    vi.mocked(pauseDeferredThreadMessagesForThread).mockClear();
    const callHostOnlineRpc = vi.fn(async () => ({ threadId: thread.id, stopped: true }));
    const context = ctx(callHostOnlineRpc);
    const next = await stopConversation(context, thread.id);
    expect(next.status).toBe('idle');
    expect(applyConversationThreadLifecycleEvent).not.toHaveBeenCalled();
    expect(pauseDeferredThreadMessagesForThread).toHaveBeenCalledWith(context.db, thread.id);
  });

  it.each(['idle', 'active'] as const)('requires host release before relocating a %s session', async status => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, status });
    const failure = new Error('Host release failed');
    const callHostOnlineRpc = vi.fn().mockRejectedValue(failure);
    await expect(stopConversation(ctx(callHostOnlineRpc), thread.id, { requireHostRelease: true })).rejects.toBe(failure);
  });

  it('accepts a runtime that is already absent when requiring host release', async () => {
    const callHostOnlineRpc = vi.fn().mockRejectedValue(Object.assign(new Error('Already released'), { code: 'unknown_thread' }));
    const context = ctx(callHostOnlineRpc);
    await expect(stopConversation(context, thread.id, { requireHostRelease: true })).resolves.toMatchObject({ id: thread.id });
    expect(settleDanglingBackgroundTasksForStoppedThread).toHaveBeenCalledWith({ db: context.db, hub: context.hub }, { threadId: thread.id });
    expect(context.pendingInteractions.interruptPendingInteractionsForThreadIds).toHaveBeenCalledWith({ threadIds: [thread.id], reason: 'thread-stopped' });
  });

  it('blocks explicit resume during stop or move', async () => {
    const { withConversationSendCancellation } = await import('./conversation-send-guard.js');
    const context = ctx(vi.fn());
    await withConversationSendCancellation(context.db, thread.id, async () => {
      await expect(resumeConversation(context, thread.id)).rejects.toMatchObject({ code: 'stopping' });
    });
    expect(context.hostHub.callHostOnlineRpc).not.toHaveBeenCalled();
  });

  it('returns while a live turn.submit RPC is still running', async () => {
    vi.mocked(applyConversationThreadLifecycleEvent).mockClear();
    const callHostOnlineRpc = vi.fn(() => new Promise(() => {}));
    const startedAt = Date.now();
    const sent = await sendConversationTurn(
      ctx(callHostOnlineRpc),
      thread.id,
      [{ type: 'text', text: 'follow up' }]
    );
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(sent.id).toBe(thread.id);
    expect(callHostOnlineRpc).toHaveBeenCalledTimes(1);
    expect(applyConversationThreadLifecycleEvent).toHaveBeenCalledWith(...lifecycleCall('run.started'));
    expect(applyConversationThreadLifecycleEvent).not.toHaveBeenCalledWith(...lifecycleCall('run.failed'));
  });

  it('does not flip a live thread to error after the request was accepted', async () => {
    vi.mocked(applyConversationThreadLifecycleEvent).mockClear();
    vi.mocked(appendConversationThreadEvent).mockClear();
    let rejectRpc: (error: unknown) => void = () => undefined;
    const callHostOnlineRpc = vi.fn(() => new Promise((_resolve, reject) => {
      rejectRpc = reject;
    }));
    const product = ctx(callHostOnlineRpc);
    await sendConversationTurn(product, thread.id, [{ type: 'text', text: 'follow up' }]);
    const requestId = (callHostOnlineRpc.mock.calls[0]?.[0] as { command: { clientRequestId: string } })
      .command.clientRequestId;
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([{
      id: 'acc',
      threadId: thread.id,
      sequence: 2,
      type: 'turn/input/accepted',
      payload: {
        type: 'turn/input/accepted',
        clientRequestId: requestId,
        threadId: thread.id,
        providerThreadId: 'prov-1',
        scope: { kind: 'thread' }
      },
      createdAt: 2
    }]);
    rejectRpc(new Error('socket closed'));
    await vi.waitFor(() => {
      expect(hasTerminalClientTurnRequestEvent(product, { threadId: thread.id, requestId })).toBe(true);
    });
    expect(applyConversationThreadLifecycleEvent).not.toHaveBeenCalledWith(...lifecycleCall('run.failed'));
    expect(appendConversationThreadEvent).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'client/turn/rejected' })
    );
  });

  it('settles a pre-acceptance follow-up without erroring an open root turn', async () => {
    vi.mocked(applyConversationThreadLifecycleEvent).mockClear();
    vi.mocked(appendConversationThreadEvent).mockClear();
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([{
      id: 'start',
      threadId: thread.id,
      sequence: 1,
      type: 'turn/started',
      payload: {
        type: 'turn/started',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        scope: { kind: 'turn', turnId: 'turn-live' }
      },
      createdAt: 1
    }]);
    const callHostOnlineRpc = vi.fn(async () => {
      throw new Error('transport failed');
    });
    const product = ctx(callHostOnlineRpc);
    const sent = await sendConversationTurn(product, thread.id, [{ type: 'text', text: 'Is it done ?' }]);
    expect(sent.id).toBe(thread.id);
    await vi.waitFor(() => {
      expect(appendConversationThreadEvent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ type: 'client/turn/rejected' })
      );
    });
    expect(applyConversationThreadLifecycleEvent).not.toHaveBeenCalledWith(...lifecycleCall('run.failed'));
  });

  it('settles a pre-acceptance failure to error when no root turn is open', async () => {
    const callHostOnlineRpc = vi.fn(async () => {
      throw new Error('transport failed');
    });
    const product = ctx(callHostOnlineRpc);
    await sendConversationTurn(product, thread.id, [{ type: 'text', text: 'follow up' }]);
    await vi.waitFor(() => {
      expect(applyConversationThreadLifecycleEvent).toHaveBeenCalledWith(...lifecycleCall('run.failed'));
    });
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'client/turn/rejected' })
    );
  });

  it('skips error settlement when the latest root turn already completed', () => {
    vi.mocked(applyConversationThreadLifecycleEvent).mockClear();
    vi.mocked(appendConversationThreadEvent).mockClear();
    const product = ctx(async () => ({}));
    vi.mocked(listConversationThreadEventsWindow).mockReturnValue([
      {
        id: 'start',
        threadId: thread.id,
        sequence: 1,
        type: 'turn/started',
        payload: {
          type: 'turn/started',
          threadId: thread.id,
          scope: { kind: 'turn', turnId: 'turn-1' }
        },
        createdAt: 1
      },
      {
        id: 'done',
        threadId: thread.id,
        sequence: 2,
        type: 'turn/completed',
        payload: {
          type: 'turn/completed',
          threadId: thread.id,
          status: 'completed',
          scope: { kind: 'turn', turnId: 'turn-1' }
        },
        createdAt: 2
      }
    ]);
    expect(hasLatestRootTurnCompleted(product, thread.id)).toBe(true);
    settleLiveTurnCommandFailure(product, {
      thread,
      commandType: 'turn.submit',
      clientRequestId: 'creq_23456789ab',
      error: new Error('late transport')
    });
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'client/turn/rejected' })
    );
    expect(applyConversationThreadLifecycleEvent).not.toHaveBeenCalledWith(...lifecycleCall('run.failed'));
  });
});


describe('dispatch admission override (OBL-003)', () => {
  function queuedAdmissionRow(admission?: { generation: number; overrideable: boolean; reason: string; pluginId?: string }) {
    return {
      id: 'dmsg_1',
      threadId: thread.id,
      kind: 'send',
      payload: JSON.stringify({ kind: 'send', input: 'queued prompt', mode: 'auto', admission }),
      createdAt: 1,
      status: 'queued' as const,
      paused: false,
      sendAfter: null,
      failureReason: null,
      failureCount: 0,
      retryAt: null,
      groupBoundaryId: null,
      updatedAt: 1
    };
  }

  beforeEach(() => {
    vi.mocked(getConversationThread).mockReturnValue(thread);
    vi.mocked(consumeDispatchAdmissionOverride).mockReset().mockReturnValue(true);
    vi.mocked(getDeferredThreadMessage).mockReset();
    vi.mocked(appendConversationThreadEvent).mockClear();
  });

  it('a plugin wait decision defers the send with a minted generation', async () => {
    vi.mocked(getDispatchAdmissionGeneration).mockReturnValueOnce(null);
    vi.mocked(recordDispatchAdmissionWait).mockReturnValueOnce({
      threadId: thread.id, generation: 1, overrideable: true, reason: 'capacity', updatedAt: 1
    });
    const admit = vi.fn().mockResolvedValue({ action: 'wait', reason: 'capacity', overrideable: true, pluginId: 'platform-hooks-probe' });
    const rpc = vi.fn();
    const context = { ...ctx(rpc), plugins: { admitDispatch: admit } } as unknown as ProductHttpContext;
    await sendConversationTurn(context, thread.id, 'queued prompt');
    expect(rpc).not.toHaveBeenCalled();
    const stored = vi.mocked(createDeferredThreadMessage).mock.calls.at(-1)![1];
    expect(JSON.parse(stored.payload).admission).toEqual({
      generation: 1, overrideable: true, reason: 'capacity', pluginId: 'platform-hooks-probe'
    });
  });

  it('propagates a drain wait without creating an immediately due replacement', async () => {
    const context = { ...ctx(vi.fn()), plugins: { admitDispatch: vi.fn().mockResolvedValue({
      action: 'wait', reason: 'capacity', overrideable: true
    }) } } as unknown as ProductHttpContext;
    await expect(sendConversationTurn(context, thread.id, 'held', 'auto', undefined, { drain: true, retainQueuedRow: true }))
      .rejects.toMatchObject({ name: 'DeferredAdmissionWait', admission: { reason: 'capacity', overrideable: true } });
    expect(createDeferredThreadMessage).not.toHaveBeenCalled();
  });

  it('still queues a waiting plan or parent send that has no claimed deferred row', async () => {
    const context = { ...ctx(vi.fn()), plugins: { admitDispatch: vi.fn().mockResolvedValue({
      action: 'wait', reason: 'capacity', overrideable: true
    }) } } as unknown as ProductHttpContext;
    await expect(sendConversationTurn(context, thread.id, 'system prompt', 'auto', undefined, { drain: true }))
      .resolves.toMatchObject({ id: thread.id });
    expect(createDeferredThreadMessage).toHaveBeenCalledOnce();
  });

  it.each(['stop', 'archive'])('does not queue a late admission wait after %s cancelled the send', async action => {
    let resolve!: (value: unknown) => void;
    const admit = vi.fn(() => new Promise(done => { resolve = done; }));
    const context = { ...ctx(vi.fn(async () => ({}))), plugins: {
      admitDispatch: admit, emitThreadEvent: vi.fn().mockResolvedValue(undefined)
    } } as unknown as ProductHttpContext;
    vi.mocked(recordDispatchAdmissionWait).mockClear();
    const pending = sendConversationTurn(context, thread.id, 'cancelled prompt');
    const rejected = expect(pending).rejects.toMatchObject({ code: 'send_cancelled' });
    await vi.waitFor(() => expect(admit).toHaveBeenCalled());
    if (action === 'stop') await stopConversation(context, thread.id);
    else await archiveConversation(context, thread.id, { skipEnvironmentCleanup: true });
    resolve({ action: 'wait', reason: 'late wait', overrideable: true });
    await rejected;
    expect(recordDispatchAdmissionWait).not.toHaveBeenCalled();
    expect(createDeferredThreadMessage).not.toHaveBeenCalled();
  });

  it('a plugin reject decision throws dispatch_rejected and never dispatches', async () => {
    vi.mocked(getDispatchAdmissionGeneration).mockReturnValueOnce(null);
    const admit = vi.fn().mockResolvedValue({ action: 'reject', message: 'blocked by policy' });
    const rpc = vi.fn();
    const context = { ...ctx(rpc), plugins: { admitDispatch: admit } } as unknown as ProductHttpContext;
    await expect(sendConversationTurn(context, thread.id, 'queued prompt')).rejects.toMatchObject({
      status: 409,
      code: 'dispatch_rejected',
      message: 'blocked by policy'
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(createDeferredThreadMessage).not.toHaveBeenCalled();
  });

  it('admits a send with the thread identity, surface, entry and origin', async () => {
    vi.mocked(getDispatchAdmissionGeneration).mockReturnValueOnce(null);
    const admit = vi.fn().mockResolvedValue({ action: 'proceed' });
    const context = { ...ctx(vi.fn().mockResolvedValue({ threadId: thread.id, accepted: true })), plugins: { admitDispatch: admit, emitThreadEvent: vi.fn().mockResolvedValue(undefined) } } as unknown as ProductHttpContext;
    await sendConversationTurn(context, thread.id, 'hello', 'auto', undefined, { origin: 'system' });
    expect(admit).toHaveBeenCalledWith(expect.objectContaining({
      threadId: thread.id, projectId: thread.projectId, surface: 'modern', entry: 'reply', origin: 'system',
      prompt: { text: 'hello', truncated: false, attachmentCount: 0 }
    }));
  });

  it('refuses a fork on a plugin reject and creates nothing', async () => {
    const admit = vi.fn().mockResolvedValue({ action: 'reject', message: 'no forks' });
    const context = { ...ctx(vi.fn()), plugins: { admitDispatch: admit } } as unknown as ProductHttpContext;
    await expect(forkConversation(context, thread.id)).rejects.toMatchObject({ status: 409, code: 'dispatch_rejected', message: 'no forks' });
    expect(admit).toHaveBeenCalledWith(expect.objectContaining({ threadId: thread.id, surface: 'modern', entry: 'fork', origin: 'user' }));
  });

  it('refuses a fork on a plugin wait rather than holding it', async () => {
    const admit = vi.fn().mockResolvedValue({ action: 'wait', reason: 'capacity', overrideable: true });
    const context = { ...ctx(vi.fn()), plugins: { admitDispatch: admit } } as unknown as ProductHttpContext;
    await expect(forkConversation(context, thread.id, { origin: 'system' })).rejects.toMatchObject({ status: 409, code: 'dispatch_waiting' });
    expect(admit).toHaveBeenCalledWith(expect.objectContaining({ entry: 'fork', origin: 'system' }));
  });

  it('Send-now override with the matching generation succeeds and audits outcome accepted', async () => {
    const row = queuedAdmissionRow({ generation: 3, overrideable: true, reason: 'capacity', pluginId: 'platform-hooks-probe' });
    vi.mocked(getDeferredThreadMessage).mockReturnValue(row);
    vi.mocked(consumeDispatchAdmissionOverride).mockReturnValue(true);
    const rpc = vi.fn().mockResolvedValue({ threadId: thread.id, accepted: true });
    await sendHeldConversationMessage(ctx(rpc), thread.id, row.id, 'cli-session-1');
    expect(consumeDispatchAdmissionOverride).toHaveBeenCalledWith(expect.anything(), { threadId: thread.id, generation: 3 });
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      threadId: thread.id,
      type: 'dispatch/override/audited',
      payload: expect.objectContaining({
        overriddenBy: 'cli-session-1',
        pluginId: 'platform-hooks-probe',
        priorGeneration: 3,
        outcome: 'accepted'
      })
    }));
    expect(rpc).toHaveBeenCalled();
  });

  it('passes the saved workspace when Send now starts a fork', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, originKind: 'fork', providerThreadId: null });
    const row = queuedAdmissionRow();
    vi.mocked(getDeferredThreadMessage).mockReturnValue(row);
    const rpc = vi.fn().mockResolvedValue({ threadId: thread.id, started: true, providerThreadId: 'prov-fork' });
    await sendHeldConversationMessage(ctx(rpc), thread.id, row.id);
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'thread.start',
        existingEnvironment: { path: environment.path, workspaceProvisionType: 'unmanaged' },
        input: [{ type: 'text', text: 'queued prompt', mentions: [] }]
      })
    }));
    expect(setConversationProviderThreadId).toHaveBeenCalledWith(expect.anything(), thread.id, 'prov-fork');
  });

  it('a duplicate Send-now click on an already-consumed generation is rejected as stale and audited', async () => {
    const row = queuedAdmissionRow({ generation: 3, overrideable: true, reason: 'capacity' });
    vi.mocked(getDeferredThreadMessage).mockReturnValue(row);
    vi.mocked(consumeDispatchAdmissionOverride).mockReturnValue(false);
    const rpc = vi.fn();
    await expect(sendHeldConversationMessage(ctx(rpc), thread.id, row.id)).rejects.toMatchObject({
      code: 'dispatch_generation_stale'
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      type: 'dispatch/override/audited',
      payload: expect.objectContaining({ overriddenBy: 'desktop-ui', outcome: 'stale' })
    }));
  });

  it('a non-overrideable wait rejects Send-now without touching CAS or emitting audit telemetry', async () => {
    const row = queuedAdmissionRow({ generation: 1, overrideable: false, reason: 'policy' });
    vi.mocked(getDeferredThreadMessage).mockReturnValue(row);
    const rpc = vi.fn();
    await expect(sendHeldConversationMessage(ctx(rpc), thread.id, row.id)).rejects.toMatchObject({
      code: 'dispatch_not_overrideable'
    });
    expect(consumeDispatchAdmissionOverride).not.toHaveBeenCalled();
    expect(appendConversationThreadEvent).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      type: 'dispatch/override/audited'
    }));
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('reviewed plan send admission', () => {
  it.each([2, 3])('rejects a revision changed at validation pass %s', async changedAt => {
    const db = await import('@zana-ai/zcc-db');
    const getPlan = vi.mocked(db.getThreadPlanByRootThread);
    const getRevision = vi.mocked(db.latestThreadPlanRevision);
    getPlan.mockReturnValue({ id: 'plan', rootThreadId: thread.id, status: 'draft', filePath: null, createdAt: 1, updatedAt: 1 });
    let reads = 0;
    getRevision.mockImplementation(() => ({ id: 'revision', planId: 'plan', sequence: ++reads >= changedAt ? 2 : 1, markdown: '# Reviewed plan', source: 'provider-draft', createdAt: 1 }));
    const rpc = vi.fn().mockResolvedValue({});
    try {
      await expect(sendConversationTurn(ctx(rpc), thread.id, 'Implement saved plan', 'start', { acpMode: '' }, { drain: true, planRevision: 1 }))
        .rejects.toMatchObject({ code: 'stale_plan' });
      expect(rpc).not.toHaveBeenCalled();
      if (changedAt === 3) expect(applyConversationThreadLifecycleEvent).toHaveBeenCalledWith(...lifecycleCall('run.failed'));
    } finally { getPlan.mockReturnValue(null); getRevision.mockReturnValue(null); }
  });
});

describe('resuming open sessions after a host restart', () => {
  const row = (id: string, patch: Partial<typeof thread> = {}) => ({ ...thread, id, ...patch });
  const idle = row('44444444-4444-4444-8444-444444444441');
  const busy = row('44444444-4444-4444-8444-444444444442', { status: 'active' as never });
  const archived = row('44444444-4444-4444-8444-444444444443', { archivedAt: 9 as never });
  const sessionless = row('44444444-4444-4444-8444-444444444444', { providerThreadId: null as never });
  const failing = row('44444444-4444-4444-8444-444444444445', { status: 'error' as never });
  const gone = row('44444444-4444-4444-8444-444444444446');

  beforeEach(() => {
    const rows = new Map([idle, busy, archived, sessionless, failing].map(entry => [entry.id, entry]));
    vi.mocked(getConversationThread).mockImplementation((_db, id) => rows.get(id) ?? null);
    vi.mocked(listOpenSessionConversationThreadsForHost).mockReturnValue([idle, busy, archived, sessionless, failing, gone]);
    vi.mocked(listConversationThreadEvents).mockReturnValue([]);
  });

  afterEach(() => {
    vi.mocked(listOpenSessionConversationThreadsForHost).mockReset().mockReturnValue([]);
  });

  it('forgets open sessions on the host unless idle sessions are set to never be released', async () => {
    const rpc = vi.fn(async () => ({}));
    vi.mocked(clearConversationSessionsOpenForHost).mockClear();
    for (const config of [{}, { threadSessionReleaseMinutes: 30 }]) {
      const context = ctx(rpc, config);
      await expect(resumeOpenConversationSessionsAfterHostRestart(context, 'host-1')).resolves.toBe(0);
      expect(clearConversationSessionsOpenForHost).toHaveBeenLastCalledWith(context.db, 'host-1');
    }
    expect(clearConversationSessionsOpenForHost).toHaveBeenCalledTimes(2);
    expect(listOpenSessionConversationThreadsForHost).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('waits for a provider that is still registering after launch before resuming', async () => {
    vi.mocked(listOpenSessionConversationThreadsForHost).mockReturnValue([idle]);
    const declaration = getThreadProvider(idle.providerId)!;
    for (const handle of providerHandles.splice(0)) handle.unregister();
    const startup = Promise.withResolvers<void>();
    trackThreadProviderStartup(startup.promise);
    try {
      const rpc = vi.fn(async () => ({ threadId: idle.id, resumed: true }));
      vi.useFakeTimers();
      const pass = resumeOpenConversationSessionsAfterHostRestart(ctx(rpc, { threadSessionReleaseMinutes: 0 }), 'host-1');
      await vi.advanceTimersByTimeAsync(THREAD_PROVIDER_STARTUP_WAIT_MS - 1);
      expect(rpc).not.toHaveBeenCalled();
      vi.useRealTimers();
      providerHandles.push(registerThreadProvider('test', declaration));
      // The resumed session's plugin tools also wait for the rest of plugin startup.
      startup.resolve();
      await expect(pass).resolves.toBe(1);
      expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ command: expect.objectContaining({ type: 'thread.resume', threadId: idle.id }) }));
    } finally {
      vi.useRealTimers();
      trackThreadProviderStartup(Promise.resolve());
    }
  });

  it('logs and resumes nothing when the open sessions cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(listOpenSessionConversationThreadsForHost).mockImplementation(() => { throw new Error('database locked'); });
    const rpc = vi.fn(async () => ({}));
    await expect(resumeOpenConversationSessionsAfterHostRestart(ctx(rpc, { threadSessionReleaseMinutes: 0 }), 'host-1')).resolves.toBe(0);
    expect(rpc).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('host host-1'), 'database locked');
    warn.mockRestore();
  });

  it('resumes each idle or failed open session and skips busy, archived and missing threads', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rpc = vi.fn(async (input: unknown) => {
      const command = (input as { command: { threadId: string } }).command;
      if (command.threadId === failing.id) throw new Error('provider exited');
      return { threadId: command.threadId, resumed: true };
    });
    const context = ctx(rpc, { threadSessionReleaseMinutes: 0 });
    await expect(resumeOpenConversationSessionsAfterHostRestart(context, 'host-1')).resolves.toBe(1);
    expect(listOpenSessionConversationThreadsForHost).toHaveBeenCalledWith(context.db, 'host-1', RESTART_SESSION_RESUME_LIMIT);
    expect(rpc.mock.calls.map(([input]) => (input as { command: { type: string; threadId: string } }).command))
      .toEqual([
        expect.objectContaining({ type: 'thread.resume', threadId: idle.id, providerThreadId: 'prov-1' }),
        expect.objectContaining({ type: 'thread.resume', threadId: failing.id })
      ]);
    // A thread without a provider session can never resume, so it is forgotten;
    // a provider failure keeps its mark for the next restart.
    expect(clearConversationSessionOpen).toHaveBeenCalledTimes(1);
    expect(clearConversationSessionOpen).toHaveBeenCalledWith(context.db, sessionless.id);
    // Only the provider failure is worth a log line, naming the host and thread.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`host host-1 .*thread ${failing.id}`)), 'provider exited');
    warn.mockRestore();
  });
});
