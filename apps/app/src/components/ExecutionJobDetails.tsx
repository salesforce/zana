import { PopoverPicklist } from './ui/PopoverPicklist.js';
import { boundedText, LargeTextPreview } from './LargeTextPreview.js';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ExecutionBoardSnapshot } from '@zana-ai/zcc-domain/product';
import { useUi } from '../store';
import { usePersonas, useTeams } from '../stores/live.js';
import { copyText } from '../lib/copy-text.js';
import { startSerialPoll } from '../lib/serial-poll.js';
import { mergeExecutionEvents } from './execution-event-tail.js';
import { ExecutionBlockerCard, ExecutionDeliveryDetails, type ExecutionBlocker } from './ExecutionBlockerCard.js';
import { ExecutionRunActivity } from './ExecutionRunActivity.js';

interface Props {
  projectId: string;
  executionId: string;
  onClose: () => void;
}

const terminal = new Set(['COMPLETED', 'FAILED', 'STOPPED']);

function formatTimestamp(ms?: number): string {
  return typeof ms === 'number' ? new Date(ms).toISOString() : '—';
}

function formatCost(usd?: number): string {
  return usd === undefined ? '—' : `$${usd.toFixed(4)}`;
}

/** Events dumped are bounded to the newest N (Rule 5): a stuck run can have a long tail. */
const JOB_DETAILS_EVENT_TAIL = 25;

type ExecutionProjection = ExecutionBoardSnapshot['execution'];

const runLabels: Record<ExecutionProjection['state'], string> = {
  READY: 'Ready', STARTING: 'Starting', RUNNING: 'Running', COMPLETED: 'Completed',
  BLOCKED: 'Blocked', STOPPED: 'Stopped', FAILED: 'Failed'
};

type Assignment = NonNullable<ExecutionProjection['work']>['assignments'][number];
const stepLabels: Record<Assignment['state'], string> = {
  PENDING: 'Pending', READY: 'Ready', CLAIMED: 'Assigned', BLOCKED: 'Blocked',
  COMPLETED: 'Complete', FAILED: 'Failed', SKIPPED: 'Skipped'
};

interface SubmittedBlockerAnswer {
  blocker: ExecutionBlocker;
  text: string;
  stateVersion: number;
  recorded: boolean;
}

