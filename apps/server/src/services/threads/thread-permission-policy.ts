import {
  abandonApplyingThreadPermissionChange,
  ackThreadPermissionChange,
  appendConversationThreadEvent,
  beginThreadPermissionChange,
  failApplyingThreadPermissionChanges,
  getConversationThread,
  getHost,
  getThreadPermissionPolicy,
  sanitizePolicyReason,
  type ConversationThreadRow,
  type ThreadPermissionPolicyRow,
  type ZccDatabase
} from '@zana-ai/zcc-db';
import type { HostRpcCommand } from '@zana-ai/zcc-contracts/host-rpc';
import {
  permissionModeRank,
  permissionModeSchema,
  settingsUpdateResultSchema,
  threadScope,
  type PermissionMode,
  type PermissionPolicy,
  type SettingsUpdateResult
} from '@zana-ai/zcc-domain/thread-runtime';
import type { ThreadPermissionPolicyView } from '@zana-ai/zcc-server-contract';
import { HostUnavailableError } from '../../http/host-hub.js';
import type { ProductHub } from '../../http/product-hub.js';
import { ThreadCreateError } from '../../http/thread-create.js';
import { clampPermissionModeToHost } from '../hosts/permission-ceiling.js';
import { isUnknownProviderHealthCommand } from './provider-health-probe.js';
import { isUnknownThreadHostError } from './conversation-host-rpc.js';
import { readLastThreadExecution } from './thread-last-execution.js';
import { getThreadProvider } from './thread-provider-catalog.js';
import { permissionPolicyViewOf as permissionPolicyView } from './conversation-thread-view.js';

/** Host RPC default is 30s; the TTL backstop outlives it so the RPC error wins the race. */
export const PERMISSION_POLICY_RPC_TIMEOUT_MS = 30_000;
const APPLYING_TTL_MS = PERMISSION_POLICY_RPC_TIMEOUT_MS + 5_000;
const SETTLE_REASON = 'permission-policy-changed';

const MODE_LABEL: Record<PermissionMode, string> = {
  'accept-edits': 'Accept Edits',
  auto: 'Approve for me',
  full: 'Full Access'
};

export type SettingsActor = { kind: 'user' } | { kind: 'agent'; sessionId: string };

export type SettingsFallback = 'next-message' | 'resolve-approval-first';

export type SettingsConflictCode = 'settings_applying' | 'revision_conflict';

/** Everything the route needs to answer one request. */
export type ThreadSettingsOutcome =
  | {
      kind: 'result';
      result: SettingsUpdateResult;
      view: ThreadPermissionPolicyView | null;
      fallback?: SettingsFallback;
      replayed?: boolean;
    }
  | { kind: 'conflict'; code: SettingsConflictCode; message: string; view: ThreadPermissionPolicyView | null }
  /** Agent caller that may not make this change (403). */
  | { kind: 'forbidden'; reason: string };

/** Full permission option set for a mode; mirrors the daemon's mode-to-policy mapping. */
export function permissionPolicyForMode(mode: PermissionMode): PermissionPolicy {
  if (mode === 'accept-edits') {
    return {
      permissionMode: 'accept-edits',
      permissionScope: 'workspace',
      approvalReviewer: 'user',
      permissionEscalation: 'ask',
      additionalWorkspaceWriteRoots: [],
      gitWritableRoots: []
    };
  }
  if (mode === 'auto') {
    return {
      permissionMode: 'auto',
      permissionScope: 'workspace',
      approvalReviewer: 'automatic',
      permissionEscalation: 'ask',
      additionalWorkspaceWriteRoots: [],
      gitWritableRoots: []
    };
  }
  return {
    permissionMode: 'full',
    permissionScope: 'full',
    approvalReviewer: null,
    permissionEscalation: null,
    additionalWorkspaceWriteRoots: [],
    gitWritableRoots: []
  };
}

export { permissionPolicyViewOf as permissionPolicyView } from './conversation-thread-view.js';

interface InFlight {
  revision: number;
  hostId: string;
  timer: ReturnType<typeof setTimeout>;
  settled: Promise<void>;
  release: () => void;
}

interface ThreadState {
  /** Promise-chain mutex tail. */
  tail: Promise<void>;
  inFlight?: InFlight;
  hostId?: string;
  /** Most recent outcome keyed by the request that produced it (replay, G9). */
  last?: { expectedRevision: number; mode: PermissionMode; outcome: Extract<ThreadSettingsOutcome, { kind: 'result' }> };
}

export interface ThreadPermissionPolicyDeps {
  db: ZccDatabase;
  hub: ProductHub;
  callHostOnlineRpc: (input: { hostId: string; command: HostRpcCommand; timeoutMs?: number }) => Promise<unknown>;
  /** Live daemon instance id for a connected host, else null. */
  hostInstanceId: (hostId: string) => string | null;
  /** Same shape as `PendingInteractionLifecycle`; resolved lazily because it is built after the host hub. */
  pendingInteractions: () => {
    settlePermissionInteractionsByRequestIds(args: {
      threadId: string;
      providerRequestIds: readonly string[];
      reason: string;
      createdAtOrBefore?: number;
    }): readonly unknown[];
    interruptPendingInteractionsForThreadIds(args: {
      threadIds: readonly string[];
      reason: string;
      createdAtOrBefore?: number;
      skipResolving?: boolean;
    }): readonly unknown[];
    hasPendingThreadInteraction(threadId: string): boolean;
  } | undefined;
  /** Broadcast the thread view (`threads:updated`). */
  emitThreadUpdated: (threadId: string) => void;
  rpcTimeoutMs?: number;
  applyingTtlMs?: number;
  now?: () => number;
}

/**
 * Server-side owner of a running thread's permission policy (zana#772). One service per
 * product server; every per-thread resource (mutex tail, in-flight dispatch, TTL timer,
 * waiters, replay) is released by `release`, `abortHost` and `dispose`.
 */
export class ThreadPermissionPolicyService {
  private readonly states = new Map<string, ThreadState>();
  /** `${hostId}:${instanceId}` -> provider ids the host lacks support for (`'*'` = whole host). */
  private readonly unsupported = new Map<string, Set<string>>();
  private disposed = false;