function durationLabel(ms: number): string {
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1_000)} s`;
}

/** One-line effective run limits: concurrent workers plus any claim ceilings the run carries. */
function limitsSummary(limits: NonNullable<ExecutionProjection['limits']>): string {
  return [
    `up to ${limits.maxConcurrent} sessions`,
    limits.claimWallClockMs === undefined ? undefined : `claim wall-clock ${durationLabel(limits.claimWallClockMs)}`,
    limits.claimStallMs === undefined ? undefined : `claim stall ${durationLabel(limits.claimStallMs)}`,
    limits.claimOutputCeilingMs === undefined ? undefined : `output-only ceiling ${durationLabel(limits.claimOutputCeilingMs)}`
  ].filter(Boolean).join(' · ');
}

/** Identity / lifecycle header block. */
function jobHeaderLines(projectId: string, execution: ExecutionProjection): string[] {
  const lines: string[] = [];
  lines.push(`Job: ${execution.jobTitle}`);
  lines.push(`Execution ID: ${execution.executionId}`);
  lines.push(`Project ID: ${projectId}`);
  lines.push(`Team ID: ${execution.teamId ?? '—'}`);
  lines.push(`Team name: ${execution.teamName ?? '—'}`);
  lines.push(`Kind: ${execution.launchDisplay?.label ?? '—'}`);
  lines.push(`State: ${execution.state} (attempt ${execution.attempt})`);
  lines.push(`State version: ${execution.stateVersion ?? '—'}`);
  lines.push(`Objective: ${execution.objective ?? '—'}`);
  lines.push(`Summary: ${execution.summary ?? '—'}`);
  lines.push(`Coordinator: ${execution.coordinator?.status ?? 'unknown'}${execution.coordinator?.sessionId ? ` (session ${execution.coordinator.sessionId})` : ''}`);
  lines.push(`Recovery: ${execution.recovery?.status ?? '—'}${execution.recoveryAttention ? ' · attention required' : ''}`);
  if (execution.resourceBlock) {
    lines.push(`Resource block: ${execution.resourceBlock.kind} · ${execution.resourceBlock.reason} (at ${formatTimestamp(execution.resourceBlock.blockedAt)})`);
  }
  if (execution.limits) lines.push(`Limits: ${limitsSummary(execution.limits)}`);
  lines.push(`Telemetry gap count: ${execution.usage?.gapCount ?? 0}`);
  return lines;
}

const RECOVERY_TEXT: Record<string, string> = {
  waiting: 'waiting to nudge',
  nudged: 'nudged, waiting for a new turn',
  restarted: 'restarted, waiting for a new turn'
};

/** Work units + per-assignment claim/churn lines. */
function workUnitLines(work: ExecutionProjection['work']): string[] {
  const lines: string[] = [];
  lines.push(`Work units: ${work?.completed ?? 0}/${work?.total ?? 0} complete`);
  if (work?.counts) lines.push(`  counts: ${Object.entries(work.counts).map(([state, count]) => `${state}=${count}`).join(' · ')}`);
  const assignments = work?.assignments ?? [];
  if (assignments.length === 0) lines.push('  (none)');
  for (const assignment of assignments) {
    lines.push(`  - ${assignment.title} [${assignment.workUnitId}]`);
    lines.push(`      state: ${assignment.state} · assignedSlotId: ${assignment.slotId ?? 'unassigned'}${assignment.failureCode ? ` · failureCode: ${assignment.failureCode}` : ''}`);
    lines.push(`      claimedAt: ${formatTimestamp(assignment.claimedAt)} · heartbeatAt: ${formatTimestamp(assignment.heartbeatAt)} · progressAt: ${formatTimestamp(assignment.progressAt)} · leaseExpiresAt: ${formatTimestamp(assignment.leaseExpiresAt)}`);
    if (assignment.loopRound !== undefined && assignment.loopMax !== undefined) lines.push(`      loop: ${reviewRoundText(assignment.loopRound, assignment.loopMax).toLowerCase()}`);
    lines.push(`      attempt: ${assignment.attempt ?? '—'} · turnCount: ${assignment.turnCount ?? '—'} · claimGeneration: ${assignment.claimGeneration ?? '—'} · claimId: ${assignment.claimId ?? '—'}`);
    lines.push(`      health: ${assignment.healthState ?? 'HEALTHY'} · reclaims: ${assignment.reclaimCount ?? 0} · attemptedSlots: ${assignment.attemptedSlots?.join(', ') || '—'} · quarantinedSlots: ${assignment.quarantinedSlots?.join(', ') || '—'}`);
    if (assignment.recovery) lines.push(`      recovery: ${assignment.recovery.step}${assignment.recovery.errorKind ? ` (${assignment.recovery.errorKind})` : ''} since ${formatTimestamp(assignment.recovery.since)}`);
    if (assignment.dependencies?.length) lines.push(`      dependencies: ${assignment.dependencies.join(', ')}`);
    if (assignment.result) lines.push(`      result: ${assignment.result}`);
  }
  return lines;
}

/** Aggregate + per-role token/cost usage. */
function usageLines(usage: ExecutionProjection['usage']): string[] {
  const lines: string[] = ['Usage:'];
  if (!usage) { lines.push('  (unavailable)'); return lines; }
  lines.push(`  completeness: ${usage.completeness} · observations: ${usage.observationCount} · gaps: ${usage.gapCount}`);
  lines.push(`  tokens: input ${usage.inputTokens ?? '—'} · output ${usage.outputTokens ?? '—'} · cacheRead ${usage.cacheReadTokens ?? '—'} · cacheWrite ${usage.cacheWriteTokens ?? '—'} · provider-reported cost ${formatCost(usage.providerCostUsd)}`);
  for (const role of usage.byRole) {
    lines.push(`    ${role.role}: input ${role.inputTokens ?? '—'} · output ${role.outputTokens ?? '—'} · cacheRead ${role.cacheReadTokens ?? '—'} · cacheWrite ${role.cacheWriteTokens ?? '—'} · provider-reported cost ${formatCost(role.providerCostUsd)}`);
  }
  return lines;
}

/** "Review round 2 of 3": the round a loop review unit is on and the rounds allowed so far. */
function reviewRoundText(round: number, max: number): string {
  return `Review round ${round} of ${max}`;
}

/** Historical blockers + the current blocker's delivery state. */
function blockerLines(execution: ExecutionProjection): string[] {
  const lines: string[] = ['Blockers:'];
  const blockers = execution.blockers ?? [];
  if (blockers.length === 0 && !execution.currentBlocker) lines.push('  (none)');
  for (const blocker of blockers) {
    lines.push(`  - ${blocker.id} · resolved: ${blocker.resolved} · deliveryState: ${blocker.deliveryState ?? '—'}`);
  }
  const currentBlocker = execution.currentBlocker;
  if (currentBlocker) {
    lines.push(`  Current blocker [${currentBlocker.id}] unit ${currentBlocker.workUnitId} · slot ${currentBlocker.slotId}`);
    lines.push(`      question: ${currentBlocker.question}`);
    if (currentBlocker.options?.length) lines.push(`      options: ${currentBlocker.options.join(' · ')}`);
    if (currentBlocker.response) lines.push(`      response: ${currentBlocker.response}`);
    if (currentBlocker.notice) {
      lines.push(`      inbox notice: ${currentBlocker.notice.status} · attempts ${currentBlocker.notice.attempts}${currentBlocker.notice.inboxItemId ? ` · item ${currentBlocker.notice.inboxItemId}` : ''}`);
    }
    if (currentBlocker.delivery) {
      lines.push(`      delivery: ${currentBlocker.delivery.state} · attempt ${currentBlocker.delivery.attempt}/${currentBlocker.delivery.maxAttempts}${currentBlocker.delivery.error ? ` · error: ${currentBlocker.delivery.error}` : ''} · retryEligible: ${currentBlocker.delivery.retryEligible}`);
    }
  }
  return lines;
}

/**
 * Delivery strands (metadata only — payload text is never projected). A delivery
 * stuck FAILED/PENDING at max attempts is the "answer never reached the worker" wedge.
 */
function deliveryLines(deliveries: ExecutionProjection['deliveries']): string[] {
  const list = deliveries ?? [];
  const lines: string[] = [`Deliveries (${list.length}):`];
  if (list.length === 0) lines.push('  (none)');
  for (const delivery of list) {
    lines.push(`  - ${delivery.id} · ${delivery.state} · attempt ${delivery.attempt}/${delivery.maxAttempts}${delivery.manualRetryCount ? ` · manualRetries ${delivery.manualRetryCount}` : ''}`);
    lines.push(`      blocker ${delivery.blockerId} · unit ${delivery.workUnitId} · slot ${delivery.slotId} · updatedAt ${formatTimestamp(delivery.updatedAt)}${delivery.error ? ` · error: ${delivery.error}` : ''}`);
  }
  return lines;
}

/**
 * Coordinator wakes — a repeated same-cause wake with nothing advancing is the
 * orchestrator-side wedge. Count plus a bounded newest-first tail.
 */
function coordinatorWakeLines(wakes: ExecutionProjection['coordinatorWakes']): string[] {
  const lines: string[] = [`Coordinator wakes (${wakes?.total ?? 0}):`];
  if (!wakes || wakes.recent.length === 0) { lines.push('  (none)'); return lines; }
  for (const wake of wakes.recent) {
    lines.push(`  - ${wake.cause}${wake.workUnitId ? ` · unit ${wake.workUnitId}` : ''} · stateOrClaimGeneration ${wake.stateOrClaimGeneration} · ${formatTimestamp(wake.createdAt)}`);
  }
  return lines;
}

/** Assembled roll-up: outcome, per-unit states, failures, verification, policy. */
function assembledResultLines(assembled: ExecutionProjection['assembledResult']): string[] {
  const lines: string[] = ['Assembled result:'];
  if (!assembled) { lines.push('  (not assembled)'); return lines; }
  lines.push(`  outcome: ${assembled.outcome} · digest: ${assembled.digest}`);
  lines.push(`  summary: ${assembled.summary}`);
  for (const unit of assembled.units) lines.push(`    - ${unit.title} [${unit.id}] ${unit.state}${unit.failureCode ? ` · failureCode: ${unit.failureCode}` : ''}${unit.result ? ` · ${unit.result}` : ''}`);
  for (const failure of assembled.failures) lines.push(`    failure: ${failure.workUnitId} · ${failure.code}`);
  for (const check of assembled.verification) lines.push(`    verification: ${check.workUnitId} · ${check.checks.join(', ')}`);
  if (assembled.policy) lines.push(`  policy: ${assembled.policy.status} · ${assembled.policy.summary}`);
  return lines;
}

/** Chosen route facts the host adds to an assignment once dispatch has picked a worker. */
export type AssignmentRoute = { chosenSlotId?: string; chosenReason?: string };

/** Plain-language route line for an assignment, or undefined until a route was recorded. */
export function chosenRouteText(assignment: AssignmentRoute): string | undefined {
  const slot = assignment.chosenSlotId?.trim();
  if (!slot) return undefined;
  const reason = assignment.chosenReason?.trim();
  return reason ? `Chosen worker: ${slot} (${reason})` : `Chosen worker: ${slot}`;
}

/** Route-fit proposal (when present) + the final summary. */
function routeAndFinalLines(execution: ExecutionProjection): string[] {
  const lines: string[] = [];
  const routeFit = execution.routeFitProposal;
  if (routeFit) lines.push(`Route fit: ${routeFit.fit} · ${routeFit.reason} (evaluator ${routeFit.evaluatorVersion}, samples ${routeFit.samples})`);
  if (execution.failureReason) lines.push(`Failure reason: ${execution.failureReason}`);
  lines.push(`Final summary: ${execution.finalSummary ?? '—'}`);
  return lines;
}

/** Bounded newest-N event tail (Rule 5). */
function eventLines(events: ExecutionBoardSnapshot['events']): string[] {
  const all = events ?? [];
  const tail = all.slice(-JOB_DETAILS_EVENT_TAIL);
  const lines: string[] = [`Events (last ${tail.length} of ${all.length}):`];
  if (tail.length === 0) lines.push('  (none)');
  for (const event of tail) {
    const meta = [event.producerRole, event.slotId, event.eventType].filter(Boolean).join(' · ');
    lines.push(`  - ${event.severity}: ${event.summary}${meta ? ` (${meta})` : ''}`);
  }
  return lines;
}

/** Artifact manifest — name + mediaType + digest only, never bodies. */
function artifactLines(artifacts: ExecutionBoardSnapshot['artifacts']): string[] {
  const list = artifacts ?? [];
  const lines: string[] = [`Artifacts (${list.length}):`];
  if (list.length === 0) lines.push('  (none)');
  for (const artifact of list) lines.push(`  - ${artifact.name} · ${artifact.mediaType} · ${artifact.contentDigest}`);
  return lines;
}

/**
 * Seats of the run whose Team row asks for a fresh session per unit (#579). A seat id is `<row>:<persona>:<n>`; the
 * row is looked up in the run's Team, so a team edited since the launch can only show a mark, never change the run.
 */
export function freshSessionSlotIds(team: { slots?: ReadonlyArray<{ freshContextPerUnit?: boolean }> } | undefined, slotIds: readonly string[]): Set<string> {
  const rowOf = (slotId: string) => (slotId.includes(':') ? Number(slotId.slice(0, slotId.indexOf(':'))) : Number.NaN);
  return new Set(slotIds.filter((slotId) => team?.slots?.[rowOf(slotId)]?.freshContextPerUnit === true));
}

/**
 * Readable, copy-paste-friendly plain-text dump of the job details shown in this view.
 * Purpose is wedge diagnosis — dump every liveness / claim / usage / blocker signal the
 * projection carries so a stalled run can be pasted for analysis. Bounded (Rule 5): events
 * are a last-N tail; artifacts are name+mediaType+digest only (never bodies). Composed from
 * per-section helpers joined by a blank line between sections (no trailing blank).
 */
export function buildJobDetailsText(projectId: string, snapshot: ExecutionBoardSnapshot): string {
  const execution = snapshot.execution;
  return [
    ...jobHeaderLines(projectId, execution),
    '',
    ...workUnitLines(execution.work),
    '',
    ...usageLines(execution.usage),
    '',
    ...blockerLines(execution),
    '',
    ...deliveryLines(execution.deliveries),
    '',
    ...coordinatorWakeLines(execution.coordinatorWakes),
    '',
    ...assembledResultLines(execution.assembledResult),
    '',
    ...routeAndFinalLines(execution),
    '',
    ...eventLines(snapshot.events),
    '',
    ...artifactLines(snapshot.artifacts)
  ].join('\n');
}

export function ExecutionJobDetails({ projectId, executionId, onClose }: Props) {
  const [snapshot, setSnapshot] = useState<ExecutionBoardSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const snapshotRef = useRef<ExecutionBoardSnapshot | null>(null);
  const scopeRef = useRef({ key: '', live: false, inFlight: false });
  const [busy, setBusy] = useState(false);
  /** Set when Stop could not verify the worker sessions closed; offers the explicit Force stop (#1180). */
  const [stopIncomplete, setStopIncomplete] = useState<string | undefined>();
  const [submittedAnswer, setSubmittedAnswer] = useState<SubmittedBlockerAnswer>();
  const requestIdentityRef = useRef<{ blockerId: string; text: string; id: string } | undefined>(undefined);
  const blockerRef = useRef<HTMLElement>(null);
  const scrolledBlockerRef = useRef<string | undefined>(undefined);
  // An open blocker is the one thing here a person must act on, so bring it into view once per blocker
  // instead of leaving it below the run summary in a short panel.
  const openBlockerId = snapshot && !terminal.has(snapshot.execution.state) ? snapshot.execution.currentBlocker?.id : undefined;
  useEffect(() => {
    if (!openBlockerId || scrolledBlockerRef.current === openBlockerId) return;
    scrolledBlockerRef.current = openBlockerId;
    blockerRef.current?.scrollIntoView?.({ block: 'start' });
  }, [openBlockerId]);
  const [assignmentDrafts, setAssignmentDrafts] = useState<Record<string, string>>({});
  const [artifactContent, setArtifactContent] = useState<Record<string, string>>({});
  const [followUpInstruction, setFollowUpInstruction] = useState('');
  // '' = the Squad's coordinator (main default). Main re-validates any pick against the roster.
  const [followUpPersonaId, setFollowUpPersonaId] = useState('');
  const teams = useTeams((state) => state.teams);
  const personas = usePersonas((state) => state.personas);
  const recoveryReasonId = useId();
  const timeoutRecoveryReasonId = useId();
  const workHeadingId = useId();
  const refresh = useCallback(async (after = 0) => {
    const scope = scopeRef.current;
    if (!scope.live || scope.key !== `${projectId}:${executionId}` || scope.inFlight) return;
    scope.inFlight = true;
    try {
      const next = await window.cc.executionBoard.snapshot(projectId, executionId, after);
      if (!scope.live) return;
      setLoaded(true);
      if (!next) {
        if (!snapshotRef.current) setUnavailable(true);
        return;
      }
      setUnavailable(false);
      const current = snapshotRef.current;
      const updated = mergeExecutionEvents(current, next, after);
      snapshotRef.current = updated;
      setSnapshot(updated);
    } catch {
      if (!scope.live) return;
      setLoaded(true);
      if (!snapshotRef.current) setUnavailable(true);
    } finally { scope.inFlight = false; }
  }, [projectId, executionId]);

  useEffect(() => {
    const scope = { key: `${projectId}:${executionId}`, live: true, inFlight: false };
    scopeRef.current = scope;
    snapshotRef.current = null;
    setSnapshot(null); setLoaded(false); setUnavailable(false);
    setArtifactContent({});
    setBusy(false);
    setStopIncomplete(undefined);
    setSubmittedAnswer(undefined);
    requestIdentityRef.current = undefined;
    scrolledBlockerRef.current = undefined;
    void refresh();
    return () => { scope.live = false; };
  }, [refresh, projectId, executionId]);
  useEffect(() => {
    if (!snapshot || terminal.has(snapshot.execution.state)) return;
    return startSerialPoll(() => refresh(snapshotRef.current?.nextAfter ?? 0), 2_000, false);
  }, [refresh, snapshot?.execution.state, snapshot?.nextAfter]);
  if (!snapshot) return (
    <section className="execution-details" aria-label="Squad details">
      {loaded && unavailable ? <p role="alert">Squad details unavailable.</p> : <p>Loading Squad details…</p>}
      <button className="btn" type="button" onClick={() => { setLoaded(false); setUnavailable(false); void refresh(); }}>Retry</button>
      <button className="btn" type="button" onClick={onClose}>Close details</button>
    </section>
  );
  const execution = snapshot.execution;
  const isTerminal = terminal.has(execution.state);
  // A stopped or failed run can still own worker sessions whose close was never confirmed (#1180). The snapshot does not
  // say which, so offer the idempotent teardown on those states; a run that owns nothing answers TERMINAL and nothing changes.
  const canRetryTeardown = execution.state === 'STOPPED' || execution.state === 'FAILED';
  const retainedRecovery = execution.recovery?.actions;
  const planCorrectionCancelled = execution.state === 'STOPPED'
    && execution.timeoutReason === 'plan-correction-cancelled' && !execution.successorExecutionId;
  const exactNativeUnavailableReason = planCorrectionCancelled
    ? 'Cancelled at plan correction. Start a new Squad to try again.'
    : retainedRecovery?.exactNative.reason === 'PARTIAL_RESTORE'
      ? `Only ${retainedRecovery.exactNative.restorableSlots} of ${retainedRecovery.exactNative.totalSlots ?? '?'} agents can be resumed. Use Relaunch Squad from retained plan.`
    : retainedRecovery?.exactNative.reason === 'NATIVE_RESTORE_UNAVAILABLE'
      ? 'Existing Squad sessions cannot be restored on this device.'
      : undefined;
  const timeoutRecoverOffered = execution.state === 'STOPPED' && execution.timeoutReason === 'unresolved-blocker' && !execution.successorExecutionId;
  const timeoutRecoveryBlockedReason = execution.timeoutRecovery && !execution.timeoutRecovery.available
    ? execution.timeoutRecovery.reason ?? 'recovery is not allowed for this run' : undefined;
  const recoveryActions = <div className="execution-details-actions execution-details-primary-actions">
    {timeoutRecoverOffered && (timeoutRecoveryBlockedReason
      ? <><button className="btn primary" type="button" disabled title={timeoutRecoveryBlockedReason} aria-describedby={timeoutRecoveryReasonId}>Recover timed-out run</button><p id={timeoutRecoveryReasonId} className="execution-details-recovery-reason">Cannot recover: {timeoutRecoveryBlockedReason}</p></>
      : <button className="btn primary" type="button" disabled={busy} onClick={() => void mutate(() => window.cc.executionBoard.recoverTimedOut(projectId, executionId, execution.stateVersion ?? 0, crypto.randomUUID()))}>Recover timed-out run</button>)}
    {retainedRecovery?.freshPlan.available && <button className="btn primary" type="button" disabled={busy} onClick={() => void mutate(() => window.cc.executionBoard.recoverRetainedSquad(projectId, executionId, execution.stateVersion ?? 0, 'fresh-plan'))}>Relaunch Squad from retained plan</button>}
    {retainedRecovery?.exactNative.available && <button className="btn primary" type="button" disabled={busy} onClick={() => void mutate(() => window.cc.executionBoard.recoverRetainedSquad(projectId, executionId, execution.stateVersion ?? 0, 'exact-native'))}>Resume existing Squad</button>}
    {exactNativeUnavailableReason && <><button className="btn primary" type="button" disabled title={exactNativeUnavailableReason} aria-describedby={recoveryReasonId}>Resume existing Squad</button><p id={recoveryReasonId} className="execution-details-recovery-reason">{exactNativeUnavailableReason}</p></>}
    {execution.successorExecutionId && <p role="status">Recovered successor: {execution.successorExecutionId}</p>}
    {execution.recoveryAttention && execution.recovery?.status === 'available' && <button className="btn primary" type="button" disabled={busy} onClick={() => void mutate(() => window.cc.executionBoard.relaunchMonitor(projectId, executionId))}>Recover orchestrator</button>}
  </div>;
  const currentBlocker = execution.currentBlocker;
  const localAnswer = submittedAnswer && (!currentBlocker || submittedAnswer.blocker.id === currentBlocker.id)
    ? submittedAnswer : undefined;
  const resolvedBlocker = !currentBlocker && localAnswer
    ? execution.blockers?.find((blocker) => blocker.id === localAnswer.blocker.id && blocker.resolved)
    : undefined;
  const awaitingSnapshot = !!localAnswer && !isTerminal && (execution.stateVersion ?? 0) < localAnswer.stateVersion;
  const blocker = awaitingSnapshot || resolvedBlocker ? localAnswer?.blocker : currentBlocker;
  const recorded = !!resolvedBlocker || (awaitingSnapshot && !!localAnswer?.recorded);
  const deliveryState = resolvedBlocker?.deliveryState ?? blocker?.delivery?.state;
  const deliveryDetails = resolvedBlocker && deliveryState
    ? execution.deliveries?.find((delivery) => delivery.blockerId === blocker?.id && delivery.state === deliveryState)
    : undefined;
  const deliveryId = currentBlocker?.delivery?.id ?? deliveryDetails?.id;
  // The backend projects delivery metadata only. Echo only the reply sent in
  // this panel, and only when it corresponds to this delivery or a recorded decision.
  const ownAnswer = awaitingSnapshot || (deliveryId !== undefined && deliveryId === localAnswer?.blocker.delivery?.id)
    || (recorded && localAnswer?.recorded);
  const answer = (ownAnswer ? localAnswer?.text : undefined) ?? blocker?.response;
  const visibleBlocker = blocker && deliveryDetails
    ? { ...blocker, delivery: { ...deliveryDetails, retryEligible: false } }
    : blocker;

  const mutate = async (action: () => Promise<{ ok: boolean; code?: string; message?: string }>) => {
    const scope = scopeRef.current;
    setBusy(true);
    try {
      const result = await action();
      if (!scope.live) return;
      // A CONFLICT is a stale stateVersion, not an answer about the sessions: the panel (and its Force stop) stays.
      setStopIncomplete((previous) => result.ok ? undefined
        : result.code === 'CANCEL_INCOMPLETE' ? result.message ?? 'Worker sessions are still closing.'
        : result.code === 'CONFLICT' ? previous
        : undefined);
      // A finished run that owns no sessions answers TERMINAL: nothing to close, so no error toast.
      if (!result.ok && !(result.code === 'TERMINAL' && terminal.has(snapshotRef.current?.execution.state ?? ''))) useUi.getState().pushToast(`Squad control failed: ${result.message ?? result.code}`, 'error');
      await refresh();
    } catch {
      if (scope.live) useUi.getState().pushToast('Squad control failed: response status unknown', 'error');
    } finally {
      if (scope.live) setBusy(false);
    }
  };
  const closeLeftoverSessions = () => void mutate(async () => {
    const result = await window.cc.executionBoard.stop(projectId, executionId, execution.stateVersion ?? 0);
    // Nothing left to close answers TERMINAL; a confirmed teardown answers ok. Either way no session remains, so say so
    // instead of leaving a click that appears to do nothing.
    if ((result.ok || result.code === 'TERMINAL') && scopeRef.current.live) useUi.getState().pushToast('No leftover sessions remain.', 'info');
    return result;
  });
  const forceStop = () => {
    if (!window.confirm('Force stop this Squad run?\n\nWorker sessions that cannot be confirmed closed are abandoned and may keep running. Their threads, worktrees and history are kept.')) return;
    void mutate(async () => {
      let result = await window.cc.executionBoard.stop(projectId, executionId, execution.stateVersion ?? 0, true);
      if (!result.ok && result.code === 'CONFLICT') {
        // The run moved on while the panel was open: re-read it and force once on the fresh version.
        const fresh = await window.cc.executionBoard.snapshot(projectId, executionId, 0).catch(() => null);
        if (fresh) result = await window.cc.executionBoard.stop(projectId, executionId, fresh.execution.stateVersion ?? 0, true);
      }
      return result;
    });
  };
  const respond = (target: ExecutionBlocker, message: string) => {
    if (requestIdentityRef.current?.blockerId !== target.id || requestIdentityRef.current.text !== message) {
      requestIdentityRef.current = { blockerId: target.id, text: message, id: `${target.id}:${crypto.randomUUID()}` };
    }
    const { id } = requestIdentityRef.current;
    const scope = scopeRef.current;
    void mutate(async () => {
      let result = await window.cc.executionBoard.respond(projectId, executionId, execution.stateVersion ?? 0, target.id, id, message);
      if (!result.ok && result.code === 'CONFLICT' && result.message === 'stale execution state' && scope.live) {
        // Background updates can advance the run while the same blocker is open.
        // Main revalidates the blocker ID and deduplicates using the original request ID.
        result = await window.cc.executionBoard.respond(projectId, executionId, -1, target.id, id, message, true);
      }
      if (result.ok && scope.live) {
        const updated = result.value.currentBlocker;
        const accepted = updated?.id === target.id ? updated : target;
        setSubmittedAnswer({
          blocker: accepted,
          text: message,
          stateVersion: result.value.stateVersion ?? (execution.stateVersion ?? 0) + 1,
          recorded: !!result.value.blockers?.some((blocker) => blocker.id === target.id && blocker.resolved)
        });
        requestIdentityRef.current = undefined;
      }
      return result;
    });
  };
  const copyJobDetails = () => {
    // buildJobDetailsText is SYNCHRONOUS — a null snapshot would throw before the
    // promise chain, escaping the .catch below. The component early-returns on
    // !snapshot above, so this is belt-and-suspenders against a future refactor that
    // hoists this handler out of the narrowed scope.
    if (!snapshot) {
      useUi.getState().pushToast('No diagnostics to copy', 'error');
      return;
    }
    void copyText(buildJobDetailsText(projectId, snapshot))
      .then(() => useUi.getState().pushToast('Diagnostics copied', 'info'))
      .catch(() => useUi.getState().pushToast('Failed to copy diagnostics', 'error'));
  };
  // Offer only this Squad's own personas; the renderer list is advisory, main enforces the roster.
  const followUpTeam = teams.find((team) => team.id === execution.teamId);
  const followUpRosterIds = new Set([followUpTeam?.orchestratorPersonaId, ...(followUpTeam?.slots ?? []).map((slot) => slot.personaId)].filter((id): id is string => Boolean(id)));
  const followUpRoster = personas.filter((persona) => followUpRosterIds.has(persona.id));
  const freshSlots = freshSessionSlotIds(followUpTeam, execution.work?.rosterSlotIds ?? []);
  const worktreeAction = async (action: 'leave' | 'instruct' | 'delete' | 'force-delete') => {
    if (!execution.retainedWorktree || execution.stateVersion === undefined) return;
    if ((action === 'delete' || action === 'force-delete') && !window.confirm(
      `${action === 'force-delete' ? 'Force delete worktree' : 'Delete retained worktree'}?\n\n${execution.retainedWorktree.path}\n\n${action === 'force-delete' ? 'Uncommitted changes and unmerged commits in it will be lost. ' : ''}This cannot be undone.`
    )) return;
    if (action === 'instruct' && !followUpInstruction.trim()) {
      useUi.getState().pushToast('Enter an instruction for the follow-up agent.', 'error');
      return;
    }
    await mutate(() => window.cc.executionBoard.worktreeAction(
      projectId, executionId, execution.stateVersion!, action,
      action === 'instruct' ? followUpInstruction.trim() : undefined,
      action === 'instruct' && followUpPersonaId ? followUpPersonaId : undefined
    ));
    if (action === 'instruct') setFollowUpInstruction('');
  };

  const work = execution.work;
  const assignmentOwners = new Map(execution.modernMembers?.map(({ slotId, personaId }) => [slotId, personaId]));
  const personaNames = new Map(personas.map(({ id, name }) => [id, name]));
  const ownerLabel = (slotId: string | undefined) => {
    if (!slotId) return 'Unassigned';
    // Classic seats carry the configured persona between their row and seat index.
    const personaId = assignmentOwners.get(slotId) ?? /^\d+:(.+):\d+$/.exec(slotId)?.[1];
    return (personaId && personaNames.get(personaId)) || slotId;
  };

  return (
    <section className="execution-details" aria-label="Squad details">
      <header className="execution-run-header">
        <div className="execution-run-title"><h3>{execution.jobTitle}</h3>{execution.teamName && <p>{execution.teamName}</p>}</div>
        <div className="execution-run-header-actions">
          <span className="execution-run-badge" data-state={execution.state} data-testid="execution-run-state">{runLabels[execution.state]}</span>
          {(!isTerminal || canRetryTeardown) && (
            <button className="btn danger" type="button" disabled={busy} onClick={isTerminal ? closeLeftoverSessions : () => void mutate(() => window.cc.executionBoard.stop(projectId, executionId, execution.stateVersion ?? 0))}>{isTerminal ? 'Close leftover sessions' : 'Stop Squad run'}</button>
          )}
          <button className="btn execution-details-close" type="button" onClick={onClose}>Close details</button>
        </div>
      </header>
      {(!isTerminal || canRetryTeardown) && stopIncomplete && (
        <div className="execution-stop-incomplete" role="alert" data-testid="execution-stop-incomplete">
          <p>Stop could not confirm every worker session closed. {stopIncomplete}</p>
          <p>Force stop ends the run and releases its capacity. Threads, worktrees and history are kept.</p>
          <button
            className="btn danger"
            type="button"
            disabled={busy}
            onClick={forceStop}
          >Force stop</button>
        </div>
      )}
      <div className="execution-run-layout">
        <div className="execution-run-main">
          {visibleBlocker && (
            <ExecutionBlockerCard
              key={visibleBlocker.id}
              blocker={visibleBlocker}
              deliveryState={deliveryState}
              recorded={recorded}
              closed={isTerminal}
              timedOut={execution.timeoutReason === 'unresolved-blocker'}
              answer={answer}
              workTitle={execution.work?.assignments.find((assignment) => assignment.workUnitId === visibleBlocker.workUnitId)?.title}
              busy={busy}
              sectionRef={blockerRef}
              onRespond={(message) => respond(visibleBlocker, message)}
              onRetry={(deliveryId) => void mutate(() => window.cc.executionBoard.retryDelivery(
                projectId, executionId, execution.stateVersion ?? 0, visibleBlocker.id, deliveryId
              ))}
            />
          )}
          {recoveryActions}
          {execution.recoveryAttention && <p role="alert">Orchestrator lost. {execution.recovery?.status === 'available'
           ? 'Recovery available. Rotation creates a replacement credential; no cached token is required.'
            : 'Recovery deadline expired.'}</p>}
          {execution.retainedWorktree && <section className="execution-worktree" aria-label="Retained Squad worktree">
            <h4>Retained worktree</h4>
            <p><code>{execution.retainedWorktree.path}</code> · {execution.retainedWorktree.branch}</p>
            {execution.retainedWorktree.disposition === 'left' ? <p role="status">Worktree left by user. No further lifecycle action is pending.</p> : <>
              <p>Leave preserves this checkout. Delete requires confirmation and refuses a worktree with uncommitted changes or unmerged commits. Force delete removes it anyway and permanently discards that work.</p>
              {followUpRoster.length > 0 && <label className="execution-follow-up-persona">Follow-up persona{' '}
                <PopoverPicklist ariaLabel="Follow-up persona" value={followUpPersonaId} onChange={setFollowUpPersonaId}
                  options={[
                    { value: '', label: 'Squad coordinator (default)' },
                    ...followUpRoster.map(persona => ({ value: persona.id, label: persona.name ?? persona.id }))
                  ]}
                />
              </label>}
              <textarea aria-label="Follow-up agent instruction" value={followUpInstruction} onChange={(event) => setFollowUpInstruction(event.target.value)} placeholder="Describe the follow-up work…" rows={3} />
              <div className="execution-details-actions">
                <button className="btn" type="button" disabled={busy || !followUpInstruction.trim()} onClick={() => void worktreeAction('instruct')}>Instruct an agent</button>
                <button className="btn" type="button" disabled={busy} onClick={() => void worktreeAction('leave')}>Leave worktree</button>
                <button className="btn danger" type="button" disabled={busy} onClick={() => void worktreeAction('delete')}>Delete worktree</button>
                <button className="btn danger" type="button" disabled={busy} onClick={() => void worktreeAction('force-delete')}>Force delete unmerged work</button>
              </div>
            </>}
          </section>}
          <section className="execution-run-card" aria-labelledby={workHeadingId}>
            <div className="execution-run-card-heading">
              <h4 id={workHeadingId}>Work steps</h4>
              {!!work?.total && (
                <div className="execution-run-progress">
                  <span>{work.completed}/{work.total} complete</span>
                  <progress aria-label="Work steps complete" max={work.total} value={work.completed} />
                </div>
              )}
            </div>
            {work?.assignments.length ? (
              <ul className="execution-run-steps">{work.assignments.map((assignment) => {
                const assignedSlotId = assignmentDrafts[assignment.workUnitId] ?? assignment.slotId ?? work.rosterSlotIds[0] ?? '';
                const asking = currentBlocker?.workUnitId === assignment.workUnitId && currentBlocker.audience !== 'coordinator';
                const needsReply = asking && assignment.state === 'BLOCKED' && !deliveryState;
                const route = chosenRouteText(assignment);
                const canManage = !isTerminal && assignment.state !== 'PENDING' && assignment.state !== 'COMPLETED' && assignment.state !== 'SKIPPED';
                return (
                  <li key={assignment.workUnitId} data-needs-reply={needsReply || undefined}>
                    <div className="execution-run-step-line">
                      <div><strong>{assignment.title}</strong><small>{ownerLabel(assignment.slotId)}</small></div>
                      <span className="execution-run-badge" data-state={assignment.state}>{needsReply ? 'Needs you' : stepLabels[assignment.state]}</span>
                    </div>
                    {route && <p className="execution-details-route" role="status">{route}</p>}
                    {assignment.slotId && freshSlots.has(assignment.slotId) && <span className="scheduler-pill">Fresh session per unit</span>}
                    {assignment.loopRound !== undefined && assignment.loopMax !== undefined && <p className="execution-details-recovery-reason" role="status">{reviewRoundText(assignment.loopRound, assignment.loopMax)}</p>}
                    {assignment.recovery && <p className="execution-details-recovery-reason" role="status">Recovering engineer after API error: {RECOVERY_TEXT[assignment.recovery.step] ?? assignment.recovery.step}</p>}
                    {canManage && (
                      <details className="execution-run-step-actions">
                        <summary>Assignment actions</summary>
                        <div className="execution-details-actions">
                          {(assignment.state === 'FAILED' || assignment.state === 'BLOCKED') && <>
                            <PopoverPicklist ariaLabel={`Assignment for ${assignment.title}`} value={assignedSlotId}
                              onChange={next => setAssignmentDrafts(current => ({ ...current, [assignment.workUnitId]: next }))}
                              options={[{ value: '', label: 'Unassigned' }, ...work.rosterSlotIds.map(id => ({ value: id, label: id }))]}
                            />
                            <button className="btn" type="button" disabled={busy} onClick={() => void mutate(() => window.cc.executionBoard.retryWork(projectId, executionId, execution.stateVersion ?? 0, assignment.workUnitId, assignedSlotId || undefined))}>Retry work</button>
                          </>}
                          {assignment.state === 'CLAIMED' && <button className="btn" type="button" disabled={busy} onClick={() => void mutate(() => window.cc.executionBoard.releaseWork(projectId, executionId, execution.stateVersion ?? 0, assignment.workUnitId))}>Release work</button>}
                          {assignment.state === 'READY' && <>
                            <PopoverPicklist ariaLabel={`Assignment for ${assignment.title}`} value={assignedSlotId}
                              onChange={next => setAssignmentDrafts(current => ({ ...current, [assignment.workUnitId]: next }))}
                              options={work.rosterSlotIds.map(id => ({ value: id, label: id }))}
                            />
                            <button className="btn" type="button" disabled={busy || !assignedSlotId} onClick={() => void mutate(() => window.cc.executionBoard.reassignWork(projectId, executionId, execution.stateVersion ?? 0, assignment.workUnitId, assignedSlotId))}>Reassign work</button>
                          </>}
                        </div>
                      </details>
                    )}
                  </li>
                );
              })}</ul>
            ) : <p className="execution-run-empty">No work steps yet.</p>}
          </section>
          {snapshot.artifacts.length > 0 && (
            <section className="execution-run-card" aria-label="Artifacts">
              <div className="execution-run-card-heading"><h4>Artifacts</h4></div>
              <div className="execution-run-card-body">
                {snapshot.artifacts.map((artifact) => <details key={artifact.id} onToggle={(event) => {
                  if (!event.currentTarget.open || artifactContent[artifact.id] !== undefined) return;
                  const scope = scopeRef.current;
                  void window.cc.executionBoard.readArtifact(projectId, executionId, artifact.id).then((result) => {
                    if (!scope.live) return;
                    if (result.ok) setArtifactContent((current) => ({ ...current, [artifact.id]: result.value.content }));
                    else {
                      console.error(`[ExecutionJobDetails] artifact read failed (execution ${executionId}, artifact ${artifact.id}): ${result.message}`);
                      useUi.getState().pushToast(`Artifact read failed: ${result.message}`, 'error');
                      // Mirror the failure into the same state the successful path uses, so the
                      // <pre> below shows the error instead of "Loading…" forever.
                      setArtifactContent((current) => ({ ...current, [artifact.id]: `Error: ${result.message ?? 'read failed'}` }));
                    }
                  }).catch((err) => {
                    if (!scope.live) return;
                    const message = err instanceof Error ? err.message : String(err);
                    console.error(`[ExecutionJobDetails] artifact read rejected (execution ${executionId}, artifact ${artifact.id})`, err);
                    useUi.getState().pushToast(`Artifact read failed: ${message}`, 'error');
                    setArtifactContent((current) => ({ ...current, [artifact.id]: `Error: ${message}` }));
                  });
                }}><summary>{artifact.name} · {artifact.mediaType} · {artifact.contentDigest}</summary>{artifactContent[artifact.id] && boundedText(artifactContent[artifact.id]).length < artifactContent[artifact.id].length ? <LargeTextPreview text={artifactContent[artifact.id]} /> : <pre>{artifactContent[artifact.id] ?? 'Loading…'}</pre>}</details>)}
              </div>
            </section>
          )}
          {(execution.assembledResult || execution.finalSummary || execution.failureReason) && (
            <section className="execution-run-card" aria-label="Run outcome">
              <div className="execution-run-card-heading"><h4>Run outcome</h4></div>
              <div className="execution-run-card-body">
                {execution.assembledResult && <div>
                  <h4>Assembled result</h4>
                  <p>{execution.assembledResult.outcome} · <code>{execution.assembledResult.digest}</code></p>
                  <p>{execution.assembledResult.summary}</p>
                  {execution.assembledResult.units.map((unit) => <details key={unit.id}><summary>{unit.title} · {unit.state}</summary>
                    {unit.result && <p>{unit.result}</p>}
                  </details>)}
                </div>}
                {execution.failureReason && <><h4>Failure reason</h4><p>{execution.failureReason}</p></>}
                {execution.finalSummary && <><h4>Final summary</h4><p>{execution.finalSummary}</p></>}
              </div>
            </section>
          )}
          {execution.state === 'BLOCKED' && !currentBlocker && !execution.resourceBlock && (
            <div className="execution-details-actions">
              <button className="btn" type="button" disabled={busy} onClick={() => void mutate(() => window.cc.executionBoard.retry(projectId, executionId, execution.stateVersion ?? 0))}>Retry Squad run</button>
            </div>
          )}
        </div>
        <aside className="execution-run-rail" aria-label="Run activity and diagnostics">
          {visibleBlocker && <ExecutionDeliveryDetails key={visibleBlocker.id} blocker={visibleBlocker} />}
          <ExecutionRunActivity key={execution.executionId} events={snapshot.events} work={work} truncated={snapshot.truncated} />
          <details className="execution-run-card execution-run-disclosure execution-run-diagnostics">
            <summary>Diagnostics</summary>
            <button className="btn execution-run-copy" type="button" onClick={copyJobDetails}>Copy diagnostics</button>
            <dl className="execution-details-meta">
              <dt>Run ID</dt><dd><code>{execution.executionId}</code></dd>
              <dt>Kind</dt><dd>{execution.launchDisplay?.label ?? 'Squad execution'}</dd>
              <dt>Status</dt><dd>{execution.state} · attempt {execution.attempt}</dd>
              {execution.objective && execution.objective !== execution.jobTitle && <><dt>Goal</dt><dd>{execution.objective}</dd></>}
              <dt>Summary</dt><dd>{execution.summary ?? '—'}</dd>
              <dt>Squad</dt><dd>{execution.teamName ?? execution.teamId ?? '—'}</dd>
              {execution.startedFrom ? (
                <><dt>Started from</dt><dd>{execution.startedFrom.title
                  ?? (execution.startedFrom.kind === 'thread' ? 'A Modern conversation' : 'A CLI Agent session')}</dd></>
              ) : null}
              <dt>Orchestrator</dt><dd>{execution.coordinator?.status ?? 'unknown'}{execution.coordinator?.sessionId ? ` · ${execution.coordinator.sessionId}` : ''}</dd>
            </dl>
            <h4>Sources</h4>
            {execution.sources?.length ? execution.sources.map((source) => (
              <div key={source.id}>{source.name} · {source.contentDigest}{source.extractionWarnings.map((warning) => <p key={warning}>{warning}</p>)}</div>
            )) : <p>No execution sources.</p>}
            <h4>Usage</h4>
            <p>Attribution: {execution.usage?.completeness ?? 'unavailable'} · Observations {execution.usage?.observationCount ?? 0} · Gaps {execution.usage?.gapCount ?? 0}</p>
             {execution.usage?.byRole.map((usage) => <p key={usage.role}>{usage.role}: input {usage.inputTokens ?? 'unknown'} · output {usage.outputTokens ?? 'unknown'} · cache read {usage.cacheReadTokens ?? 'unknown'} · cache write {usage.cacheWriteTokens ?? 'unknown'} · provider-reported cost {usage.providerCostUsd === undefined ? 'unknown' : `$${usage.providerCostUsd.toFixed(4)}`}</p>)}
            <h4>Route fit</h4>
            {execution.routeFitProposal ? <p>{execution.routeFitProposal.fit} · {execution.routeFitProposal.reason} · inactive proposal ({execution.routeFitProposal.evaluatorVersion})</p> : <p>Not evaluated.</p>}
            {execution.limits && <p data-testid="execution-limits">Run limits: {limitsSummary(execution.limits)}</p>}
          </details>
        </aside>
      </div>
    </section>
  );
}