  constructor(private readonly deps: ThreadPermissionPolicyDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private state(threadId: string): ThreadState {
    let state = this.states.get(threadId);
    if (!state) {
      state = { tail: Promise.resolve() };
      this.states.set(threadId, state);
    }
    return state;
  }

  /** Whether a dispatch is currently in flight for the thread. */
  isApplying(threadId: string): boolean {
    return this.states.get(threadId)?.inFlight !== undefined;
  }

  view(threadId: string): ThreadPermissionPolicyView | null {
    return permissionPolicyView(getThreadPermissionPolicy(this.deps.db, threadId));
  }

  /**
   * D9: hold a send or steer while a change is applying. Waits outside any lock (no
   * lock-order inversion with the send lease or stop) and gives up with 409
   * `settings_applying` after the RPC timeout.
   */
  async waitUntilSettled(threadId: string, timeoutMs = this.deps.rpcTimeoutMs ?? PERMISSION_POLICY_RPC_TIMEOUT_MS): Promise<void> {
    const inFlight = this.states.get(threadId)?.inFlight;
    if (!inFlight) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    try {
      const winner = await Promise.race([inFlight.settled.then(() => 'settled' as const), timeout]);
      if (winner === 'timeout' && this.states.get(threadId)?.inFlight === inFlight) {
        throw settingsApplyingError(this.view(threadId));
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * G8: a queued or deferred message ignores the mode it was queued under and runs under the
   * thread's CURRENT applied mode. The read happens behind the per-thread mutex, so every
   * earlier change has settled first; a row still `applying`, or a mutex that does not free
   * within the timeout, is a `hold` (the caller leaves the message queued, never drops it).
   * A missing row, or one with no acknowledged mode, keeps the payload mode. The D8 409 is
   * deliberately not applied here.
   */
  async resolveQueuedMode(
    threadId: string,
    payloadMode: PermissionMode | undefined,
    timeoutMs = this.deps.rpcTimeoutMs ?? PERMISSION_POLICY_RPC_TIMEOUT_MS
  ): Promise<{ kind: 'mode'; mode: PermissionMode | undefined } | { kind: 'hold'; view: ThreadPermissionPolicyView | null }> {
    const read = (): { kind: 'mode'; mode: PermissionMode | undefined } | { kind: 'hold'; view: ThreadPermissionPolicyView | null } => {
      const row = getThreadPermissionPolicy(this.deps.db, threadId);
      if (row?.status === 'applying') return { kind: 'hold', view: permissionPolicyView(row) };
      return { kind: 'mode', mode: row?.appliedMode ?? payloadMode };
    };
    // Nothing ever changed this thread in this process, so there is no mutex to wait for.
    if (!this.states.has(threadId)) return read();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    try {
      const winner = await Promise.race([this.run(threadId, async () => read()), timeout]);
      return winner === 'timeout' ? { kind: 'hold', view: this.view(threadId) } : winner;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * D8 (live sends only): an explicit per-send mode that differs from the acknowledged
   * applied mode is rejected, never silently applied.
   */
  assertSendModeMatches(threadId: string, explicit: PermissionMode | undefined): void {
    if (explicit === undefined) return;
    const row = getThreadPermissionPolicy(this.deps.db, threadId);
    if (!row || row.appliedMode === null || row.appliedMode === explicit) return;
    const error = new ThreadCreateError(
      409,
      'permission_mode_mismatch',
      `This thread runs under ${MODE_LABEL[row.appliedMode]}; change the permission mode before sending with ${MODE_LABEL[explicit]}.`
    );
    error.details = { permissionPolicy: permissionPolicyView(row) };
    throw error;
  }

  /** Run `fn` after every earlier change for the thread has finished. */
  private run<T>(threadId: string, fn: () => Promise<T>): Promise<T> {
    const state = this.state(threadId);
    const next = state.tail.then(fn, fn);
    state.tail = next.then(() => undefined, () => undefined);
    return next;
  }

  async change(input: {
    thread: ConversationThreadRow;
    mode: PermissionMode;
    expectedRevision?: number;
    actor: SettingsActor;
  }): Promise<ThreadSettingsOutcome> {
    const { thread } = input;
    // Second change during `applying`: no coalescing, no queueing (G9).
    if (this.states.get(thread.id)?.inFlight) {
      return {
        kind: 'conflict', code: 'settings_applying',
        message: 'Another permission change is still applying.', view: this.view(thread.id)
      };
    }
    return this.run(thread.id, () => this.changeLocked(input));
  }

  private async changeLocked(input: {
    thread: ConversationThreadRow;
    mode: PermissionMode;
    expectedRevision?: number;
    actor: SettingsActor;
  }): Promise<ThreadSettingsOutcome> {
    const { mode, actor } = input;
    const { db } = this.deps;
    const thread = getConversationThread(db, input.thread.id);
    if (!thread || thread.archivedAt !== null) throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
    const state = this.state(thread.id);
    state.hostId = thread.hostId;
    const current = getThreadPermissionPolicy(db, thread.id);
    const currentRevision = current?.revision ?? 0;

    // Same request again: answer from the stored result, dispatch nothing.
    if (input.expectedRevision !== undefined && state.last
      && state.last.expectedRevision === input.expectedRevision && state.last.mode === mode) {
      return { ...state.last.outcome, replayed: true };
    }
    if (state.inFlight || current?.status === 'applying') {
      return { kind: 'conflict', code: 'settings_applying', message: 'Another permission change is still applying.', view: permissionPolicyView(current) };
    }
    if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) {
      return {
        kind: 'conflict', code: 'revision_conflict',
        message: 'The permission policy changed since you last loaded it.', view: permissionPolicyView(current)
      };
    }

    // Ceiling is re-read here, inside the mutex, so a host edit cannot slip past.
    const providerModes = getThreadProvider(thread.providerId)?.capabilities.permissionModes as readonly PermissionMode[] | undefined;
    const clamped = clampPermissionModeToHost(db, thread.hostId, mode, providerModes);
    if (clamped !== mode) {
      return {
        kind: 'result',
        result: { status: 'blocked-by-ceiling', revision: currentRevision, ceiling: getHost(db, thread.hostId)?.maxPermissionMode ?? 'full' },
        view: permissionPolicyView(current)
      };
    }

    const fromMode: PermissionMode | null = current?.appliedMode
      ?? readLastThreadExecution({ db }, thread.id, { eventsOnly: true }).permissionMode;

    if (actor.kind === 'agent') {
      // Agents only narrow their own thread, from an ACKNOWLEDGED applied mode (no row or an
      // unknown mode cannot prove narrowing), strictly lower (D6).
      const known = current?.appliedMode ?? null;
      if (known === null || permissionModeRank(mode) >= permissionModeRank(known)) {
        return { kind: 'forbidden', reason: known === null ? 'applied-mode-unknown' : 'not-narrowing' };
      }
    } else if (current && current.appliedMode === mode && current.requestedMode === mode
      && (current.status === 'applied' || current.status === 'applied-next-turn')) {
      // Already in force: dispatch nothing.
      return {
        kind: 'result',
        result: { status: 'applied', revision: current.revision, effective: permissionPolicyForMode(mode), interrupted: false, cancelledRequestIds: [] },
        view: permissionPolicyView(current)
      };
    }

    const narrowing = fromMode !== null && permissionModeRank(mode) < permissionModeRank(fromMode);
    const instanceId = this.deps.hostInstanceId(thread.hostId);

    if (actor.kind === 'agent') {
      return this.recordNextTurn(thread, mode, fromMode, actor, instanceId, state, input.expectedRevision);
    }

    // No live session or no environment: nothing is running under the old policy, so the
    // recorded mode applies from the next turn. A disconnected host is `offline` instead.
    if (!instanceId) {
      return { kind: 'result', result: { status: 'offline', revision: currentRevision }, view: permissionPolicyView(current) };
    }
    const lacks = this.lacksSupport(thread.hostId, instanceId, thread.providerId);
    if (lacks) return this.unsupportedOutcome(thread, current);

    const begun = beginThreadPermissionChange(db, {
      threadId: thread.id,
      requestedMode: mode,
      sessionId: instanceId,
      ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
      knownAppliedMode: fromMode,
      now: this.now()
    });
    if (!begun.ok) {
      return begun.reason === 'applying'
        ? { kind: 'conflict', code: 'settings_applying', message: 'Another permission change is still applying.', view: permissionPolicyView(begun.row) }
        : { kind: 'conflict', code: 'revision_conflict', message: 'The permission policy changed since you last loaded it.', view: permissionPolicyView(begun.row) };
    }
    const row = begun.row;
    const dispatchedAt = this.now();
    const inFlight = this.beginInFlight(thread, row.revision);
    state.inFlight = inFlight;
    this.deps.emitThreadUpdated(thread.id);

    let result: SettingsUpdateResult;
    let unknownCommand = false;
    try {
      if (!thread.environmentId) {
        result = { status: 'applied-next-turn', revision: row.revision, effective: permissionPolicyForMode(mode) };
      } else {
        const raw = await this.deps.callHostOnlineRpc({
          hostId: thread.hostId,
          command: {
            type: 'thread.settings.update',
            threadId: thread.id,
            environmentId: thread.environmentId,
            projectId: thread.projectId,
            providerId: thread.providerId,
            ...(thread.providerThreadId ? { providerThreadId: thread.providerThreadId } : {}),
            revision: row.revision,
            ...(fromMode ? { fromMode } : {}),
            options: permissionPolicyForMode(mode)
          },
          timeoutMs: this.deps.rpcTimeoutMs ?? PERMISSION_POLICY_RPC_TIMEOUT_MS
        });
        const parsed = settingsUpdateResultSchema.safeParse(raw);
        result = parsed.success
          ? parsed.data
          : { status: 'failed', revision: row.revision, reason: 'invalid-host-result' };
      }
    } catch (error) {
      if (isUnknownProviderHealthCommand(error)) {
        unknownCommand = true;
        result = { status: 'unsupported', reason: 'host does not support permission changes on a running thread' };
      } else if (isUnknownThreadHostError(error)) {
        // The host holds no live session for the thread: the next turn picks the mode up.
        result = { status: 'applied-next-turn', revision: row.revision, effective: permissionPolicyForMode(mode) };
      } else if (error instanceof HostUnavailableError && /not connected|does not authorize/u.test(error.message)) {
        // Nothing reached the host.
        result = { status: 'offline', revision: row.revision };
      } else {
        // Timeout or disconnect mid-call: the outcome is unknown; fail closed when narrowing.
        result = { status: 'failed', revision: row.revision, reason: 'unknown-outcome' };
      }
    }
    return this.settle({
      thread, state, inFlight, row, prior: current, mode, fromMode, narrowing, actor, instanceId,
      result, unknownCommand, dispatchedAt, expectedRevision: input.expectedRevision
    });
  }

  private recordNextTurn(
    thread: ConversationThreadRow,
    mode: PermissionMode,
    fromMode: PermissionMode | null,
    actor: SettingsActor,
    instanceId: string | null,
    state: ThreadState,
    expectedRevision: number | undefined
  ): ThreadSettingsOutcome {
    const begun = beginThreadPermissionChange(this.deps.db, {
      threadId: thread.id,
      requestedMode: mode,
      sessionId: instanceId,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      knownAppliedMode: fromMode,
      now: this.now()
    });
    if (!begun.ok) {
      return begun.reason === 'applying'
        ? { kind: 'conflict', code: 'settings_applying', message: 'Another permission change is still applying.', view: permissionPolicyView(begun.row) }
        : { kind: 'conflict', code: 'revision_conflict', message: 'The permission policy changed since you last loaded it.', view: permissionPolicyView(begun.row) };
    }
    const acked = ackThreadPermissionChange(this.deps.db, {
      threadId: thread.id, revision: begun.row.revision, sessionId: instanceId, status: 'applied-next-turn', now: this.now()
    });
    const result: SettingsUpdateResult = {
      status: 'applied-next-turn', revision: begun.row.revision, effective: permissionPolicyForMode(mode)
    };
    this.audit(thread.id, { from: fromMode, to: mode, actor, revision: begun.row.revision, result, settled: [] });
    this.deps.emitThreadUpdated(thread.id);
    const outcome: ThreadSettingsOutcome = { kind: 'result', result, view: permissionPolicyView(acked ?? begun.row) };
    this.remember(state, expectedRevision, mode, outcome);
    return outcome;
  }

  private settle(args: {
    thread: ConversationThreadRow;
    state: ThreadState;
    inFlight: InFlight;
    row: ThreadPermissionPolicyRow;
    prior: ThreadPermissionPolicyRow | null;
    mode: PermissionMode;
    fromMode: PermissionMode | null;
    narrowing: boolean;
    actor: SettingsActor;
    instanceId: string;
    result: SettingsUpdateResult;
    unknownCommand: boolean;
    dispatchedAt: number;
    expectedRevision: number | undefined;
  }): ThreadSettingsOutcome {
    const { thread, state, inFlight, row, prior, mode, fromMode, narrowing, actor, instanceId, result } = args;
    const { db } = this.deps;
    let outcome: ThreadSettingsOutcome;
    let settledIds: string[] = [];
    let interruptedCount = 0;
    try {
      if (result.status === 'unsupported') {
        abandonApplyingThreadPermissionChange(db, { threadId: thread.id, revision: row.revision, prior });
        this.markUnsupported(thread.hostId, instanceId, args.unknownCommand ? '*' : thread.providerId);
        outcome = this.unsupportedOutcome(thread, prior);
      } else if (result.status === 'offline') {
        abandonApplyingThreadPermissionChange(db, { threadId: thread.id, revision: row.revision, prior });
        outcome = { kind: 'result', result: { status: 'offline', revision: row.revision }, view: permissionPolicyView(prior) };
      } else {
        const ackStatus = result.status;
        // Fail closed (D10): a narrowing that did not confirm leaves the narrower value in force.
        const failClosed = narrowing && ackStatus === 'failed';
        const acked = ackThreadPermissionChange(db, {
          threadId: thread.id,
          revision: row.revision,
          sessionId: instanceId,
          status: ackStatus,
          ...(failClosed ? { appliedMode: mode } : {}),
          reason: 'reason' in result ? result.reason : null,
          now: this.now()
        });
        if (acked && result.status === 'applied' && result.cancelledRequestIds.length > 0) {
          // Only the exact ids the bridge reports, only permission-class rows, only rows that
          // existed at dispatch; each settles once through the DB status CAS.
          const settled = this.deps.pendingInteractions()?.settlePermissionInteractionsByRequestIds({
            threadId: thread.id,
            providerRequestIds: result.cancelledRequestIds,
            reason: SETTLE_REASON,
            createdAtOrBefore: args.dispatchedAt
          }) ?? [];
          settledIds = (settled as Array<{ providerRequestId?: string }>)
            .map((item) => item.providerRequestId).filter((id): id is string => typeof id === 'string');
        }
        // R5: a settings change that did NOT interrupt the turn leaves user questions and plan
        // approvals untouched. One that DID interrupt (narrowing stop / interrupt) killed the
        // owning process or turn, so every remaining pending non-permission interaction raised
        // at or before dispatch is dead: mark it interrupted so it stops blocking queue drains
        // and sends. Rows already `resolving` (a human answer in flight) and rows raised after
        // dispatch are left alone.
        if (acked && result.status === 'applied' && result.interrupted) {
          interruptedCount = this.deps.pendingInteractions()?.interruptPendingInteractionsForThreadIds({
            threadIds: [thread.id],
            reason: SETTLE_REASON,
            createdAtOrBefore: args.dispatchedAt,
            skipResolving: true
          }).length ?? 0;
        }
        // A stale ack (row already failed by a sweep or the TTL) leaves the stored row untouched.
        const view = permissionPolicyView(acked ?? getThreadPermissionPolicy(db, thread.id));
        outcome = { kind: 'result', result: { ...result, revision: row.revision }, view };
        this.audit(thread.id, { from: fromMode, to: mode, actor, revision: row.revision, result, settled: settledIds, interruptedCount });
      }
    } finally {
      this.endInFlight(state, inFlight);
    }
    this.remember(state, args.expectedRevision, mode, outcome);
    this.deps.emitThreadUpdated(thread.id);
    return outcome;
  }

  private remember(state: ThreadState, expectedRevision: number | undefined, mode: PermissionMode, outcome: ThreadSettingsOutcome): void {
    if (expectedRevision === undefined || outcome.kind !== 'result') return;
    state.last = { expectedRevision, mode, outcome };
  }

  private unsupportedOutcome(
    thread: ConversationThreadRow,
    row: ThreadPermissionPolicyRow | null
  ): ThreadSettingsOutcome {
    const pending = this.deps.pendingInteractions()?.hasPendingThreadInteraction(thread.id) === true;
    return {
      kind: 'result',
      result: { status: 'unsupported', reason: 'This thread cannot change permissions while it runs.' },
      view: permissionPolicyView(row),
      fallback: pending ? 'resolve-approval-first' : 'next-message'
    };
  }

  private lacksSupport(hostId: string, instanceId: string, providerId: string): string | null {
    const set = this.unsupported.get(`${hostId}:${instanceId}`);
    if (!set) return null;
    if (set.has('*')) return '*';
    return set.has(providerId) ? providerId : null;
  }

  private markUnsupported(hostId: string, instanceId: string, scope: string): void {
    const key = `${hostId}:${instanceId}`;
    // Drop entries from earlier instances of the same host so the cache stays bounded.
    for (const existing of this.unsupported.keys()) {
      if (existing.startsWith(`${hostId}:`) && existing !== key) this.unsupported.delete(existing);
    }
    const set = this.unsupported.get(key) ?? new Set<string>();
    set.add(scope);
    this.unsupported.set(key, set);
  }

  private beginInFlight(thread: ConversationThreadRow, revision: number): InFlight {
    let release!: () => void;
    const settled = new Promise<void>((resolve) => { release = resolve; });
    const timer = setTimeout(() => this.expire(thread.id, revision), this.deps.applyingTtlMs ?? APPLYING_TTL_MS);
    timer.unref?.();
    return { revision, hostId: thread.hostId, timer, settled, release };
  }

  private endInFlight(state: ThreadState, inFlight: InFlight): void {
    clearTimeout(inFlight.timer);
    if (state.inFlight === inFlight) state.inFlight = undefined;
    inFlight.release();
  }

  /** TTL backstop: a dispatch that never answered becomes `failed`, never silently stuck. */
  private expire(threadId: string, revision: number): void {
    const state = this.states.get(threadId);
    const inFlight = state?.inFlight;
    if (!state || !inFlight || inFlight.revision !== revision) return;
    const row = getThreadPermissionPolicy(this.deps.db, threadId);
    if (row && row.revision === revision && row.status === 'applying') {
      ackThreadPermissionChange(this.deps.db, {
        threadId, revision, sessionId: row.sessionId, status: 'failed', reason: 'timed-out', now: this.now()
      });
    }
    this.endInFlight(state, inFlight);
    this.deps.emitThreadUpdated(threadId);
  }

  /**
   * Recovery sweep: server start, host detach, new daemon instance. Every `applying` row
   * (optionally one daemon session) becomes `failed`; nothing is replayed.
   */
  sweep(reason: string, args: { sessionId?: string | null } = {}): number {
    const failed = failApplyingThreadPermissionChanges(this.deps.db, {
      reason,
      ...(args.sessionId !== undefined ? { sessionId: args.sessionId } : {})
    });
    for (const row of failed) {
      const state = this.states.get(row.threadId);
      if (state?.inFlight) this.endInFlight(state, state.inFlight);
      this.deps.emitThreadUpdated(row.threadId);
    }
    return failed.length;
  }

  /** Release everything held for a thread (archive). */
  release(threadId: string): void {
    const state = this.states.get(threadId);
    if (!state) return;
    if (state.inFlight) this.endInFlight(state, state.inFlight);
    this.states.delete(threadId);
  }

  /** Host detach or new daemon instance: stop waiting on dispatches that can no longer answer. */
  abortHost(hostId: string, options: { forgetSupport?: boolean } = {}): void {
    for (const state of this.states.values()) {
      if (state.hostId !== hostId) continue;
      if (state.inFlight) this.endInFlight(state, state.inFlight);
      state.last = undefined;
    }
    if (options.forgetSupport) {
      for (const key of this.unsupported.keys()) if (key.startsWith(`${hostId}:`)) this.unsupported.delete(key);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const state of this.states.values()) {
      if (state.inFlight) this.endInFlight(state, state.inFlight);
    }
    this.states.clear();
    this.unsupported.clear();
  }

  /** Number of tracked threads; lets tests prove nothing leaks after archive or detach. */
  trackedThreadCount(): number {
    return this.states.size;
  }

  private audit(threadId: string, args: {
    from: PermissionMode | null;
    to: PermissionMode;
    actor: SettingsActor;
    revision: number;
    result: SettingsUpdateResult;
    settled: readonly string[];
    interruptedCount?: number;
  }): void {
    if (this.disposed) return;
    const { result } = args;
    const fromLabel = args.from ? MODE_LABEL[args.from] : 'an unconfirmed mode';
    const cancelled = args.settled.length;
    const interruptedCount = args.interruptedCount ?? 0;
    let message: string;
    switch (result.status) {
      case 'applied':
        message = `Permissions changed from ${fromLabel} to ${MODE_LABEL[args.to]}.`
          + (cancelled > 0 ? ` ${cancelled} pending approval${cancelled === 1 ? ' was' : 's were'} cancelled.` : '')
          + (result.interrupted ? ' Current step stopped.' : '')
          + (interruptedCount > 0 ? ` ${interruptedCount} pending interaction${interruptedCount === 1 ? ' was' : 's were'} interrupted.` : '');
        break;
      case 'applied-next-turn':
        message = `Permissions change to ${MODE_LABEL[args.to]} takes effect at the next turn.`;
        break;
      case 'restart-required':
        message = `Changing permissions to ${MODE_LABEL[args.to]} needs a restart.`;
        break;
      default:
        message = `Changing permissions to ${MODE_LABEL[args.to]} did not apply (${result.status}).`;
    }
    try {
      const stored = appendConversationThreadEvent(this.deps.db, {
        threadId,
        type: 'system/operation',
        payload: {
          type: 'system/operation',
          threadId,
          scope: threadScope(),
          operation: 'permission_policy_change',
          status: result.status,
          message,
          operationId: `permission-policy:${threadId}:${args.revision}`,
          metadata: {
            from: args.from,
            to: args.to,
            actor: args.actor.kind === 'agent' ? 'agent' : 'user',
            ...(args.actor.kind === 'agent' ? { actorSessionId: args.actor.sessionId } : {}),
            revision: args.revision,
            outcome: result.status,
            settledApprovalIds: [...args.settled],
            interruptedInteractionCount: interruptedCount,
            ...('reason' in result && result.reason ? { reason: sanitizePolicyReason(result.reason) } : {})
          }
        }
      });
      this.deps.hub.emit('threads:event', {
        threadId: stored.threadId,
        sequence: stored.sequence,
        kind: 'thread.event',
        type: stored.type,
        payload: stored.payload
      });
    } catch (error) {
      console.warn(`[zcc] permission policy audit not recorded for thread ${threadId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function settingsApplyingError(view: ThreadPermissionPolicyView | null): ThreadCreateError {
  const error = new ThreadCreateError(409, 'settings_applying', 'A permission change is still applying; try again in a moment.');
  error.details = { permissionPolicy: view };
  return error;
}

/** Strict parse of the request value (400 on anything but the three current modes). */
export function parseStrictPermissionMode(value: unknown): PermissionMode | null {
  const parsed = permissionModeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
