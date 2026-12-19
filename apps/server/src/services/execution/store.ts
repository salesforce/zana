import { squadNoticeSchema } from '@zana-ai/zcc-domain/thread-runtime';
import { randomUUID } from 'node:crypto';
import { MAX_BASELINE_PATHS, MAX_CHECKPOINT_PATHS, type UnitBaseline, type UnitCheckpoint } from './unit-checkpoints.js';
import { planDeadline, type DeadlineTimings } from './deadline-watchdog.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  atomicDurableWrite,
  createSerializedTransactionQueue,
  hashBytes,
  readRawFile
} from '../harness-routing/storage.js';
import { EXECUTION_FAILURE_CODES, normalizeRoles, isDurableCoordination, isOrchestratorSlotId, isSquadExecutionTargetSelector, enforcedSkillAllowlist, mcpAllowlistCovers, skillAllowlistCovers } from '@zana-ai/zcc-domain/product';
import { workerNoticeLabel } from './visibility-notices.js';
import type { SquadExecutionTargetSelector, SquadWorktreeOwnership } from '@zana-ai/zcc-domain/product';
import type { ExecutionFailureCode, ExecutionSourceSnapshot, TeamLaunchAuthorizationContextV1, ResolvedSquadTransport } from '@zana-ai/zcc-domain/product';
import type { SquadBundleWorkflowMetadataV1, TeamLaunchAuthorizationInputSlot, TeamLaunchRequestInput } from '@zana-ai/zcc-domain/product';
import { SQUAD_GOAL_MAX_CHARS, SQUAD_SUMMARY_MAX_CHARS, squadStoredFieldTooLong } from '@zana-ai/zcc-domain/squad-proposal';
import { MAX_TEAM_INITIAL_TASK_BYTES } from '../launch/team-lifecycle-store.js';
import { normalizeExecutionPlan } from '../launch/preflight.js';
import type { ExecutionDatabase } from '@zana-ai/zcc-db';
import { readExecutionStoreSqliteState, writeExecutionStoreSqliteState } from './storage/sqlite-state.js';
import { isResumableExecutionState } from './storage/backend-policy.js';
import type { PortablePlanFailurePolicy } from './portable-plan.js';
import { capIterations, DEFAULT_NO_PROGRESS_LIMIT, isStall, toEnvelope, type StructuredEnvelope } from './retry-feedback.js';
import { compareCheapestFit, evaluateSlotEligibility, preferMatchCount, slotRankingPriceUsd, type SlotRouteSnapshotV1, type WorkUnitRoutingV1 } from './routing-policy.js';
import { MODEL_PRICING_CATALOG_ID, MODEL_PRICING_CATALOG_VERSION } from './model-pricing-catalog.js';
import {
  assembleExecutionResult,
  canonicalJson,
  hasOnlyKeys,
  MAX_EXECUTION_PLAN_BYTES,
  evaluateRouteFit,
  usageCursorIdentity,
  usageRollup,
  usageIdentity,
  usageIdentityDigest,
  usageObservationFingerprint,
  validOutputDeclaration,
  validateStructuredResult,
  validateStructuredJson,
  validEngineCheckFailure,
  MAX_ENGINE_CHECK_JSON_BYTES,
  validResolvedChecks,
  workCheckReferences,
  type ExecutionResolvedCheckV1,
  type ExecutionCheckResultV1,
  validResolvedLaunch,
  legacyResolvedLaunch,
  type ExecutionResolvedLaunchV1,
  type CoordinatorWakeV1,
  type ExecutionAssembledResultV1,
  type ExecutionUsageObservationV1,
  type ExecutionUsageBaselineV1,
  type RouteFitProposalV1,
  type WorkOutputDeclarationV1
} from './contracts.js';
import { LOOP_MAX_ROUNDS, LOOP_MIN_ROUNDS } from './loop-constants.js';

export type ExecutionState = 'READY' | 'STARTING' | 'RUNNING' | 'COMPLETED' | 'BLOCKED' | 'STOPPED' | 'FAILED';
/** States an execution never leaves. BLOCKED is not terminal: it can resume. */
export const TERMINAL_EXECUTION_STATES: ReadonlySet<ExecutionState> = new Set(['COMPLETED', 'STOPPED', 'FAILED']);
export function isTerminalExecutionState(state: ExecutionState): boolean {
  return TERMINAL_EXECUTION_STATES.has(state);
}
export type ExecutionWorkUnitState = 'PENDING' | 'READY' | 'CLAIMED' | 'BLOCKED' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
export type ExecutionCohortAuthority = { role: 'worker' | 'orchestrator'; slotId: string };
export type ExecutionLaunchKind = 'team';
/**
 * No-progress reclaim reasons keyed by name. Consumers reference a NAMED key
 * (`NO_PROGRESS_CLAIM_REASON.PROVEN_DEAD`) so reordering can't silently rewire
 * which reason a call site means — the positional-index coupling this replaced
 * was fragile. {@link NO_PROGRESS_CLAIM_REASONS} is the derived value list for
 * membership tests + projection (stable insertion order).
 */
export const NO_PROGRESS_CLAIM_REASON = {
  WALL_CLOCK: 'Work claim exceeded main-observable wall-clock limit',
  PROVEN_DEAD: 'Claim lease expired and assigned Team worker is proven dead',
  AGENT_DEAD: 'Claim reclaimed: worker shell/wrapper is alive but its inner agent is dead',
  SILENT: 'Claim lease expired with no worker output for a full lease window',
  STALLED: 'Claim reclaimed: worker alive but produced no output progress within the stall limit'
} as const;
export const NO_PROGRESS_CLAIM_REASONS = Object.values(NO_PROGRESS_CLAIM_REASON);
export type NoProgressReason = typeof NO_PROGRESS_CLAIM_REASON[keyof typeof NO_PROGRESS_CLAIM_REASON];

function isNoProgressReason(reason: string): reason is NoProgressReason {
  return (NO_PROGRESS_CLAIM_REASONS as readonly string[]).includes(reason);
}

/**
 * A no-op *guard* rejection from a background recovery mutation (kickoff reassign /
 * block, human escalation) — the requested transition simply does not apply
 * (not in the required state, below a threshold, no untried slot, duplicate,
 * already resolved/escalated). It is EXPECTED control flow the service caller
 * swallows, and is deliberately DISTINCT from a real persistence/write failure
 * (which is NOT this type and must surface). See `service.ts escalateKickoffFailures`.
 */
export class WorkUnitRecoveryGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkUnitRecoveryGuardError';
  }
}

/** Ordered steps of Zana's automatic recovery of a worker that stopped on an API error. */
export const WORKER_RECOVERY_STEPS = ['waiting', 'nudged', 'restarted', 'resumed', 'restart-failed', 'exhausted'] as const;
export type WorkerRecoveryStep = typeof WORKER_RECOVERY_STEPS[number];

const MAX_RECOVERY_KIND = 64;
const MAX_RECOVERY_TEXT = 500;
const MAX_RECOVERY_DETAIL = 300;
const MAX_RECOVERY_STEPS = 8;
/** Length of the last-error excerpt quoted in the blocker question. */
const MAX_BLOCKER_ERROR_EXCERPT = 300;

/** Steps at which Zana is still working through the ladder: the claim is held and the board shows it. */
const LIVE_RECOVERY_STEPS: ReadonlySet<WorkerRecoveryStep> = new Set(['waiting', 'nudged', 'restarted']);
/** Unfinished steps the blocker may close: the live ones plus a failed restart ('resumed' and 'exhausted' are finished). */
const BLOCKABLE_RECOVERY_STEPS: ReadonlySet<WorkerRecoveryStep> = new Set([...LIVE_RECOVERY_STEPS, 'restart-failed']);

/** Durable record of one claim's API-error recovery; only meaningful while it names the unit's current claim. */
export interface WorkerApiErrorRecovery {
  claimId: string;
  claimGeneration: number;
  slotId: string;
  executionAttempt: number;
  step: WorkerRecoveryStep;
  errorKind?: string;
  errorText?: string;
  startedAt: number;
  updatedAt: number;
  deadlineAt?: number;
  steps: Array<{ step: WorkerRecoveryStep; at: number; detail?: string }>;
}

export interface RecordWorkerRecoveryInput {
  workUnitId: string;
  claimId: string;
  claimGeneration: number;
  slotId: string;
  step: WorkerRecoveryStep;
  errorKind?: string;
  errorText?: string;
  deadlineAt?: number;
  detail?: string;
  severity: 'info' | 'warning';
  summary: string;
}

/** Steps at which a recovery is unfinished: a 'resumed' or 'exhausted' recovery must not be blocked as unrecovered. */
function isWorkerRecoveryActiveStep(step: WorkerRecoveryStep): boolean {
  return BLOCKABLE_RECOVERY_STEPS.has(step);
}

/** True while Zana is still recovering the unit's CURRENT claim (not a stale or finished attempt). */
export function isWorkerRecoveryActive(unit: ExecutionWorkUnit): boolean {
  const recovery = unit.apiErrorRecovery;
  return unit.state === 'CLAIMED' && recovery !== undefined && unit.claimId !== undefined
    && recovery.claimId === unit.claimId && recovery.claimGeneration === unit.claimGeneration
    && LIVE_RECOVERY_STEPS.has(recovery.step);
}

/** {@link isWorkerRecoveryActive} and before its deadline: past it nothing more will be tried, so ordinary reclaim applies. */
export function isWorkerRecoveryLive(unit: ExecutionWorkUnit, now: number): boolean {
  const deadlineAt = unit.apiErrorRecovery?.deadlineAt;
  return isWorkerRecoveryActive(unit) && deadlineAt !== undefined && now < deadlineAt;
}

/** Local HH:MM used in blocker text that tells a human when recovery was tried. */
export function formatRecoveryClock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function validWorkerApiErrorRecovery(value: unknown): value is WorkerApiErrorRecovery {
  if (!value || typeof value !== 'object') return false;
  const recovery = value as Partial<WorkerApiErrorRecovery>;
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  return validString(recovery.claimId) && validNonNegativeInteger(recovery.claimGeneration) && validString(recovery.slotId)
    && validNonNegativeInteger(recovery.executionAttempt)
    && (WORKER_RECOVERY_STEPS as readonly unknown[]).includes(recovery.step)
    && (recovery.errorKind === undefined || validString(recovery.errorKind) && recovery.errorKind.length <= MAX_RECOVERY_KIND)
    && (recovery.errorText === undefined || validString(recovery.errorText) && recovery.errorText.length <= MAX_RECOVERY_TEXT)
    && finite(recovery.startedAt) && finite(recovery.updatedAt) && (recovery.deadlineAt === undefined || finite(recovery.deadlineAt))
    && Array.isArray(recovery.steps) && recovery.steps.length <= MAX_RECOVERY_STEPS
    && recovery.steps.every((entry) => !!entry && (WORKER_RECOVERY_STEPS as readonly unknown[]).includes(entry.step)
      && finite(entry.at) && (entry.detail === undefined || validString(entry.detail) && entry.detail.length <= MAX_RECOVERY_DETAIL));
}

/** Backend-neutral label captured with a durable execution request. */
export interface ExecutionLaunchDisplayV1 {
  label: string;
}

export interface ExecutionWorkUnitInput {
  id: string;
  title: string;
  task: string;
  dependencies: string[];
  preferredRole?: string;
  files?: string[];
  verification?: string[];
  readOnly?: boolean;
  routing?: WorkUnitRoutingV1;
  output?: WorkOutputDeclarationV1;
  requires?: WorkUnitRequirementsV1;
  onFailure?: PortablePlanFailurePolicy;
  checks?: readonly string[];
  loop?: WorkUnitLoopV1;
}

/**
 * A bounded review loop on a review unit: while its verdict is CHANGES the engine
 * reopens `fixUnitId` and then the review, up to `max` rounds (#583).
 */
export interface WorkUnitLoopV1 {
  version: 1;
  fixUnitId: string;
  until: 'PASS';
  max: number;
}

/** The verdict a loop review unit reports through its typed output. */
export type WorkUnitLoopVerdict = 'PASS' | 'CHANGES';

/** Optional capabilities a work unit must have before the execution can launch. */
export interface WorkUnitRequirementsV1 {
  skills?: string[];
  mcpServers?: string[];
}

/** One path a claim wrote: worktree-relative POSIX path, hash of its content after the last write. */
export interface ClaimTouchedPath { path: string; hash: string; at: number }
export const MAX_CLAIM_TOUCHED_PATHS = 200;
const MAX_CLAIM_TOUCHED_PATH_LENGTH = 1_024;

function validClaimTouched(value: unknown): value is ClaimTouchedPath[] {
  return Array.isArray(value) && value.length <= MAX_CLAIM_TOUCHED_PATHS && value.every((entry) => !!entry && typeof entry === 'object'
    && typeof entry.path === 'string' && entry.path.length > 0 && entry.path.length <= MAX_CLAIM_TOUCHED_PATH_LENGTH
    && typeof entry.hash === 'string' && entry.hash.length > 0 && entry.hash.length <= 128
    && typeof entry.at === 'number' && Number.isFinite(entry.at));
}

function boundedStr(value: unknown, max: number): value is string { return typeof value === 'string' && value.length > 0 && value.length <= max; }
function strList(value: unknown, max: number): boolean {
  return Array.isArray(value) && value.length <= max && value.every((entry) => boundedStr(entry, MAX_CLAIM_TOUCHED_PATH_LENGTH));
}
function validUnitBaseline(value: unknown): value is UnitBaseline {
  if (!value || typeof value !== 'object') return false;
  const b = value as Partial<UnitBaseline>;
  return boundedStr(b.claimId, 128) && typeof b.at === 'number' && Number.isFinite(b.at) && typeof b.ok === 'boolean'
    && (b.head === undefined || boundedStr(b.head, 128)) && (b.truncated === undefined || typeof b.truncated === 'boolean')
    && (b.reason === undefined || boundedStr(b.reason, 200))
    && Array.isArray(b.dirty) && b.dirty.length <= MAX_BASELINE_PATHS
    && b.dirty.every((entry) => !!entry && boundedStr(entry.path, MAX_CLAIM_TOUCHED_PATH_LENGTH) && boundedStr(entry.hash, 128));
}
function validUnitCheckpoint(value: unknown): value is UnitCheckpoint {
  if (!value || typeof value !== 'object') return false;
  const c = value as Partial<UnitCheckpoint>;
  return typeof c.at === 'number' && Number.isFinite(c.at)
    && (c.state === 'saved' || c.state === 'restored' || c.state === 'partial' || c.state === 'pending' || c.state === 'unavailable')
    && (c.artifact === undefined || boundedStr(c.artifact, 512)) && validNonNegativeInteger(c.attempts)
    && strList(c.restored, MAX_CHECKPOINT_PATHS) && strList(c.deleted, MAX_CHECKPOINT_PATHS) && strList(c.preDirty, MAX_CHECKPOINT_PATHS)
    && strList(c.unattributed, MAX_CHECKPOINT_PATHS)
    && Array.isArray(c.skipped) && c.skipped.length <= MAX_CHECKPOINT_PATHS
    && c.skipped.every((entry) => !!entry && boundedStr(entry.path, MAX_CLAIM_TOUCHED_PATH_LENGTH) && boundedStr(entry.reason, 300))
    && (c.truncated === undefined || typeof c.truncated === 'boolean') && (c.reason === undefined || boundedStr(c.reason, 200));
}

export interface ExecutionWorkUnit extends ExecutionWorkUnitInput {
  /** Worktree state at the current claim's start (git HEAD + already-dirty paths); the checkpoint baseline. */
  baseline?: UnitBaseline;
  /** Per-unit checkpoint written when the unit COMPLETED or FAILED (see unit-checkpoints.ts). */
  checkpoint?: UnitCheckpoint;
  /** Set on a child created by a scope re-split: the parent, the blocker whose answer widened scope, and the added paths. */
  splitFrom?: { parentId: string; blockerId: string; files: string[]; at: number };
  /** Ids of children split off this unit. */
  splitChildren?: string[];
  state: ExecutionWorkUnitState;
  assignedSlotId?: string;
  /** Main-minted fence. Missing only on pre-Phase-04 persisted claims. */
  claimGeneration?: number;
  claimId?: string;
  claimedBy?: { slotId: string; sessionId?: string; routeId?: string };
  claimedAt?: number;
  leaseExpiresAt?: number;
  heartbeatAt?: number;
  /** Last main-observed OUTPUT progress (epoch ms): set at claim, advanced by
   *  byte-output lease renewal (and a worker turn heartbeat), NEVER by the
   *  agent-state lease renewal in `reconcileActive`. So while `leaseExpiresAt`
   *  answers "is the worker considered alive" (kept fresh by output OR agent
   *  state), `progressAt` answers "when did the worker last actually emit
   *  output" — the signal the stall ceiling (`maxClaimStallMs`) uses to reclaim
   *  a silent-but-'working' worker before the blunt wall-clock backstop. */
  progressAt?: number;
  turnCount?: number;
  /** Last completed-turn signal for the current claim (epoch ms): the worker's own `turnCount`
   *  heartbeat or its harness Stop hook. Never set by a file watcher or by output bytes. */
  lastTurnAt?: number;
  /** Files the CURRENT claim wrote, from the claim's own worker tool-call events (never a worktree
   *  watcher: sibling units share the worktree). Paths are worktree-relative; bounded by
   *  {@link MAX_CLAIM_TOUCHED_PATHS}. Kept after the claim ends (for checkpoints) and reset at the next claim. */
  touched?: ClaimTouchedPath[];
  /** Epoch ms until which the claim counts as "worker is producing output": set only by host-observed output
   *  (`renewWorkerLease` with `output`), never by agent-state renewal. A claim with a live output lease is
   *  exempt from the stall and wall-clock limits and is bounded by `maxClaimOutputOnlyMs` on `progressAt`. */
  outputLeaseExpiresAt?: number;
  /** Count of STALLED reclaims of this unit. The first returns it to READY; the next fails it as STALLED. */
  stallReclaims?: number;
  /** Same-seat recovery already spent for this unit in `executionAttempt` (single-capable-seat roles).
   *  `respawned: 'pending'` = the respawn was reserved (spent) before it ran and not yet settled; a crash or a failed settle leaves it spent, so a second respawn can never follow. */
  seatRecovery?: { executionAttempt: number; retried?: boolean; respawned?: 'pending' | 'ok' | 'failed' };
  /** True once a write was dropped because {@link MAX_CLAIM_TOUCHED_PATHS} was reached. */
  touchedTruncated?: boolean;
  /**
   * Count of successive claim reclaims where the worker NEVER reported a completed
   * turn (`turnCount` stayed 0) — the kickoff-churn signature. A bare interactive
   * worker (e.g. OpenCode) whose injected first-prompt never submits gets claimed,
   * echoes the paste, produces no turn, and is stall-reclaimed with `turnCount: 0`
   * every cycle; without a cap the engine re-dispatches it forever down the same
   * broken delivery path (live run 47823553). Incremented in {@link
   * reclaimExpiredClaims} for a never-turned unit, RESET to 0 the moment the worker
   * heartbeats a real turn (so a slow-but-eventually-working kickoff never
   * accumulates a false block). Deliberately survives `clearClaim` — it counts
   * ACROSS reclaims. At {@link KICKOFF_FAILURE_BLOCK_THRESHOLD} the unit is blocked
   * to a human ({@link blockKickoffFailure}) instead of silently re-dispatched.
   */
  kickoffFailures?: number;
  /** Bounded per-attempt no-progress evidence. A listed slot is excluded from
   * automatic redispatch until an explicit retry resets this unit. */
  noProgressSlots?: Array<{ slotId: string; executionAttempt: number; unitAttempt: number; claimGeneration: number; reason: NoProgressReason; reclaimedAt: number; /** ms the claim had made no progress when reclaimed */ idleMs?: number; /** the claim had reported a turn or changed a file */ turned?: boolean }>;
  /** Epoch ms when an enforced run first found every worker slot UNKNOWN for this READY unit. Cleared when any
   * candidate becomes known or the wait is escalated ({@link ALL_UNKNOWN_ESCALATE_MS}). */
  unknownSince?: number;
  /**
   * The exact claim an engine sweep reclaimed while the unit was still CLAIMED,
   * retained ONLY while the unit stays READY (still unclaimed). It authorizes a
   * late completion from that same worker — the sanctioned reclaim→finish race
   * where a worker was silent through a long tool phase, got reclaimed, and then
   * finished. It is cleared the instant anything newer supersedes it (a new claim
   * — even to the same slot, since slot ids are reused across worker restarts — a
   * retry, or a fresh-slot reassignment), so a stale worker can NEVER overwrite a
   * reassigned or re-claimed unit, nor resurrect a terminal one. See {@link
   * completeWork}. Runtime-only (stripped by {@link stripWorkUnitState}).
   */
  reclaimedClaim?: { slotId: string; claimId: string; claimGeneration: number };
  /** Zana's API-error recovery of this unit's worker; inactive once the claim changes ({@link isWorkerRecoveryActive}). */
  apiErrorRecovery?: WorkerApiErrorRecovery;
  attempt: number;
  failureCode?: ExecutionFailureCode;
  failure?: string;
  result?: string;
  structuredResult?: unknown;
  /** Trusted engine receipts for this successful work attempt, never worker-supplied. */
  passedChecks?: readonly string[];
  retryFeedback?: StructuredEnvelope;
  failureRetry?: { retries: number; iterations: number; identicalFailures: number; fingerprint: string; stopped?: 'max-retries' | 'max-iterations' | 'no-progress' | 'active-descendant' | 'exhausted-descendant' };
  repairDigests?: string[];
  /** Runtime only (excluded from plan identity): current review round of a loop unit, starting at 1. */
  loopRound?: number;
  /** Runtime only (excluded from plan identity): rounds granted by a Retry at the loop limit. */
  loopExtraRounds?: number;
  history: Array<{ action: 'claimed' | 'released' | 'retried' | 'blocked' | 'failed' | 'completed' | 'reopened'; slotId?: string; attempt: number; at: number; detail?: string }>;
}

/**
 * One engine auto-dispatch assignment (store side). The store transitions the
 * unit to CLAIMED and returns these so the service can resolve each `slotId` to
 * a live worker session and push the task text.
 */
export interface ExecutionDispatchAssignment {
  workUnitId: string;
  slotId: string;
  title: string;
  task: string;
  files?: string[];
  /** The unit's Verification steps, shown to the worker so it knows what to run before completing. */
  verification?: string[];
  claimId?: string;
  claimGeneration?: number;
  /** Heartbeat count already stored for this claim: non-zero only when a claim is redelivered after a restart. */
  turnCount?: number;
}

export interface ExecutionBlocker {
  id: string;
  workUnitId: string;
  slotId: string;
  question: string;
  options?: string[];
  /**
   * Who must answer this blocker. `'human'` (the default when absent) is the
   * legacy behavior: it wakes the coordinator AND appends a human inbox
   * question, and only the OWNER may answer it. `'coordinator'` is a self-heal
   * blocker — a worker asking the coordinator for a plan/spec decision it cannot
   * make itself; it wakes the coordinator WITHOUT a human inbox entry, and the
   * coordinator answers it via `execution.work.answer` (no owner involvement).
   */
  audience?: 'human' | 'coordinator';
  /**
   * Set when a stuck `'coordinator'` blocker is auto-escalated to a human: the
   * coordinator was given a chance to self-heal (its wake retries on every idle
   * edge) but the blocker sat unanswered past `COORDINATOR_BLOCKER_ESCALATE_MS`,
   * so the sweep flips `audience` → `'human'` and appends a human inbox entry.
   * Stamped once; its presence guards against re-escalating the same blocker.
   */
  escalatedAt?: number;
  /**
   * Engine-raised: no worker slot can ever take this step. Raised `'coordinator'`, then flipped to
   * `'human'` by the stale sweep. A reply is guidance only: it ends the step, never runs it on a
   * non-matching slot (see {@link resolveNoRouteBlocker}).
   */
  noRoute?: boolean;
  response?: string;
  resolved: boolean;
  createdAt: number;
  respondedAt?: number;
  resolvedAt?: number;
}

export type ExecutionDeliveryState = 'PENDING' | 'LEASED' | 'DELIVERED' | 'FAILED';

export interface ExecutionDeliveryRecord {
  id: string;
  clientRequestId: string;
  blockerId: string;
  workUnitId: string;
  slotId: string;
  payload: { text: string };
  state: ExecutionDeliveryState;
  attempt: number;
  manualRetryCount?: number;
  recipientPrincipalId?: string;
  recipientAuthorizationId?: string;
  leaseId?: string;
  leaseExpiresAt?: number;
  nextAttemptAt?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
  deliveredAt?: number;
}

export interface ExecutionNoticeIntent {
  key: string;
  blockerId: string;
  status: 'PENDING' | 'ACKNOWLEDGED';
  attempts: number;
  nextAttemptAt: number;
  inboxItemId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ExecutionRecord {
  id: string;
  callerPrincipalId: string;
  projectId: string;
  teamId: string;
  /** Generic launch identity. Team ids remain for current backend reconciliation. */
  launchKind?: ExecutionLaunchKind;
  launchDisplay?: ExecutionLaunchDisplayV1;
  jobTitle: string;
  summary?: string;
  requestDigest: string;
  launchRequestId: string;
  teamLaunchRequestId: string;
  request: ExecutionRequestSnapshotV1;
  resolvedLaunch: ExecutionResolvedLaunchV1;
  /** Owner-authored commands frozen by trusted admission; never projected to agents. */
  resolvedChecks?: ExecutionResolvedCheckV1[];
  /** Main-created shared checkout for this squad execution, if isolation applied. */
  squadWorktree?: SquadWorktreeRecord;
  /** Main-reviewed generated-worktree base frozen at claim until its checkout binds. */
  reviewedSquadWorktreeBase?: { path: string; branch: string; head: string };
  /** User completed retained-worktree handling without deleting its checkout. */
  squadWorktreeDisposition?: 'left';
  /** Terminal worktree effects completed for this exact terminal generation. */
  terminalWorktreeEffectsStateVersion?: number;
  attempt: number;
  /** Durable start of current launch attempt; resets before every retry launch. */
  attemptStartedAt: number;
  state: ExecutionState;
  stateVersion: number;
  lastEventSequence?: number;
  resolvedModels: ResolvedModelSnapshotV1[];
  /** Shadow-only routing evidence; legacy assignment remains authoritative. */
  routingDecisions?: RoutingDecisionV1[];
  /**
   * Gate result recorded at launch. Absent (every run started before hard requirements existed)
   * dispatches exactly as before; present with `hardRequirements` enables the one hard-requirement
   * predicate on every assignment path. Optional and never version-bumped so an older Zana still loads the record.
   */
  routingPolicy?: ExecutionRoutingPolicyV1;
  authorizationContext?: TeamLaunchAuthorizationContextV1;
  authorizationContextDigest?: string;
  /** Pinned at authorization. Recovery, resume and on-demand seats read only this. */
  resolvedTransport?: ResolvedSquadTransport;
  launchIntent?: ExecutionLaunchIntentV1;
  effectiveOwnerPrincipalIds?: string[];
  recoveryGeneration?: number;
  recoveryDeadlineAt?: number;
  /** Trusted-host capture only. Never contains a session token or transcript. */
  nativeRecoverySnapshots?: ExecutionNativeRecoverySnapshotV1[];
  /** Immutable trusted-host MCP catalogue attestation, keyed by execution slot. */
  automatedMcpCatalogueProvenance?: Record<string, ExecutionSlotMcpCatalogueProvenanceV1>;
  workUnits?: ExecutionWorkUnit[];
  blockers?: ExecutionBlocker[];
  deliveries?: ExecutionDeliveryRecord[];
  noticeIntents?: ExecutionNoticeIntent[];
  /** @deprecated No longer written; tolerated on persisted records and cleared on blocker resolution. */
  blockerGraceUntil?: number;
  /** When the one-time pre-stop warning for the current blocked wait was sent; cleared once no human blocker is open. */
  blockedWarnedAt?: number;
  /** Durable explanation for a terminal stop; never implies inbox delivery. */
  timeoutReason?: 'idle' | 'unresolved-blocker' | 'plan-correction-cancelled';
  /** Stable launch request reserved for one recovered successor. */
  successorLaunchRequestId?: string;
  successorExecutionId?: string;
  recoveryRequestId?: string;
  finalSummary?: string;
  /** Sanitized, bounded reason a run ended FAILED; absent on older records. */
  failureReason?: string;
  /** Coordinator respawns spent per worker slot (persisted so a host restart does not reset the cap). */
  workerRespawns?: Record<string, number>;
  /** Slots whose exhausted respawn cap has been recorded as an event (once each; value is always 1). */
  workerRespawnCapNoted?: Record<string, number>;
  /** Worker slots that failed to spawn at launch (sanitized, bounded); shown on the Squad board card. */
  failedWorkerSlots?: ExecutionFailedWorkerSlot[];
  assembledResult?: ExecutionAssembledResultV1;
  usageObservations?: ExecutionUsageObservationV1[];
  usageBaseline?: ExecutionUsageBaselineV1;
  resourceBlock?: { version: 1; kind: 'usage-budget' | 'telemetry-unavailable'; reason: string; blockedAt: number };
  routeFitProposal?: RouteFitProposalV1;
  telemetryGapCount?: number;
  /** Coordinator intentionally stopped taking routine turns after initial dispatch. */
  coordinatorState?: 'ACTIVE' | 'PARKED';
  coordinatorWakes?: CoordinatorWakeV1[];
  coordinatorWakeSequence?: number;
  coordinationMode?: import('@zana-ai/zcc-domain/product').TeamCoordinationMode;
  origin?: import('@zana-ai/zcc-domain/product').LaunchOrigin;
  /** Squad launch proposal this run was started from. Never part of the request digest. */
  proposal?: { id: string; proposerKind: 'pty' | 'thread'; proposerId: string; proposerTitle?: string };
  /**
   * Conversation that gets a `[Squad report]` when the run ends or needs a human: the agent
   * that owns it (`execution.start`) or the one that proposed it. Never part of the digest.
   */
  reportTo?: ExecutionReportTarget;
  /** `attempt` whose terminal report was already handled. */
  reportNoticeVersion?: number;
  /** Legacy terminal-report mark from before `reportNoticeVersion`. Read for every run; still written for proposal-backed runs so a downgrade does not type their report again. */
  proposalNoticeVersion?: number;
  /** Blockers already reported to `reportTo`, so a restart neither repeats nor drops one. Newest last, at most {@link MAX_REPORTED_BLOCKER_IDS}. */
  reportedBlockerIds?: string[];
  /**
   * Set at claim on a local Composer run (principal {@link LOCAL_COMPOSER_PRINCIPAL}, no report target) so its
   * terminal Inbox result can be marked reported durably. Absent on older records, which are never replayed.
   */
  localReport?: true;
  createdAt: number;
  updatedAt: number;
  /** User hid terminal history from board; durable evidence remains retained. */
  dismissedAt?: number;
}

export interface ExecutionReportTarget {
  kind: 'pty' | 'thread';
  id: string;
  title?: string;
  role: 'owner' | 'proposer';
}

/**
 * Where a run's reports go. Records written before `reportTo` existed report to their
 * proposer; a record with neither gets no report, as before.
 */
export function executionReportTarget(record: Pick<ExecutionRecord, 'reportTo' | 'proposal'>): ExecutionReportTarget | undefined {
  if (record.reportTo) return record.reportTo;
  const proposal = record.proposal;
  return proposal ? {
    kind: proposal.proposerKind, id: proposal.proposerId, role: 'proposer',
    ...(proposal.proposerTitle ? { title: proposal.proposerTitle } : {})
  } : undefined;
}

/** Principal of a run launched from the local Composer (no proposer, no `reportTo`). */
export const LOCAL_COMPOSER_PRINCIPAL = 'interactive:local';

/** A local Composer run whose terminal result is tracked by the durable reported mark. A plan-correction stop is not a result. */
export function isLocalReportRecord(record: Pick<ExecutionRecord, 'localReport' | 'reportTo' | 'proposal' | 'timeoutReason'>): boolean {
  return record.localReport === true && !executionReportTarget(record) && record.timeoutReason !== 'plan-correction-cancelled';
}

/** The attempt whose terminal report was handled, under either key. */
export function reportedAttempt(record: Pick<ExecutionRecord, 'reportNoticeVersion' | 'proposalNoticeVersion'>): number | undefined {
  return record.reportNoticeVersion ?? record.proposalNoticeVersion;
}

export type RetainedRecoveryMode = 'exact-native' | 'fresh-plan';

/** Per-slot identity needed by a future trusted host native-session restore. */
export interface ExecutionNativeRecoverySnapshotV1 {
  version: 1;
  attempt: number;
  slotId: string;
  role: 'worker' | 'orchestrator';
  personaId?: string;
  profileId?: string;
  profileVersion?: string;
  nativeConversationId: string;
  capturedAt: number;
  /**
   * Absent means a CLI snapshot. MODERN snapshots identify a provider-native
   * ACP session on a bound squad thread; no version bump (all fields optional).
   */
  transport?: 'CLI' | 'MODERN';
  /** MODERN only: squad binding/thread id. */
  threadId?: string;
  /** MODERN only: squad binding generation at capture (>= 1). */
  generation?: number;
  /** MODERN only: provider session id; equals nativeConversationId. */
  providerThreadId?: string;
  providerId?: string;
  environmentPath?: string;
  hostId?: string;
}

/** Trusted host's frozen automated MCP tool surface for one execution member. */
export interface ExecutionSlotMcpCatalogueProvenanceV1 {
  version: 1;
  role: 'worker' | 'orchestrator';
  capabilities: string[];
  tools: string[];
  digest: string;
}

export type ExecutionClaimInput = Omit<ExecutionRecord,
  'id' | 'resolvedLaunch' | 'teamLaunchRequestId' | 'attempt' | 'attemptStartedAt' | 'state' | 'stateVersion' | 'reportNoticeVersion' | 'proposalNoticeVersion' | 'reportedBlockerIds' | 'localReport' | 'createdAt' | 'updatedAt' | 'workUnits' | 'blockers' | 'automatedMcpCatalogueProvenance'
> & { workUnits?: ExecutionWorkUnitInput[]; resolveLaunchOptions?: () => ExecutionResolvedLaunchV1 | Promise<ExecutionResolvedLaunchV1>; resolveNamedChecks?: (launch: ExecutionResolvedLaunchV1) => Promise<ExecutionResolvedCheckV1[]> };

export interface ExecutionRequestSnapshotV1 {
  version: 1;
  launchKind?: ExecutionLaunchKind;
  launchDisplay?: ExecutionLaunchDisplayV1;
  slots: TeamLaunchAuthorizationInputSlot[];
  policy?: ExecutionPolicyV1;
  workflow?: SquadBundleWorkflowMetadataV1;
  resolvedModels: ResolvedModelSnapshotV1[];
  sourceBundle?: {
    contentRef: string;
    sources: Array<Omit<ExecutionSourceSnapshot, 'extractedText'>>;
  };
  objective?: string;
  /** Explicit execution API override. Undefined defers to project then Team defaults. */
  worktree?: boolean;
  onComplete?: 'leave' | 'merge' | 'delete';
  checks?: readonly string[];
    /** Opt-in terminal inbox notice for runs without an owner report target. */
    completionInboxNotice?: boolean;
    /** Trusted selector for an existing user-owned target; absent keeps the legacy generated-worktree flag. */
    target?: SquadExecutionTargetSelector;
}

/** Minimal durable identity for one shared squad checkout. */
export interface SquadWorktreeRecord {
  path: string;
  branch: string;
  baseBranch?: string;
  /**
   * Lifecycle owner. Absent on records written before selectors existed: only the
   * generated-worktree path wrote those, so absent is read as `managed`.
   */
  ownership?: SquadWorktreeOwnership;
  /** Selector kind that resolved a user-owned target. */
  targetKind?: SquadExecutionTargetSelector['kind'];
}

/** A user-owned target is never deleted, merged, branched, cleaned, reset, or force-deleted. */
export function isUserOwnedSquadWorktree(worktree: SquadWorktreeRecord | undefined): boolean {
  return worktree?.ownership === 'user';
}

export interface ExecutionPolicyV1 extends NonNullable<TeamLaunchRequestInput['policy']> {
  maxTurnsPerClaim?: number;
  maxClaimWallClockMs?: number;
  /** Reclaim a CLAIMED unit whose worker is alive/non-restful but has produced no
   *  OUTPUT progress (see {@link ExecutionWorkUnit.progressAt}) for this long —
   *  a tighter, progress-aware ceiling than the blunt {@link maxClaimWallClockMs}
   *  wall-clock backstop. Reclaimed only from a lease already expired (a streaming
   *  worker keeps its lease fresh and never reaches this branch). */
  maxClaimStallMs?: number;
  /** Only clock for a claim whose worker is still producing output (its lease is live from output):
   *  reclaim it when it has sent no turn heartbeat and changed no file (`progressAt`) for this long.
   *  Such a claim is exempt from {@link maxClaimStallMs} and {@link maxClaimWallClockMs}. A claim with
   *  no recent output keeps those two. Default 30 min for durable modes. */
  maxClaimOutputOnlyMs?: number;
  /** Maximum continuous wait on an open human blocker before the run is stopped; 0 = the 24 h maximum, absent = default (see effectiveBlockedWaitMs). */
  blockedWaitMs?: number;
  usageBudget?: { maxTokens?: number; maxUsd?: number };
}

/** Durable, non-capability launch boundary for crash diagnosis and reconciliation. */
export interface ExecutionLaunchIntentV1 {
  version: 1;
  authorizationContextDigest: string;
  slots: Array<{ slotId: string; personaId: string; initialTaskDigest: string; automatedSkillIds?: string[] }>;
  preparedAt: number;
}

export interface ResolvedModelSnapshotV1 {
  slotId: string;
  personaId?: string;
  label?: string;
  /** Effective routing tags from the slot, or its persona when the slot has none. */
  roles?: string[];
  provider: string;
  /** Undefined only when a native role owns its model and no model is exposed. */
  model?: string;
  reasoning?: string;
  level?: import('@zana-ai/zcc-domain/harness-adapter').ModelLevel;
  roleOwnedModel?: boolean;
  capabilities?: string[];
  modalities?: string[];
  maxContextBytes?: number;
  health?: 'available' | 'unavailable' | 'unknown';
  observedAt?: number;
  maxAgeMs?: number;
  /** Resolved persona skill allowlist for the slot; undefined = unrestricted (reaches every skill). */
  skillAllowlist?: string[];
  /**
   * Effective persona MCP allowlist for the slot (includes the always-allowed server); undefined =
   * unrestricted. Set only when the slot's harness enforces it: `supportsMcp: false` harnesses ignore it (D7).
   */
  mcpServers?: string[];
}

export interface ExecutionRoutingPolicyV1 {
  version: 1;
  /** Role, tag, skill, MCP and `Not same worker as` failures are never fallback-eligible. */
  hardRequirements: boolean;
  /** Team or global enforcement was requested at launch (level and capacity checks; also keeps route facts refreshed). */
  requested?: boolean;
  /** Level and capacity checks are enforced for the run. Absent on a policy recorded without the gate's per-requirement flags. */
  levelEnforced?: boolean;
  /** Worker slots whose model level was unknown at launch: only their level check is skipped. */
  degradedSlots?: { slotId: string; why: 'level-unknown' }[];
}

export interface RoutingDecisionV1 {
  workUnitId: string;
  attempt: number;
  policyVersion: 1;
  observedStateVersion: number;
  pricingCatalogId: string;
  pricingCatalogVersion: number;
  recommendedSlotId?: string;
  candidates: Array<{ slotId: string; status: 'PASS' | 'FAIL' | 'UNKNOWN'; reasons: string[]; estimatedInputUsd?: number }>;
  /** The slot dispatch actually claimed this unit on, with the ranking facts that put it first. */
  chosenSlotId?: string;
  chosenReason?: string;
}

export interface ExecutionEvent {
  id: string;
  executionId: string;
  attempt: number;
  sequence: number;
  state: ExecutionState;
  stateVersion?: number;
  kind?: 'reservation' | 'transition' | 'command' | 'event';
  fromState?: ExecutionState;
  toState?: ExecutionState;
  slotId?: string;
  producerRole?: 'worker' | 'orchestrator';
  eventType?: 'progress' | 'blocker' | 'failure' | 'outcome';
  attention?: boolean;
  progress?: { completed: number; total: number };
  references?: Array<{ label: string; uri: string }>;
  detail?: string;
  blocker?: { question: string; options?: string[] };
  severity: 'info' | 'warning' | 'error';
  summary: string;
  createdAt: number;
}

interface ExecutionStateFile {
  version: 1;
  revision: number;
  records: ExecutionRecord[];
  events: ExecutionEvent[];
}

export interface ExecutionStoreOptions {
  filePath: string;
  database?: ExecutionDatabase;
  /** New records use JSON only during an explicit rollout override. */
  createInJson?: boolean;
  now?: () => number;
  id?: () => string;
  maxRecords?: number;
  maxEvents?: number;
  maxEventsPerExecution?: number;
  maxUsageObservationsPerExecution?: number;
  /** Claim lease TTL; defaults to {@link WORK_CLAIM_LEASE_MS}. Injectable so an E2E can drive
   * the real reclaim/backstop path in seconds instead of the 90s production lease. */
  workClaimLeaseMs?: number;
}

export interface ActiveClaimCursor {
  updatedAt: number;
  id: string;
}

export interface ActiveClaimPage {
  records: ExecutionRecord[];
  next?: ActiveClaimCursor;
}

export interface ReclaimExpiredClaimInput {
  /** Optional evidence appended to the `released` history entry (e.g. a worker-reported no-start failure). */
  detail?: string;
  workUnitId: string;
  claimId: string;
  claimGeneration: number;
  reason: string;
  /** Bypass the lease-expiry floor. The wall-clock backstop (`maxClaimWallClockMs`)
   * is a state-agnostic ceiling that MUST be able to reclaim even a claim whose
   * lease is still fresh — otherwise a worker that emits output forever (renewing
   * its lease via {@link renewWorkerLease}) but never completes could never be
   * reclaimed. Lease-expiry and proven-dead reclaims leave this unset (their lease
   * is already expired, so the floor passes anyway). */
  force?: boolean;
}

const MAX_RECORDS = 2_000;
const MAX_EVENTS = 10_000;
const MAX_EVENTS_PER_EXECUTION = 500;
export const EXECUTION_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
export const EXECUTION_RECOVERY_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
const MAX_STRING = 2_048;
// A work unit's `task` carries the full executable-step Work body, so it is
// bounded far above MAX_STRING. MUST match MAX_WORK_UNIT_TASK_LEN in the
// preflight normalizer (normalizeExecutionPlan) — a smaller cap here rejects a
// legitimately-large provided plan at persist ("invalid execution state before
// persistence") that the normalizer already accepted.
const MAX_WORK_UNIT_TASK = 16_384;
const MAX_FINAL_SUMMARY = 64 * 1024;
const MAX_FAILURE_REASON = 2048;
/** Default and hard ceiling for coordinator respawns of one worker slot. */
export const DEFAULT_WORKER_RESPAWN_CAP = 2;
const MAX_WORKER_RESPAWN_SLOTS = 100;

function validWorkerRespawns(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length <= MAX_WORKER_RESPAWN_SLOTS
    && entries.every(([slot, count]) => slot.length > 0 && slot.length <= 120 && Number.isInteger(count) && (count as number) >= 0 && (count as number) <= 100);
}

export type WorkerRespawnReservation =
  | { ok: true; count: number; cap: number }
  | { ok: false; reason: 'unknown-slot' | 'orchestrator-slot' | 'not-running' | 'cap'; count?: number; cap?: number };

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const WINDOWS_ABS_PATH = /(?<![\w])[A-Za-z]:[\\/](?:[^\s\\/'"`<>|]+[\\/])*([^\s\\/'"`<>|]+)/g;
const POSIX_ABS_PATH = /(?<![\w:.\/~-])\/(?:[^\s\/'"`<>|]+\/)*([^\s\/'"`<>|]+)/g;

/**
 * Makes error text safe to store and show to agents, the CLI and peers: control characters become
 * spaces, absolute paths shrink to their basename, and the result is capped at `max` characters.
 */
export function boundReason(text: string, max = MAX_FAILURE_REASON): string {
  const cleaned = String(text ?? '')
    .replace(CONTROL_CHARS, ' ')
    .replace(WINDOWS_ABS_PATH, '$1')
    .replace(POSIX_ABS_PATH, '$1')
    .trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, Math.max(0, max - 1))}…`;
}
export const SLOT_REASON_MAX = 500;
export const MAX_REPORTED_FAILED_SLOTS = 20;
export interface ExecutionFailedWorkerSlot { slotId: string; reason: string }

/** Sanitizes launch-reported failed slots into the bounded retained shape. */
export function boundFailedWorkerSlots(slots: readonly unknown[]): ExecutionFailedWorkerSlot[] {
  return slots.slice(0, MAX_REPORTED_FAILED_SLOTS).map((slot) => {
    const value = slot && typeof slot === 'object' ? slot as { slotId?: unknown; reason?: unknown } : {};
    return {
      slotId: (typeof value.slotId === 'string' ? boundReason(value.slotId, 120) : '') || 'unknown slot',
      reason: (typeof value.reason === 'string' ? boundReason(value.reason, SLOT_REASON_MAX) : '') || 'unknown reason'
    };
  });
}
function validFailedWorkerSlots(value: unknown): boolean {
  return Array.isArray(value) && value.length <= MAX_REPORTED_FAILED_SLOTS && value.every((slot) =>
    !!slot && typeof slot === 'object' && typeof slot.slotId === 'string' && slot.slotId.length > 0 && slot.slotId.length <= 120
    && typeof slot.reason === 'string' && slot.reason.length > 0 && slot.reason.length <= SLOT_REASON_MAX);
}

/** Bounded, sanitized one-line list of failed launch slots (`slot: reason; ...`), at most 2048 characters. */
export function formatFailedSlots(slots: readonly unknown[], fallback = 'One or more Team slots failed to launch'): string {
  const listed = slots.slice(0, MAX_REPORTED_FAILED_SLOTS).map((slot) => {
    const value = slot && typeof slot === 'object' ? slot as { slotId?: unknown; reason?: unknown } : {};
    const slotId = typeof value.slotId === 'string' && value.slotId ? boundReason(value.slotId, 120) : 'unknown slot';
    const reason = typeof value.reason === 'string' && value.reason ? boundReason(value.reason, SLOT_REASON_MAX) : 'unknown reason';
    return `${slotId}: ${reason}`;
  });
  if (slots.length > listed.length) listed.push(`and ${slots.length - listed.length} more`);
  return boundReason(listed.join('; ') || fallback);
}
const MAX_WORK_UNITS = 100;
export const MAX_REPORTED_BLOCKER_IDS = 100;
const MAX_UNIT_LIST = 100;
const MAX_DELIVERIES_PER_EXECUTION = 128;
const MAX_COORDINATOR_WAKES = 100;
const MAX_AUTOMATED_MCP_CATALOGUE_SLOTS = 100;
const MAX_AUTOMATED_MCP_CATALOGUE_TOOLS = 32;
export const MAX_USAGE_OBSERVATIONS_PER_EXECUTION = 1_000;
export const MAX_ROUTING_DECISIONS_PER_EXECUTION = 256;
const MAX_DELIVERY_TEXT_BYTES = 16 * 1024;
const MAX_DELIVERY_ERROR_BYTES = 1024;
export const MAX_DELIVERY_ATTEMPTS = 8;
/**
 * How many times a work unit may be reclaimed while its worker never once
 * reported a completed turn (see {@link ExecutionWorkUnit.kickoffFailures})
 * before {@link blockKickoffFailure} blocks it to a human instead of the engine
 * re-dispatching it forever. Each reclaim of a never-turned unit means a FULL
 * output-stall window (`maxClaimStallMs`, ~10 min) of total silence, so this is
 * already strong evidence of a broken kickoff, not a slow-but-working first turn
 * (which streams output, keeps its lease fresh, and is never stall-reclaimed).
 * Three confirmations before surfacing balances fast recovery against a false
 * block of a genuinely slow worker.
 */
export const KICKOFF_FAILURE_BLOCK_THRESHOLD = 3;
/**
 * STALLED reclaims a unit may take back to READY before the next one fails it as STALLED. Combined caps per
 * unit and execution attempt (document here, enforced in three places): one STALLED READY-retry (this),
 * `kickoffFailures` < {@link KICKOFF_FAILURE_BLOCK_THRESHOLD} for never-turned claims, and one same-seat
 * retry plus one respawn for a role with a single capable seat (`seatRecovery`).
 */
export const STALLED_RECLAIM_RETRIES = 1;
/** Bounded wait before an enforced run whose candidate slots are all UNKNOWN is escalated as a no-route blocker. */
export const ALL_UNKNOWN_ESCALATE_MS = 2 * 60_000;
const DELIVERY_LEASE_MS = 60_000;
// Claim lease TTL. The host renews this from the worker's PTY output activity
// (Part B), so a streaming worker never hits it — only a SILENT worker does. A
// real worker is legitimately silent for minutes during a long tool call (build,
// tests, large read) or a long single turn, so 90s was far too tight and drove a
// dispatch↔reclaim churn that discarded near-finished work. 5 min gives real work
// room while still detecting a genuinely dead/hung worker within a bounded window
// (the wall-clock ceiling remains the backstop for a streams-forever worker).
export const WORK_CLAIM_LEASE_MS = 300_000;
export const HEARTBEAT_PERSIST_REMAINING_MS = 30_000;

function assertClaimFence(unit: ExecutionWorkUnit, claim?: { claimId: string; claimGeneration: number }, required = false): void {
  if (!unit.claimId || !required && !claim) return;
  if (!claim || unit.claimId !== claim.claimId || unit.claimGeneration !== claim.claimGeneration) throw new Error('stale work claim');
}
const DELIVERED_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const storeQueue = createSerializedTransactionQueue();
const terminalStates = TERMINAL_EXECUTION_STATES;
const failureCodes = new Set<ExecutionFailureCode>(EXECUTION_FAILURE_CODES);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_STRING) throw new Error(`invalid execution ${label}`);
  return value;
}

function isState(value: unknown): value is ExecutionState {
  return value === 'READY' || value === 'STARTING' || value === 'RUNNING' || value === 'COMPLETED'
    || value === 'BLOCKED' || value === 'STOPPED' || value === 'FAILED';
}

function validNoticeIntent(intent: unknown): intent is ExecutionNoticeIntent {
  if (!intent || typeof intent !== 'object') return false;
  const value = intent as Partial<ExecutionNoticeIntent>;
  return validString(value.key) && validString(value.blockerId)
    && (value.status === 'PENDING' || value.status === 'ACKNOWLEDGED')
    && validNonNegativeInteger(value.attempts)
    && typeof value.nextAttemptAt === 'number' && Number.isFinite(value.nextAttemptAt)
    && (value.inboxItemId === undefined || validString(value.inboxItemId))
    && typeof value.createdAt === 'number' && typeof value.updatedAt === 'number';
}

function validSquadWorktree(value: unknown): value is SquadWorktreeRecord {
  if (!value || typeof value !== 'object') return false;
  const worktree = value as Partial<SquadWorktreeRecord>;
  return hasOnlyKeys(value as Record<string, unknown>, ['path', 'branch', 'baseBranch', 'ownership', 'targetKind'])
    && validString(worktree.path) && worktree.path.trim().length > 0
    && validString(worktree.branch) && worktree.branch.trim().length > 0
    && (worktree.baseBranch === undefined || validString(worktree.baseBranch) && worktree.baseBranch.trim().length > 0)
    && (worktree.ownership === undefined || worktree.ownership === 'managed' || worktree.ownership === 'user')
    && (worktree.ownership === 'user'
      ? worktree.targetKind === 'project-root' || worktree.targetKind === 'worktree'
      : worktree.targetKind === undefined);
}

function validReviewedSquadWorktreeBase(value: unknown): value is NonNullable<ExecutionRecord['reviewedSquadWorktreeBase']> {
  if (!value || typeof value !== 'object') return false;
  const base = value as Partial<NonNullable<ExecutionRecord['reviewedSquadWorktreeBase']>>;
  return hasOnlyKeys(value as Record<string, unknown>, ['path', 'branch', 'head'])
    && validString(base.path) && validString(base.branch) && validString(base.head);
}

function validRecord(value: unknown): value is ExecutionRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<ExecutionRecord>;
  return validString(record.id) && validString(record.callerPrincipalId)
    && validString(record.projectId) && validString(record.teamId)
    && validString(record.jobTitle) && validString(record.requestDigest)
    && (record.launchKind === undefined || record.launchKind === 'team')
    && (record.launchDisplay === undefined || validLaunchDisplay(record.launchDisplay))
    && validString(record.launchRequestId) && validString(record.teamLaunchRequestId) && validRequestSnapshot(record.request)
    && validResolvedLaunch(record.resolvedLaunch)
    && (record.resolvedChecks === undefined || validResolvedChecks(record.resolvedChecks))
    && (record.summary === undefined || validString(record.summary)) && Number.isInteger(record.attempt)
    && typeof record.attemptStartedAt === 'number' && Number.isFinite(record.attemptStartedAt)
    && isState(record.state) && Number.isInteger(record.stateVersion)
    && (record.lastEventSequence === undefined || Number.isInteger(record.lastEventSequence) && record.lastEventSequence >= 0)
    && Array.isArray(record.resolvedModels) && record.resolvedModels.every(validModelSnapshot)
    && (record.routingPolicy === undefined || (!!record.routingPolicy && typeof record.routingPolicy === 'object' && record.routingPolicy.version === 1 && typeof record.routingPolicy.hardRequirements === 'boolean' && validRoutingPolicyExtras(record.routingPolicy)))
    && (record.routingDecisions === undefined || Array.isArray(record.routingDecisions) && record.routingDecisions.length <= MAX_ROUTING_DECISIONS_PER_EXECUTION && record.routingDecisions.every(validRoutingDecision))
    && (record.authorizationContext === undefined || validAuthorizationContext(record.authorizationContext))
    && (record.authorizationContextDigest === undefined || validString(record.authorizationContextDigest))
    && (record.resolvedTransport === undefined || validResolvedTransport(record.resolvedTransport))
    && (record.launchIntent === undefined || validLaunchIntent(record.launchIntent))
    && (record.squadWorktree === undefined || validSquadWorktree(record.squadWorktree))
    && (record.reviewedSquadWorktreeBase === undefined || validReviewedSquadWorktreeBase(record.reviewedSquadWorktreeBase))
    && (record.effectiveOwnerPrincipalIds === undefined || Array.isArray(record.effectiveOwnerPrincipalIds) && record.effectiveOwnerPrincipalIds.every(validString))
    && (record.recoveryGeneration === undefined || Number.isInteger(record.recoveryGeneration) && record.recoveryGeneration >= 0)
    && (record.recoveryDeadlineAt === undefined || typeof record.recoveryDeadlineAt === 'number' && Number.isFinite(record.recoveryDeadlineAt))
    && (record.terminalWorktreeEffectsStateVersion === undefined || validNonNegativeInteger(record.terminalWorktreeEffectsStateVersion))
    && (record.nativeRecoverySnapshots === undefined || Array.isArray(record.nativeRecoverySnapshots) && record.nativeRecoverySnapshots.length <= 100 && record.nativeRecoverySnapshots.every(validNativeRecoverySnapshot))
    && (record.automatedMcpCatalogueProvenance === undefined || validAutomatedMcpCatalogueProvenanceMap(record.automatedMcpCatalogueProvenance))
    && (record.workUnits === undefined || Array.isArray(record.workUnits) && record.workUnits.length <= MAX_WORK_UNITS && record.workUnits.every(validWorkUnit))
    && (record.blockers === undefined || Array.isArray(record.blockers) && record.blockers.length <= MAX_WORK_UNITS && record.blockers.every(validExecutionBlocker))
    && (record.deliveries === undefined || Array.isArray(record.deliveries) && record.deliveries.length <= MAX_DELIVERIES_PER_EXECUTION && record.deliveries.every(validExecutionDelivery))
    && (record.noticeIntents === undefined || Array.isArray(record.noticeIntents) && record.noticeIntents.length <= MAX_WORK_UNITS && record.noticeIntents.every(validNoticeIntent))
    && (record.blockerGraceUntil === undefined || typeof record.blockerGraceUntil === 'number' && Number.isFinite(record.blockerGraceUntil))
    && (record.blockedWarnedAt === undefined || typeof record.blockedWarnedAt === 'number' && Number.isFinite(record.blockedWarnedAt))
    && (record.timeoutReason === undefined || record.timeoutReason === 'idle' || record.timeoutReason === 'unresolved-blocker' || record.timeoutReason === 'plan-correction-cancelled')
    && (record.successorLaunchRequestId === undefined || validString(record.successorLaunchRequestId))
    && (record.successorExecutionId === undefined || validString(record.successorExecutionId))
    && (record.recoveryRequestId === undefined || validString(record.recoveryRequestId))
    && (record.finalSummary === undefined || typeof record.finalSummary === 'string' && record.finalSummary.length > 0 && record.finalSummary.length <= MAX_FINAL_SUMMARY)
    && (record.failureReason === undefined || typeof record.failureReason === 'string' && record.failureReason.length > 0 && record.failureReason.length <= MAX_FAILURE_REASON)
    && (record.workerRespawns === undefined || validWorkerRespawns(record.workerRespawns))
    && (record.workerRespawnCapNoted === undefined || validWorkerRespawns(record.workerRespawnCapNoted))
    && (record.failedWorkerSlots === undefined || validFailedWorkerSlots(record.failedWorkerSlots))
    && (record.assembledResult === undefined || validAssembledResult(record.assembledResult))
    && (record.usageObservations === undefined || Array.isArray(record.usageObservations) && record.usageObservations.length <= MAX_USAGE_OBSERVATIONS_PER_EXECUTION && record.usageObservations.every(validUsageObservation))
    && (record.usageBaseline === undefined || validUsageRollup(record.usageBaseline))
    && (record.resourceBlock === undefined || validResourceBlock(record.resourceBlock))
    && (record.routeFitProposal === undefined || validRouteFitProposal(record.routeFitProposal))
    && (record.telemetryGapCount === undefined || validNonNegativeInteger(record.telemetryGapCount))
    && (record.coordinatorState === undefined || record.coordinatorState === 'ACTIVE' || record.coordinatorState === 'PARKED')
    && (record.coordinatorWakes === undefined || Array.isArray(record.coordinatorWakes) && record.coordinatorWakes.length <= MAX_COORDINATOR_WAKES && record.coordinatorWakes.every(validCoordinatorWake))
    && (record.coordinatorWakeSequence === undefined || Number.isInteger(record.coordinatorWakeSequence) && record.coordinatorWakeSequence >= 0)
    && (record.coordinationMode === undefined || record.coordinationMode === 'interactive-team' || record.coordinationMode === 'autonomous-team' || record.coordinationMode === 'job-team' || record.coordinationMode === 'structured' || record.coordinationMode === 'freeform')
    && (record.origin === undefined || record.origin === 'explicit' || record.origin === 'scheduled' || record.origin === 'goal')
    && (record.proposal === undefined || validProposal(record.proposal))
    && (record.reportTo === undefined || validReportTarget(record.reportTo))
    && (record.reportNoticeVersion === undefined || validNonNegativeInteger(record.reportNoticeVersion))
    && (record.localReport === undefined || record.localReport === true)
    && (record.proposalNoticeVersion === undefined || validNonNegativeInteger(record.proposalNoticeVersion))
    && (record.reportedBlockerIds === undefined || Array.isArray(record.reportedBlockerIds) && record.reportedBlockerIds.length <= MAX_REPORTED_BLOCKER_IDS && record.reportedBlockerIds.every(validString))
    && typeof record.createdAt === 'number' && typeof record.updatedAt === 'number'
    && (record.dismissedAt === undefined || typeof record.dismissedAt === 'number');
}

function validNativeRecoverySnapshot(value: unknown): value is ExecutionNativeRecoverySnapshotV1 {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Partial<ExecutionNativeRecoverySnapshotV1>;
  return snapshot.version === 1 && typeof snapshot.attempt === 'number' && validNonNegativeInteger(snapshot.attempt) && snapshot.attempt >= 1
    && validString(snapshot.slotId) && (snapshot.role === 'worker' || snapshot.role === 'orchestrator')
    && (snapshot.personaId === undefined || validString(snapshot.personaId))
    && (snapshot.profileId === undefined || validString(snapshot.profileId))
    && (snapshot.profileVersion === undefined || validString(snapshot.profileVersion))
    && (snapshot.personaId !== undefined || snapshot.profileId !== undefined)
    && validString(snapshot.nativeConversationId)
    && typeof snapshot.capturedAt === 'number' && Number.isFinite(snapshot.capturedAt)
    && validNativeRecoveryTransportFields(snapshot);
}

function validNativeRecoveryTransportFields(snapshot: Partial<ExecutionNativeRecoverySnapshotV1>): boolean {
  if (snapshot.transport !== undefined && snapshot.transport !== 'CLI' && snapshot.transport !== 'MODERN') return false;
  if (snapshot.providerId !== undefined && !validString(snapshot.providerId)) return false;
  if (snapshot.environmentPath !== undefined && !validString(snapshot.environmentPath)) return false;
  if (snapshot.hostId !== undefined && !validString(snapshot.hostId)) return false;
  if (snapshot.threadId !== undefined && !validString(snapshot.threadId)) return false;
  if (snapshot.providerThreadId !== undefined && !validString(snapshot.providerThreadId)) return false;
  if (snapshot.generation !== undefined && !(Number.isSafeInteger(snapshot.generation) && snapshot.generation >= 1)) return false;
  if (snapshot.transport !== 'MODERN') {
    // A CLI snapshot must not carry Modern identity (it would be unfenced).
    return snapshot.threadId === undefined && snapshot.generation === undefined && snapshot.providerThreadId === undefined;
  }
  return validString(snapshot.threadId) && snapshot.generation !== undefined && validString(snapshot.providerThreadId)
    && snapshot.providerThreadId === snapshot.nativeConversationId;
}

function validAutomatedMcpCatalogueProvenanceMap(value: unknown): value is Record<string, ExecutionSlotMcpCatalogueProvenanceV1> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= MAX_AUTOMATED_MCP_CATALOGUE_SLOTS
    && entries.every(([slotId, provenance]) => validString(slotId) && validAutomatedMcpCatalogueProvenance(provenance));
}

function validAutomatedMcpCatalogueProvenance(value: unknown): value is ExecutionSlotMcpCatalogueProvenanceV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const provenance = value as Partial<ExecutionSlotMcpCatalogueProvenanceV1>;
  return hasOnlyKeys(value as Record<string, unknown>, ['version', 'role', 'capabilities', 'tools', 'digest'])
    && provenance.version === 1 && (provenance.role === 'worker' || provenance.role === 'orchestrator')
    && Array.isArray(provenance.capabilities) && provenance.capabilities.length <= MAX_AUTOMATED_MCP_CATALOGUE_TOOLS
    && provenance.capabilities.every(validString)
    && Array.isArray(provenance.tools) && provenance.tools.length <= MAX_AUTOMATED_MCP_CATALOGUE_TOOLS
    && provenance.tools.every(validString) && validSha256Hex(provenance.digest);
}

function equalAutomatedMcpCatalogueProvenance(
  left: ExecutionSlotMcpCatalogueProvenanceV1,
  right: ExecutionSlotMcpCatalogueProvenanceV1
): boolean {
  return left.version === right.version
    && left.role === right.role
    && left.digest === right.digest
    && left.capabilities.length === right.capabilities.length
    && left.capabilities.every((capability, index) => capability === right.capabilities[index])
    && left.tools.length === right.tools.length
    && left.tools.every((tool, index) => tool === right.tools[index]);
}

function validSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function validWorkUnit(value: unknown): value is ExecutionWorkUnit {
  if (!value || typeof value !== 'object') return false;
  const unit = value as Partial<ExecutionWorkUnit>;
  return validString(unit.id) && validString(unit.title)
    && typeof unit.task === 'string' && unit.task.length > 0 && unit.task.length <= MAX_WORK_UNIT_TASK
    && Array.isArray(unit.dependencies) && unit.dependencies.length <= MAX_UNIT_LIST && unit.dependencies.every(validString)
    && (unit.preferredRole === undefined || validString(unit.preferredRole))
    && (unit.files === undefined || Array.isArray(unit.files) && unit.files.length <= MAX_UNIT_LIST && unit.files.every(validString))
    && (unit.verification === undefined || Array.isArray(unit.verification) && unit.verification.length <= MAX_UNIT_LIST && unit.verification.every(validString))
    && (unit.readOnly === undefined || typeof unit.readOnly === 'boolean')
    && (unit.routing === undefined || validRouting(unit.routing))
    && (unit.output === undefined || validOutputDeclaration(unit.output))
    && (unit.requires === undefined || validWorkUnitRequirements(unit.requires))
    && (unit.loop === undefined || validWorkUnitLoop(unit.loop))
    && (unit.loopRound === undefined || Number.isInteger(unit.loopRound) && unit.loopRound >= 1)
    && (unit.loopExtraRounds === undefined || validNonNegativeInteger(unit.loopExtraRounds))
    && (unit.state === 'PENDING' || unit.state === 'READY' || unit.state === 'CLAIMED' || unit.state === 'BLOCKED' || unit.state === 'COMPLETED' || unit.state === 'FAILED' || unit.state === 'SKIPPED')
    && (unit.assignedSlotId === undefined || validString(unit.assignedSlotId)) && Number.isInteger(unit.attempt) && (unit.attempt ?? -1) >= 0
    && (unit.claimGeneration === undefined || validNonNegativeInteger(unit.claimGeneration))
    && (unit.claimId === undefined || validString(unit.claimId))
    && (unit.claimedBy === undefined || !!unit.claimedBy && validString(unit.claimedBy.slotId)
      && (unit.claimedBy.sessionId === undefined || validString(unit.claimedBy.sessionId))
      && (unit.claimedBy.routeId === undefined || validString(unit.claimedBy.routeId)))
    && (unit.claimedAt === undefined || typeof unit.claimedAt === 'number' && Number.isFinite(unit.claimedAt))
    && (unit.leaseExpiresAt === undefined || typeof unit.leaseExpiresAt === 'number' && Number.isFinite(unit.leaseExpiresAt))
    && (unit.heartbeatAt === undefined || typeof unit.heartbeatAt === 'number' && Number.isFinite(unit.heartbeatAt))
    && (unit.progressAt === undefined || typeof unit.progressAt === 'number' && Number.isFinite(unit.progressAt))
    && (unit.turnCount === undefined || validNonNegativeInteger(unit.turnCount))
    && (unit.lastTurnAt === undefined || typeof unit.lastTurnAt === 'number' && Number.isFinite(unit.lastTurnAt))
    && (unit.touched === undefined || validClaimTouched(unit.touched))
    && (unit.outputLeaseExpiresAt === undefined || typeof unit.outputLeaseExpiresAt === 'number' && Number.isFinite(unit.outputLeaseExpiresAt))
    && (unit.stallReclaims === undefined || validNonNegativeInteger(unit.stallReclaims))
    && (unit.seatRecovery === undefined || !!unit.seatRecovery && typeof unit.seatRecovery === 'object' && validNonNegativeInteger(unit.seatRecovery.executionAttempt)
      && (unit.seatRecovery.retried === undefined || typeof unit.seatRecovery.retried === 'boolean') && (unit.seatRecovery.respawned === undefined || unit.seatRecovery.respawned === 'pending' || unit.seatRecovery.respawned === 'ok' || unit.seatRecovery.respawned === 'failed'))
    && (unit.touchedTruncated === undefined || typeof unit.touchedTruncated === 'boolean')
    && (unit.splitFrom === undefined || !!unit.splitFrom && validString(unit.splitFrom.parentId) && validString(unit.splitFrom.blockerId) && Array.isArray(unit.splitFrom.files) && unit.splitFrom.files.length <= MAX_UNIT_LIST && unit.splitFrom.files.every(validString) && typeof unit.splitFrom.at === 'number')
    && (unit.splitChildren === undefined || Array.isArray(unit.splitChildren) && unit.splitChildren.length <= MAX_UNIT_LIST && unit.splitChildren.every(validString))
    && (unit.baseline === undefined || validUnitBaseline(unit.baseline))
    && (unit.checkpoint === undefined || validUnitCheckpoint(unit.checkpoint))
    && (unit.kickoffFailures === undefined || validNonNegativeInteger(unit.kickoffFailures))
    && (unit.unknownSince === undefined || typeof unit.unknownSince === 'number' && Number.isFinite(unit.unknownSince))
    && (unit.noProgressSlots === undefined || Array.isArray(unit.noProgressSlots) && unit.noProgressSlots.length <= MAX_WORK_UNITS
      && unit.noProgressSlots.every((entry) => validString(entry.slotId) && validNonNegativeInteger(entry.executionAttempt)
        && validNonNegativeInteger(entry.unitAttempt) && validNonNegativeInteger(entry.claimGeneration)
        && isNoProgressReason(entry.reason) && typeof entry.reclaimedAt === 'number' && Number.isFinite(entry.reclaimedAt)
        && (entry.idleMs === undefined || validNonNegativeInteger(entry.idleMs)) && (entry.turned === undefined || typeof entry.turned === 'boolean')))
    && (unit.apiErrorRecovery === undefined || validWorkerApiErrorRecovery(unit.apiErrorRecovery))
    && (unit.failureCode === undefined || failureCodes.has(unit.failureCode))
    && (unit.failure === undefined || validString(unit.failure)) && (unit.result === undefined || validString(unit.result))
    && (unit.structuredResult === undefined || validStructuredJson(unit.structuredResult) || validEngineCheckFailure(unit.structuredResult))
    && (unit.passedChecks === undefined || Array.isArray(unit.passedChecks) && unit.passedChecks.length <= 100 && unit.passedChecks.every(reference => typeof reference === 'string' && /^check:[A-Za-z_][A-Za-z0-9_-]{0,99}$/.test(reference)))
    && (unit.onFailure === undefined || validFailurePolicy(unit.onFailure))
    && (unit.checks === undefined || validCheckNames(unit.checks))
    && (unit.retryFeedback === undefined || validRetryFeedback(unit.retryFeedback))
    && (unit.failureRetry === undefined || !!unit.failureRetry && validNonNegativeInteger(unit.failureRetry.retries) && unit.failureRetry.retries <= 100
      && validNonNegativeInteger(unit.failureRetry.iterations) && unit.failureRetry.iterations <= 100 && validNonNegativeInteger(unit.failureRetry.identicalFailures)
      && typeof unit.failureRetry.fingerprint === 'string' && Buffer.byteLength(unit.failureRetry.fingerprint) <= MAX_ENGINE_CHECK_JSON_BYTES
      && (unit.failureRetry.stopped === undefined || ['max-retries', 'max-iterations', 'no-progress', 'active-descendant', 'exhausted-descendant'].includes(unit.failureRetry.stopped)))
    && (unit.repairDigests === undefined || Array.isArray(unit.repairDigests) && unit.repairDigests.length <= 2 && unit.repairDigests.every(validDigest))
    && Array.isArray(unit.history) && unit.history.length <= MAX_UNIT_LIST * 10;
}

function validWorkUnitLoop(value: unknown): value is WorkUnitLoopV1 {
  const loop = value as Partial<WorkUnitLoopV1> | null;
  return !!loop && typeof loop === 'object' && loop.version === 1 && loop.until === 'PASS' && validString(loop.fixUnitId)
    && Number.isInteger(loop.max) && loop.max! >= LOOP_MIN_ROUNDS && loop.max! <= LOOP_MAX_ROUNDS;
}

function validWorkUnitRequirements(value: unknown): value is WorkUnitRequirementsV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const requires = value as WorkUnitRequirementsV1;
  if (Object.keys(requires).some((key) => key !== 'skills' && key !== 'mcpServers')) return false;
  return (requires.skills === undefined || validRequirementNames(requires.skills))
    && (requires.mcpServers === undefined || validRequirementNames(requires.mcpServers));
}

function validRequirementNames(values: unknown): values is string[] {
  return Array.isArray(values) && values.length <= 50
    && values.every((value) => typeof value === 'string' && value.trim().length >= 1 && value.length <= 256);
}

export const LOOP_LIMIT_BLOCKER_PREFIX = 'loop-limit:';

/** The verdict a loop review unit last reported, or undefined when it holds none. */
function loopVerdictOf(unit: ExecutionWorkUnit): WorkUnitLoopVerdict | undefined {
  const verdict = (unit.structuredResult as { verdict?: unknown } | undefined)?.verdict;
  return verdict === 'PASS' || verdict === 'CHANGES' ? verdict : undefined;
}

/** The loop review unit whose fix unit is `fixUnitId`, if any. */
function loopReviewOf(record: ExecutionRecord, fixUnitId: string): ExecutionWorkUnit | undefined {
  return record.workUnits?.find((unit) => unit.loop?.fixUnitId === fixUnitId);
}

/** Review rounds a loop allows right now: the plan's `max` plus any rounds a Retry granted. */
function loopBound(review: ExecutionWorkUnit): number {
  return (review.loop?.max ?? 0) + (review.loopExtraRounds ?? 0);
}

function openLoopLimitBlocker(record: ExecutionRecord, unit: ExecutionWorkUnit): ExecutionBlocker | undefined {
  return record.blockers?.find((blocker) => !blocker.resolved && blocker.workUnitId === unit.id && blocker.id.startsWith(LOOP_LIMIT_BLOCKER_PREFIX));
}

/** Put a unit back to READY for another pass: no claim, no stale worker state, one `reopened` history entry. */
function reopenUnit(unit: ExecutionWorkUnit, timestamp: number, detail: string): void {
  unit.state = 'READY';
  clearClaim(unit);
  unit.assignedSlotId = undefined;
  unit.reclaimedClaim = undefined;
  unit.noProgressSlots = undefined;
  unit.stallReclaims = undefined;
  unit.seatRecovery = undefined;
  unit.kickoffFailures = undefined;
  unit.apiErrorRecovery = undefined;
  unit.repairDigests = undefined;
  unit.failureCode = undefined;
  unit.failure = undefined;
  unit.passedChecks = undefined;
  unit.history.push({ action: 'reopened', attempt: unit.attempt, at: timestamp, detail });
}

/** The fix unit completed while its review last said CHANGES: reopen the review for the next round. */
function reopenLoopReview(record: ExecutionRecord, fix: ExecutionWorkUnit, timestamp: number): string | undefined {
  const review = loopReviewOf(record, fix.id);
  if (!review || review.state !== 'COMPLETED' || loopVerdictOf(review) !== 'CHANGES') return undefined;
  reopenUnit(review, timestamp, `round ${(review.loopRound ?? 1) + 1} after ${fix.id}`);
  review.structuredResult = undefined;
  review.loopRound = (review.loopRound ?? 1) + 1;
  return `Review loop ${review.id} round ${review.loopRound - 1}: CHANGES; reopened`;
}

function blockReviewAtLimit(record: ExecutionRecord, review: ExecutionWorkUnit, timestamp: number): void {
  const rounds = loopBound(review);
  const blockerId = `${LOOP_LIMIT_BLOCKER_PREFIX}${record.attempt}:${review.loopRound ?? 1}:${review.id}`.slice(0, MAX_STRING);
  const question = `${review.id} still found changes after ${rounds} review round${rounds === 1 ? '' : 's'}. Press Retry on the Squad's job board to give it one more round, or stop the run and fix the rest by hand.`.slice(0, MAX_STRING);
  review.state = 'BLOCKED';
  review.history.push({ action: 'blocked', slotId: review.assignedSlotId, attempt: review.attempt, at: timestamp, detail: question });
  const slotId = review.assignedSlotId ?? 'engine';
  review.assignedSlotId = undefined;
  record.blockers ??= [];
  record.blockers.push({ id: blockerId, workUnitId: review.id, slotId, question, audience: 'human', resolved: false, createdAt: timestamp });
  record.noticeIntents ??= [];
  record.noticeIntents.push({ key: `execution-blocker:${record.id}:${blockerId}`, blockerId, status: 'PENDING', attempts: 0, nextAttemptAt: timestamp, createdAt: timestamp, updatedAt: timestamp });
  record.state = 'BLOCKED';
}

/**
 * Apply a loop review unit's verdict inside the completing mutation: PASS completes a never-run
 * fix unit as not needed, CHANGES below the bound releases the fix unit, CHANGES at the bound
 * blocks the review unit with a human blocker (#583). Returns an event summary when the loop blocks at the bound.
 */
export function applyLoopVerdict(record: ExecutionRecord, review: ExecutionWorkUnit, verdict: WorkUnitLoopVerdict, timestamp: number): string | undefined {
  const fix = findUnit(record, review.loop!.fixUnitId);
  if (verdict === 'PASS') {
    if (fix.state !== 'COMPLETED') {
      fix.state = 'COMPLETED';
      fix.result = `Not needed: ${review.id} passed`;
      fix.history.push({ action: 'completed', attempt: fix.attempt, at: timestamp, detail: fix.result });
    }
    return undefined;
  }
  if ((review.loopRound ?? 1) >= loopBound(review)) {
    blockReviewAtLimit(record, review, timestamp);
    return `Review loop ${review.id} reached its limit of ${loopBound(review)} rounds; blocked`;
  }
  if (fix.state === 'COMPLETED') reopenUnit(fix, timestamp, `round ${review.loopRound ?? 1} said CHANGES`);
  return `Review loop ${review.id} round ${review.loopRound ?? 1}: CHANGES; reopened ${fix.id}`;
}

/** Retry at the loop limit: one more round, the review keeps its CHANGES verdict and the fix unit runs again. */
function grantLoopRound(record: ExecutionRecord, review: ExecutionWorkUnit, timestamp: number): void {
  for (const blocker of record.blockers ?? []) {
    if (blocker.workUnitId === review.id && !blocker.resolved && blocker.id.startsWith(LOOP_LIMIT_BLOCKER_PREFIX)) {
      blocker.resolved = true;
      blocker.resolvedAt = timestamp;
      failActiveDeliveries(record, blocker.id, 'blocker resolved by work retry', timestamp);
    }
  }
  review.loopExtraRounds = (review.loopExtraRounds ?? 0) + 1;
  review.state = 'COMPLETED';
  applyBlockerResolutionEffects(record, review, timestamp);
  review.history.push({ action: 'retried', attempt: review.attempt, at: timestamp, detail: 'one more review round granted' });
  const fix = findUnit(record, review.loop!.fixUnitId);
  reopenUnit(fix, timestamp, 'extra review round granted');
  fix.state = 'PENDING';
  record.state = record.blockers?.some((blocker) => !blocker.resolved) ? 'BLOCKED' : 'RUNNING';
  deriveReadiness(record, true);
}

/** Whether `dependency` lets `asker` start: a loop holds back everything except its own fix unit until the review passes. */
function dependencySatisfied(reviewOf: ReadonlyMap<string, ExecutionWorkUnit>, dependency: ExecutionWorkUnit, asker: ExecutionWorkUnit): boolean {
  if (dependency.state !== 'COMPLETED') return false;
  if (dependency.loop && asker.id !== dependency.loop.fixUnitId && loopVerdictOf(dependency) !== 'PASS') return false;
  const review = reviewOf.get(dependency.id);
  return !review || review.state === 'COMPLETED' && loopVerdictOf(review) === 'PASS';
}

/** Whether `dependency` can never satisfy a dependant: it failed, was skipped, or is the fix unit of a dead review. */
function dependencyDead(reviewOf: ReadonlyMap<string, ExecutionWorkUnit>, dependency: ExecutionWorkUnit): boolean {
  if (dependency.state === 'FAILED' || dependency.state === 'SKIPPED') return true;
  const review = reviewOf.get(dependency.id);
  return review !== undefined && (review.state === 'FAILED' || review.state === 'SKIPPED');
}

/**
 * Session fence for slot-addressed worker signals (lease renewal, turn/write signals). A signal that names its
 * session is ignored when the claim is bound to a different one (late output of a respawned seat's old session).
 * An unbound claim (worker-initiated claim, no dispatch delivery yet) or a signal with no session id (modern
 * Squad member status path, which has no PTY session id) is accepted: the slot is the only identity available.
 */
function claimSessionMatches(unit: ExecutionWorkUnit, sessionId: string | undefined): boolean {
  const bound = unit.claimedBy?.sessionId;
  return sessionId === undefined || bound === undefined || bound === sessionId;
}

function clearClaim(unit: ExecutionWorkUnit): void {
  unit.claimId = undefined;
  unit.claimedBy = undefined;
  unit.claimedAt = undefined;
  unit.leaseExpiresAt = undefined;
  unit.heartbeatAt = undefined;
  unit.progressAt = undefined;
  unit.turnCount = undefined;
  unit.lastTurnAt = undefined;
  unit.outputLeaseExpiresAt = undefined;
  // `touched` deliberately survives: checkpoints and the no-start check read it after the claim ends.
}

function resetRetainedWork(record: ExecutionRecord, opts?: { keepSlotIds?: ReadonlySet<string> }): void {
  for (const unit of record.workUnits ?? []) {
    if (unit.state === 'COMPLETED') continue;
    const slot = unit.assignedSlotId ?? unit.claimedBy?.slotId;
    const keep = slot !== undefined && opts?.keepSlotIds?.has(slot) === true;
    unit.state = 'PENDING';
    unit.assignedSlotId = keep ? slot : undefined;
    unit.claimId = undefined;
    unit.claimedBy = undefined;
    unit.claimedAt = undefined;
    unit.leaseExpiresAt = undefined;
    unit.heartbeatAt = undefined;
    unit.progressAt = undefined;
    unit.turnCount = undefined;
    unit.lastTurnAt = undefined;
    unit.outputLeaseExpiresAt = undefined;
    unit.touched = undefined;
    unit.touchedTruncated = undefined;
    unit.baseline = undefined;
    unit.checkpoint = undefined;
    unit.failureCode = undefined;
    unit.failure = undefined;
    unit.result = undefined;
    unit.structuredResult = undefined;
    unit.passedChecks = undefined;
    unit.retryFeedback = undefined;
    unit.failureRetry = undefined;
    unit.reclaimedClaim = undefined;
    unit.noProgressSlots = undefined;
    unit.stallReclaims = undefined;
    unit.seatRecovery = undefined;
    unit.apiErrorRecovery = undefined;
  }
  record.blockers = [];
  record.deliveries = [];
  record.noticeIntents = [];
  record.timeoutReason = undefined;
  record.blockerGraceUntil = undefined;
  record.blockedWarnedAt = undefined;
  deriveReadiness(record, true);
}

/**
 * Shared effects of resolving a blocker on `unit`: the answer is forward progress (so the
 * idle window restarts from now) and, once no human blocker remains open, the stale grace
 * and the one-time blocked-wait warning are cleared.
 */
function applyBlockerResolutionEffects(record: ExecutionRecord, unit: ExecutionWorkUnit, timestamp: number): void {
  unit.progressAt = timestamp;
  if (!(record.blockers ?? []).some((blocker) => !blocker.resolved && blocker.audience !== 'coordinator')) {
    record.blockerGraceUntil = undefined;
    record.blockedWarnedAt = undefined;
  }
}

function beginRetryAttempt(record: ExecutionRecord, timestamp: number): void {
  record.attempt += 1;
  record.teamLaunchRequestId = `${record.id}:attempt:${record.attempt}`;
  record.attemptStartedAt = timestamp;
  record.state = 'STARTING';
  record.stateVersion += 1;
  record.authorizationContext = undefined;
  record.authorizationContextDigest = undefined;
  record.launchIntent = undefined;
  record.coordinatorState = 'ACTIVE';
  record.updatedAt = timestamp;
}

function validExecutionBlocker(value: unknown): value is ExecutionBlocker {
  if (!value || typeof value !== 'object') return false;
  const blocker = value as Partial<ExecutionBlocker>;
  return validString(blocker.id) && validString(blocker.workUnitId) && validString(blocker.slotId)
    && validString(blocker.question) && (blocker.options === undefined || Array.isArray(blocker.options) && blocker.options.length <= 20 && blocker.options.every(validString))
    && (blocker.response === undefined || validUtf8String(blocker.response, MAX_DELIVERY_TEXT_BYTES)) && typeof blocker.resolved === 'boolean'
    && typeof blocker.createdAt === 'number' && (blocker.respondedAt === undefined || typeof blocker.respondedAt === 'number')
    && (blocker.resolvedAt === undefined || typeof blocker.resolvedAt === 'number');
}

function validExecutionDelivery(value: unknown): value is ExecutionDeliveryRecord {
  if (!value || typeof value !== 'object') return false;
  const delivery = value as Partial<ExecutionDeliveryRecord>;
  return validString(delivery.id) && validString(delivery.clientRequestId) && validString(delivery.blockerId)
    && validString(delivery.workUnitId) && validString(delivery.slotId)
    && !!delivery.payload && validUtf8String(delivery.payload.text, MAX_DELIVERY_TEXT_BYTES)
    && (delivery.state === 'PENDING' || delivery.state === 'LEASED' || delivery.state === 'DELIVERED' || delivery.state === 'FAILED')
    && Number.isInteger(delivery.attempt) && (delivery.attempt ?? -1) >= 0 && (delivery.attempt ?? 0) <= MAX_DELIVERY_ATTEMPTS
    && (delivery.manualRetryCount === undefined || Number.isInteger(delivery.manualRetryCount) && delivery.manualRetryCount >= 0 && delivery.manualRetryCount <= 1)
    && (delivery.recipientPrincipalId === undefined || validString(delivery.recipientPrincipalId))
    && (delivery.recipientAuthorizationId === undefined || validString(delivery.recipientAuthorizationId))
    && (delivery.leaseId === undefined || validString(delivery.leaseId))
    && (delivery.leaseExpiresAt === undefined || typeof delivery.leaseExpiresAt === 'number')
    && (delivery.nextAttemptAt === undefined || typeof delivery.nextAttemptAt === 'number')
    && (delivery.lastError === undefined || validUtf8String(delivery.lastError, MAX_DELIVERY_ERROR_BYTES))
    && typeof delivery.createdAt === 'number' && typeof delivery.updatedAt === 'number'
    && (delivery.deliveredAt === undefined || typeof delivery.deliveredAt === 'number');
}

function validModelSnapshot(value: unknown): value is ResolvedModelSnapshotV1 {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Partial<ResolvedModelSnapshotV1>;
  return validString(snapshot.slotId) && validString(snapshot.provider) && (snapshot.model === undefined || validString(snapshot.model))
    && (snapshot.personaId === undefined || validString(snapshot.personaId))
    && (snapshot.label === undefined || validString(snapshot.label))
    && (snapshot.roles === undefined || validStringList(snapshot.roles))
    && (snapshot.reasoning === undefined || validString(snapshot.reasoning))
    && (snapshot.level === undefined || ['low', 'medium', 'high', 'extra-high'].includes(snapshot.level))
    && (snapshot.roleOwnedModel === undefined || typeof snapshot.roleOwnedModel === 'boolean')
    && (snapshot.capabilities === undefined || validStringList(snapshot.capabilities))
    && (snapshot.modalities === undefined || validStringList(snapshot.modalities))
    && (snapshot.maxContextBytes === undefined || validNonNegativeInteger(snapshot.maxContextBytes))
    && (snapshot.health === undefined || snapshot.health === 'available' || snapshot.health === 'unavailable' || snapshot.health === 'unknown')
    && (snapshot.observedAt === undefined || typeof snapshot.observedAt === 'number' && Number.isFinite(snapshot.observedAt) && snapshot.observedAt >= 0)
    && (snapshot.maxAgeMs === undefined || validNonNegativeInteger(snapshot.maxAgeMs))
    && (snapshot.skillAllowlist === undefined || validStringList(snapshot.skillAllowlist))
    && (snapshot.mcpServers === undefined || validStringList(snapshot.mcpServers));
}

function validRouting(value: unknown): value is WorkUnitRoutingV1 {
  if (!value || typeof value !== 'object') return false;
  const routing = value as Partial<WorkUnitRoutingV1>;
  return routing.version === 1
    && (routing.taskClass === undefined || validString(routing.taskClass))
    && (routing.minimumLevel === undefined || ['low', 'medium', 'high', 'extra-high'].includes(routing.minimumLevel))
    && (routing.requiredCapabilities === undefined || validStringList(routing.requiredCapabilities))
    && (routing.requiredModalities === undefined || validStringList(routing.requiredModalities))
    && (routing.estimatedContextBytes === undefined || validNonNegativeInteger(routing.estimatedContextBytes))
    && (routing.requiredRole === undefined || validString(routing.requiredRole))
    && (routing.preferredRole === undefined || validString(routing.preferredRole))
    && (routing.preferRoles === undefined || validStringList(routing.preferRoles))
    && (routing.excludeSameWorkerAs === undefined || validStringList(routing.excludeSameWorkerAs))
    && (routing.hardSlotId === undefined || validString(routing.hardSlotId));
}

function validStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_UNIT_LIST && value.every((item) => validString(item));
}

function validProposal(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const proposal = value as NonNullable<ExecutionRecord['proposal']>;
  return validString(proposal.id) && validString(proposal.proposerId)
    && (proposal.proposerKind === 'pty' || proposal.proposerKind === 'thread')
    && (proposal.proposerTitle === undefined || typeof proposal.proposerTitle === 'string');
}

function validReportTarget(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const target = value as ExecutionReportTarget;
  return validString(target.id) && (target.kind === 'pty' || target.kind === 'thread')
    && (target.role === 'owner' || target.role === 'proposer')
    && (target.title === undefined || typeof target.title === 'string');
}

function validNonNegativeInteger(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 0;
}

function validRoutingDecision(value: unknown): value is RoutingDecisionV1 {
  if (!value || typeof value !== 'object') return false;
  const decision = value as Partial<RoutingDecisionV1>;
  return validString(decision.workUnitId) && validNonNegativeInteger(decision.attempt) && decision.policyVersion === 1
    && validNonNegativeInteger(decision.observedStateVersion) && validString(decision.pricingCatalogId) && validNonNegativeInteger(decision.pricingCatalogVersion)
    && (decision.recommendedSlotId === undefined || validString(decision.recommendedSlotId))
    && (decision.chosenSlotId === undefined || validString(decision.chosenSlotId))
    && (decision.chosenReason === undefined || validString(decision.chosenReason))
    && Array.isArray(decision.candidates) && decision.candidates.length <= 32 && decision.candidates.every((candidate) =>
      !!candidate && validString(candidate.slotId) && (candidate.status === 'PASS' || candidate.status === 'FAIL' || candidate.status === 'UNKNOWN')
      && Array.isArray(candidate.reasons) && candidate.reasons.length <= 16 && candidate.reasons.every((reason) => validString(reason))
      && (candidate.estimatedInputUsd === undefined || typeof candidate.estimatedInputUsd === 'number' && Number.isFinite(candidate.estimatedInputUsd) && candidate.estimatedInputUsd >= 0));
}

function validUsageCounters(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const counters = value as Record<string, unknown>;
  return ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'providerCostUsd'].every((key) =>
    counters[key] === undefined || typeof counters[key] === 'number' && Number.isFinite(counters[key]) && (counters[key] as number) >= 0);
}

function validUsageObservation(value: unknown): value is ExecutionUsageObservationV1 {
  if (!value || typeof value !== 'object') return false;
  const observation = value as Partial<ExecutionUsageObservationV1>;
  return observation.version === 1 && validString(observation.observationId) && validNonNegativeInteger(observation.executionAttempt)
    && (observation.role === 'worker' || observation.role === 'orchestrator') && validString(observation.slotId) && validString(observation.sessionId)
    && (observation.workUnitId === undefined || validString(observation.workUnitId)) && validNonNegativeInteger(observation.workAttempt)
    && validNonNegativeInteger(observation.claimGeneration) && validNonNegativeInteger(observation.adapterEpoch)
    && ['delivery', 'heartbeat', 'outcome', 'reclaim', 'terminal'].includes(observation.sampleKind ?? '')
    && validNonNegativeInteger(observation.sequence) && validString(observation.provider)
    && (observation.model === undefined || validString(observation.model)) && validString(observation.routingIdentity)
    && (observation.contextTokens === undefined || validNonNegativeInteger(observation.contextTokens))
    && validUsageCounters(observation.cumulative) && validUsageCounters(observation.delta)
    && (observation.completeness === 'complete' || observation.completeness === 'partial' || observation.completeness === 'unavailable')
    && typeof observation.observedAt === 'number' && Number.isFinite(observation.observedAt)
    && (observation.gap === undefined || observation.gap === 'reset' || observation.gap === 'regression' || observation.gap === 'missing')
    && (observation.replayFingerprint === undefined || validDigest(observation.replayFingerprint));
}

function validUsageRollup(value: unknown): value is ExecutionUsageBaselineV1 {
  if (!value || typeof value !== 'object') return false;
  const rollup = value as Partial<ExecutionUsageBaselineV1>;
  return rollup.version === 1 && validUsageCounters(rollup)
    && (rollup.completeness === 'complete' || rollup.completeness === 'partial' || rollup.completeness === 'unavailable')
    && validNonNegativeInteger(rollup.observationCount) && validNonNegativeInteger(rollup.gapCount)
    && Array.isArray(rollup.byRole) && rollup.byRole.length <= 2 && rollup.byRole.every((role) => !!role && (role.role === 'worker' || role.role === 'orchestrator') && validUsageCounters(role))
    && (rollup.cursors === undefined || Array.isArray(rollup.cursors) && rollup.cursors.length <= MAX_USAGE_OBSERVATIONS_PER_EXECUTION && rollup.cursors.every((cursor) => !!cursor && validString(cursor.sessionId) && validString(cursor.provider)
      && (cursor.model === undefined || validString(cursor.model)) && validString(cursor.routingIdentity) && validNonNegativeInteger(cursor.adapterEpoch)
      && validNonNegativeInteger(cursor.sequence) && validUsageCounters(cursor.cumulative)
      && (cursor.observationId === undefined || validString(cursor.observationId))
      && (cursor.replayFingerprint === undefined || validDigest(cursor.replayFingerprint))))
    && (rollup.replays === undefined || Array.isArray(rollup.replays) && rollup.replays.length <= MAX_USAGE_OBSERVATIONS_PER_EXECUTION
      && rollup.replays.every((replay) => !!replay && validString(replay.observationId) && validDigest(replay.identity)
        && validNonNegativeInteger(replay.sequence) && validDigest(replay.fingerprint)));
}

function validResourceBlock(value: unknown): value is NonNullable<ExecutionRecord['resourceBlock']> {
  if (!value || typeof value !== 'object') return false;
  const block = value as NonNullable<ExecutionRecord['resourceBlock']>;
  return block.version === 1 && (block.kind === 'usage-budget' || block.kind === 'telemetry-unavailable')
    && validString(block.reason) && typeof block.blockedAt === 'number' && Number.isFinite(block.blockedAt);
}

function validCoordinatorWake(value: unknown): value is CoordinatorWakeV1 {
  if (!value || typeof value !== 'object') return false;
  const wake = value as Partial<CoordinatorWakeV1>;
  return wake.version === 1 && validString(wake.id) && validString(wake.key)
    && ['HUMAN_BLOCKER', 'NO_PROGRESS_EXHAUSTED', 'SEMANTIC_CONFLICT', 'POLICY_ESCALATION', 'TYPED_OUTPUT_REPAIR', 'TERMINAL_SYNTHESIS'].includes(wake.cause ?? '')
    && (wake.notice === undefined || squadNoticeSchema.safeParse(wake.notice).success)
    && validString(wake.message) && (wake.workUnitId === undefined || validString(wake.workUnitId))
    && validString(wake.stateOrClaimGeneration) && typeof wake.createdAt === 'number' && Number.isFinite(wake.createdAt);
}

function validStructuredJson(value: unknown): boolean {
  try { return Buffer.byteLength(JSON.stringify(value), 'utf8') <= 64 * 1024; } catch { return false; }
}

function validRetryFeedback(value: StructuredEnvelope): boolean {
  if (!value || !['structured', 'prose'].includes(value.kind) || typeof value.body !== 'string') return false;
  if (Buffer.byteLength(value.body) <= 64 * 1024) return true;
  if (value.kind !== 'structured' || Buffer.byteLength(value.body) > MAX_ENGINE_CHECK_JSON_BYTES) return false;
  try { return validEngineCheckFailure(JSON.parse(value.body)); } catch { return false; }
}

function validAssembledResult(value: unknown): value is ExecutionAssembledResultV1 {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<ExecutionAssembledResultV1>;
  return hasOnlyKeys(result as Record<string, unknown>, ['version', 'outcome', 'summary', 'units', 'failures', 'artifacts', 'policy', 'verification', 'usage', 'digest'])
    && result.version === 1 && (result.outcome === 'success' || result.outcome === 'partial' || result.outcome === 'failure')
    && typeof result.summary === 'string' && result.summary.length <= MAX_FINAL_SUMMARY && validDigest(result.digest)
    && Array.isArray(result.units) && result.units.length <= MAX_WORK_UNITS && result.units.every((unit) => !!unit && hasOnlyKeys(unit as unknown as Record<string, unknown>, ['id', 'title', 'state', 'result', 'failureCode']) && validString(unit.id) && validString(unit.title)
      && ['PENDING', 'READY', 'CLAIMED', 'BLOCKED', 'COMPLETED', 'FAILED', 'SKIPPED'].includes(unit.state)
      && (unit.result === undefined || typeof unit.result === 'string' && unit.result.length <= MAX_STRING)
      && (unit.failureCode === undefined || validString(unit.failureCode)))
    && Array.isArray(result.failures) && result.failures.length <= MAX_WORK_UNITS && result.failures.every((failure) => !!failure && hasOnlyKeys(failure as Record<string, unknown>, ['workUnitId', 'code']) && validString(failure.workUnitId) && validString(failure.code))
    && Array.isArray(result.artifacts) && result.artifacts.length <= 100 && result.artifacts.every((artifact) => !!artifact && hasOnlyKeys(artifact as Record<string, unknown>, ['name', 'mediaType', 'contentDigest']) && validString(artifact.name) && validString(artifact.mediaType) && validDigest(artifact.contentDigest))
    && Array.isArray(result.verification) && result.verification.length <= MAX_WORK_UNITS && result.verification.every((item) => !!item && hasOnlyKeys(item as Record<string, unknown>, ['workUnitId', 'checks']) && validString(item.workUnitId) && validStringList(item.checks))
    && validUsageRollup(result.usage);
}

function validRouteFitProposal(value: unknown): value is RouteFitProposalV1 {
  if (!value || typeof value !== 'object') return false;
  const proposal = value as Partial<RouteFitProposalV1>;
  return hasOnlyKeys(proposal as Record<string, unknown>, ['version', 'evaluatorVersion', 'active', 'outcome', 'fit', 'reason', 'evaluatedAt', 'samples', 'selected', 'proposedRouting'])
    && proposal.version === 1 && proposal.active === false && validString(proposal.evaluatorVersion)
    && ['success', 'partial', 'failure'].includes(proposal.outcome ?? '')
    && ['underpowered', 'appropriate', 'overpowered', 'indeterminate'].includes(proposal.fit ?? '')
    && validString(proposal.reason) && typeof proposal.evaluatedAt === 'number' && validNonNegativeInteger(proposal.samples)
    && Array.isArray(proposal.selected) && proposal.selected.length <= MAX_WORK_UNITS
    && proposal.selected.every((selected) => !!selected && typeof selected === 'object'
      && hasOnlyKeys(selected as Record<string, unknown>, ['workUnitId', 'slotId', 'provider', 'model'])
      && validString(selected.workUnitId) && (selected.slotId === undefined || validString(selected.slotId))
      && (selected.provider === undefined || validString(selected.provider)) && (selected.model === undefined || validString(selected.model)))
    && (proposal.proposedRouting === undefined || !!proposal.proposedRouting && typeof proposal.proposedRouting === 'object'
      && hasOnlyKeys(proposal.proposedRouting as Record<string, unknown>, ['minimumLevel'])
      && (proposal.proposedRouting.minimumLevel === undefined || ['low', 'medium', 'high', 'extra-high'].includes(proposal.proposedRouting.minimumLevel)));
}

function validRequestSnapshot(value: unknown): value is ExecutionRequestSnapshotV1 {
  if (!value || typeof value !== 'object') return false;
  const request = value as Partial<ExecutionRequestSnapshotV1>;
  return request.version === 1 && (request.launchKind === undefined || request.launchKind === 'team')
    && (request.launchDisplay === undefined || validLaunchDisplay(request.launchDisplay))
    && Array.isArray(request.slots) && request.slots.length > 0
    && request.slots.every((slot) => !!slot && typeof slot === 'object'
      && validUtf8String((slot as { initialTask?: unknown }).initialTask, MAX_TEAM_INITIAL_TASK_BYTES)
      && ((slot as { automatedSkillIds?: unknown }).automatedSkillIds === undefined
        || validAutomatedSkillIds((slot as { automatedSkillIds?: unknown }).automatedSkillIds)))
    && Array.isArray(request.resolvedModels) && request.resolvedModels.every(validModelSnapshot)
    && (request.objective === undefined || validString(request.objective))
    && (request.worktree === undefined || typeof request.worktree === 'boolean')
    && (request.onComplete === undefined || ['leave', 'merge', 'delete'].includes(request.onComplete))
    && (request.checks === undefined || validCheckNames(request.checks))
    && (request.completionInboxNotice === undefined || typeof request.completionInboxNotice === 'boolean')
    && (request.target === undefined || isSquadExecutionTargetSelector(request.target))
    && (request.sourceBundle === undefined || validSourceBundle(request.sourceBundle))
    && (request.policy === undefined || validExecutionPolicy(request.policy))
    && (request.workflow === undefined || typeof request.workflow === 'object');
}

function validAutomatedSkillIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 64
    && value.every((skillId) => typeof skillId === 'string' && skillId.length > 0 && skillId.length <= 256);
}

function validSourceBundle(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const bundle = value as ExecutionRequestSnapshotV1['sourceBundle'];
  return !!bundle && validString(bundle.contentRef) && Array.isArray(bundle.sources)
    && bundle.sources.every((source) => !!source && validString(source.id) && validString(source.name)
      && validString(source.mediaType) && validDigest(source.contentDigest)
      && (source.extractedTextDigest === undefined || validDigest(source.extractedTextDigest))
      && typeof source.byteSize === 'number' && source.extractionStatus === 'READY'
      && Array.isArray(source.extractionWarnings) && source.extractionWarnings.every((warning) => typeof warning === 'string'));
}

function validExecutionPolicy(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const policy = value as { maxTurnsPerClaim?: unknown; maxClaimWallClockMs?: unknown; maxClaimStallMs?: unknown; maxClaimOutputOnlyMs?: unknown; blockedWaitMs?: unknown; usageBudget?: { maxTokens?: unknown; maxUsd?: unknown } | null };
  const positiveInteger = (input: unknown, max: number) => Number.isInteger(input) && (input as number) > 0 && (input as number) <= max;
  return (policy.maxTurnsPerClaim === undefined || positiveInteger(policy.maxTurnsPerClaim, 10_000))
    && (policy.maxClaimWallClockMs === undefined || positiveInteger(policy.maxClaimWallClockMs, 24 * 60 * 60 * 1_000))
    && (policy.maxClaimStallMs === undefined || positiveInteger(policy.maxClaimStallMs, 24 * 60 * 60 * 1_000))
    && (policy.maxClaimOutputOnlyMs === undefined || positiveInteger(policy.maxClaimOutputOnlyMs, 24 * 60 * 60 * 1_000))
    && (policy.blockedWaitMs === undefined || policy.blockedWaitMs === 0 || positiveInteger(policy.blockedWaitMs, 24 * 60 * 60 * 1_000))
    && (policy.usageBudget === undefined || policy.usageBudget !== null && typeof policy.usageBudget === 'object'
      && (policy.usageBudget.maxTokens === undefined || positiveInteger(policy.usageBudget.maxTokens, Number.MAX_SAFE_INTEGER))
      && (policy.usageBudget.maxUsd === undefined || typeof policy.usageBudget.maxUsd === 'number' && Number.isFinite(policy.usageBudget.maxUsd) && policy.usageBudget.maxUsd > 0));
}

function validDigest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
}

function validLaunchDisplay(value: unknown): value is ExecutionLaunchDisplayV1 {
  return !!value && typeof value === 'object' && validString((value as Partial<ExecutionLaunchDisplayV1>).label);
}

const RESOLVED_TRANSPORT_SOURCES = new Set(['squad', 'launch-picker', 'caller', 'global', 'launch-mode', 'fallback', 'fallback-squad-mode']);

function validResolvedTransport(value: ResolvedSquadTransport): boolean {
  return !!value && (value.transport === 'CLI' || value.transport === 'MODERN')
    && RESOLVED_TRANSPORT_SOURCES.has(value.source)
    && (value.fallbackReason === undefined || typeof value.fallbackReason === 'string' && value.fallbackReason.length <= 500);
}

function validAuthorizationContext(value: unknown): value is TeamLaunchAuthorizationContextV1 {
  if (!value || typeof value !== 'object') return false;
  const context = value as Partial<TeamLaunchAuthorizationContextV1>;
  return context.version === 1 && validString(context.principalId)
    && typeof context.authorizedAt === 'number' && typeof context.expiresAt === 'number'
    && context.expiresAt > context.authorizedAt && Array.isArray(context.slots)
    && context.slots.every((slot) => !!slot && typeof slot === 'object'
      && validString((slot as { slotId?: unknown }).slotId)
      && validString((slot as { personaId?: unknown }).personaId)
      && validString((slot as { authorizationIdDigest?: unknown }).authorizationIdDigest));
}

function validLaunchIntent(value: unknown): value is ExecutionLaunchIntentV1 {
  if (!value || typeof value !== 'object') return false;
  const intent = value as Partial<ExecutionLaunchIntentV1>;
  return intent.version === 1 && validString(intent.authorizationContextDigest)
    && typeof intent.preparedAt === 'number'
    && Array.isArray(intent.slots) && intent.slots.every((slot) => !!slot && typeof slot === 'object'
      && validString((slot as { slotId?: unknown }).slotId)
      && validString((slot as { personaId?: unknown }).personaId)
      && validString((slot as { initialTaskDigest?: unknown }).initialTaskDigest)
      && ((slot as { automatedSkillIds?: unknown }).automatedSkillIds === undefined
        || validAutomatedSkillIds((slot as { automatedSkillIds?: unknown }).automatedSkillIds)));
}

function validEvent(value: unknown): value is ExecutionEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<ExecutionEvent>;
  return validString(event.id) && validString(event.executionId)
    && Number.isInteger(event.attempt) && Number.isInteger(event.sequence) && isState(event.state)
    && (event.stateVersion === undefined || Number.isInteger(event.stateVersion))
    && (event.kind === undefined || event.kind === 'reservation' || event.kind === 'transition' || event.kind === 'command' || event.kind === 'event')
    && (event.fromState === undefined || isState(event.fromState)) && (event.toState === undefined || isState(event.toState))
    && (event.slotId === undefined || validString(event.slotId))
    && (event.producerRole === undefined || event.producerRole === 'worker' || event.producerRole === 'orchestrator')
    && (event.eventType === undefined || event.eventType === 'progress' || event.eventType === 'blocker' || event.eventType === 'failure' || event.eventType === 'outcome')
    && (event.attention === undefined || typeof event.attention === 'boolean')
    && (event.progress === undefined || validProgress(event.progress))
    && (event.references === undefined || Array.isArray(event.references) && event.references.length <= 20 && event.references.every(validReference))
    && (event.detail === undefined || validString(event.detail))
    && (event.blocker === undefined || validBlocker(event.blocker))
    && (event.severity === 'info' || event.severity === 'warning' || event.severity === 'error')
    && validString(event.summary) && typeof event.createdAt === 'number';
}

function validBlocker(value: unknown): value is { question: string; options?: string[] } {
  if (!value || typeof value !== 'object') return false;
  const blocker = value as { question?: unknown; options?: unknown };
  return validString(blocker.question) && (blocker.options === undefined
    || Array.isArray(blocker.options) && blocker.options.length <= 20 && blocker.options.every(validString));
}

function validProgress(value: unknown): value is { completed: number; total: number } {
  if (!value || typeof value !== 'object') return false;
  const progress = value as { completed: unknown; total: unknown };
  return Number.isInteger(progress.completed) && Number.isInteger(progress.total)
    && (progress.completed as number) >= 0 && (progress.total as number) >= (progress.completed as number);
}

function validReference(value: unknown): value is { label: string; uri: string } {
  if (!value || typeof value !== 'object') return false;
  const reference = value as { label?: unknown; uri?: unknown };
  return validString(reference.label) && validString(reference.uri);
}

function validString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_STRING;
}

function validUtf8String(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Buffer.byteLength(value, 'utf8') <= maxBytes;
}

/** The record's resolved models keyed by slot, built once per dispatch or recovery so a roster is not rescanned per slot. */
export function resolvedModelsBySlot(record: Pick<ExecutionRecord, 'resolvedModels'>): Map<string, ResolvedModelSnapshotV1> {
  return new Map(record.resolvedModels.map((model) => [model.slotId, model]));
}

/**
 * The routing-policy view of one worker slot: persona from the authorization
 * context, model facts from the record's resolved models. One builder for
 * dispatch, kickoff reassignment and the delivery re-check, so they cannot drift.
 */
export function slotRouteSnapshot(slot: { slotId: string; personaId: string; label?: string; roles?: string[] }, model: ResolvedModelSnapshotV1 | undefined, skillAllowlist?: readonly string[]): SlotRouteSnapshotV1 & { skillAllowlist?: string[] } {
  return {
    ...(skillAllowlist !== undefined ? { skillAllowlist: [...skillAllowlist] } : {}),
    slotId: slot.slotId, personaId: slot.personaId, provider: model?.provider, model: model?.model,
    label: model?.label ?? slot.label, roles: normalizeRoles(model?.roles ?? slot.roles) ?? undefined,
    level: model?.level, roleOwnedModel: model?.roleOwnedModel, capabilities: model?.capabilities,
    modalities: model?.modalities, maxContextBytes: model?.maxContextBytes, health: model?.health,
    observedAt: model?.observedAt, maxAgeMs: model?.maxAgeMs
  };
}

/** Required skills (`requires.skills`) a slot's allowlist cannot reach; empty when unrestricted or none required (D2). */
export function unreachableSkills(unit: { requires?: WorkUnitRequirementsV1 }, model: Pick<ResolvedModelSnapshotV1, 'skillAllowlist' | 'provider'> | undefined): string[] {
  // Only a harness that enforces the allowlist restricts the slot; the rest launch unrestricted.
  const allowlist = enforcedSkillAllowlist(model);
  return (unit.requires?.skills ?? []).filter((skill) => !skillAllowlistCovers(allowlist, skill));
}

/** Whether MCP allowlist `entry` covers the required server `name` (a bare name or a `plugin:`/`ext:` key). */
function mcpEntryCoversRequired(entry: string, name: string): boolean {
  if (name.startsWith('plugin:') || name.startsWith('ext:')) {
    return mcpAllowlistCovers(entry, { key: name, source: name.startsWith('plugin:') ? 'plugin' : 'extension', name: name.slice(name.lastIndexOf(':') + 1) });
  }
  // A bare required name may be a user, project, plugin or extension server: any entry that could cover one of them keeps it reachable.
  if (mcpAllowlistCovers(entry, { key: name, source: 'user', name })) return true;
  return (entry.startsWith('plugin:') || entry.startsWith('ext:')) && entry.slice(entry.lastIndexOf(':') + 1) === name;
}

/**
 * Required MCP servers (`requires.mcpServers`) a slot's persona allowlist excludes (D10); empty when
 * unrestricted or none required. A hard mismatch. A server that is allowlisted but not installed is
 * never reported here: that is advisory only and must not block launch.
 */
export function unreachableMcpServers(unit: { requires?: WorkUnitRequirementsV1 }, model: Pick<ResolvedModelSnapshotV1, 'mcpServers'> | undefined): string[] {
  const allowlist = model?.mcpServers;
  if (allowlist === undefined) return [];
  return (unit.requires?.mcpServers ?? []).filter((name) => !allowlist.some((entry) => mcpEntryCoversRequired(entry, name)));
}

/** True when the slot reaches every required skill and MCP server of the unit. */
export function slotReachesRequirements(unit: { requires?: WorkUnitRequirementsV1 }, model: Pick<ResolvedModelSnapshotV1, 'skillAllowlist' | 'provider' | 'mcpServers'> | undefined): boolean {
  return unreachableSkills(unit, model).length === 0 && unreachableMcpServers(unit, model).length === 0;
}

/**
 * Slot eligibility for a unit: routing predicate plus skill and MCP reach. A slot whose allowlist
 * cannot see a required skill is a hard FAIL, never UNKNOWN (an absent allowlist is unrestricted).
 */
export function unitSlotEligibility(unit: { routing?: WorkUnitRoutingV1; requires?: WorkUnitRequirementsV1 }, slot: { slotId: string; personaId: string }, model: ResolvedModelSnapshotV1 | undefined, excludedSlotIds?: ReadonlySet<string>, skipLevel = false): ReturnType<typeof evaluateSlotEligibility> {
  // A degraded slot (level unknown at launch) skips only the level check; every other requirement still applies.
  const routing = skipLevel && unit.routing?.minimumLevel ? { ...unit.routing, minimumLevel: undefined } : unit.routing;
  const eligibility = evaluateSlotEligibility(routing, slotRouteSnapshot(slot, model));
  const reasons = [
    ...unreachableSkills(unit, model).map((skill) => `skill unreachable: ${skill}`),
    ...unreachableMcpServers(unit, model).map((server) => `mcp server unreachable: ${server}`),
    ...(excludedSlotIds?.has(slot.slotId) ? ['not same worker as a referenced step'] : [])
  ];
  return reasons.length
    ? { ...eligibility, status: 'FAIL', reasons: [...reasons, ...eligibility.reasons].slice(0, 16), hardFailures: [...reasons, ...eligibility.hardFailures].slice(0, 16) }
    : eligibility;
}

const MAX_DEGRADED_SLOTS = 64;

function validRoutingPolicyExtras(policy: ExecutionRoutingPolicyV1): boolean {
  return (policy.requested === undefined || typeof policy.requested === 'boolean')
    && (policy.levelEnforced === undefined || typeof policy.levelEnforced === 'boolean')
    && (policy.degradedSlots === undefined || Array.isArray(policy.degradedSlots) && policy.degradedSlots.length <= MAX_DEGRADED_SLOTS
      && policy.degradedSlots.every((entry) => !!entry && typeof entry.slotId === 'string' && entry.slotId.length > 0 && entry.why === 'level-unknown'));
}

/** Bounded copy of the gate result recorded on the run; never trusts extra fields. */
function normalizeRoutingPolicy(policy: ExecutionRoutingPolicyV1): ExecutionRoutingPolicyV1 {
  return {
    version: 1,
    hardRequirements: policy.hardRequirements === true,
    ...(typeof policy.requested === 'boolean' ? { requested: policy.requested } : {}),
    ...(typeof policy.levelEnforced === 'boolean' ? { levelEnforced: policy.levelEnforced } : {}),
    ...(Array.isArray(policy.degradedSlots) ? { degradedSlots: policy.degradedSlots.slice(0, MAX_DEGRADED_SLOTS).filter((entry) => typeof entry?.slotId === 'string' && entry.slotId.length > 0).map((entry) => ({ slotId: entry.slotId, why: 'level-unknown' as const })) } : {})
  };
}

/** True when this slot's level check is skipped because its level was unknown when the run launched. */
export function levelCheckSkipped(record: Pick<ExecutionRecord, 'routingPolicy'>, slotId: string): boolean {
  return record.routingPolicy?.degradedSlots?.some((entry) => entry.slotId === slotId) === true;
}

/** True when a `routingPolicy` recorded at launch carries the per-requirement flags (runs from before the gate do not). */
export function recordedLevelPolicy(record: Pick<ExecutionRecord, 'routingPolicy'>): { requested: boolean; levelEnforced: boolean } | undefined {
  const policy = record.routingPolicy;
  if (!policy || typeof policy.levelEnforced !== 'boolean') return undefined;
  return { requested: policy.requested === true, levelEnforced: policy.levelEnforced };
}

/**
 * A run without a recorded hard-requirement policy (launched before the gate, or with no worker slots) dispatches the old
 * way, which ignores `Not same worker as`. Refuse such a plan instead of silently dropping an anti-affinity the author
 * asked for; the run stays as it is and the plan is revised or relaunched on a run that enforces it.
 */
function assertHardConstraintsEnforceable(units: readonly ExecutionWorkUnit[], policy: Pick<ExecutionRoutingPolicyV1, 'hardRequirements'> | undefined): void {
  if (policy?.hardRequirements === true) return;
  const unit = units.find((candidate) => candidate.routing?.excludeSameWorkerAs?.length);
  if (unit) throw new Error(`work unit ${unit.id} says Not same worker as, but this run does not enforce worker requirements; relaunch the Squad to use it, or remove that line`);
}

/** True when the run recorded a gate result that makes role, tag, skill, MCP and anti-affinity failures non-fallback. */
export function hardRequirementsActive(record: Pick<ExecutionRecord, 'routingPolicy'>): boolean {
  return record.routingPolicy?.hardRequirements === true;
}

/**
 * Slots a unit's `Not same worker as` references have ever run on: every slot in each referenced
 * unit's claim history (earlier attempts and reassignments), plus its current owner.
 */
export function sameWorkerExclusions(record: Pick<ExecutionRecord, 'workUnits'>, unit: { routing?: WorkUnitRoutingV1 }): Set<string> {
  const excluded = new Set<string>();
  for (const id of unit.routing?.excludeSameWorkerAs ?? []) {
    const reference = record.workUnits?.find((candidate) => candidate.id === id);
    if (!reference) continue;
    for (const entry of reference.history) if (entry.slotId) excluded.add(entry.slotId);
    if (reference.assignedSlotId) excluded.add(reference.assignedSlotId);
    if (reference.claimedBy?.slotId) excluded.add(reference.claimedBy.slotId);
  }
  return excluded;
}

/**
 * The one hard-requirement predicate every assignment path calls (orchestrator claim, assigned-slot
 * dispatch, kickoff reassignment, delivery re-check). Structured, never parsed from reason text:
 * `hardFailures` (role, pinned slot, skill, MCP, same-worker exclusion) are never fallback-eligible;
 * `softFailures` (level, capacity, health) may fall back in advisory mode. Empty for a run with no `routingPolicy`.
 */
export function assignmentRequirementFailures(record: Pick<ExecutionRecord, 'routingPolicy' | 'workUnits' | 'resolvedModels'>, unit: { routing?: WorkUnitRoutingV1; requires?: WorkUnitRequirementsV1 }, slot: { slotId: string; personaId: string }): { hardFailures: string[]; softFailures: string[] } {
  if (!hardRequirementsActive(record)) return { hardFailures: [], softFailures: [] };
  const model = record.resolvedModels.find((candidate) => candidate.slotId === slot.slotId);
  const { hardFailures, softFailures } = unitSlotEligibility(unit, slot, model, sameWorkerExclusions(record, unit), levelCheckSkipped(record, slot.slotId));
  return { hardFailures, softFailures };
}

function describeChosenRoute(unit: { routing?: WorkUnitRoutingV1 }, slot: SlotRouteSnapshotV1, deferred: boolean): string {
  const price = slotRankingPriceUsd(slot, unit.routing?.estimatedContextBytes);
  return `${preferMatchCount(unit.routing, slot)} prefer-role match(es); ${price === undefined ? 'unpriced' : `price ${price}`}${deferred ? '; deferred start' : ''}`.slice(0, MAX_STRING);
}

const KICKOFF_TITLE_BUDGET = 200;

/**
 * The human question for a unit whose worker never started a turn. The fixed wording (unit id,
 * slot id, instructions) is budgeted first; only the title and the earlier-recovery note are cut
 * to fit MAX_STRING, so a long title can never push the slot or the instructions out of the text.
 * Plans reject empty titles, so an untitled unit only reaches here from older records; it gets no brackets.
 */
export function kickoffBlockerQuestion(unit: { id: string; title?: string }, onlySlotId: string | undefined, earlier: string, seat?: SeatRecoveryAccount): string {
  const build = (title: string, note: string) => {
    const name = title ? `"${unit.id}: ${title}"` : unit.id;
    if (onlySlotId && seat) return `Work unit ${name} made no progress, and the only worker slot that can take it (${onlySlotId}) ${seatCause(seat.reason, seat.idleMs, seat.turned)}. ${seatTried(seat)}${note} Check that worker's terminal, then retry the unit or restart the run.`;
    return onlySlotId
      ? `Work unit ${name} made no progress, and the only worker slot that can take it (${onlySlotId}) never started a turn.${note} Check that worker's terminal, then retry the unit or restart the run.`
      : `Work unit ${name} made no progress on every eligible worker slot; none of those workers started a turn.${note} Check the worker terminal, then retry the unit or restart the run.`;
  };
  // The title is a label, so it gets a short share; the earlier-recovery note takes whatever the rest leaves.
  const title = (unit.title ?? '').slice(0, KICKOFF_TITLE_BUDGET);
  const note = earlier.slice(0, Math.max(0, MAX_STRING - build(title, '').length));
  return build(title, note);
}

/** Worker seats able to take this unit now (requirements, hard routing, and routing eligibility when the unit is routed). */
export function capableSeats(record: ExecutionRecord, unit: ExecutionWorkUnit, enforceRouting: boolean): Array<{ slotId: string; personaId: string }> {
  const modelBySlot = resolvedModelsBySlot(record);
  const hardOn = hardRequirementsActive(record);
  return workerSlotsOf(record).filter((slot) => {
    if (!slotReachesRequirements(unit, modelBySlot.get(slot.slotId)) || hardOn && assignmentRequirementFailures(record, unit, slot).hardFailures.length) return false;
    if (!unit.routing) return true;
    const status = unitSlotEligibility(unit, slot, modelBySlot.get(slot.slotId), hardOn ? sameWorkerExclusions(record, unit) : undefined, levelCheckSkipped(record, slot.slotId)).status;
    return enforceRouting ? status === 'PASS' : status !== 'FAIL';
  });
}

/** The one seat that can take a reclaimed READY unit, with its latest no-progress evidence; undefined for a role with 2+ capable seats. */
export function singleSeatOf(record: ExecutionRecord, unit: ExecutionWorkUnit, enforceRouting: boolean): { slotId: string; reason: NoProgressReason; seatRecovery?: ExecutionWorkUnit['seatRecovery'] } | undefined {
  if (unit.state !== 'READY') return undefined;
  const last = [...(unit.noProgressSlots ?? [])].reverse().find((entry) => entry.executionAttempt === record.attempt);
  const capable = capableSeats(record, unit, enforceRouting);
  if (!last || capable.length !== 1 || capable[0].slotId !== last.slotId) return undefined;
  return { slotId: last.slotId, reason: last.reason, ...(unit.seatRecovery?.executionAttempt === record.attempt ? { seatRecovery: unit.seatRecovery } : {}) };
}

/** What a single-seat blocker names: why the claim was reclaimed and what Zana already tried on that seat. */
export interface SeatRecoveryAccount { reason: NoProgressReason; idleMs?: number; turned?: boolean; retried: boolean; respawned?: 'ok' | 'failed' }

function seatCause(reason: NoProgressReason, idleMs: number | undefined, turned: boolean | undefined): string {
  if (reason === NO_PROGRESS_CLAIM_REASON.PROVEN_DEAD || reason === NO_PROGRESS_CLAIM_REASON.AGENT_DEAD) return 'ended its session';
  if (turned === false) return 'never started a turn';
  const minutes = idleMs === undefined ? undefined : Math.max(1, Math.round(idleMs / 60_000));
  return minutes === undefined ? 'stopped producing output' : `stopped producing output for ${minutes} minute${minutes === 1 ? '' : 's'}`;
}

function seatTried(seat: SeatRecoveryAccount): string {
  const tried = [
    ...(seat.respawned === 'ok' ? ['respawned the seat'] : seat.respawned === 'failed' ? ['tried to respawn the seat and could not'] : []),
    ...(seat.retried ? ['retried the unit once on the same seat'] : [])
  ];
  return tried.length ? `Zana ${tried.join(' and ')}; it failed again.` : '';
}

/** The authorized worker slots: every slot except the coordinator's. One definition for dispatch and kickoff recovery. */
function workerSlotsOf(record: ExecutionRecord): Array<{ slotId: string; personaId: string }> {
  return (record.authorizationContext?.slots ?? []).filter((slot) => !isOrchestratorSlotId(slot.slotId));
}

export function createExecutionStore(options: ExecutionStoreOptions) {
  if (options.maxRecords !== undefined && (!Number.isInteger(options.maxRecords) || options.maxRecords < 1)) {
    throw new Error('invalid execution max records');
  }
  if (options.maxEvents !== undefined && (!Number.isInteger(options.maxEvents) || options.maxEvents < 1)) {
    throw new Error('invalid execution max events');
  }
  if (options.maxUsageObservationsPerExecution !== undefined
    && (!Number.isInteger(options.maxUsageObservationsPerExecution) || options.maxUsageObservationsPerExecution < 1)) {
    throw new Error('invalid execution max usage observations per execution');
  }
  if (options.workClaimLeaseMs !== undefined
    && (!Number.isInteger(options.workClaimLeaseMs) || options.workClaimLeaseMs < 1)) {
    throw new Error('invalid execution work claim lease');
  }
  const now = options.now ?? Date.now;
  const id = options.id ?? randomUUID;
  const workClaimLeaseMs = options.workClaimLeaseMs ?? WORK_CLAIM_LEASE_MS;

  /** Issue (or re-issue) the leased claim on `unit` for `slotId` at `timestamp`. */
  function issueClaim(unit: ExecutionWorkUnit, slotId: string, timestamp: number, opts?: { keepIdentity?: boolean }): void {
    unit.state = 'CLAIMED';
    unit.assignedSlotId = slotId;
    // A resumed claim keeps the fence the worker already holds (blockWork preserves it), so the
    // worker's own execution.work.* outcome calls stay valid; a new claim mints a new fence.
    if (!(opts?.keepIdentity && unit.claimId !== undefined)) {
      unit.claimGeneration = (unit.claimGeneration ?? 0) + 1;
      unit.claimId = randomUUID();
    }
    unit.claimedBy = { slotId };
    unit.claimedAt = timestamp;
    unit.leaseExpiresAt = timestamp + workClaimLeaseMs;
    unit.heartbeatAt = timestamp;
    unit.progressAt = timestamp;
    unit.turnCount = 0;
    unit.lastTurnAt = undefined;
    unit.outputLeaseExpiresAt = undefined;
    unit.touched = undefined;
    unit.touchedTruncated = undefined;
    unit.baseline = undefined;
    unit.checkpoint = undefined;
    unit.reclaimedClaim = undefined; // a fresh claim supersedes any reclaimed-idle window
  }
  const maxRecords = Math.min(options.maxRecords ?? MAX_RECORDS, MAX_RECORDS);
  const maxUsageObservationsPerExecution = Math.min(
    options.maxUsageObservationsPerExecution ?? MAX_USAGE_OBSERVATIONS_PER_EXECUTION,
    MAX_USAGE_OBSERVATIONS_PER_EXECUTION
  );
  const maxEvents = Math.min(options.maxEvents ?? MAX_EVENTS, MAX_EVENTS);
  const maxEventsPerExecution = Math.min(options.maxEventsPerExecution ?? MAX_EVENTS_PER_EXECUTION, MAX_EVENTS_PER_EXECUTION);
  const createInJson = options.createInJson === true || options.database === undefined;
  // Ensure the store directory exists once, at construction — not on every
  // persist(). atomicDurableWrite writes tmp+rename within this directory.
  mkdirSync(dirname(options.filePath), { recursive: true });

  type StorageBackend = 'json' | 'sqlite';
  type StorageSnapshot = {
    state: ExecutionStateFile;
    /** Compatibility alias while all mutation paths retain their read snapshot. */
    hash: StorageSnapshot;
    hashes: Record<StorageBackend, string | null>;
    states: Record<StorageBackend, ExecutionStateFile>;
    owners: Map<string, StorageBackend>;
  };
  const emptyState = (): ExecutionStateFile => ({ version: 1, revision: 0, records: [], events: [] });

  function parseState(value: unknown, source: string): ExecutionStateFile {
    try {
      const parsed = value as Partial<ExecutionStateFile>;
      if (Array.isArray(parsed.records)) {
        for (const record of parsed.records) {
          if (!record || typeof record !== 'object') continue;
          if (!Array.isArray(record.deliveries)) record.deliveries = [];
          if (!Array.isArray(record.noticeIntents)) record.noticeIntents = [];
          const legacyWake = (record as ExecutionRecord & { coordinatorWake?: { message: string; createdAt: number } }).coordinatorWake;
          if (!Array.isArray(record.coordinatorWakes)) record.coordinatorWakes = legacyWake ? [{ version: 1, id: `${record.id}:wake:1`, key: `HUMAN_BLOCKER\0\0${record.state}`, cause: 'HUMAN_BLOCKER', stateOrClaimGeneration: record.state, ...legacyWake }] : [];
          record.coordinatorWakes = (record.coordinatorWakes as Array<CoordinatorWakeV1 | { id: string; message: string; createdAt: number }>).map((wake, index) => 'version' in wake ? wake : ({
            version: 1, id: wake.id, key: `HUMAN_BLOCKER\0\0legacy-${index}`, cause: 'HUMAN_BLOCKER', message: wake.message,
            stateOrClaimGeneration: `legacy-${index}`, createdAt: wake.createdAt
          }));
          record.coordinatorWakeSequence ??= record.coordinatorWakes.length;
          delete (record as ExecutionRecord & { coordinatorWake?: unknown }).coordinatorWake;
          for (const delivery of record.deliveries) delivery.manualRetryCount ??= 0;
           record.recoveryGeneration ??= 0;
           record.nativeRecoverySnapshots ??= [];
           record.usageObservations ??= [];
           record.resolvedLaunch ??= legacyResolvedLaunch(record.request ?? {});
           delete (record as ExecutionRecord & { policyResult?: unknown }).policyResult;
           if (record.assembledResult) delete (record.assembledResult as ExecutionAssembledResultV1 & { policy?: unknown }).policy;
          const legacyRequest = record.request as ExecutionRequestSnapshotV1 & { goal?: string };
          if (legacyRequest.objective === undefined && legacyRequest.goal !== undefined) legacyRequest.objective = legacyRequest.goal;
          delete legacyRequest.goal;
           if (typeof record.createdAt === 'number') record.recoveryDeadlineAt ??= record.createdAt + EXECUTION_RECOVERY_TTL_MS;
           if (typeof record.createdAt === 'number') record.attemptStartedAt ??= record.createdAt;
        }
      }
      if (parsed.version !== 1 || !Array.isArray(parsed.records) || !parsed.records.every(validRecord)
        || !Array.isArray(parsed.events) || !parsed.events.every(validEvent) || !Number.isInteger(parsed.revision)) {
        throw new Error('invalid shape');
      }
      return parsed as ExecutionStateFile;
    } catch (error) {
      throw new Error(`corrupt execution store (${source}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function read(): StorageSnapshot {
    const sqlite = readExecutionStoreSqliteState<ExecutionStateFile>(options.database, 'execution-store');
    const bytes = readRawFile(options.filePath);
    const states = {
      // Keep immutable owner snapshots separate from the merged mutable state.
      // Otherwise a mutation changes both sides of the persist comparison.
      json: bytes ? clone(parseState(JSON.parse(bytes.toString('utf8')), 'JSON')) : emptyState(),
      sqlite: sqlite ? clone(parseState(sqlite.value, 'SQLite')) : emptyState()
    };
    const owners = new Map<string, StorageBackend>();
    // SQLite wins an accidental duplicate so its existing execution is never hidden.
    for (const record of states.json.records) owners.set(record.id, 'json');
    for (const record of states.sqlite.records) owners.set(record.id, 'sqlite');
    const state = emptyState();
    state.records = clone([...states.sqlite.records, ...states.json.records.filter((record) => owners.get(record.id) === 'json')]);
    const eventOwner = (event: ExecutionEvent): StorageBackend | undefined => owners.get(event.executionId);
    state.events = clone([...states.sqlite.events.filter((event) => eventOwner(event) === 'sqlite'), ...states.json.events.filter((event) => eventOwner(event) === 'json')]);
    state.revision = Math.max(states.sqlite.revision, states.json.revision);
    const snapshot: StorageSnapshot = {
      state,
      hash: undefined as unknown as StorageSnapshot,
      hashes: { json: bytes ? hashBytes(bytes) : null, sqlite: sqlite?.hash ?? null },
      states,
      owners
    };
    snapshot.hash = snapshot;
    return snapshot;
  }

  function persist(state: ExecutionStateFile, snapshot: StorageSnapshot): void {
    for (const record of state.records) {
      record.deliveries ??= [];
      record.noticeIntents ??= [];
      record.deliveries = record.deliveries.filter((delivery) => {
        if (delivery.state === 'DELIVERED') return delivery.deliveredAt === undefined || now() - delivery.deliveredAt < DELIVERED_RETENTION_MS;
        if (delivery.state === 'FAILED') return now() - delivery.updatedAt < DELIVERED_RETENTION_MS;
        return true;
      });
      for (const unit of record.workUnits ?? []) unit.history = unit.history.slice(-MAX_UNIT_LIST * 10);
      const observations = record.usageObservations ?? [];
      if (observations.length > maxUsageObservationsPerExecution) {
        const compacted = observations.slice(0, observations.length - maxUsageObservationsPerExecution);
        record.usageBaseline = usageRollup(compacted, record.usageBaseline);
        record.usageObservations = observations.slice(-maxUsageObservationsPerExecution);
      } else record.usageObservations = observations;
      if ((record.blockers?.length ?? 0) > MAX_WORK_UNITS) {
        const activeBlockers = record.blockers!.filter((blocker) => !blocker.resolved);
        const resolved = record.blockers!.filter((blocker) => blocker.resolved).slice(-(MAX_WORK_UNITS - activeBlockers.length));
        record.blockers = [...resolved, ...activeBlockers];
      }
    }
    const active = state.records.filter((record) => !terminalStates.has(record.state));
    const protectedTerminalIds = new Set(state.records
      .filter((record) => terminalStates.has(record.state) && now() - record.updatedAt < EXECUTION_RETENTION_MS)
      .map((record) => record.id));
    const retainedTerminalIds = new Set(state.records
      .filter((record) => terminalStates.has(record.state) && !protectedTerminalIds.has(record.id))
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, maxRecords)
      .map((record) => record.id));
    const retainedIds = new Set([...protectedTerminalIds, ...retainedTerminalIds, ...active.map((record) => record.id)]);
    if (maxRecords === MAX_RECORDS && protectedTerminalIds.size > maxRecords) {
      throw new Error('execution retention pressure: protected history exceeds storage limit');
    }
    state.records = state.records.filter((record) => retainedIds.has(record.id));
    state.events = compactEvents(state.events, maxEventsPerExecution, maxEvents);
    if (!state.records.every(validRecord) || !state.events.every(validEvent)) throw new Error('invalid execution state before persistence');
    const recordsByBackend: Record<StorageBackend, ExecutionRecord[]> = { json: [], sqlite: [] };
    for (const record of state.records) {
      const owner = snapshot.owners.get(record.id) ?? (createInJson ? 'json' : 'sqlite');
      recordsByBackend[owner].push(record);
    }
    const ownerForEvent = (event: ExecutionEvent): StorageBackend => {
      const owner = snapshot.owners.get(event.executionId);
      if (owner) return owner;
      if (recordsByBackend.sqlite.some((record) => record.id === event.executionId)) return 'sqlite';
      return createInJson ? 'json' : 'sqlite';
    };
    const desired: Record<StorageBackend, ExecutionStateFile> = {
      json: { version: 1, revision: snapshot.states.json.revision, records: recordsByBackend.json, events: [] },
      sqlite: { version: 1, revision: snapshot.states.sqlite.revision, records: recordsByBackend.sqlite, events: [] }
    };
    for (const event of state.events) desired[ownerForEvent(event)].events.push(event);
    for (const backend of ['json', 'sqlite'] as const) {
      const next = desired[backend];
      const previous = snapshot.states[backend];
      const changed = JSON.stringify({ version: next.version, records: next.records, events: next.events })
        !== JSON.stringify({ version: previous.version, records: previous.records, events: previous.events });
      if (!changed) continue;
      next.revision = previous.revision + 1;
      if (backend === 'sqlite') {
        if (!options.database) throw new Error('execution SQLite backend is unavailable');
        writeExecutionStoreSqliteState(options.database, 'execution-store', next, snapshot.hashes.sqlite);
      } else {
        atomicDurableWrite(options.filePath, Buffer.from(JSON.stringify(next)), { expectedHash: snapshot.hashes.json });
      }
    }
  }

  async function claim(input: ExecutionClaimInput) {
    if (input.launchKind !== undefined && input.launchKind !== 'team') throw new Error('invalid execution launch kind');
    const request = normalizeRequest(input.request);
    if (typeof input.summary === 'string' && input.summary.length > SQUAD_SUMMARY_MAX_CHARS) {
      throw new Error(squadStoredFieldTooLong('summary', input.summary.length));
    }
    const workUnits = input.workUnits === undefined ? undefined : normalizePlan(input.workUnits, isDurableCoordination(input.coordinationMode));
    if (workUnits) assertHardConstraintsEnforceable(workUnits, input.routingPolicy);
    if (input.launchKind !== undefined && input.launchKind !== request.launchKind) {
      throw new Error('execution launch kind disagrees with request snapshot');
    }
    if (input.launchDisplay !== undefined && !sameLaunchDisplay(input.launchDisplay, request.launchDisplay)) {
      throw new Error('execution launch display disagrees with request snapshot');
    }
    const bounded = {
      callerPrincipalId: string(input.callerPrincipalId, 'caller principal id'),
      projectId: string(input.projectId, 'project id'),
      teamId: string(input.teamId, 'team id'),
      launchKind: request.launchKind,
      ...(request.launchDisplay === undefined ? {} : { launchDisplay: request.launchDisplay }),
      jobTitle: string(input.jobTitle, 'job title'),
      ...(input.summary === undefined ? {} : { summary: string(input.summary, 'summary') }),
      requestDigest: string(input.requestDigest, 'request digest'),
      launchRequestId: string(input.launchRequestId, 'launch request id'),
      request,
      resolvedModels: input.resolvedModels.map(normalizeModelSnapshot),
      ...(input.routingPolicy ? { routingPolicy: normalizeRoutingPolicy(input.routingPolicy) } : {}),
      ...(workUnits ? { workUnits, blockers: [] } : {}),
      ...(input.coordinationMode ? { coordinationMode: input.coordinationMode } : {}),
      ...(input.origin ? { origin: input.origin } : {}),
      ...(input.proposal ? { proposal: {
        id: string(input.proposal.id, 'proposal id'),
        proposerKind: input.proposal.proposerKind,
        proposerId: string(input.proposal.proposerId, 'proposer id'),
        ...(input.proposal.proposerTitle === undefined ? {} : { proposerTitle: string(input.proposal.proposerTitle, 'proposer title') })
      } } : {}),
      ...(input.reportTo ? { reportTo: {
        kind: input.reportTo.kind === 'thread' ? 'thread' as const : 'pty' as const,
        id: string(input.reportTo.id, 'report target id'),
        role: input.reportTo.role === 'proposer' ? 'proposer' as const : 'owner' as const,
        ...(input.reportTo.title === undefined ? {} : { title: string(input.reportTo.title, 'report target title') })
      } } : {})
    };
    const localReport = !bounded.reportTo && !bounded.proposal && bounded.callerPrincipalId === LOCAL_COMPOSER_PRINCIPAL;
    return storeQueue.run(async () => {
      const snapshot = read();
      const existing = snapshot.state.records.find((record) =>
        record.callerPrincipalId === bounded.callerPrincipalId && record.launchRequestId === bounded.launchRequestId);
      if (existing) {
        return existing.requestDigest === bounded.requestDigest
          ? { outcome: 'replay' as const, record: clone(existing) }
          : { outcome: 'conflict' as const, record: clone(existing) };
      }
      if (snapshot.state.records.filter((record) => !terminalStates.has(record.state)).length >= maxRecords) {
        throw new Error('execution active record limit reached');
      }
      const timestamp = now();
      const resolvedLaunch = input.resolveLaunchOptions ? await input.resolveLaunchOptions() : legacyResolvedLaunch(request);
      if (!validResolvedLaunch(resolvedLaunch)) throw new Error('invalid resolved launch snapshot');
      const resolvedChecks = input.resolveNamedChecks ? await input.resolveNamedChecks(resolvedLaunch) : [];
      if (!validResolvedChecks(resolvedChecks)) throw new Error('invalid resolved named checks');
      const target = request.target;
      if (target && (resolvedLaunch.worktree.value || resolvedLaunch.onComplete.value !== 'leave')) throw new Error('user-owned target requires worktree false and onComplete leave');
      const reviewedSquadWorktreeBase = input.reviewedSquadWorktreeBase;
      if (reviewedSquadWorktreeBase && !validReviewedSquadWorktreeBase(reviewedSquadWorktreeBase)) {
        throw new Error('invalid reviewed squad worktree base');
      }
      const record: ExecutionRecord = {
        ...bounded, resolvedChecks: clone(resolvedChecks), resolvedLaunch: clone(resolvedLaunch), ...(localReport ? { localReport: true as const } : {}), id: string(id(), 'id'), teamLaunchRequestId: bounded.launchRequestId, attempt: 1, attemptStartedAt: timestamp, state: 'READY', stateVersion: 0, lastEventSequence: 0,
        ...(reviewedSquadWorktreeBase ? { reviewedSquadWorktreeBase: clone(reviewedSquadWorktreeBase) } : {}),
        deliveries: [], noticeIntents: [], recoveryGeneration: 0, recoveryDeadlineAt: timestamp + EXECUTION_RECOVERY_TTL_MS, createdAt: timestamp, updatedAt: timestamp
      };
      snapshot.state.records.push(record);
      append(snapshot.state, record, 'READY', 'info', 'Execution reserved', timestamp);
      persist(snapshot.state, snapshot);
      return { outcome: 'claimed' as const, record: clone(record) };
    });
  }

  async function transition(
    executionId: string,
    expectedStateVersion: number,
    state: ExecutionState,
    severity: ExecutionEvent['severity'],
    summary: string
  ): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      assertActive(record);
      if (!canTransition(record.state, state)) throw new Error(`invalid execution transition ${record.state} -> ${state}`);
      if (state === 'COMPLETED') assertCompletionChecks(record);
      if ((state === 'COMPLETED' || state === 'FAILED') && record.blockers?.some((blocker) => !blocker.resolved)) {
        throw new Error(`cannot transition to ${state} while blockers are unresolved`);
      }
      const fromState = record.state;
      const timestamp = now();
      record.state = state;
      if (state === 'FAILED') {
        const reason = boundReason(summary);
        if (reason) record.failureReason = reason;
      }
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      append(snapshot.state, record, state, severity, string(summary, 'event summary'), timestamp, { kind: 'transition', fromState, toState: state });
      persist(snapshot.state, snapshot);
      return clone(record);
    });
  }

  async function stopForPlanCorrection(executionId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.state === 'STOPPED' && record.timeoutReason === 'plan-correction-cancelled') return clone(record);
      // Correction cancellation is a final owner decision. It wins a concurrent
      // generic stop or launch failure so neither path leaves a resumable record.
      if (record.state === 'COMPLETED') return clone(record);
      const fromState = record.state;
      record.state = 'STOPPED';
      record.timeoutReason = 'plan-correction-cancelled';
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, 'STOPPED', 'info', 'Execution cancelled during plan correction', record.updatedAt, {
        kind: fromState === 'STOPPED' ? 'event' : 'transition',
        ...(fromState === 'STOPPED' ? {} : { fromState, toState: 'STOPPED' })
      });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function setSquadWorktree(
    executionId: string,
    expectedStateVersion: number,
    squadWorktree: SquadWorktreeRecord
  ): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      if (!squadWorktree || typeof squadWorktree !== 'object'
        || !hasOnlyKeys(squadWorktree as unknown as Record<string, unknown>, ['path', 'branch', 'baseBranch', 'ownership', 'targetKind'])) {
        throw new Error('invalid squad worktree record');
      }
      const reattachingWorktree = record.squadWorktree !== undefined;
      const ownership = squadWorktree.ownership ?? 'managed';
      if (ownership !== 'managed' && ownership !== 'user') throw new Error('invalid squad worktree ownership');
      if (ownership === 'user' && squadWorktree.targetKind !== 'project-root' && squadWorktree.targetKind !== 'worktree') {
        throw new Error('invalid squad worktree target kind');
      }
      if (ownership === 'managed' && squadWorktree.targetKind !== undefined) throw new Error('invalid squad worktree target kind');
      const path = string(squadWorktree.path, 'squad worktree path');
      const branch = string(squadWorktree.branch, 'squad worktree branch');
      if (!path.trim() || !branch.trim()) throw new Error('invalid squad worktree record');
      const baseBranch = squadWorktree.baseBranch === undefined
        ? undefined
        : string(squadWorktree.baseBranch, 'squad worktree base branch');
      if (baseBranch !== undefined && !baseBranch.trim()) throw new Error('invalid squad worktree record');
      if (record.squadWorktree) {
        if (record.squadWorktree.branch !== branch
          || (record.squadWorktree.ownership ?? 'managed') !== ownership) {
          throw new Error('squad worktree already differs');
        }
        if (record.squadWorktree.path === path &&
          (record.squadWorktree.baseBranch || !baseBranch)) return clone(record);
      }
      record.squadWorktree = {
        path,
        branch,
        ...(baseBranch !== undefined ? { baseBranch } : {}),
        ...(ownership === 'user' ? { ownership, targetKind: squadWorktree.targetKind } : {})
      };
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', reattachingWorktree ? 'Squad worktree reattached' : 'Squad worktree prepared', record.updatedAt, { kind: 'event' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /** Mark terminal worktree effects only after their whole generation completed. */
  async function markSquadWorktreeTerminalEffects(
    executionId: string,
    expectedStateVersion: number
  ): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      if (!terminalStates.has(record.state) || !record.squadWorktree) throw new Error('terminal squad worktree is unavailable');
      if (record.terminalWorktreeEffectsStateVersion === expectedStateVersion) return clone(record);
      record.terminalWorktreeEffectsStateVersion = expectedStateVersion;
      record.updatedAt = now();
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * Record that the terminal report for `attempt` was handled. Idempotent; keyed on attempt
   * (not stateVersion, which notice acks bump), so it never bumps stateVersion.
   */
  async function markReported(executionId: string, attempt: number): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (!terminalStates.has(record.state) || !(executionReportTarget(record) || isLocalReportRecord(record))) throw new Error('terminal report target is unavailable');
      if (record.attempt !== attempt) throw new Error('stale execution attempt');
      if (reportedAttempt(record) === attempt) return clone(record);
      record.reportNoticeVersion = attempt;
      // A build from before reportNoticeVersion reads this key, so it does not type a proposer's report again.
      if (record.proposal) record.proposalNoticeVersion = attempt;
      record.updatedAt = now();
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * Record that a human blocker was reported to the run's report target. Idempotent; keeps the
   * open blockers' ids, newest {@link MAX_REPORTED_BLOCKER_IDS}. Like {@link markReported} it never bumps stateVersion.
   */
  async function markBlockerReported(executionId: string, blockerId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (!executionReportTarget(record)) throw new Error('report target is unavailable');
      const safeBlockerId = string(blockerId, 'blocker id');
      if (!record.blockers?.some((blocker) => blocker.id === safeBlockerId)) throw new Error('execution blocker not found');
      if (record.reportedBlockerIds?.includes(safeBlockerId)) return clone(record);
      // Drop ids of blockers that are resolved or gone first, so the cap never evicts an open one.
      const open = new Set((record.blockers ?? []).filter((blocker) => !blocker.resolved).map((blocker) => blocker.id));
      const kept = (record.reportedBlockerIds ?? []).filter((id) => open.has(id));
      record.reportedBlockerIds = [...kept, safeBlockerId].slice(-MAX_REPORTED_BLOCKER_IDS);
      record.updatedAt = now();
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /** Terminal lifecycle action completed. Leave preserves checkout but closes its action surface. */
  async function disposeSquadWorktree(
    executionId: string,
    expectedStateVersion: number,
    disposition: 'left' | 'deleted'
  ): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      if (!terminalStates.has(record.state) || !record.squadWorktree) throw new Error('terminal squad worktree is unavailable');
      if (disposition === 'deleted' && isUserOwnedSquadWorktree(record.squadWorktree)) {
        throw new Error('a user-owned squad target is never deleted');
      }
      if (disposition === 'left') record.squadWorktreeDisposition = 'left';
      else {
        record.squadWorktree = undefined;
        record.squadWorktreeDisposition = undefined;
      }
      record.updatedAt = now();
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /** Reserve exactly one successor request for an eligible timed-out source. */
  async function reserveTimeoutRecovery(executionId: string, expectedStateVersion: number, clientRequestId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const requestId = string(clientRequestId, 'recovery request id');
      // Same click retry replays even after reservation advanced stateVersion.
      if (record.successorLaunchRequestId && record.recoveryRequestId === requestId) return clone(record);
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      if (record.state !== 'STOPPED' || record.timeoutReason !== 'unresolved-blocker' || record.dismissedAt !== undefined) {
        throw new Error('execution recovery is not allowed');
      }
      if (record.successorLaunchRequestId) {
        if (record.recoveryRequestId !== requestId) throw new Error('execution recovery already reserved');
        return clone(record);
      }
      record.recoveryRequestId = requestId;
      record.successorLaunchRequestId = `${record.id}:recovery:${requestId}`;
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Timed-out execution recovery reserved', record.updatedAt, { kind: 'reservation' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function linkTimeoutSuccessor(executionId: string, clientRequestId: string, successorExecutionId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.recoveryRequestId !== string(clientRequestId, 'recovery request id')) throw new Error('execution recovery request mismatch');
      const successorId = string(successorExecutionId, 'successor execution id');
      if (record.successorExecutionId && record.successorExecutionId !== successorId) throw new Error('execution recovery successor conflict');
      if (record.successorExecutionId) return clone(record);
      record.successorExecutionId = successorId;
      record.stateVersion += 1; record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Timed-out execution successor linked', record.updatedAt, { kind: 'event' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * One serialized deadline decision used by watchdog and polling callers. The due time
   * is derived inside the queue from the live record (progress anchor, open human
   * blockers), never from a caller-supplied value, so a resolution that committed
   * first always wins. An open human blocker pauses the idle deadline up to a bounded
   * wait: one `warned` decision precedes the stop; the terminal transition and its
   * reason persist together.
   */
  async function decideDeadline(executionId: string, timings: DeadlineTimings): Promise<{ kind: 'continue' | 'warned' | 'stopped'; record: ExecutionRecord }> {
    if (!Number.isFinite(timings.deadlineMs) || timings.deadlineMs <= 0 || !Number.isFinite(timings.blockedWaitMs) || timings.blockedWaitMs < 0) throw new Error('invalid deadline decision');
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const timestamp = now();
      if (terminalStates.has(record.state)) return { kind: 'continue' as const, record: clone(record) };
      const plan = planDeadline(record, timings, timestamp);
      if (!plan || timestamp < plan.at) return { kind: 'continue' as const, record: clone(record) };
      if (plan.phase === 'blocked-warn') {
        record.blockedWarnedAt = timestamp;
        record.stateVersion += 1;
        record.updatedAt = timestamp;
        append(snapshot.state, record, record.state, 'warning', 'Execution will stop soon: unresolved blocker has waited too long', timestamp, { kind: 'event' });
        persist(snapshot.state, snapshot.hash);
        return { kind: 'warned' as const, record: clone(record) };
      }
      const blocked = plan.phase === 'blocked-stop';
      const fromState = record.state;
      record.state = 'STOPPED';
      record.timeoutReason = blocked ? 'unresolved-blocker' : 'idle';
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      append(snapshot.state, record, 'STOPPED', 'warning', blocked ? 'Execution timed out with unresolved blocker' : 'Execution timed out', timestamp, { kind: 'transition', fromState, toState: 'STOPPED' });
      persist(snapshot.state, snapshot.hash);
      return { kind: 'stopped' as const, record: clone(record) };
    });
  }

  async function event(
    executionId: string,
    expectedStateVersion: number,
    severity: ExecutionEvent['severity'],
    summary: string
  ): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      assertActive(record);
      const timestamp = now();
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      append(snapshot.state, record, record.state, severity, string(summary, 'event summary'), timestamp, { kind: 'event' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * Appends one persistent, bounded run-warning event. Unlike `event` it needs no state version: a launch
   * warning is advisory and must not race members that bump the version while the launch settles.
   */
  async function warning(
    executionId: string,
    input: { slots: readonly unknown[] } | { slotId: string; summary: string }
  ): Promise<void> {
    const workerSlot = 'summary' in input ? input : undefined;
    if (!workerSlot && !('slots' in input && input.slots.length)) return;
    await storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      assertActive(record);
      const timestamp = now();
      if (workerSlot) {
        // A worker warning names its slot so the board and Inbox can tie it to one card.
        append(snapshot.state, record, record.state, 'warning', boundReason(workerSlot.summary), timestamp, { kind: 'event', eventType: 'failure', slotId: boundReason(workerSlot.slotId, 120) });
      } else {
        const slots = (input as { slots: readonly unknown[] }).slots;
        record.failedWorkerSlots = boundFailedWorkerSlots(slots);
        append(snapshot.state, record, record.state, 'warning', boundReason(`${slots.length} Team slot(s) failed to launch: ${formatFailedSlots(slots)}`), timestamp, { kind: 'event', eventType: 'failure' });
      }
      record.updatedAt = timestamp;
      persist(snapshot.state, snapshot.hash);
    });
  }

  /**
   * Spends one coordinator respawn of a worker slot. The check and the increment happen in one serialized,
   * persisted write, so concurrent callers can never exceed `cap`. The attempt (or the cap refusal, as a
   * warning) is recorded as an event. Authority is the caller's: it must already be the bound orchestrator.
   */
  async function reserveWorkerRespawn(executionId: string, slotId: string, cap: number = DEFAULT_WORKER_RESPAWN_CAP): Promise<WorkerRespawnReservation> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      assertActive(record);
      if (isOrchestratorSlotId(slotId)) return { ok: false as const, reason: 'orchestrator-slot' as const };
      if (!workerSlotsOf(record).some((slot) => slot.slotId === slotId)) return { ok: false as const, reason: 'unknown-slot' as const };
      if (record.state !== 'RUNNING') return { ok: false as const, reason: 'not-running' as const };
      const limit = Math.max(0, Math.min(cap, 100));
      const spent = record.workerRespawns?.[slotId] ?? 0;
      const timestamp = now();
      if (spent >= limit) {
        // The refusal is recorded once per slot: a coordinator that keeps asking must not grow the event log.
        if (record.workerRespawnCapNoted?.[slotId] === undefined) {
          record.workerRespawnCapNoted = { ...(record.workerRespawnCapNoted ?? {}), [slotId]: 1 };
          append(snapshot.state, record, record.state, 'warning', boundReason(`Worker ${slotId} was not respawned: the limit of ${limit} respawn(s) is used up`), timestamp, { kind: 'event', eventType: 'failure', slotId: boundReason(slotId, 120) });
          record.updatedAt = timestamp;
          persist(snapshot.state, snapshot.hash);
        }
        return { ok: false as const, reason: 'cap' as const, count: spent, cap: limit };
      }
      const next = { ...(record.workerRespawns ?? {}), [slotId]: spent + 1 };
      if (Object.keys(next).length > MAX_WORKER_RESPAWN_SLOTS) return { ok: false as const, reason: 'cap' as const, count: spent, cap: limit };
      record.workerRespawns = next;
      record.updatedAt = timestamp;
      persist(snapshot.state, snapshot.hash);
      return { ok: true as const, count: spent + 1, cap: limit };
    });
  }

  /**
   * Settle a reservation once the host has answered. A refusal before anything was started gives the count back
   * (`refund`), so a respawn that never began does not use up the slot's budget; a started respawn is recorded.
   */
  async function settleWorkerRespawn(
    executionId: string,
    slotId: string,
    outcome: { refund: true } | { started: { count: number; cap: number } }
  ): Promise<void> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const timestamp = now();
      if ('refund' in outcome) {
        const spent = record.workerRespawns?.[slotId] ?? 0;
        if (spent <= 0) return;
        const next = { ...(record.workerRespawns ?? {}) };
        if (spent === 1) delete next[slotId]; else next[slotId] = spent - 1;
        if (Object.keys(next).length > 0) record.workerRespawns = next; else delete record.workerRespawns;
        if (record.workerRespawnCapNoted) delete record.workerRespawnCapNoted[slotId];
        record.updatedAt = timestamp;
        persist(snapshot.state, snapshot.hash);
        return;
      }
      if (terminalStates.has(record.state)) return;
      append(snapshot.state, record, record.state, 'info', boundReason(`Respawned worker ${slotId} (${outcome.started.count} of ${outcome.started.cap})`), timestamp, { kind: 'event', eventType: 'progress', slotId: boundReason(slotId, 120) });
      record.updatedAt = timestamp;
      persist(snapshot.state, snapshot.hash);
    });
  }

  async function command(
    executionId: string,
    expectedStateVersion: number,
    summary: string,
    slotId?: string
  ): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      assertActive(record);
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      const timestamp = now();
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      append(snapshot.state, record, record.state, 'info', string(summary, 'event summary'), timestamp, { kind: 'command', ...(slotId === undefined ? {} : { slotId: string(slotId, 'slot id') }) });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function producerEvent(
    executionId: string,
    input: {
      id: string;
      slotId?: string;
      producerRole?: 'worker' | 'orchestrator';
      type: NonNullable<ExecutionEvent['eventType']>;
      severity: ExecutionEvent['severity'];
      summary: string;
      detail?: string;
      blocker?: { question: string; options?: string[] };
      attention?: boolean;
      progress?: { completed: number; total: number };
      references?: Array<{ label: string; uri: string }>;
    }
  ): Promise<{ outcome: 'accepted' | 'replay'; event: ExecutionEvent }> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      assertActive(record);
      const eventId = string(input.id, 'event id');
      const existing = snapshot.state.events.find((event) => event.executionId === record.id && event.id === eventId);
      if (existing) return { outcome: 'replay' as const, event: clone(existing) };
      if ((input.type === 'blocker') !== !!input.blocker || (input.type === 'blocker' && !validBlocker(input.blocker))) {
        throw new Error('invalid execution blocker');
      }
      const timestamp = now();
      const event: ExecutionEvent = {
        id: eventId, executionId: record.id, attempt: record.attempt,
        sequence: (record.lastEventSequence ?? nextSequence(snapshot.state, record.id) - 1) + 1, state: record.state, stateVersion: record.stateVersion,
        kind: 'event', eventType: input.type, severity: input.severity,
        summary: string(input.summary, 'event summary'), createdAt: timestamp,
        ...(input.slotId === undefined ? {} : { slotId: string(input.slotId, 'slot id') }),
        ...(input.producerRole === undefined ? {} : { producerRole: input.producerRole }),
        ...(input.detail === undefined ? {} : { detail: string(input.detail, 'event detail') }),
        ...(input.blocker === undefined ? {} : { blocker: clone(input.blocker) }),
        ...(input.attention === undefined ? {} : { attention: input.attention }),
        ...(input.progress === undefined ? {} : { progress: validProgress(input.progress) ? clone(input.progress) : (() => { throw new Error('invalid execution progress'); })() }),
        ...(input.references === undefined ? {} : { references: Array.isArray(input.references) && input.references.length <= 20 && input.references.every(validReference) ? clone(input.references) : (() => { throw new Error('invalid execution references'); })() })
      };
      record.lastEventSequence = event.sequence;
      snapshot.state.events.push(event);
      persist(snapshot.state, snapshot.hash);
      return { outcome: 'accepted' as const, event: clone(event) };
    });
  }

  async function setAuthorizationContext(
    executionId: string,
    expectedStateVersion: number,
    authorizationContext: TeamLaunchAuthorizationContextV1,
    authorizationContextDigest: string,
    resolvedTransport?: ResolvedSquadTransport
  ): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      if (record.authorizationContext || !validAuthorizationContext(authorizationContext)) throw new Error('invalid execution authorization context');
      record.authorizationContext = clone(authorizationContext);
      record.authorizationContextDigest = string(authorizationContextDigest, 'authorization context digest');
      if (resolvedTransport && validResolvedTransport(resolvedTransport)) record.resolvedTransport = clone(resolvedTransport);
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Team authorization context recorded', record.updatedAt);
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function prepareLaunchIntent(
    executionId: string,
    expectedStateVersion: number,
    intent: Omit<ExecutionLaunchIntentV1, 'preparedAt' | 'dispatchedAt'>
  ): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      if (record.launchIntent || !validLaunchIntent({ ...intent, version: 1, preparedAt: now() })) throw new Error('invalid execution launch intent');
      record.launchIntent = { ...clone(intent), version: 1, preparedAt: now() };
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Team launch intent prepared', record.updatedAt);
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * Bind a fresh owner session. `reportKind` moves an owner's report target to that session,
   * so the reports follow the agent that now owns the run; a proposer's target never moves.
   */
  async function addEffectiveOwner(executionId: string, principalId: string, reportKind?: ExecutionReportTarget['kind']): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const safePrincipalId = string(principalId, 'effective owner principal id');
      const owners = new Set(record.effectiveOwnerPrincipalIds ?? []);
      owners.add(safePrincipalId);
      record.effectiveOwnerPrincipalIds = [...owners];
      if (reportKind && record.reportTo?.role === 'owner') {
        record.reportTo = { kind: reportKind === 'thread' ? 'thread' : 'pty', id: safePrincipalId, role: 'owner', ...(record.reportTo.title === undefined ? {} : { title: record.reportTo.title }) };
      }
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Execution monitor rebound', record.updatedAt);
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function removeEffectiveOwner(executionId: string, principalId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const safePrincipalId = string(principalId, 'effective owner principal id');
      record.effectiveOwnerPrincipalIds = (record.effectiveOwnerPrincipalIds ?? []).filter((owner) => owner !== safePrincipalId);
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Execution monitor binding revoked', record.updatedAt);
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function rotateRecoveryGeneration(executionId: string, expectedStateVersion: number, expectedGeneration: number, generation: number): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      assertActive(record);
      if ((record.recoveryGeneration ?? 0) !== expectedGeneration || generation <= expectedGeneration) {
        throw new Error('stale execution recovery generation');
      }
      record.recoveryGeneration = generation;
      record.effectiveOwnerPrincipalIds = [];
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'warning', 'Execution recovery grant rotated', record.updatedAt);
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * Trusted hosts capture only native restore identity. State-version CAS prevents
   * a stale slot report from replacing a newer execution generation.
   */
  async function upsertNativeRecoverySnapshot(
    executionId: string,
    expectedStateVersion: number,
    input: Omit<ExecutionNativeRecoverySnapshotV1, 'version' | 'capturedAt'> & { capturedAt?: number }
  ): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      const captured = { ...clone(input), version: 1 as const, capturedAt: input.capturedAt ?? now() };
      if (!validNativeRecoverySnapshot(captured) || captured.attempt !== record.attempt) throw new Error('invalid native recovery snapshot');
      const existing = record.nativeRecoverySnapshots ?? [];
      record.nativeRecoverySnapshots = [...existing.filter((entry) => entry.slotId !== captured.slotId), captured];
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Native recovery snapshot captured', record.updatedAt);
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * Forget a slot's native recovery snapshot (#579): a seat that is between sessions must not be resumed into the
   * conversation it just closed. The next session writes its own. Returns the record unchanged when there is none.
   */
  async function clearNativeRecoverySnapshot(executionId: string, slotId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const existing = record.nativeRecoverySnapshots ?? [];
      const retained = existing.filter((entry) => entry.slotId !== string(slotId, 'slot id'));
      if (retained.length === existing.length) return clone(record);
      record.nativeRecoverySnapshots = retained;
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Native recovery snapshot cleared for a fresh session', record.updatedAt);
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * Record the trusted host's first automated MCP catalogue selection for a slot.
   * Retries return that exact value; any changed selection is a durable conflict.
   */
  async function recordAutomatedMcpCatalogueProvenance(
    executionId: string,
    slotId: string,
    input: Omit<ExecutionSlotMcpCatalogueProvenanceV1, 'version'>
  ): Promise<ExecutionSlotMcpCatalogueProvenanceV1> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const safeSlotId = string(slotId, 'slot id');
      const provenance = { version: 1 as const, ...clone(input) };
      if (!validAutomatedMcpCatalogueProvenance(provenance)) throw new Error('invalid automated MCP catalogue provenance');
      const existing = record.automatedMcpCatalogueProvenance?.[safeSlotId];
      if (existing) {
        if (!equalAutomatedMcpCatalogueProvenance(existing, provenance)) {
          throw new Error(`automated MCP catalogue provenance mismatch for slot ${safeSlotId}`);
        }
        return clone(existing);
      }
      if (Object.keys(record.automatedMcpCatalogueProvenance ?? {}).length >= MAX_AUTOMATED_MCP_CATALOGUE_SLOTS) {
        throw new Error('automated MCP catalogue provenance slot limit reached');
      }
      record.automatedMcpCatalogueProvenance = {
        ...record.automatedMcpCatalogueProvenance,
        [safeSlotId]: provenance
      };
      record.updatedAt = now();
      persist(snapshot.state, snapshot.hash);
      return clone(provenance);
    });
  }

  async function beginRetry(executionId: string, expectedStateVersion: number): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      if (record.state !== 'BLOCKED' || record.successorExecutionId) throw new Error('execution retry is not allowed');
      const fromState = record.state;
      beginRetryAttempt(record, now());
      append(snapshot.state, record, record.state, 'info', 'Execution retry started', record.updatedAt, { kind: 'transition', fromState, toState: 'STARTING' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /** Reset retained work and reserve its replacement launch in one terminal-state CAS. */
  async function beginRetainedRecovery(executionId: string, expectedStateVersion: number, opts?: { keepSlotIds?: ReadonlySet<string> }): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      if ((record.state !== 'FAILED' && record.state !== 'STOPPED') || record.successorExecutionId
        || record.state === 'STOPPED' && record.timeoutReason === 'unresolved-blocker') throw new Error('execution retry is not allowed');
      const fromState = record.state;
      resetRetainedWork(record, opts);
      beginRetryAttempt(record, now());
      append(snapshot.state, record, record.state, 'info', 'Execution retained recovery started', record.updatedAt, { kind: 'transition', fromState, toState: 'STARTING' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * A fresh-plan recovery invalidates only identities from prior attempts, and
   * only after its replacement launch succeeded. Current-attempt captures may
   * race the cleanup, so they are deliberately retained.
   */
  async function clearPriorNativeRecoverySnapshots(executionId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const retained = (record.nativeRecoverySnapshots ?? []).filter((entry) => entry.attempt >= record.attempt);
      if (retained.length === (record.nativeRecoverySnapshots ?? []).length) return clone(record);
      record.nativeRecoverySnapshots = retained;
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Prior native recovery snapshots cleared after fresh-plan launch', record.updatedAt);
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function mutateRecord(executionId: string, expectedStateVersion: number | undefined, operation: (record: ExecutionRecord, timestamp: number) => void, summary: string | ((record: ExecutionRecord) => string)): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (expectedStateVersion !== undefined && record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      assertActive(record);
      const timestamp = now();
      operation(record, timestamp);
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      append(snapshot.state, record, record.state, 'info', typeof summary === 'string' ? summary : summary(record), timestamp, { kind: 'command' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function registerPlan(executionId: string, expectedStateVersion: number, units: ExecutionWorkUnitInput[], resolvedChecks?: ExecutionResolvedCheckV1[]): Promise<ExecutionRecord> {
    if (Buffer.byteLength(JSON.stringify(units), 'utf8') > MAX_EXECUTION_PLAN_BYTES) throw new Error(`execution plan exceeds ${MAX_EXECUTION_PLAN_BYTES} bytes`);
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      assertActive(record);
      // Job-team plans registered dynamically by a coordinator must meet the SAME
      // strict bar as work supplied at claim (store.ts:492): every mutating unit
      // needs a non-empty file scope and every unit needs verification. Otherwise a
      // scope-less mutating unit passes registration but `scopesOverlap` treats it
      // as overlapping every other mutation, falsely serializing the whole plan.
      const normalized = normalizePlan(units, isDurableCoordination(record.coordinationMode));
      assertHardConstraintsEnforceable(normalized, record.routingPolicy);
      if (record.workUnits?.length) {
        if (JSON.stringify(originalPlanInputs(record.workUnits)) === JSON.stringify(normalized.map(stripWorkUnitState))) {
          return clone(record);
        }
        throw new Error('execution plan already registered with different work units');
      }
      const timestamp = now();
      record.workUnits = normalized;
      if (resolvedChecks !== undefined) {
        if (!validResolvedChecks(resolvedChecks)) throw new Error('invalid resolved named checks');
        record.resolvedChecks = clone(resolvedChecks);
      }
      record.blockers = [];
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      append(snapshot.state, record, record.state, 'info', 'Execution plan registered', timestamp, { kind: 'command' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function claimWork(executionId: string, expectedStateVersion: number, authority: ExecutionCohortAuthority, workUnitId: string, assignedSlotId?: string): Promise<ExecutionRecord> {
    return mutateRecord(executionId, expectedStateVersion, (record, timestamp) => {
      const unit = findUnit(record, workUnitId);
      if (authority.role === 'orchestrator' && assignedSlotId === undefined) throw new Error('coordinator assignment requires assigned slot id');
      const slotId = authority.role === 'worker' ? authority.slotId : string(assignedSlotId, 'assigned slot id');
      if (authority.role === 'worker' && assignedSlotId && assignedSlotId !== authority.slotId) throw new Error('worker cannot claim another slot assignment');
      // Stale coordinator retries can race a persisted completion. Same-owner
      // claims and completed work are replays, not evidence of a broken DAG.
      if (unit.state === 'COMPLETED') return;
      if (unit.state === 'CLAIMED' && unit.assignedSlotId === slotId) return;
      if (record.resourceBlock) throw new Error(record.resourceBlock.reason);
      if (unit.state !== 'READY') throw new Error('work unit is not ready');
      if (unit.assignedSlotId && unit.assignedSlotId !== slotId) throw new Error('work unit is assigned to another slot');
      if (authority.role === 'orchestrator') {
        if (slotId === authority.slotId || isOrchestratorSlotId(slotId)) throw new Error('coordinator must assign work to a worker slot');
        assertAuthorizedSlot(record, slotId);
      }
      assertScopeAvailable(record, unit);
      const requirementSlot = workerSlotsOf(record).find((candidate) => candidate.slotId === slotId);
      if (requirementSlot) {
        const { hardFailures } = assignmentRequirementFailures(record, unit, requirementSlot);
        if (hardFailures.length) throw new Error(`work unit ${workUnitId} cannot run on ${slotId}: ${hardFailures.join('; ')}`);
      }
      issueClaim(unit, slotId, timestamp);
      unit.attempt += 1;
      unit.failureCode = undefined;
      unit.failure = undefined;
      unit.history.push({ action: 'claimed', slotId, attempt: unit.attempt, at: timestamp });
    }, `Work unit claimed: ${workUnitId}`);
  }

  /**
   * Runtime escalation for a READY step no slot can ever take. Replaces the old terminal
   * `NO_QUALIFIED_ROUTE` failure: the unit parks BLOCKED behind an engine-raised coordinator blocker
   * (escalated to the human by the stale-blocker sweep). A BLOCKED unit is no longer READY, so repeated
   * dispatch passes cannot raise it twice; the numeric suffix keeps ids unique across later retries.
   */
  /** Engine-raised blockers have no worker. Each (kind, unit) pair gets its own identity so slot-addressed delivery and parked holds never merge two of them. */
  function noRouteBlockerSlotId(unitId: string): string { return `engine:no-route:${unitId}`.slice(0, MAX_STRING); }

  function blockNoQualifiedRoute(record: ExecutionRecord, unit: ExecutionWorkUnit, workerSlots: Array<{ slotId: string; personaId: string }>, unmet: string[], timestamp: number, unknownLevels = false): string {
    const prior = (record.blockers ?? []).filter((blocker) => blocker.noRoute && blocker.workUnitId === unit.id).length;
    const blockerId = `no-route:${record.attempt}:${unit.id}:${unit.attempt}:${prior}`;
    const roles = [...new Set(workerSlots.map((slot) => slot.personaId))].slice(0, 8).join(', ') || 'none';
    const needs = [...new Set(unmet)].slice(0, 4).join('; ') || 'a worker this Squad does not have';
    const question = (unknownLevels
      ? `Step ${unit.title ? `${unit.id}: ${unit.title}` : unit.id} is waiting because Zana cannot tell what level any worker in this Squad runs at (worker levels are unknown). Roles offered: ${roles}. Reply to skip this step, or cancel the run and fix the Squad.`
      : `No worker in this Squad can do step ${unit.title ? `${unit.id}: ${unit.title}` : unit.id} (needs ${needs}). Roles offered: ${roles}. Reply to skip this step, or cancel the run and fix the plan.`).slice(0, MAX_STRING);
    unit.unknownSince = undefined;
    unit.state = 'BLOCKED';
    unit.history.push({ action: 'blocked', attempt: unit.attempt, at: timestamp, detail: 'no qualified worker for this step' });
    record.blockers ??= [];
    record.blockers.push({ id: blockerId, workUnitId: unit.id, slotId: noRouteBlockerSlotId(unit.id), question, audience: 'coordinator', noRoute: true, resolved: false, createdAt: timestamp });
    record.state = 'BLOCKED';
    return blockerId;
  }

  /**
   * Engine-driven auto-dispatch: assign every currently-READY work unit to a free
   * worker slot and return the assignments so the service can push each to its
   * live session. Generic + Rule-6-clean — a unit's `preferredRole` matches a
   * slot's opaque `personaId` (no tier/domain literal in core); with no match (or
   * none set) it round-robins onto any free worker slot. A slot is "free" when it
   * holds no CLAIMED unit; a unit whose mutating file scope overlaps one already
   * in flight (incl. one just claimed in this pass) is left READY for a later
   * cascade. Reads the live record inside the store queue — no optimistic version
   * needed, this is the engine, not a client — and bumps the version ONLY when it
    * actually assigns or writes first-time shadow evidence; later idle cascades
    * remain true no-ops (no spurious event/bump).
   */
  async function dispatchReady(executionId: string, opts?: { deprioritizeSlotId?: string; enforceRouting?: boolean; deferredSlotIds?: ReadonlySet<string> }): Promise<{ record: ExecutionRecord; assignments: ExecutionDispatchAssignment[]; noRouteBlockerIds: string[] }> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const assignments: ExecutionDispatchAssignment[] = [];
      const noRouteBlockerIds: string[] = [];
      const slots = record.authorizationContext?.slots;
      if (!terminalStates.has(record.state) && !record.resourceBlock && record.workUnits?.length && slots?.length) {
        const workerSlots = workerSlotsOf(record);
        const busy = new Set((record.workUnits ?? []).filter((unit) => unit.state === 'CLAIMED' && unit.assignedSlotId).map((unit) => unit.assignedSlotId!));
        const freeSlots = workerSlots.filter((slot) => !busy.has(slot.slotId));
        const modelBySlot = resolvedModelsBySlot(record);
        // Soft-deprioritize the slot whose completion/release triggered this
        // cascade: it just finished a turn and is still winding down, so send the
        // next unit to a genuinely-idle peer FIRST. It stays eligible (sorted
        // last, not removed) so a single-worker team still dispatches to it. An
        // explicit assignedSlotId / preferredRole match still wins over this order.
        if (opts?.deprioritizeSlotId) {
          freeSlots.sort((a, b) => Number(a.slotId === opts.deprioritizeSlotId) - Number(b.slotId === opts.deprioritizeSlotId));
        }
        const timestamp = now();
        let decisionsChanged = false;
        const hardOn = hardRequirementsActive(record);
        const rankOrder = new Map(workerSlots.map((slot, position) => [slot.slotId, position]));
        for (const unit of record.workUnits ?? []) {
          if (unit.state !== 'READY') continue;
          const excludedSlots = new Set((unit.noProgressSlots ?? [])
            .filter((entry) => entry.executionAttempt === record.attempt)
            .map((entry) => entry.slotId));
          // `Not same worker as`: every slot in the referenced steps' claim history is hard-excluded (never a fallback).
          const sameWorker = hardOn ? sameWorkerExclusions(record, unit) : undefined;
          const eligibilityOf = (slot: { slotId: string; personaId: string }) => unitSlotEligibility(unit, slot, modelBySlot.get(slot.slotId), sameWorker, levelCheckSkipped(record, slot.slotId));
          // One ranking for enforced and advisory dispatch under a recorded policy; legacy runs keep the old order.
          const rankFree = <T extends { slotId: string }>(entries: T[]): T[] => entries
            .map((entry) => {
              const slot = workerSlots.find((candidate) => candidate.slotId === entry.slotId)!;
              const snapshot = slotRouteSnapshot(slot, modelBySlot.get(entry.slotId));
              return { entry, position: rankOrder.get(entry.slotId) ?? 0, slotId: entry.slotId, priceUsd: slotRankingPriceUsd(snapshot, unit.routing?.estimatedContextBytes), deferred: opts?.deferredSlotIds?.has(entry.slotId) === true, preferMatches: preferMatchCount(unit.routing, snapshot) };
            })
            .sort((a, b) => compareCheapestFit(a, b, opts?.deprioritizeSlotId) || a.position - b.position)
            .map((ranked) => ranked.entry);
          let recommendation: string | undefined;
          let routeImpossible = false;
          if (unit.routing) {
            // Decision applies to assignment about to claim this unit, so use
            // next attempt value. A later no-op dispatch sees same identity.
            const decisionAttempt = unit.attempt + 1;
            const key = `${unit.id}\0${decisionAttempt}\0${unit.routing.version}`;
            const existing = record.routingDecisions?.some((decision) => `${decision.workUnitId}\0${decision.attempt}\0${decision.policyVersion}` === key);
            if (!existing) {
              const candidates = workerSlots.map((slot) => {
                const eligibility = eligibilityOf(slot);
                return { slotId: slot.slotId, status: eligibility.status, reasons: eligibility.reasons, ...(eligibility.estimatedInputUsd === undefined ? {} : { estimatedInputUsd: eligibility.estimatedInputUsd }), pricingCatalogId: eligibility.pricingCatalogId, pricingCatalogVersion: eligibility.pricingCatalogVersion };
              });
              if (opts?.enforceRouting && candidates.length && candidates.every((candidate) => candidate.status === 'UNKNOWN')) {
                // Facts might recover on the next inventory snapshot, so wait, but only for a bounded time:
                // past ALL_UNKNOWN_ESCALATE_MS the step escalates through the same no-route blocker.
                if (unit.unknownSince === undefined) { unit.unknownSince = timestamp; decisionsChanged = true; }
                if (timestamp - unit.unknownSince >= ALL_UNKNOWN_ESCALATE_MS) {
                  noRouteBlockerIds.push(blockNoQualifiedRoute(record, unit, workerSlots, [], timestamp, true));
                  decisionsChanged = true;
                }
                continue;
              }
              if (unit.unknownSince !== undefined) { unit.unknownSince = undefined; decisionsChanged = true; }
              const passingFree = candidates.filter((candidate) => candidate.status === 'PASS' && !excludedSlots.has(candidate.slotId) && freeSlots.some((slot) => slot.slotId === candidate.slotId));
              const qualified = hardOn ? rankFree(passingFree) : passingFree.sort((left, right) => {
                if (left.estimatedInputUsd === undefined && right.estimatedInputUsd !== undefined) return 1;
                if (left.estimatedInputUsd !== undefined && right.estimatedInputUsd === undefined) return -1;
                return (left.estimatedInputUsd ?? 0) - (right.estimatedInputUsd ?? 0) || left.slotId.localeCompare(right.slotId);
              });
              const decision: RoutingDecisionV1 = {
                workUnitId: unit.id, attempt: decisionAttempt, policyVersion: 1, observedStateVersion: record.stateVersion,
                pricingCatalogId: MODEL_PRICING_CATALOG_ID,
                pricingCatalogVersion: MODEL_PRICING_CATALOG_VERSION,
                ...(qualified[0] ? { recommendedSlotId: qualified[0].slotId } : {}), candidates: candidates.map(({ pricingCatalogId: _id, pricingCatalogVersion: _version, ...candidate }) => candidate)
              };
              record.routingDecisions = [...(record.routingDecisions ?? []), decision]
                .sort((left, right) => left.observedStateVersion - right.observedStateVersion || left.workUnitId.localeCompare(right.workUnitId))
                .slice(-MAX_ROUTING_DECISIONS_PER_EXECUTION);
              decisionsChanged = true;
              recommendation = decision.recommendedSlotId;
              routeImpossible = candidates.length === 0 || candidates.every((candidate) => candidate.status === 'FAIL');
            } else if (!opts?.enforceRouting) {
              const decision = record.routingDecisions?.find((candidate) => `${candidate.workUnitId}\0${candidate.attempt}\0${candidate.policyVersion}` === key);
              recommendation = decision?.recommendedSlotId;
              routeImpossible = !recommendation && (decision?.candidates.length === 0 || decision?.candidates.every((candidate) => candidate.status === 'FAIL')) === true;
            } else {
              // Shadow evidence is immutable. Enforcement must re-evaluate free
              // slots, because availability changes without incrementing attempt.
              const candidates = workerSlots.map((slot) => {
                const eligibility = eligibilityOf(slot);
                return { slotId: slot.slotId, status: eligibility.status, estimatedInputUsd: eligibility.estimatedInputUsd };
              });
              // An earlier (advisory or pre-outage) decision does not resolve an all-UNKNOWN roster: the bounded wait still applies.
              if (opts?.enforceRouting && candidates.length && candidates.every((candidate) => candidate.status === 'UNKNOWN')) {
                if (unit.unknownSince === undefined) { unit.unknownSince = timestamp; decisionsChanged = true; }
                if (timestamp - unit.unknownSince >= ALL_UNKNOWN_ESCALATE_MS) {
                  noRouteBlockerIds.push(blockNoQualifiedRoute(record, unit, workerSlots, [], timestamp, true));
                  decisionsChanged = true;
                }
                continue;
              }
              if (unit.unknownSince !== undefined) { unit.unknownSince = undefined; decisionsChanged = true; }
              const passingFree = candidates.filter((candidate) => candidate.status === 'PASS' && !excludedSlots.has(candidate.slotId) && freeSlots.some((slot) => slot.slotId === candidate.slotId));
              const qualified = hardOn ? rankFree(passingFree) : passingFree.sort((left, right) => {
                if (left.estimatedInputUsd === undefined && right.estimatedInputUsd !== undefined) return 1;
                if (left.estimatedInputUsd !== undefined && right.estimatedInputUsd === undefined) return -1;
                return (left.estimatedInputUsd ?? 0) - (right.estimatedInputUsd ?? 0) || left.slotId.localeCompare(right.slotId);
              });
              recommendation = qualified[0]?.slotId;
              routeImpossible = candidates.length === 0 || candidates.every((candidate) => candidate.status === 'FAIL');
            }
          }
          // A hard requirement no roster slot (busy or free, after `Not same worker as` exclusion) can meet never
          // waits and never falls back, in any mode. It escalates (coordinator, then human) instead of failing the step.
          const hardImpossible = hardOn && !!unit.routing && workerSlots.length > 0 && workerSlots.every((slot) => eligibilityOf(slot).hardFailures.length > 0);
          const skillsUnreachable = !!(unit.requires?.skills?.length || unit.requires?.mcpServers?.length) && workerSlots.length > 0 && !workerSlots.some((slot) => slotReachesRequirements(unit, modelBySlot.get(slot.slotId)));
          if (hardImpossible || (opts?.enforceRouting && routeImpossible) || skillsUnreachable) {
            const unmet = workerSlots.flatMap((slot) => { const eligibility = eligibilityOf(slot); return eligibility.hardFailures.length ? eligibility.hardFailures : eligibility.reasons; });
            if (skillsUnreachable && !unmet.length) unmet.push(unit.requires?.mcpServers?.length && !unit.requires.skills?.length ? 'an allowed MCP server' : 'an allowed skill');
            noRouteBlockerIds.push(blockNoQualifiedRoute(record, unit, workerSlots, unmet, timestamp));
            decisionsChanged = true;
            continue;
          }
          if (!freeSlots.length) break;
          // Never claim a mutating unit whose file scope overlaps one already in
          // flight (incl. one just claimed in this pass) — leave it READY.
          try { assertScopeAvailable(record, unit); } catch { continue; }
          let index = -1;
          if (unit.assignedSlotId) {
            index = freeSlots.findIndex((slot) => slot.slotId === unit.assignedSlotId);
            if (index < 0) continue;
            // A coordinator-assigned slot is still held to the hard requirements; it is never claimed around them.
            if (hardOn && assignmentRequirementFailures(record, unit, freeSlots[index]).hardFailures.length) continue;
          }
          if (index < 0 && opts?.enforceRouting && unit.routing) {
            if (!recommendation) continue;
            index = freeSlots.findIndex((slot) => slot.slotId === recommendation);
            if (index < 0) continue;
          }
          if (index < 0) {
            // Cheapest-fit: persona filter (preferredRole, when any free slot matches), then
            // price / live-before-deferred / just-finished via the shared comparator; a stable
            // sort keeps the existing free-slot order as the final tie-break.
            let open = freeSlots.map((slot, position) => ({ slot, position })).filter((entry) => !excludedSlots.has(entry.slot.slotId));
            // A slot that cannot reach a required skill never takes the unit (AC3), routed or not.
            if (unit.requires?.skills?.length || unit.requires?.mcpServers?.length) open = open.filter((entry) => slotReachesRequirements(unit, modelBySlot.get(entry.slot.slotId)));
            if (unit.routing) {
              // Advisory routing still decides who may take the unit: PASS slots first, then non-FAIL;
              // only when every open slot fails does the existing first-free/cheapest semantics apply.
              const verdict = new Map(open.map((entry) => [entry.slot.slotId, eligibilityOf(entry.slot)]));
              // Hard failures (role, tag, skill, MCP, same-worker) never fall back; only level/capacity-style misses may.
              if (hardOn) open = open.filter((entry) => verdict.get(entry.slot.slotId)!.hardFailures.length === 0);
              const passing = open.filter((entry) => verdict.get(entry.slot.slotId)!.status === 'PASS');
              const nonFail = open.filter((entry) => verdict.get(entry.slot.slotId)!.status !== 'FAIL');
              open = passing.length ? passing : nonFail.length ? nonFail : open;
            }
            // Under a recorded policy `Prefer role` ranks (it never filters); legacy runs keep the preferredRole filter.
            const preferred = !hardOn && unit.preferredRole ? open.filter((entry) => entry.slot.personaId === unit.preferredRole) : [];
            const pool = preferred.length ? preferred : open;
            const ranked = pool.map((entry) => {
              const snapshot = slotRouteSnapshot(entry.slot, modelBySlot.get(entry.slot.slotId));
              return {
                position: entry.position,
                slotId: entry.slot.slotId,
                priceUsd: slotRankingPriceUsd(snapshot, unit.routing?.estimatedContextBytes),
                deferred: opts?.deferredSlotIds?.has(entry.slot.slotId) === true,
                ...(hardOn ? { preferMatches: preferMatchCount(unit.routing, snapshot) } : {})
              };
            }).sort((a, b) => compareCheapestFit(a, b, opts?.deprioritizeSlotId));
            if (ranked.length) index = ranked[0].position;
          }
          if (index < 0) continue;
          const slot = freeSlots[index];
          if (hardOn && unit.routing) {
            // Record the route actually taken on this attempt's decision (decision attempt = claiming attempt).
            const decision = record.routingDecisions?.find((candidate) => candidate.workUnitId === unit.id && candidate.attempt === unit.attempt + 1);
            if (decision) {
              decision.chosenSlotId = slot.slotId;
              decision.chosenReason = describeChosenRoute(unit, slotRouteSnapshot(slot, modelBySlot.get(slot.slotId)), opts?.deferredSlotIds?.has(slot.slotId) === true);
              decisionsChanged = true;
            }
          }
           unit.state = 'CLAIMED';
           unit.assignedSlotId = slot.slotId;
           unit.claimGeneration = (unit.claimGeneration ?? 0) + 1;
           unit.claimId = randomUUID();
           unit.claimedBy = { slotId: slot.slotId };
           unit.claimedAt = timestamp;
           unit.leaseExpiresAt = timestamp + workClaimLeaseMs;
           unit.heartbeatAt = timestamp;
           unit.progressAt = timestamp;
           unit.turnCount = 0;
          unit.attempt += 1;
          unit.failureCode = undefined;
          unit.failure = undefined;
          unit.history.push({ action: 'claimed', slotId: slot.slotId, attempt: unit.attempt, at: timestamp });
          freeSlots.splice(index, 1);
           assignments.push({ workUnitId: unit.id, slotId: slot.slotId, title: unit.title, task: unit.task, claimId: unit.claimId, claimGeneration: unit.claimGeneration, ...(unit.files?.length ? { files: unit.files } : {}), ...(unit.verification?.length ? { verification: unit.verification } : {}) });
        }
        if (assignments.length || decisionsChanged) {
          record.coordinatorState = 'PARKED';
          // Shadow records are durable evidence. They advance version without an
          // assignment event, preserving true no-op behavior on later calls.
          record.stateVersion += 1;
          record.updatedAt = timestamp;
          if (assignments.length) append(snapshot.state, record, record.state, 'info', `Coordinator parked; auto-dispatched ${assignments.length} ready work unit(s)`, timestamp, { kind: 'command' });
          if (noRouteBlockerIds.length) append(snapshot.state, record, record.state, 'warning', `No qualified worker for ${noRouteBlockerIds.length} work unit(s); escalated to the coordinator`, timestamp, { kind: 'command' });
          persist(snapshot.state, snapshot.hash);
        }
      }
      return { record: clone(record), assignments, noRouteBlockerIds };
    });
  }

  async function replaceResolvedModels(executionId: string, resolvedModels: ResolvedModelSnapshotV1[]): Promise<ExecutionRecord> {
    return mutateRecord(executionId, undefined, (record) => {
      record.resolvedModels = mergeFrozenRoster(record.resolvedModels, resolvedModels.map(normalizeModelSnapshot));
    }, 'Team route facts refreshed');
  }

  async function failRouteFacts(executionId: string): Promise<ExecutionRecord> {
    return mutateRecord(executionId, undefined, (record, timestamp) => {
      for (const unit of record.workUnits ?? []) {
        if (!unit.routing || unit.state !== 'READY') continue;
        unit.state = 'FAILED';
        unit.failureCode = 'ROUTE_FACTS_UNAVAILABLE';
        unit.failure = 'authorized worker route facts could not be refreshed';
        unit.history.push({ action: 'failed', attempt: unit.attempt, at: timestamp, detail: unit.failure });
      }
      deriveReadiness(record);
    }, 'Work routing facts unavailable');
  }

  async function completeWork(executionId: string, expectedStateVersion: number, authority: ExecutionCohortAuthority, workUnitId: string, result: string, claim?: { claimId: string; claimGeneration: number }, requireClaim = false, structuredResult?: unknown, passedChecks?: readonly string[]): Promise<ExecutionRecord> {
    let loopNote: string | undefined;
    return mutateRecord(executionId, expectedStateVersion, (record, timestamp) => {
      const unit = findUnit(record, workUnitId);
      if (structuredResult !== undefined && !unit.output) throw new Error('structuredResult requires a work output declaration');
      // Report the loop-specific contract before validating its generated output schema.
      const verdict = unit.loop ? loopVerdictOf({ structuredResult } as ExecutionWorkUnit) : undefined;
      if (unit.loop && !verdict) throw new Error('a loop review must report a verdict of PASS or CHANGES');
      authorizeWorkOutput(unit, structuredResult);
      if (record.blockers?.some((blocker) => !blocker.resolved && blocker.workUnitId === workUnitId)) {
        throw new Error('work unit has unresolved blockers');
      }
      if (unit.state === 'COMPLETED') return;
      if (workCheckReferences(record, unit).some(reference => !passedChecks?.includes(reference) || !record.resolvedChecks?.some(check => check.reference === reference))) throw new Error('required named checks have not passed');
      if (workCheckReferences(record, unit).length && unit.state !== 'CLAIMED') throw new Error('stale work claim');

      // Non-destructive completion for the sanctioned reclaim→finish race, WITHOUT
      // letting a stale worker resurrect or clobber a unit. A doc worker is routinely
      // silent for a full lease window during a long think / tool phase, so the
      // reconcile reclaims its (still-live) claim; the worker then finishes and wants
      // to complete under its now-STALE claim. The old CLAIMED-by-this-slot + fence
      // code threw that finished result away and the unit churned reclaim→redispatch
      // forever (runs b56e63f5, e531f415). We accept it — but ONLY the exact reclaimed
      // claim, and ONLY while the unit is still READY (unclaimed). The moment anything
      // newer supersedes it — a fresh claim (even to the SAME slot; slot ids are reused
      // across worker restarts), a retry, or a fresh-slot reassignment — reclaimedClaim
      // is cleared and the completion is rejected, so a stale generation can never
      // overwrite a replacement worker (the claim-generation fence still governs a live
      // CLAIMED unit) and a terminal / reassigned unit is never resurrected or stolen.
      const isWorker = authority.role === 'worker';
      if (isWorker) {
        if (unit.state === 'CLAIMED') {
          // Live claim: only the current holder, with a matching fence, may complete.
          // (service maps 'another slot' → DENIED.)
          if (unit.assignedSlotId !== authority.slotId) throw new Error('work unit is assigned to another slot');
          assertClaimFence(unit, claim, requireClaim);
        } else if (unit.state === 'READY' && unit.reclaimedClaim) {
          // Reclaimed-but-still-idle: accept the finished result from the exact claim
          // we reclaimed, provided no reassignment has re-pointed the unit elsewhere.
          const reclaimed = unit.reclaimedClaim;
          if (reclaimed.slotId !== authority.slotId) throw new Error('work unit is not claimed');
          if (unit.assignedSlotId !== undefined && unit.assignedSlotId !== authority.slotId) {
            throw new Error('work unit is assigned to another slot');
          }
          if ((requireClaim || claim) && (!claim || claim.claimId !== reclaimed.claimId || claim.claimGeneration !== reclaimed.claimGeneration)) {
            throw new Error('stale work claim');
          }
        } else {
          // Not CLAIMED and not a reclaimed-idle unit (READY-reassigned, FAILED,
          // BLOCKED, …): a stale worker must never resurrect or clobber it.
          throw new Error('work unit is not claimed');
        }
      } else {
        // Owner / coordinator: keep the strict live-claim + fence contract.
        if (unit.state !== 'CLAIMED') throw new Error('work unit is not claimed');
        assertClaimFence(unit, claim, requireClaim);
      }
      unit.state = 'COMPLETED';
      const slotId = unit.assignedSlotId ?? unit.reclaimedClaim?.slotId ?? authority.slotId;
      unit.reclaimedClaim = undefined;
      clearClaim(unit);
      unit.result = string(result, 'work unit result');
      unit.structuredResult = structuredResult === undefined ? undefined : clone(structuredResult);
      unit.passedChecks = passedChecks ? [...passedChecks] : undefined;
      unit.history.push({ action: 'completed', slotId, attempt: unit.attempt, at: timestamp, detail: unit.result });
      loopNote = (verdict ? applyLoopVerdict(record, unit, verdict, timestamp) : undefined) ?? reopenLoopReview(record, unit, timestamp);
      deriveReadiness(record);
    }, () => loopNote ?? `Work unit completed: ${workUnitId}`);
  }

  async function failWork(executionId: string, expectedStateVersion: number, authority: ExecutionCohortAuthority, workUnitId: string, failure: string, failureCode: ExecutionFailureCode = 'UNKNOWN', claim?: { claimId: string; claimGeneration: number }, requireClaim = false, structuredResult?: unknown, checkFailure?: { reference: string; result: ExecutionCheckResultV1 }): Promise<ExecutionRecord> {
    return mutateRecord(executionId, expectedStateVersion, (record, timestamp) => {
      const unit = findUnit(record, workUnitId);
      assertUnitAuthority(unit, authority);
      if (record.blockers?.some((blocker) => !blocker.resolved && blocker.workUnitId === workUnitId)) {
        throw new Error('work unit has unresolved blockers');
      }
      if (unit.state !== 'CLAIMED') throw new Error('work unit is not claimed');
      assertClaimFence(unit, claim, requireClaim);
      if (!failureCodes.has(failureCode)) throw new Error('invalid execution work unit failure code');
      if (checkFailure) {
        if (!validEngineCheckFailure(checkFailure)) throw new Error('invalid engine check failure');
        if (!workCheckReferences(record, unit).includes(checkFailure.reference) || !record.resolvedChecks?.some(check => check.reference === checkFailure.reference)) throw new Error('check failure does not bind work unit');
        const bounded = validateStructuredJson(checkFailure, MAX_ENGINE_CHECK_JSON_BYTES);
        if (!bounded.ok) throw new Error(bounded.reason);
        structuredResult = bounded.value;
      } else {
        structuredResult = authorizeFailureEvidence(unit, structuredResult);
      }
      unit.state = 'FAILED';
      const slotId = unit.assignedSlotId;
      clearClaim(unit);
      unit.failureCode = failureCode;
      unit.failure = string(failure, 'work unit failure');
      if (structuredResult !== undefined) unit.structuredResult = clone(structuredResult);
      unit.history.push({ action: 'failed', slotId, attempt: unit.attempt, at: timestamp, detail: unit.failure });
      applyFailureRetry(record, unit, timestamp);
      deriveReadiness(record);
    }, `Work unit failed: ${workUnitId}`);
  }

  async function releaseWork(executionId: string, expectedStateVersion: number, authority: ExecutionCohortAuthority, workUnitId: string, claim?: { claimId: string; claimGeneration: number }, requireClaim = false): Promise<ExecutionRecord> {
    return mutateRecord(executionId, expectedStateVersion, (record, timestamp) => {
      const unit = findUnit(record, workUnitId);
      assertUnitAuthority(unit, authority);
      if (unit.state !== 'CLAIMED') throw new Error('work unit is not claimed');
      assertClaimFence(unit, claim, requireClaim);
      unit.state = 'READY';
      unit.history.push({ action: 'released', slotId: unit.assignedSlotId, attempt: unit.attempt, at: timestamp });
      clearClaim(unit);
      unit.assignedSlotId = undefined;
      unit.reclaimedClaim = undefined;
    }, `Work unit released: ${workUnitId}`);
  }

  async function heartbeatWork(executionId: string, expectedStateVersion: number, authority: ExecutionCohortAuthority, workUnitId: string, claim: { claimId: string; claimGeneration: number; turnCount?: number }): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      assertActive(record);
      const unit = findUnit(record, workUnitId);
      assertUnitAuthority(unit, authority);
      if (unit.state !== 'CLAIMED') throw new Error('work unit is not claimed');
      if (unit.claimId !== claim.claimId || unit.claimGeneration !== claim.claimGeneration) throw new Error('stale work claim');
      const timestamp = now();
      let changed = false;
      if (claim.turnCount !== undefined) {
        if (!validNonNegativeInteger(claim.turnCount)) throw new Error('invalid work claim turn count');
        const maxTurns = record.request.policy?.maxTurnsPerClaim;
        if (maxTurns !== undefined && claim.turnCount > maxTurns) throw new Error('work claim turn limit exceeded');
        const nextTurnCount = Math.max(unit.turnCount ?? 0, claim.turnCount);
        changed ||= nextTurnCount !== unit.turnCount;
        if (nextTurnCount > (unit.turnCount ?? 0)) unit.lastTurnAt = timestamp;
        unit.turnCount = nextTurnCount;
        // A real completed turn proves the kickoff succeeded — clear the churn
        // counter so a later mid-work stall/reclaim is never mislabeled as a
        // never-started kickoff and cannot trip the block escape hatch.
        if (nextTurnCount > 0 && unit.kickoffFailures !== undefined) { unit.kickoffFailures = undefined; changed = true; }
      }
      if ((unit.leaseExpiresAt ?? 0) - timestamp <= HEARTBEAT_PERSIST_REMAINING_MS) {
        unit.heartbeatAt = timestamp;
        unit.leaseExpiresAt = timestamp + workClaimLeaseMs;
        changed = true;
      }
      // A cohort-authenticated worker heartbeat is genuine progress (unlike raw
      // byte output), so advance the stall clock whenever this call mutates.
      if (changed) unit.progressAt = timestamp;
      if (changed) {
        record.stateVersion += 1;
        record.updatedAt = timestamp;
        append(snapshot.state, record, record.state, 'info', `Work claim heartbeat: ${workUnitId}`, timestamp, { kind: 'command' });
        persist(snapshot.state, snapshot.hash);
      }
      return clone(record);
    });
  }

  /** Renew the lease of the unit currently CLAIMED by `slotId`, driven by host-observed
   * worker output activity (see host.ts `PtyManager` `'data'` → `renewWorkerLease`). This
   * is the engine-owned liveness signal that makes lease expiry MEAN "no worker output for
   * a full lease window" rather than "turn took longer than 90s" — a live, streaming worker
   * keeps its lease fresh and is never reclaimed as silent, while a hung one lets the lease
   * expire on its own. Unlike {@link heartbeatWork} there is no cohort authority or
   * stateVersion fence (this is not a principal mutation) and NO event append (output is
   * far too frequent to log). Cheap: only persists when the lease is within
   * {@link HEARTBEAT_PERSIST_REMAINING_MS} of expiry, so a hot output stream is a no-op. */
  async function renewWorkerLease(executionId: string, slotId: string, options?: { advanceProgress?: boolean; output?: boolean; sessionId?: string }): Promise<ExecutionRecord | undefined> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record || terminalStates.has(record.state)) return undefined;
      const unit = (record.workUnits ?? []).find((candidate) =>
        candidate.state === 'CLAIMED' && candidate.assignedSlotId === slotId && candidate.claimId !== undefined);
      if (!unit) return undefined;
      if (!claimSessionMatches(unit, options?.sessionId)) return undefined;
      const timestamp = now();
      // Output has its own lease so "is this worker streaming" is never confused with a lease kept alive by agent state.
      const outputStale = options?.output === true && (unit.outputLeaseExpiresAt ?? 0) - timestamp <= HEARTBEAT_PERSIST_REMAINING_MS;
      if ((unit.leaseExpiresAt ?? 0) - timestamp > HEARTBEAT_PERSIST_REMAINING_MS && !outputStale) return clone(record);
      unit.heartbeatAt = timestamp;
      unit.leaseExpiresAt = Math.max(unit.leaseExpiresAt ?? 0, timestamp + workClaimLeaseMs);
      if (options?.output) unit.outputLeaseExpiresAt = timestamp + workClaimLeaseMs;
      // Only real worker OUTPUT advances the stall clock. The agent-state renewal
      // in `reconcileActive` passes `advanceProgress: false` so a silent-but-alive
      // worker can still be stall-reclaimed even though its lease is kept fresh.
      if (options?.advanceProgress) unit.progressAt = timestamp;
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /** Bind the CURRENT claim of `workUnitId` to the session its assignment is delivered to (the fence for
   * {@link renewWorkerLease} / {@link recordClaimSignal}). No-op unless `claimId` is still the unit's claim. Cleared with the claim. */
  async function bindClaimSession(executionId: string, workUnitId: string, claimId: string, sessionId: string): Promise<boolean> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record || terminalStates.has(record.state)) return false;
      const unit = (record.workUnits ?? []).find((candidate) => candidate.id === workUnitId);
      if (!unit || unit.state !== 'CLAIMED' || unit.claimId !== claimId || !unit.claimedBy || !validString(sessionId)) return false;
      if (unit.claimedBy.sessionId === sessionId) return true;
      unit.claimedBy.sessionId = sessionId;
      persist(snapshot.state, snapshot.hash);
      return true;
    });
  }

  /**
   * Record per-claim signals from the claim's OWN worker events: a finished turn and/or files the
   * worker wrote (paths already confined and hashed by the caller). Matches the unit CLAIMED by
   * `slotId`; a late event after the claim ended is dropped. Advances `progressAt` (not the lease) on a new signal.
   * Persists only on a change (new path or new hash, or a turn) so a hot write loop stays cheap.
   */
  async function recordClaimSignal(executionId: string, slotId: string, signal: { turn?: boolean; writes?: ReadonlyArray<{ path: string; hash: string }>; sessionId?: string }): Promise<boolean> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record || terminalStates.has(record.state)) return false;
      const unit = (record.workUnits ?? []).find((candidate) =>
        candidate.state === 'CLAIMED' && candidate.assignedSlotId === slotId && candidate.claimId !== undefined);
      if (!unit) return false;
      if (!claimSessionMatches(unit, signal.sessionId)) return false;
      const timestamp = now();
      let changed = false;
      if (signal.turn) { unit.lastTurnAt = timestamp; changed = true; }
      for (const write of signal.writes ?? []) {
        if (typeof write.path !== 'string' || !write.path || write.path.length > MAX_CLAIM_TOUCHED_PATH_LENGTH || typeof write.hash !== 'string' || !write.hash || write.hash.length > 128) continue;
        const touched = unit.touched ?? (unit.touched = []);
        const existing = touched.find((entry) => entry.path === write.path);
        if (existing) {
          if (existing.hash === write.hash) continue;
          existing.hash = write.hash;
          existing.at = timestamp;
          changed = true;
        } else if (touched.length >= MAX_CLAIM_TOUCHED_PATHS) {
          if (!unit.touchedTruncated) { unit.touchedTruncated = true; changed = true; }
        } else {
          touched.push({ path: write.path, hash: write.hash, at: timestamp });
          changed = true;
        }
      }
      if (!changed) return false;
      // A turn or a new file change is the claim's real forward progress; raw output never is.
      unit.progressAt = timestamp;
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      persist(snapshot.state, snapshot.hash);
      return true;
    });
  }

  /**
   * Persist checkpoint data for a unit. `baseline` is accepted only while the unit's CURRENT claim still
   * matches `baseline.claimId`; `checkpoint` only for a COMPLETED or FAILED unit. Returns false on a mismatch.
   */
  async function recordUnitCheckpoint(executionId: string, workUnitId: string, update: { baseline?: UnitBaseline; checkpoint?: UnitCheckpoint }): Promise<boolean> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      const unit = record?.workUnits?.find((candidate) => candidate.id === workUnitId);
      if (!record || !unit) return false;
      if (update.baseline) {
        if (!validUnitBaseline(update.baseline) || unit.state !== 'CLAIMED' || unit.claimId !== update.baseline.claimId) return false;
        unit.baseline = clone(update.baseline);
      }
      if (update.checkpoint) {
        if (!validUnitCheckpoint(update.checkpoint) || (unit.state !== 'COMPLETED' && unit.state !== 'FAILED')) return false;
        unit.checkpoint = clone(update.checkpoint);
      }
      if (!update.baseline && !update.checkpoint) return false;
      record.stateVersion += 1;
      record.updatedAt = now();
      persist(snapshot.state, snapshot.hash);
      return true;
    });
  }

  /** Return assignments that were never delivered in one engine-owned transaction. */
  async function releaseUndelivered(executionId: string, assignments: ExecutionDispatchAssignment[]): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (terminalStates.has(record.state) || !assignments.length) return clone(record);
      const timestamp = now();
      let released = 0;
      for (const assignment of assignments) {
        const unit = record.workUnits?.find((candidate) => candidate.id === assignment.workUnitId);
        if (unit?.state !== 'CLAIMED' || unit.assignedSlotId !== assignment.slotId) continue;
        unit.state = 'READY';
        unit.history.push({ action: 'released', slotId: unit.assignedSlotId, attempt: unit.attempt, at: timestamp });
        clearClaim(unit);
        unit.assignedSlotId = undefined;
        unit.reclaimedClaim = undefined;
        released += 1;
      }
      if (released) {
        record.stateVersion += 1;
        record.updatedAt = timestamp;
        append(snapshot.state, record, record.state, 'warning', `Released ${released} undelivered work assignment(s)`, timestamp, { kind: 'command' });
        persist(snapshot.state, snapshot.hash);
      }
      return clone(record);
    });
  }

  async function reclaimExpiredClaims(executionId: string, claims: readonly ReclaimExpiredClaimInput[]): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (terminalStates.has(record.state) || !claims.length) return clone(record);
      const timestamp = now();
      let reclaimed = 0;
      for (const claim of claims.slice(0, MAX_WORK_UNITS)) {
        const unit = record.workUnits?.find((candidate) => candidate.id === claim.workUnitId);
        if (!unit || unit.state !== 'CLAIMED' || unit.claimId !== claim.claimId
          || unit.claimGeneration !== claim.claimGeneration
          || ((unit.leaseExpiresAt ?? Infinity) > timestamp && !claim.force)) continue;
        // Count a reclaim of a NEVER-TURNED claim as a kickoff failure (captured
        // BEFORE clearClaim wipes turnCount). This is the churn signature the
        // engine must eventually escape via blockKickoffFailure — a worker that
        // repeatedly accepts the unit but never starts a turn is not making
        // progress, it is stuck at delivery.
        if ((unit.turnCount ?? 0) === 0 && unit.lastTurnAt === undefined) unit.kickoffFailures = (unit.kickoffFailures ?? 0) + 1;
        const holderSlotId = unit.assignedSlotId ?? unit.claimedBy?.slotId;
        if (holderSlotId && isNoProgressReason(claim.reason)) {
          const evidence = unit.noProgressSlots ?? [];
          if (!evidence.some((entry) => entry.slotId === holderSlotId && entry.executionAttempt === record.attempt)) {
            unit.noProgressSlots = [...evidence, {
              slotId: holderSlotId, executionAttempt: record.attempt, unitAttempt: unit.attempt,
              claimGeneration: unit.claimGeneration ?? 0, reason: claim.reason as NoProgressReason, reclaimedAt: timestamp,
              idleMs: Math.max(0, Math.floor(timestamp - (unit.progressAt ?? unit.claimedAt ?? timestamp))),
              turned: (unit.turnCount ?? 0) > 0 || unit.lastTurnAt !== undefined || (unit.touched?.length ?? 0) > 0
            }].slice(-MAX_WORK_UNITS);
          }
        }
        if (claim.reason === NO_PROGRESS_CLAIM_REASON.STALLED && ((unit.turnCount ?? 0) > 0 || unit.lastTurnAt !== undefined || (unit.touched?.length ?? 0) > 0)) {
          // One STALLED reclaim of a claim that DID start (turns or file changes) returns the unit to READY; the
          // next one fails it, so a stalled claim can neither stay CLAIMED nor be re-dispatched forever. A claim
          // that never started follows the kickoff path instead (reassign / single-seat retry / human block).
          // (Shared budget: see escalateKickoffFailures.)
          const stalls = (unit.stallReclaims ?? 0) + 1;
          unit.stallReclaims = stalls;
          if (stalls > STALLED_RECLAIM_RETRIES) {
            unit.state = 'FAILED';
            unit.failureCode = 'STALLED';
            unit.failure = string(`${NO_PROGRESS_CLAIM_REASON.STALLED} (reclaimed ${stalls} times)`, 'work unit failure');
            unit.history.push({ action: 'failed', slotId: unit.assignedSlotId, attempt: unit.attempt, at: timestamp, detail: unit.failure });
            unit.reclaimedClaim = undefined;
            clearClaim(unit);
            unit.assignedSlotId = undefined;
            applyFailureRetry(record, unit, timestamp);
            reclaimed += 1;
            continue;
          }
        }
        unit.state = 'READY';
        unit.history.push({ action: 'released', slotId: unit.assignedSlotId, attempt: unit.attempt, at: timestamp, detail: string(claim.detail ? `${claim.reason}; ${claim.detail}`.slice(0, 400) : claim.reason, 'claim recovery reason') });
        // Durable evidence of the EXACT claim we just reclaimed. A worker that was
        // mid-flight when we reclaimed its silent claim may still finish; completeWork
        // accepts that late result ONLY from this recorded claim, and only while the
        // unit stays READY (no newer claim/assignment supersedes it).
        unit.reclaimedClaim = holderSlotId !== undefined && unit.claimId !== undefined && unit.claimGeneration !== undefined
          ? { slotId: holderSlotId, claimId: unit.claimId, claimGeneration: unit.claimGeneration }
          : undefined;
        clearClaim(unit);
        unit.assignedSlotId = undefined;
        reclaimed += 1;
      }
      if (reclaimed) {
        deriveReadiness(record);
        record.stateVersion += 1;
        record.updatedAt = timestamp;
        append(snapshot.state, record, record.state, 'warning', `Reclaimed ${reclaimed} expired work claim(s)`, timestamp, { kind: 'command' });
        persist(snapshot.state, snapshot.hash);
      }
      return clone(record);
    });
  }

  /**
   * Durably record one step of Zana's automatic recovery of a worker that stopped
   * on an API error. Store-initiated like {@link blockKickoffFailure} (no cohort
   * authority, no CAS version) and fenced on the exact claim, so a late recovery
   * decision can never touch a unit that was reclaimed or re-claimed. Appends
   * exactly ONE event.
   */
  async function recordWorkerRecovery(executionId: string, input: RecordWorkerRecoveryInput): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      assertActive(record);
      const unit = findUnit(record, input.workUnitId);
      if (unit.state !== 'CLAIMED' || unit.claimId !== input.claimId || unit.claimGeneration !== input.claimGeneration
        || unit.assignedSlotId !== input.slotId) throw new WorkUnitRecoveryGuardError('work unit claim does not match the recovery');
      if (!(WORKER_RECOVERY_STEPS as readonly string[]).includes(input.step)) throw new Error('invalid worker recovery step');
      const timestamp = now();
      const detail = input.detail ? input.detail.slice(0, MAX_RECOVERY_DETAIL) : undefined;
      const errorKind = input.errorKind ? input.errorKind.slice(0, MAX_RECOVERY_KIND) : undefined;
      const errorText = input.errorText ? input.errorText.slice(0, MAX_RECOVERY_TEXT) : undefined;
      const entry = { step: input.step, at: timestamp, ...(detail ? { detail } : {}) };
      const existing = unit.apiErrorRecovery;
      if (existing && existing.claimId === input.claimId && existing.claimGeneration === input.claimGeneration) {
        existing.step = input.step;
        existing.updatedAt = timestamp;
        if (errorKind) existing.errorKind = errorKind;
        if (errorText) existing.errorText = errorText;
        if (input.deadlineAt !== undefined) existing.deadlineAt = input.deadlineAt;
        existing.steps = [...existing.steps, entry].slice(-MAX_RECOVERY_STEPS);
      } else {
        unit.apiErrorRecovery = {
          claimId: input.claimId, claimGeneration: input.claimGeneration, slotId: input.slotId, executionAttempt: record.attempt,
          step: input.step, ...(errorKind ? { errorKind } : {}), ...(errorText ? { errorText } : {}),
          startedAt: timestamp, updatedAt: timestamp, ...(input.deadlineAt !== undefined ? { deadlineAt: input.deadlineAt } : {}),
          steps: [entry]
        };
      }
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      // A summary can carry a restart error message; over MAX_STRING it would fail the whole persist.
      append(snapshot.state, record, record.state, input.severity, input.summary.slice(0, MAX_STRING), timestamp,
        { kind: 'event', eventType: 'progress', slotId: input.slotId, ...(detail ? { detail } : {}) });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /**
   * Kickoff-churn escape hatch. A unit reclaimed {@link
   * KICKOFF_FAILURE_BLOCK_THRESHOLD} times while its worker never reported a
   * completed turn (`kickoffFailures`) is stuck at delivery, not making progress —
   * so instead of the engine re-dispatching it forever down the same broken path
   * ({@link dispatchReady} only ever picks READY units), transition it to BLOCKED
   * with a HUMAN-audience blocker so the run surfaces on the board / inbox as
   * needing attention (a human then fixes the worker and `retryWork`s the unit).
   * Store-initiated (no cohort authority / claim fence — a background recovery
   * decision, not a principal action) and background-swept (undefined version →
   * skips the CAS). THROWS on every no-op guard so a non-qualifying call never
   * spuriously bumps the version / appends an event / re-cascades (mirrors {@link
   * escalateBlockerToHuman}); the service caller catches and ignores.
   */
  async function blockKickoffFailure(executionId: string, workUnitId: string, apiError?: { claimId: string; claimGeneration: number }, opts?: { enforceRouting?: boolean }): Promise<ExecutionRecord> {
    return mutateRecord(executionId, undefined, (record, timestamp) => {
      const unit = findUnit(record, workUnitId);
      if (unit.state === 'BLOCKED' || unit.state === 'COMPLETED' || unit.state === 'FAILED') throw new WorkUnitRecoveryGuardError('work unit is not blockable for kickoff failure');
      const recovery = unit.apiErrorRecovery;
      if (apiError) {
        if (unit.state !== 'CLAIMED' || unit.claimId !== apiError.claimId || unit.claimGeneration !== apiError.claimGeneration
          || !recovery || recovery.claimId !== apiError.claimId || recovery.claimGeneration !== apiError.claimGeneration
          || !isWorkerRecoveryActiveStep(recovery.step)) {
          throw new WorkUnitRecoveryGuardError('work unit has no API-error recovery for this claim');
        }
      } else if (!(unit.noProgressSlots ?? []).some((entry) => entry.executionAttempt === record.attempt)
        && (unit.kickoffFailures ?? 0) < KICKOFF_FAILURE_BLOCK_THRESHOLD) throw new WorkUnitRecoveryGuardError('kickoff failures below block threshold');
      const blockerId = `no-progress:${record.attempt}:${unit.id}:${unit.attempt}`;
      if (record.blockers?.some((blocker) => blocker.id === blockerId)) throw new WorkUnitRecoveryGuardError('duplicate kickoff blocker');
      const slotId = unit.assignedSlotId ?? 'engine';
      const lastError = recovery ? `${recovery.errorKind ?? 'unknown'}: ${(recovery.errorText ?? 'no details').slice(0, MAX_BLOCKER_ERROR_EXCERPT)}` : '';
      let question: string;
      if (apiError && recovery) {
        const tried = recovery.steps.flatMap((entry) => entry.step === 'nudged' ? [`nudged it at ${formatRecoveryClock(entry.at)}`]
          : entry.step === 'restarted' ? [`restarted its session at ${formatRecoveryClock(entry.at)}`]
          : entry.step === 'restart-failed' ? [`could not restart its session at ${formatRecoveryClock(entry.at)}`] : []);
        const what = tried.length ? tried.join(' and ') : 'did not retry it because this kind of error is not temporary';
        // A long unit title must not push the question past MAX_STRING, which would fail the persist and leave the unit unblocked.
        question = `Work unit \`${unit.id}\` (${unit.title}) stopped after an API error on ${slotId} and did not recover. Zana ${what}. Last error: ${lastError}. Check the worker terminal, then retry the unit or restart the run.`.slice(0, MAX_STRING);
        recovery.step = 'exhausted';
        recovery.updatedAt = timestamp;
        recovery.steps = [...recovery.steps, { step: 'exhausted' as const, at: timestamp }].slice(-MAX_RECOVERY_STEPS);
      } else {
        const earlier = recovery && recovery.executionAttempt === record.attempt
          ? ` Earlier, Zana tried to recover ${recovery.slotId} after an API error: ${recovery.steps.map((entry) => entry.step).join(', ')}. Last error: ${lastError}.`
          : '';
        // Enforced routing dispatches to PASS slots only, so only they can "take it"; otherwise any non-FAIL slot can.
        // An unrouted unit keeps the legacy question unless a single-seat recovery ran, whose account the question must name.
        const seatTouched = unit.seatRecovery?.executionAttempt === record.attempt && Boolean(unit.seatRecovery.retried || unit.seatRecovery.respawned);
        const capable = unit.routing || seatTouched ? capableSeats(record, unit, opts?.enforceRouting === true) : [];
        // "never started a turn" is only true of a slot this unit was actually tried on in this attempt.
        const triedHere = capable.length === 1 && (unit.history.some((entry) => entry.action === 'claimed' && entry.slotId === capable[0].slotId)
          || (unit.noProgressSlots ?? []).some((entry) => entry.executionAttempt === record.attempt && entry.slotId === capable[0].slotId));
        const lastEntry = [...(unit.noProgressSlots ?? [])].reverse().find((entry) => entry.executionAttempt === record.attempt);
        const seatRecovery = unit.seatRecovery?.executionAttempt === record.attempt ? unit.seatRecovery : undefined;
        const account: SeatRecoveryAccount | undefined = triedHere && lastEntry && (seatRecovery?.retried || seatRecovery?.respawned)
          ? { reason: lastEntry.reason, ...(lastEntry.idleMs === undefined ? {} : { idleMs: lastEntry.idleMs }), ...(lastEntry.turned === undefined ? {} : { turned: lastEntry.turned }), retried: seatRecovery.retried === true, ...(seatRecovery.respawned ? { respawned: seatRecovery.respawned === 'ok' ? 'ok' as const : 'failed' as const } : {}) }
          : undefined;
        // Name the seat the way the Agents board does (its label), so the question matches the card the person opens.
        question = kickoffBlockerQuestion(unit, triedHere ? workerNoticeLabel(record, capable[0].slotId) : undefined, earlier, account);
      }
      unit.state = 'BLOCKED';
      unit.history.push({ action: 'blocked', slotId: unit.assignedSlotId, attempt: unit.attempt, at: timestamp, detail: apiError ? 'stopped after an API error' : 'kickoff delivery produced no worker turn' });
      clearClaim(unit);
      unit.assignedSlotId = undefined;
      record.blockers ??= [];
      record.blockers.push({ id: blockerId, workUnitId: unit.id, slotId, question, audience: 'human', resolved: false, createdAt: timestamp });
      record.state = 'BLOCKED';
    }, `Work unit blocked after ${apiError ? 'an unrecovered API error' : 'repeated kickoff failure'}: ${workUnitId}`);
  }

  /**
   * Kickoff-churn SELF-HEAL, tried BEFORE {@link blockKickoffFailure}. A unit that
   * has churned {@link KICKOFF_FAILURE_BLOCK_THRESHOLD} times on one worker slot is
   * re-homed onto a DIFFERENT authorized worker slot it has not been dispatched to
   * yet — a slot-specific delivery failure (a wedged/broken worker) may simply not
   * recur on a fresh peer, so the engine reassigns before ever asking a human. The
   * "already tried" set is read from the unit's own `claimed` history (the durable
   * record of which slots it has run on). The fresh slot gets a FRESH kickoff budget
   * (`kickoffFailures` reset) so the prior slot's failures don't immediately re-block
   * it. Store-initiated (no cohort authority — a background recovery decision, like
   * {@link blockKickoffFailure}) and background-swept (undefined version → no CAS).
   * THROWS on every no-op guard (not READY / below threshold / NO untried slot left)
   * so the service caller falls through to the human block; a single-worker team or
   * a unit that has already tried every slot always throws here and blocks.
   */
  async function reassignKickoffToFreshSlot(executionId: string, workUnitId: string, opts?: { enforceRouting?: boolean; deferredSlotIds?: ReadonlySet<string> }): Promise<ExecutionRecord> {
    return mutateRecord(executionId, undefined, (record, timestamp) => {
      const unit = findUnit(record, workUnitId);
      if (unit.state !== 'READY') throw new WorkUnitRecoveryGuardError('work unit is not reassignable for kickoff failure');
      if (!(unit.noProgressSlots ?? []).some((entry) => entry.executionAttempt === record.attempt)
        && (unit.kickoffFailures ?? 0) < KICKOFF_FAILURE_BLOCK_THRESHOLD) throw new WorkUnitRecoveryGuardError('kickoff failures below block threshold');
      const workerSlots = workerSlotsOf(record);
      const tried = new Set([...
        unit.history.filter((entry) => entry.action === 'claimed' && entry.slotId).map((entry) => entry.slotId!),
        ...(unit.noProgressSlots ?? []).filter((entry) => entry.executionAttempt === record.attempt).map((entry) => entry.slotId)
      ]);
      const modelBySlot = resolvedModelsBySlot(record);
      // Same comparator as dispatch; stable sort keeps roster order as the final tie-break.
      const hardOn = hardRequirementsActive(record);
      const sameWorker = hardOn ? sameWorkerExclusions(record, unit) : undefined;
      const cheapestFirst = <T extends { slot: { slotId: string; personaId: string } }>(entries: T[]): T[] => entries
        .map((entry) => {
          const snapshot = slotRouteSnapshot(entry.slot, modelBySlot.get(entry.slot.slotId));
          return { entry, slotId: entry.slot.slotId, priceUsd: slotRankingPriceUsd(snapshot, unit.routing?.estimatedContextBytes), deferred: opts?.deferredSlotIds?.has(entry.slot.slotId) === true, ...(hardOn ? { preferMatches: preferMatchCount(unit.routing, snapshot) } : {}) };
        })
        .sort((a, b) => compareCheapestFit(a, b))
        .map((ranked) => ranked.entry);
      // A slot that cannot reach a required skill never takes the unit, routed or not (same check as dispatch).
      const untried = workerSlots.filter((slot) => !tried.has(slot.slotId) && slotReachesRequirements(unit, modelBySlot.get(slot.slotId))
        && !(hardOn && assignmentRequirementFailures(record, unit, slot).hardFailures.length));
      let fresh = cheapestFirst(untried.map((slot) => ({ slot })))[0]?.slot;
      if (unit.routing) {
        // Routing decides who may take the unit: never a FAIL slot, PASS before UNKNOWN, cheapest-fit within each.
        const routing = unit.routing;
        const ranked = untried.map((slot) => ({ slot, status: unitSlotEligibility(unit, slot, modelBySlot.get(slot.slotId), sameWorker, levelCheckSkipped(record, slot.slotId)).status }))
          .filter((entry) => entry.status !== 'FAIL');
        // Enforced routing refuses anything but PASS at delivery, so UNKNOWN is not a candidate there.
        fresh = [...cheapestFirst(ranked.filter((entry) => entry.status === 'PASS')), ...(opts?.enforceRouting ? [] : cheapestFirst(ranked.filter((entry) => entry.status !== 'PASS')))][0]?.slot;
        if (!fresh) throw new WorkUnitRecoveryGuardError('no untried eligible worker slot for kickoff reassignment');
      }
      if (!fresh) throw new WorkUnitRecoveryGuardError('no untried worker slot for kickoff reassignment');
      unit.assignedSlotId = fresh.slotId;
      unit.kickoffFailures = undefined;
      unit.reclaimedClaim = undefined; // re-homed to a different slot — the prior worker can no longer complete it
      unit.history.push({ action: 'retried', slotId: fresh.slotId, attempt: unit.attempt, at: timestamp, detail: 'kickoff reassigned to fresh worker slot' });
    }, `Work unit reassigned to fresh slot after kickoff failure: ${workUnitId}`);
  }

  /**
   * Single-seat recovery (#789), tried BEFORE {@link blockKickoffFailure} when {@link reassignKickoffToFreshSlot}
   * finds no fresh slot. Only for a unit whose role has exactly ONE capable seat and that seat is the one that
   * was just reclaimed. `retry` re-dispatches to the same seat once; `respawn` records that the seat was
   * respawned (`ok`) or could not be (`failed`): a successful respawn also re-dispatches, a failed one leaves
   * the unit for the human block. Each step is spent once per unit and execution attempt (`seatRecovery`) and
   * is recorded in the unit history, so the combined cap is bounded: one same-seat retry + one respawn.
   * THROWS {@link WorkUnitRecoveryGuardError} on every no-op guard so the service falls through.
   */
  async function recordSeatRecovery(executionId: string, workUnitId: string, step: { kind: 'retry' } | { kind: 'respawn-intent' } | { kind: 'respawn'; ok: boolean }, opts?: { enforceRouting?: boolean }): Promise<ExecutionRecord> {
    return mutateRecord(executionId, undefined, (record, timestamp) => {
      const unit = findUnit(record, workUnitId);
      if (unit.state !== 'READY') throw new WorkUnitRecoveryGuardError('work unit is not READY for same-seat recovery');
      const last = [...(unit.noProgressSlots ?? [])].reverse().find((entry) => entry.executionAttempt === record.attempt);
      if (!last) throw new WorkUnitRecoveryGuardError('work unit has no reclaimed seat');
      const capable = capableSeats(record, unit, opts?.enforceRouting === true);
      if (capable.length !== 1 || capable[0].slotId !== last.slotId) throw new WorkUnitRecoveryGuardError('role has more than one capable seat');
      const spent = unit.seatRecovery?.executionAttempt === record.attempt ? unit.seatRecovery : { executionAttempt: record.attempt };
      if (step.kind === 'respawn-intent') {
        // Reserve the respawn durably BEFORE it runs: a throw/crash between the respawn and its settle can then never allow a second one.
        if (spent.respawned) throw new WorkUnitRecoveryGuardError('same-seat recovery already spent');
        unit.seatRecovery = { ...spent, respawned: 'pending' };
        return;
      }
      // A settle closes a reserved ('pending') respawn; a direct settle (no reservation) is still allowed once.
      if (step.kind === 'retry' ? spent.retried : spent.respawned && spent.respawned !== 'pending') throw new WorkUnitRecoveryGuardError('same-seat recovery already spent');
      const next = { ...spent, ...(step.kind === 'retry' ? { retried: true } : { respawned: step.ok ? 'ok' as const : 'failed' as const, ...(step.ok ? { retried: true } : {}) }) };
      unit.seatRecovery = next;
      const detail = step.kind === 'retry' ? 'same-seat retry' : step.ok ? 'seat respawned, retrying on the same seat' : 'seat respawn failed';
      unit.history.push({ action: 'retried', slotId: last.slotId, attempt: unit.attempt, at: timestamp, detail });
      if (step.kind === 'respawn' && !step.ok) return;
      // Lift the quarantine on the one seat that can take this unit; a fresh claim re-adds it if it fails again.
      unit.noProgressSlots = (unit.noProgressSlots ?? []).filter((entry) => !(entry.executionAttempt === record.attempt && entry.slotId === last.slotId));
      unit.assignedSlotId = last.slotId;
      unit.reclaimedClaim = undefined;
    }, `Work unit ${step.kind === 'retry' ? 'retried on the same seat' : step.kind === 'respawn-intent' ? 'seat respawn reserved' : step.ok ? 'seat respawned' : 'seat respawn failed'}: ${workUnitId}`);
  }

  async function retryWork(executionId: string, expectedStateVersion: number, authority: ExecutionCohortAuthority, workUnitId: string, assignedSlotId?: string): Promise<ExecutionRecord> {
    if (authority.role !== 'orchestrator') throw new Error('only coordinator can retry work');
    return mutateRecord(executionId, expectedStateVersion, (record, timestamp) => {
      if (record.resourceBlock) throw new Error(record.resourceBlock.reason);
      const unit = findUnit(record, workUnitId);
      if (unit.state !== 'FAILED' && unit.state !== 'BLOCKED') throw new Error('work unit retry is not allowed');
      const ownerOverride = authority.slotId === 'board:owner';
      if (!ownerOverride && unit.failureRetry?.stopped && unit.failureRetry.stopped !== 'active-descendant') throw new Error('failure retry budget exhausted');
      // Never pre-empt an in-flight human answer. A PENDING/LEASED delivery for
      // this unit's unresolved blocker is still recoverable by the at-least-once
      // outbox + drain re-announce (and lease rebind on recovery); resolving the
      // blocker here would discard the human's answer and force the worker to
      // re-ask. Only a delivery-exhausted (FAILED) or delivery-free blocker may
      // be retried — while a delivery is in flight the human can still force an
      // answer via respondToBlocker/resumeBlocker or the board "retry delivery".
      if (unit.state === 'BLOCKED' && (record.deliveries ?? []).some((delivery) =>
        (delivery.state === 'PENDING' || delivery.state === 'LEASED')
        && (record.blockers ?? []).some((blocker) =>
          blocker.id === delivery.blockerId && !blocker.resolved && blocker.workUnitId === unit.id))) {
        throw new Error('work unit has an in-flight blocker response; retry the delivery or wait for acknowledgement');
      }
      if (unit.loop && unit.state === 'BLOCKED' && openLoopLimitBlocker(record, unit)) return grantLoopRound(record, unit, timestamp);
      if (assignedSlotId) assertPinSatisfiesRequirements(record, unit, assignedSlotId);
      unit.state = 'READY';
      unit.assignedSlotId = assignedSlotId ? string(assignedSlotId, 'assigned slot id') : undefined;
      unit.failureCode = undefined;
      unit.failure = undefined;
      unit.reclaimedClaim = undefined; // a retry is a fresh assignment — drop any reclaimed-idle completion window
      unit.result = undefined;
      unit.structuredResult = undefined;
      unit.retryFeedback = undefined;
      if (ownerOverride) unit.failureRetry = undefined;
      unit.repairDigests = undefined;
      // A human retry gives a fresh kickoff budget: they have (or will) fix the
      // worker, so a prior kickoff-churn block must not immediately re-block.
      unit.kickoffFailures = undefined;
      unit.noProgressSlots = undefined;
      unit.stallReclaims = undefined;
      unit.seatRecovery = undefined;
      unit.apiErrorRecovery = undefined;
      unit.history.push({ action: 'retried', slotId: unit.assignedSlotId, attempt: unit.attempt, at: timestamp });
      for (const blocker of record.blockers ?? []) {
        if (blocker.workUnitId === unit.id && !blocker.resolved) {
          blocker.resolved = true;
          blocker.resolvedAt = timestamp;
          failActiveDeliveries(record, blocker.id, 'blocker resolved by work retry', timestamp);
        }
      }
      applyBlockerResolutionEffects(record, unit, timestamp);
      record.state = record.blockers?.some((blocker) => !blocker.resolved) ? 'BLOCKED' : 'RUNNING';
      deriveReadiness(record, true);
    }, `Work unit retry ready: ${workUnitId}`);
  }

  async function reassignWork(executionId: string, expectedStateVersion: number, authority: ExecutionCohortAuthority, workUnitId: string, assignedSlotId: string): Promise<ExecutionRecord> {
    if (authority.role !== 'orchestrator') throw new Error('only coordinator can reassign work');
    return mutateRecord(executionId, expectedStateVersion, (record) => {
      const unit = findUnit(record, workUnitId);
      if (unit.state !== 'READY') throw new Error('work unit reassignment is not allowed');
      assertPinSatisfiesRequirements(record, unit, assignedSlotId);
      unit.assignedSlotId = string(assignedSlotId, 'assigned slot id');
      unit.reclaimedClaim = undefined; // reassigned — the prior worker can no longer complete it
    }, `Work unit reassigned: ${workUnitId}`);
  }

  async function blockWork(executionId: string, expectedStateVersion: number, authority: ExecutionCohortAuthority, workUnitId: string, input: { id: string; question: string; options?: string[]; audience?: 'human' | 'coordinator' }, claim?: { claimId: string; claimGeneration: number }, requireClaim = false): Promise<ExecutionRecord> {
    return mutateRecord(executionId, expectedStateVersion, (record, timestamp) => {
      const unit = findUnit(record, workUnitId);
      assertUnitAuthority(unit, authority);
      if (unit.state !== 'CLAIMED') throw new Error('work unit is not claimed');
      assertClaimFence(unit, claim, requireClaim);
      if (record.blockers?.some((blocker) => blocker.id === input.id)) throw new Error('duplicate execution blocker id');
      unit.state = 'BLOCKED';
      unit.history.push({ action: 'blocked', slotId: unit.assignedSlotId, attempt: unit.attempt, at: timestamp, detail: string(input.question, 'blocker question') });
      // Keep the claim fence (not the lease): the worker resumes under it once the answer is acked.
      const heldClaimId = unit.claimId;
      clearClaim(unit);
      unit.claimId = heldClaimId;
      record.blockers ??= [];
      record.blockers.push({ id: string(input.id, 'blocker id'), workUnitId: unit.id, slotId: authority.slotId, question: string(input.question, 'blocker question'), ...(input.options ? { options: input.options.map((option) => string(option, 'blocker option')) } : {}), ...(input.audience === 'coordinator' ? { audience: 'coordinator' as const } : {}), resolved: false, createdAt: timestamp });
      if (input.audience !== 'coordinator') {
        record.noticeIntents ??= [];
        record.noticeIntents.push({ key: `execution-blocker:${record.id}:${input.id}`, blockerId: string(input.id, 'blocker id'), status: 'PENDING', attempts: 0, nextAttemptAt: timestamp, createdAt: timestamp, updatedAt: timestamp });
      }
      record.state = 'BLOCKED';
    }, `Work unit blocked: ${workUnitId}`);
  }

  /**
   * Flip a stuck `'coordinator'` self-heal blocker to `'human'` and stamp
   * `escalatedAt`. Background-swept (no caller stateVersion → mutateRecord's
   * `undefined` version skips the CAS). Idempotent by guard: throws if the
   * blocker is missing/resolved/already-escalated or was never coordinator-audience,
   * so the sweep only ever escalates a genuinely stuck coordinator ask exactly once.
   */
  async function escalateBlockerToHuman(executionId: string, blockerId: string): Promise<ExecutionRecord> {
    return mutateRecord(executionId, undefined, (record, timestamp) => {
      const blocker = findBlocker(record, blockerId);
      if (blocker.resolved) throw new Error('execution blocker is resolved');
      if (blocker.audience !== 'coordinator') throw new Error('only a coordinator-audience blocker escalates to human');
      if (blocker.escalatedAt !== undefined) throw new Error('execution blocker already escalated');
      blocker.audience = 'human';
      blocker.escalatedAt = timestamp;
      record.noticeIntents ??= [];
      if (!record.noticeIntents.some((intent) => intent.blockerId === blocker.id)) {
        record.noticeIntents.push({ key: `execution-blocker:${record.id}:${blocker.id}`, blockerId: blocker.id, status: 'PENDING', attempts: 0, nextAttemptAt: timestamp, createdAt: timestamp, updatedAt: timestamp });
      }
    }, `Coordinator blocker escalated to human: ${blockerId}`);
  }

  /**
   * Answer to a `noRoute` blocker (coordinator or human). The reply is guidance, never a route: the
   * plan is immutable, so the step ends `NO_QUALIFIED_ROUTE` (skipped) and the run moves on through the
   * normal failure path; a human who fixes the plan uses retry instead. Throws on every no-op guard.
   */
  async function resolveNoRouteBlocker(executionId: string, expectedStateVersion: number | undefined, blockerId: string, guidance: string): Promise<ExecutionRecord> {
    return mutateRecord(executionId, expectedStateVersion, (record, timestamp) => {
      const blocker = findBlocker(record, blockerId);
      if (!blocker.noRoute) throw new Error('execution blocker is not a no-route blocker');
      if (blocker.resolved) throw new Error('execution blocker is resolved');
      const unit = findUnit(record, blocker.workUnitId);
      blocker.response = truncateUtf8(string(guidance, 'blocker guidance'), MAX_BLOCKER_ERROR_EXCERPT);
      blocker.respondedAt = timestamp;
      blocker.resolved = true;
      blocker.resolvedAt = timestamp;
      failActiveDeliveries(record, blocker.id, 'blocker resolved by reply', timestamp);
      if (unit.state === 'BLOCKED') {
        unit.state = 'FAILED';
        unit.failureCode = 'NO_QUALIFIED_ROUTE';
        unit.failure = `no qualified worker for this step; skipped on reply: ${blocker.response}`.slice(0, MAX_STRING);
        unit.history.push({ action: 'failed', attempt: unit.attempt, at: timestamp, detail: unit.failure });
        deriveReadiness(record);
      }
      applyBlockerResolutionEffects(record, unit, timestamp);
      record.state = record.blockers?.some((candidate) => !candidate.resolved) ? 'BLOCKED' : 'RUNNING';
    }, `No-route blocker answered: ${blockerId}`);
  }

  async function acknowledgeNotice(executionId: string, key: string, inboxItemId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const timestamp = now();
      const intent = record.noticeIntents?.find((candidate) => candidate.key === string(key, 'notice key'));
      if (!intent) throw new Error('execution notice intent not found');
      if (intent.status !== 'ACKNOWLEDGED') {
        intent.status = 'ACKNOWLEDGED'; intent.inboxItemId = string(inboxItemId, 'inbox item id'); intent.attempts += 1; intent.updatedAt = timestamp;
        record.stateVersion += 1; record.updatedAt = timestamp;
        append(snapshot.state, record, record.state, 'info', 'Execution blocker notice acknowledged', timestamp, { kind: 'event' });
        persist(snapshot.state, snapshot.hash);
      }
      return clone(record);
    });
  }

  async function deferNotice(executionId: string, key: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const timestamp = now();
      const intent = record.noticeIntents?.find((candidate) => candidate.key === string(key, 'notice key'));
      if (!intent || intent.status !== 'PENDING') return clone(record);
      intent.attempts += 1;
      intent.nextAttemptAt = timestamp + Math.min(60_000, 1_000 * 2 ** Math.min(intent.attempts, 6));
      intent.updatedAt = timestamp;
      record.stateVersion += 1; record.updatedAt = timestamp;
      append(snapshot.state, record, record.state, 'warning', 'Execution blocker notice deferred', timestamp, { kind: 'event' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function cancelNotice(executionId: string, key: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const timestamp = now();
      const keyValue = string(key, 'notice key');
      const index = record.noticeIntents?.findIndex((candidate) => candidate.key === keyValue) ?? -1;
      if (index < 0 || record.noticeIntents![index]!.status !== 'PENDING') return clone(record);
      record.noticeIntents!.splice(index, 1);
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      append(snapshot.state, record, record.state, 'info', 'Execution blocker notice cancelled', timestamp, { kind: 'event' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function listPendingNotices(limit = 100): Promise<ExecutionRecord[]> {
    return storeQueue.run(async () => clone(read().state.records
      .filter((record) => record.noticeIntents?.some((intent) => intent.status === 'PENDING'))
      .slice(0, Math.max(1, Math.min(limit, 100)))));
  }

  async function enqueueBlockerDelivery(
    executionId: string,
    expectedStateVersion: number,
    input: { clientRequestId: string; blockerId: string; text: string; split?: { child: ExecutionWorkUnitInput } }
  ): Promise<{ outcome: 'accepted' | 'replay'; delivery: ExecutionDeliveryRecord; record: ExecutionRecord; splitChildId?: string }> {
    const clientRequestId = string(input.clientRequestId, 'delivery client request id');
    const blockerId = string(input.blockerId, 'blocker id');
    if (!validUtf8String(input.text, MAX_DELIVERY_TEXT_BYTES)) throw new Error('delivery payload exceeds 16384 bytes');
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      assertActive(record);
      record.deliveries ??= [];
      record.deliveries = record.deliveries.filter((delivery) => {
        if (delivery.state === 'DELIVERED') return delivery.deliveredAt === undefined || now() - delivery.deliveredAt < DELIVERED_RETENTION_MS;
        if (delivery.state === 'FAILED') return now() - delivery.updatedAt < DELIVERED_RETENTION_MS;
        return true;
      });
      const existing = record.deliveries.find((delivery) => delivery.clientRequestId === clientRequestId);
      if (existing) {
        if (existing.blockerId !== blockerId || existing.payload.text !== input.text) throw new Error('delivery client request conflict');
        return { outcome: 'replay' as const, delivery: clone(existing), record: clone(record) };
      }
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      const blocker = findBlocker(record, blockerId);
      if (blocker.resolved) throw new Error('execution blocker is resolved');
      if (record.deliveries.some((delivery) => delivery.blockerId === blockerId && (delivery.state === 'PENDING' || delivery.state === 'LEASED'))) {
        throw new Error('execution blocker already has an active delivery');
      }
      if (record.deliveries.length >= MAX_DELIVERIES_PER_EXECUTION) {
        throw new Error('execution delivery outbox limit reached');
      }
      const timestamp = now();
      // Split first: it throws on any invalid child, so a bad split leaves neither a unit nor a delivery behind.
      const splitChild = input.split ? applyScopeSplit(record, blocker.workUnitId, blocker.id, input.split.child, timestamp) : undefined;
      const delivery: ExecutionDeliveryRecord = {
        id: string(id(), 'delivery id'), clientRequestId, blockerId, workUnitId: blocker.workUnitId,
        slotId: blocker.slotId, payload: { text: input.text }, state: 'PENDING', attempt: 0,
        createdAt: timestamp, updatedAt: timestamp
      };
      record.deliveries.push(delivery);
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      append(snapshot.state, record, record.state, 'info', `Execution blocker response accepted: ${blockerId}${splitChild ? `; scope split into ${splitChild.id}` : ''}`, timestamp, { kind: 'command', slotId: blocker.slotId });
      persist(snapshot.state, snapshot.hash);
      return { outcome: 'accepted' as const, delivery: clone(delivery), record: clone(record), ...(splitChild ? { splitChildId: splitChild.id } : {}) };
    });
  }

  async function pullBlockerDelivery(binding: ExecutionCohortAuthority & { executionId: string; projectId: string; principalId?: string; authorizationId?: string }): Promise<ExecutionDeliveryRecord | undefined> {
    if (binding.role !== 'worker' && binding.role !== 'orchestrator') return undefined;
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === binding.executionId && candidate.projectId === binding.projectId);
      if (!record || terminalStates.has(record.state)) return undefined;
      record.deliveries ??= [];
      const timestamp = now();
      const activeLease = record.deliveries.find((delivery) => delivery.slotId === binding.slotId && delivery.state === 'LEASED' && (delivery.leaseExpiresAt ?? 0) > timestamp);
      if (activeLease) {
        if (binding.principalId && (activeLease.recipientPrincipalId !== binding.principalId
          || activeLease.recipientAuthorizationId !== binding.authorizationId)) return undefined;
        return clone(activeLease);
      }
      let leaseExpired = false;
      for (const delivery of record.deliveries) {
        if (delivery.state === 'LEASED' && (delivery.leaseExpiresAt ?? 0) <= timestamp) {
          delivery.state = delivery.attempt >= MAX_DELIVERY_ATTEMPTS ? 'FAILED' : 'PENDING';
          delivery.recipientPrincipalId = undefined;
          delivery.recipientAuthorizationId = undefined;
          delivery.leaseId = undefined;
          delivery.leaseExpiresAt = undefined;
          delivery.updatedAt = timestamp;
          leaseExpired = true;
        }
      }
      const delivery = record.deliveries.find((candidate) => candidate.slotId === binding.slotId && candidate.state === 'PENDING' && (candidate.nextAttemptAt ?? 0) <= timestamp);
      if (!delivery) {
        if (leaseExpired) persist(snapshot.state, snapshot.hash);
        return undefined;
      }
      if (binding.principalId && delivery.recipientPrincipalId && (delivery.recipientPrincipalId !== binding.principalId
        || delivery.recipientAuthorizationId !== binding.authorizationId)) return undefined;
      if (binding.principalId) delivery.recipientPrincipalId = binding.principalId;
      if (binding.authorizationId) delivery.recipientAuthorizationId = binding.authorizationId;
      delivery.state = 'LEASED';
      delivery.attempt += 1;
      delivery.leaseId = string(id(), 'delivery lease id');
      delivery.leaseExpiresAt = timestamp + DELIVERY_LEASE_MS;
      delivery.updatedAt = timestamp;
      persist(snapshot.state, snapshot.hash);
      return clone(delivery);
    });
  }

  async function ackBlockerDelivery(
    binding: ExecutionCohortAuthority & { executionId: string; projectId: string; principalId?: string; authorizationId?: string },
    deliveryId: string,
    leaseId: string,
    result: { delivered: boolean; error?: string }
  ): Promise<{ outcome: 'accepted' | 'replay'; delivery: ExecutionDeliveryRecord; record: ExecutionRecord }> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === binding.executionId && candidate.projectId === binding.projectId);
      const delivery = record?.deliveries?.find((candidate) => candidate.id === string(deliveryId, 'delivery id'));
      if (!record || (binding.role !== 'worker' && binding.role !== 'orchestrator') || !delivery || delivery.slotId !== binding.slotId
        || binding.principalId && delivery.recipientPrincipalId !== binding.principalId
        || binding.authorizationId && delivery.recipientAuthorizationId !== binding.authorizationId) throw new Error('delivery route is not authorized');
      if (delivery.state === 'DELIVERED') return { outcome: 'replay' as const, delivery: clone(delivery), record: clone(record) };
      if (delivery.state === 'FAILED') throw new Error('delivery is no longer active');
      assertActive(record);
      if (delivery.state !== 'LEASED' || delivery.leaseId !== leaseId || (delivery.leaseExpiresAt ?? 0) <= now()) throw new Error('delivery lease is not current');
      const timestamp = now();
      delivery.leaseId = undefined;
      delivery.leaseExpiresAt = undefined;
      delivery.updatedAt = timestamp;
      if (result.delivered) {
        delivery.state = 'DELIVERED';
        delivery.deliveredAt = timestamp;
        delivery.nextAttemptAt = undefined;
        delivery.lastError = undefined;
        const blocker = findBlocker(record, delivery.blockerId);
        if (blocker.workUnitId !== delivery.workUnitId || blocker.slotId !== delivery.slotId) throw new Error('delivery blocker binding changed');
        blocker.response = delivery.payload.text;
        blocker.respondedAt = timestamp;
        blocker.resolved = true;
        blocker.resolvedAt = timestamp;
        const unit = findUnit(record, blocker.workUnitId);
        unit.state = unit.assignedSlotId ? 'CLAIMED' : 'READY';
        // blockWork cleared the claim; re-issue it from the ack so the resumed worker is leased,
        // its output advances progress, and the wall-clock/stall limits measure from the answer.
        if (unit.assignedSlotId) issueClaim(unit, unit.assignedSlotId, timestamp, { keepIdentity: true });
        applyBlockerResolutionEffects(record, unit, timestamp);
        record.state = record.blockers?.some((candidate) => !candidate.resolved) ? 'BLOCKED' : 'RUNNING';
      } else {
        delivery.lastError = truncateUtf8(result.error?.trim() || 'delivery failed', MAX_DELIVERY_ERROR_BYTES);
        if (delivery.attempt >= MAX_DELIVERY_ATTEMPTS) {
          delivery.state = 'FAILED';
          delivery.nextAttemptAt = undefined;
        } else {
          delivery.state = 'PENDING';
          delivery.nextAttemptAt = timestamp + Math.min(300_000, 1_000 * 2 ** (delivery.attempt - 1));
        }
      }
      record.stateVersion += 1;
      record.updatedAt = timestamp;
      append(snapshot.state, record, record.state, result.delivered ? 'info' : 'warning', result.delivered
        ? `Execution blocker response delivered: ${delivery.blockerId}` : `Execution blocker response delivery failed: ${delivery.blockerId}`, timestamp, { kind: 'command', slotId: delivery.slotId });
      persist(snapshot.state, snapshot.hash);
      return { outcome: 'accepted' as const, delivery: clone(delivery), record: clone(record) };
    });
  }

  async function retryBlockerDelivery(
    executionId: string,
    expectedStateVersion: number,
    blockerId: string,
    deliveryId: string
  ): Promise<ExecutionRecord> {
    return mutateRecord(executionId, expectedStateVersion, (record, timestamp) => {
      const blocker = findBlocker(record, blockerId);
      const delivery = record.deliveries?.find((candidate) => candidate.id === string(deliveryId, 'delivery id'));
      if (!delivery || delivery.blockerId !== blocker.id || delivery.workUnitId !== blocker.workUnitId
        || delivery.slotId !== blocker.slotId) throw new Error('delivery route is not authorized');
      if (blocker.resolved || delivery.state !== 'FAILED' || (delivery.manualRetryCount ?? 0) >= 1) {
        throw new Error('delivery retry is not allowed');
      }
      delivery.state = 'PENDING';
      delivery.attempt = 0;
      delivery.manualRetryCount = (delivery.manualRetryCount ?? 0) + 1;
      delete delivery.recipientPrincipalId;
      delete delivery.recipientAuthorizationId;
      delivery.nextAttemptAt = timestamp;
      delivery.lastError = undefined;
      delivery.leaseId = undefined;
      delivery.leaseExpiresAt = undefined;
      delivery.updatedAt = timestamp;
    }, `Execution blocker response delivery retried: ${blockerId}`);
  }

  async function completeExecution(executionId: string, expectedStateVersion: number, finalSummary: string, artifacts: readonly import('./artifact-store.js').ExecutionArtifactRecord[] = [], includeRouteFit = false, passedChecks?: readonly string[]): Promise<ExecutionRecord> {
    return mutateRecord(executionId, expectedStateVersion, (record) => {
      assertCompletionChecks(record, passedChecks);
      if (isDurableCoordination(record.coordinationMode) && !record.workUnits?.length) throw new Error('execution plan is required');
      if (record.workUnits?.some((unit) => unit.state !== 'COMPLETED')) throw new Error('required work units are incomplete');
      if (record.blockers?.some((blocker) => !blocker.resolved)) throw new Error('execution has unresolved blockers');
      if (record.state !== 'RUNNING' && record.state !== 'STARTING' && !(record.state === 'BLOCKED' && record.resourceBlock)) throw new Error(`invalid execution transition ${record.state} -> COMPLETED`);
      if (typeof finalSummary !== 'string' || !finalSummary.trim() || finalSummary.length > MAX_FINAL_SUMMARY) throw new Error('invalid execution final summary');
      record.finalSummary = finalSummary;
      record.state = 'COMPLETED';
      record.assembledResult = assembleExecutionResult(record, artifacts, finalSummary);
      if (includeRouteFit) record.routeFitProposal = evaluateRouteFit(record, now());
    }, 'Coordinator completed execution');
  }

  async function failExecution(executionId: string, expectedStateVersion: number, finalSummary: string, artifacts: readonly import('./artifact-store.js').ExecutionArtifactRecord[] = [], includeRouteFit = false): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      assertActive(record);
      if (record.blockers?.some((blocker) => !blocker.resolved)) throw new Error('cannot transition to FAILED while blockers are unresolved');
      if (typeof finalSummary !== 'string' || !finalSummary.trim() || finalSummary.length > MAX_FINAL_SUMMARY) throw new Error('invalid execution final summary');
      const fromState = record.state;
      record.state = 'FAILED';
      record.finalSummary = finalSummary;
      const failureReason = boundReason(finalSummary);
      if (failureReason) record.failureReason = failureReason;
      record.assembledResult = assembleExecutionResult(record, artifacts, finalSummary);
      if (includeRouteFit) record.routeFitProposal = evaluateRouteFit(record, now());
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'error', 'All runnable work settled; execution failed automatically by the engine.', record.updatedAt, { kind: 'transition', fromState, toState: 'FAILED' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function queueCoordinatorWake(executionId: string, input: string | Pick<CoordinatorWakeV1, 'cause' | 'message' | 'workUnitId' | 'stateOrClaimGeneration' | 'notice'>): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (terminalStates.has(record.state)) return clone(record);
      const normalized = typeof input === 'string'
        ? { cause: 'HUMAN_BLOCKER' as const, message: input, stateOrClaimGeneration: `${record.state}:${input}` }
        : input;
      const boundedMessage = string(normalized.message, 'coordinator wake');
      const key = `${normalized.cause}\0${normalized.workUnitId ?? ''}\0${normalized.stateOrClaimGeneration}`;
      if (record.coordinatorWakes?.some((wake) => wake.key === key)) return clone(record);
      record.coordinatorState = 'ACTIVE';
      record.coordinatorWakeSequence = (record.coordinatorWakeSequence ?? 0) + 1;
      record.coordinatorWakes ??= [];
      if (record.coordinatorWakes.length >= MAX_COORDINATOR_WAKES) throw new Error('coordinator wake queue is full');
      const wake: CoordinatorWakeV1 = {
        version: 1, id: `${record.id}:wake:${record.coordinatorWakeSequence}`, key, cause: normalized.cause,
        ...(normalized.notice ? { notice: squadNoticeSchema.parse(normalized.notice) } : {}),
        message: boundedMessage, ...(normalized.workUnitId ? { workUnitId: string(normalized.workUnitId, 'wake work unit id') } : {}),
        stateOrClaimGeneration: string(normalized.stateOrClaimGeneration, 'wake state'), createdAt: now()
      };
      record.coordinatorWakes.push(wake);
      record.stateVersion += 1;
      record.updatedAt = wake.createdAt;
      append(snapshot.state, record, record.state, 'warning', 'Coordinator wake queued', record.updatedAt, { kind: 'command' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function acknowledgeCoordinatorWake(executionId: string, wakeId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const wakeIndex = record.coordinatorWakes?.findIndex((wake) => wake.id === wakeId) ?? -1;
      if (wakeIndex < 0) return clone(record);
      record.coordinatorWakes!.splice(wakeIndex, 1);
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'info', 'Coordinator wake delivered', record.updatedAt, { kind: 'command' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function appendUsageObservation(
    executionId: string,
    input: Omit<ExecutionUsageObservationV1, 'version' | 'delta'>,
    control: { telemetryGapGraceSamples?: number } = {}
  ): Promise<{ outcome: 'accepted' | 'replay'; record: ExecutionRecord; observation: ExecutionUsageObservationV1; action: 'none' | 'usage-budget' | 'telemetry-unavailable' }> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      const observations = record.usageObservations ??= [];
      const fingerprint = usageObservationFingerprint(input);
      const sameId = observations.find((item) => item.observationId === input.observationId);
      if (sameId) {
        const replay = { ...sameId, ...input, version: 1 as const, adapterEpoch: sameId.adapterEpoch, delta: sameId.delta, ...(sameId.gap ? { gap: sameId.gap } : {}) };
        if (JSON.stringify(sameId) !== JSON.stringify(replay)) throw new Error('usage observation conflict');
        return { outcome: 'replay' as const, record: clone(record), observation: clone(sameId), action: 'none' as const };
      }
      const compactedById = record.usageBaseline?.replays?.find((item) => item.observationId === input.observationId);
      if (compactedById) {
        if (compactedById.fingerprint !== fingerprint) throw new Error('usage observation conflict');
        return { outcome: 'replay' as const, record: clone(record), observation: { ...clone(input), version: 1, delta: {}, replayFingerprint: fingerprint }, action: 'none' as const };
      }
      if (input.executionAttempt !== record.attempt) throw new Error('usage observation execution attempt mismatch');
      // Delta against whole adapter session, not current claim. A new claim on a
      // reused worker session must not count lifetime cumulative tokens again.
      const group = observations.filter((item) => usageCursorIdentity(item) === usageCursorIdentity(input));
      const cursor = record.usageBaseline?.cursors?.find((item) => usageCursorIdentity(item) === usageCursorIdentity(input));
      const previous = [...group, ...(cursor ? [cursor] : [])].reduce<typeof cursor>((latest, item) => !latest
        || item.adapterEpoch > latest.adapterEpoch || item.adapterEpoch === latest.adapterEpoch && item.sequence > latest.sequence ? item : latest, undefined);
      if (previous && input.adapterEpoch < previous.adapterEpoch) throw new Error('usage observation epoch conflict');
      if (previous && input.adapterEpoch === previous.adapterEpoch && input.sequence <= previous.sequence) throw new Error('usage observation sequence conflict');
      const identity = usageIdentity(input);
      const tuple = observations.find((item) => usageIdentity(item) === identity);
      if (tuple) throw new Error('usage observation tuple conflict');
      const compactedTuple = record.usageBaseline?.replays?.find((item) => item.identity === usageIdentityDigest(input));
      if (compactedTuple) throw new Error('usage observation tuple conflict');
      const regressed = previous && usageCounterRegression(previous.cumulative, input.cumulative);
      if (regressed && input.adapterEpoch <= previous.adapterEpoch) throw new Error('usage counter regression without newer adapter epoch');
      const gap = regressed ? 'regression' as const : input.gap;
      const baseline = previous && previous.adapterEpoch === input.adapterEpoch && !gap ? previous.cumulative : {};
      const delta = usageCounterDelta(baseline, input.cumulative);
      const observation: ExecutionUsageObservationV1 = { ...clone(input), version: 1, delta, replayFingerprint: fingerprint, ...(gap ? { gap } : {}) };
      if (!validUsageObservation(observation)) throw new Error('invalid usage observation');
      observations.push(observation);
      record.telemetryGapCount = observation.completeness === 'unavailable' || observation.gap === 'missing'
        ? (record.telemetryGapCount ?? 0) + 1
        : 0;
      const usage = usageRollup(record.usageObservations, record.usageBaseline);
      const budget = record.request.policy?.usageBudget;
      const tokens = usage.inputTokens === undefined && usage.outputTokens === undefined && usage.cacheReadTokens === undefined && usage.cacheWriteTokens === undefined
        ? undefined : (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
      const budgetReason = budget?.maxTokens !== undefined && tokens !== undefined && tokens >= budget.maxTokens
        ? `RESOURCE_EXHAUSTED: execution token budget exhausted (${tokens}/${budget.maxTokens}). Existing in-flight provider calls may still finish.`
        : budget?.maxUsd !== undefined && usage.providerCostUsd !== undefined && usage.providerCostUsd >= budget.maxUsd
          ? `RESOURCE_EXHAUSTED: execution provider cost budget exhausted (${usage.providerCostUsd}/${budget.maxUsd}). Existing in-flight provider calls may still finish.` : undefined;
      const gapBlocked = !!budget && control.telemetryGapGraceSamples !== undefined && (record.telemetryGapCount ?? 0) >= control.telemetryGapGraceSamples;
      const action = budgetReason ? 'usage-budget' as const : gapBlocked ? 'telemetry-unavailable' as const : 'none' as const;
      if (action !== 'none' && !terminalStates.has(record.state) && !(record.state === 'BLOCKED' && record.resourceBlock)) {
        const fromState = record.state;
        record.state = 'BLOCKED';
        record.resourceBlock = { version: 1, kind: action, reason: budgetReason ?? 'Usage telemetry unavailable; execution requires attention', blockedAt: now() };
        record.stateVersion += 1;
        record.updatedAt = now();
        append(snapshot.state, record, record.state, 'warning', record.resourceBlock.reason, record.updatedAt, { kind: 'transition', fromState, toState: 'BLOCKED' });
      }
      // Usage is observational evidence, not execution control state. Advancing
      // stateVersion here races claim-fenced worker outcomes with transcript
      // samples taken immediately after delivery.
      persist(snapshot.state, snapshot.hash);
      return { outcome: 'accepted' as const, record: clone(record), observation: clone(observation), action };
    });
  }

  async function blockForResource(executionId: string, reason = 'Usage telemetry unavailable; execution requires attention', kind: NonNullable<ExecutionRecord['resourceBlock']>['kind'] = 'telemetry-unavailable'): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (terminalStates.has(record.state)) return clone(record);
      if (record.state === 'BLOCKED' && record.resourceBlock) return clone(record);
      const fromState = record.state;
      record.state = 'BLOCKED';
      record.resourceBlock = { version: 1, kind, reason: string(reason, 'resource block reason'), blockedAt: now() };
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'warning', record.resourceBlock.reason, record.updatedAt, { kind: 'transition', fromState, toState: 'BLOCKED' });
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function recordOutputRepair(executionId: string, expectedStateVersion: number, workUnitId: string, claim: { claimId: string; claimGeneration: number }, digest: string): Promise<{ outcome: 'accepted' | 'replay' | 'exhausted'; record: ExecutionRecord }> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (record.stateVersion !== expectedStateVersion) throw new Error('stale execution state');
      const unit = findUnit(record, workUnitId);
      if (unit.state !== 'CLAIMED') throw new Error('work unit is not claimed');
      assertClaimFence(unit, claim, true);
      const boundedDigest = string(digest, 'repair digest');
      if (unit.repairDigests?.includes(boundedDigest)) return { outcome: 'replay', record: clone(record) };
      unit.repairDigests ??= [];
      if (unit.repairDigests.length >= 2) {
        unit.state = 'FAILED';
        unit.failureCode = 'VALIDATION_FAILED';
        unit.failure = 'structured output remained invalid after two unique repair requests';
        unit.history.push({ action: 'failed', slotId: unit.assignedSlotId, attempt: unit.attempt, at: now(), detail: unit.failure });
        clearClaim(unit);
        deriveReadiness(record);
        record.stateVersion += 1;
        record.updatedAt = now();
        persist(snapshot.state, snapshot.hash);
        return { outcome: 'exhausted', record: clone(record) };
      }
      unit.repairDigests.push(boundedDigest);
      record.stateVersion += 1;
      record.updatedAt = now();
      append(snapshot.state, record, record.state, 'warning', `Structured output repair requested: ${workUnitId}`, record.updatedAt, { kind: 'command' });
      persist(snapshot.state, snapshot.hash);
      return { outcome: 'accepted', record: clone(record) };
    });
  }

  async function setRouteFitProposal(executionId: string, proposal?: RouteFitProposalV1): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (!terminalStates.has(record.state)) throw new Error('route fit requires terminal execution');
      const next = proposal ?? evaluateRouteFit(record, now());
      if (!validRouteFitProposal(next)) throw new Error('invalid route fit proposal');
      if (record.routeFitProposal?.evaluatorVersion === next.evaluatorVersion) return clone(record);
      record.routeFitProposal = clone(next);
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  /** Hide terminal board history without deleting audit records or source retention. */
  async function dismiss(executionId: string): Promise<ExecutionRecord> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record) throw new Error('execution not found');
      if (!terminalStates.has(record.state)) throw new Error('only terminal executions can be dismissed');
      if (record.dismissedAt !== undefined) return clone(record);
      record.dismissedAt = now();
      persist(snapshot.state, snapshot.hash);
      return clone(record);
    });
  }

  async function get(executionId: string): Promise<ExecutionRecord | undefined> {
    return storeQueue.run(async () => {
      const record = read().state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      return record ? clone(record) : undefined;
    });
  }

  async function getInProject(projectId: string, executionId: string): Promise<ExecutionRecord | undefined> {
    const record = await get(executionId);
    return record?.projectId === string(projectId, 'project id') ? record : undefined;
  }

  async function list(callerPrincipalId: string, projectId: string, limit = 100): Promise<ExecutionRecord[]> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    return storeQueue.run(async () => clone(read().state.records
      .filter((record) => (record.callerPrincipalId === string(callerPrincipalId, 'caller principal id')
          || record.effectiveOwnerPrincipalIds?.includes(callerPrincipalId))
        && record.projectId === string(projectId, 'project id') && record.dismissedAt === undefined)
      .slice(-safeLimit).reverse()));
  }

  /** Live runs the principal owns in a project, uncapped (unlike `list`, which returns the newest 100 of any state). */
  async function countActiveOwned(callerPrincipalId: string, projectId: string): Promise<number> {
    return storeQueue.run(async () => read().state.records.filter((record) =>
      (record.callerPrincipalId === string(callerPrincipalId, 'caller principal id')
        || record.effectiveOwnerPrincipalIds?.includes(callerPrincipalId))
      && record.projectId === string(projectId, 'project id') && record.dismissedAt === undefined
      && !isTerminalExecutionState(record.state)).length);
  }

  async function listInProject(projectId: string, before?: number, limit = 100): Promise<{ records: ExecutionRecord[]; hasMore: boolean }> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    return storeQueue.run(async () => {
      const candidates = read().state.records
        .filter((record) => record.projectId === string(projectId, 'project id'))
        .filter((record) => record.dismissedAt === undefined)
        .filter((record) => before === undefined || record.createdAt < before)
        .sort((left, right) => right.createdAt - left.createdAt);
      return { records: clone(candidates.slice(0, safeLimit)), hasMore: candidates.length > safeLimit };
    });
  }

  async function listActive(): Promise<ExecutionRecord[]> {
    return storeQueue.run(async () => clone(read().state.records.filter((record) => !terminalStates.has(record.state))));
  }

  /** Retain every execution-owned squad checkout until user explicitly dismisses it. */
  async function listUndisposedSquadWorktrees(): Promise<ExecutionRecord[]> {
    return storeQueue.run(async () => clone(read().state.records.filter((record) =>
      record.squadWorktree !== undefined && record.dismissedAt === undefined
    )));
  }

  async function listUnreportedExecutions(): Promise<ExecutionRecord[]> {
    return storeQueue.run(async () => clone(read().state.records.filter((record) =>
      (executionReportTarget(record) !== undefined || isLocalReportRecord(record)) && terminalStates.has(record.state) && reportedAttempt(record) !== record.attempt
    )));
  }

  /**
   * Live runs with their own `reportTo` and an open human blocker that was not reported yet.
   * Records written before report-back have no `reportTo`/`reportedBlockerIds`: the previous
   * build already delivered their blockers, so they are never replayed.
   */
  async function listUnreportedBlockers(): Promise<ExecutionRecord[]> {
    return storeQueue.run(async () => clone(read().state.records.filter((record) =>
      record.reportTo !== undefined && !terminalStates.has(record.state)
      && (record.blockers ?? []).some((blocker) => !blocker.resolved && blocker.audience !== 'coordinator' && !record.reportedBlockerIds?.includes(blocker.id))
    )));
  }

  async function listActiveClaims(after?: ActiveClaimCursor, limit = 25): Promise<ActiveClaimPage> {
    return storeQueue.run(async () => {
      const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
      const records = read().state.records
        .filter((record) => !terminalStates.has(record.state) && record.workUnits?.some((unit) => unit.state === 'CLAIMED'))
        .sort((left, right) => left.updatedAt - right.updatedAt || left.id.localeCompare(right.id))
        .filter((record) => !after || record.updatedAt > after.updatedAt || record.updatedAt === after.updatedAt && record.id > after.id);
      const page = records.slice(0, safeLimit);
      const last = page.at(-1);
      return { records: clone(page), ...(records.length > page.length && last ? { next: { updatedAt: last.updatedAt, id: last.id } } : {}) };
    });
  }

  async function retainedSourceContentRefs(): Promise<ReadonlySet<string>> {
    return storeQueue.run(async () => new Set(read().state.records
      .map((record) => record.request.sourceBundle?.contentRef)
      .filter((contentRef): contentRef is string => !!contentRef)));
  }

  async function upgradeSourceBundle(
    executionId: string,
    expectedSources: NonNullable<ExecutionRequestSnapshotV1['sourceBundle']>['sources'],
    upgradedSources: NonNullable<ExecutionRequestSnapshotV1['sourceBundle']>['sources']
  ): Promise<void> {
    return storeQueue.run(async () => {
      const snapshot = read();
      const record = snapshot.state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record?.request.sourceBundle) throw new Error('execution source bundle not found');
      if (JSON.stringify(record.request.sourceBundle.sources) === JSON.stringify(upgradedSources)) return;
      if (JSON.stringify(record.request.sourceBundle.sources) !== JSON.stringify(expectedSources)) {
        throw new Error('execution source metadata changed before upgrade');
      }
      if (!upgradedSources.every((source) => validDigest(source.extractedTextDigest)) || !validSourceBundle({
        contentRef: record.request.sourceBundle.contentRef,
        sources: upgradedSources
      })) throw new Error('invalid execution source metadata upgrade');
      record.request.sourceBundle.sources = clone(upgradedSources);
      persist(snapshot.state, snapshot.hash);
    });
  }

  async function events(
    callerPrincipalId: string,
    projectId: string,
    executionId: string,
    after = 0,
    limit = 100
  ): Promise<{ events: ExecutionEvent[]; nextSequence?: number; resyncRequired?: boolean }> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    return storeQueue.run(async () => {
      const state = read().state;
      const record = state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record || record.callerPrincipalId !== string(callerPrincipalId, 'caller principal id')
        || record.projectId !== string(projectId, 'project id')) return { events: [] };
      const all = state.events.filter((event) => event.executionId === record.id);
      const earliest = all[0]?.sequence;
      const matching = all.filter((event) => event.sequence > after);
      const events = matching.slice(0, safeLimit);
      return {
        events: clone(events),
        ...(matching.length > events.length ? { nextSequence: events.at(-1)!.sequence } : {}),
        ...((earliest === undefined ? after > 0 : after < earliest - 1 || after > (record.lastEventSequence ?? 0)) ? { resyncRequired: true } : {})
      };
    });
  }

  async function eventsInProject(projectId: string, executionId: string, after = 0, limit = 100): Promise<{ events: ExecutionEvent[]; nextSequence?: number; resyncRequired?: boolean }> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    return storeQueue.run(async () => {
      const state = read().state;
      const record = state.records.find((candidate) => candidate.id === string(executionId, 'id'));
      if (!record || record.projectId !== string(projectId, 'project id')) return { events: [] };
      const all = state.events.filter((event) => event.executionId === record.id);
      const earliest = all[0]?.sequence;
      const matching = all.filter((event) => event.sequence > after);
      const events = matching.slice(0, safeLimit);
      return {
        events: clone(events),
        ...(matching.length > events.length ? { nextSequence: events.at(-1)!.sequence } : {}),
        ...((earliest === undefined ? after > 0 : after < earliest - 1 || after > (record.lastEventSequence ?? 0)) ? { resyncRequired: true } : {})
      };
    });
  }

  return { claim, transition, stopForPlanCorrection, setSquadWorktree, markSquadWorktreeTerminalEffects, markReported, markBlockerReported, disposeSquadWorktree, reserveTimeoutRecovery, linkTimeoutSuccessor, decideDeadline, event, warning, reserveWorkerRespawn, settleWorkerRespawn, command, producerEvent, setAuthorizationContext, prepareLaunchIntent, addEffectiveOwner, removeEffectiveOwner, rotateRecoveryGeneration, upsertNativeRecoverySnapshot, clearNativeRecoverySnapshot, recordAutomatedMcpCatalogueProvenance, beginRetry, beginRetainedRecovery, clearPriorNativeRecoverySnapshots, registerPlan, claimWork, heartbeatWork, renewWorkerLease, bindClaimSession, recordClaimSignal, recordUnitCheckpoint, dispatchReady, replaceResolvedModels, failRouteFacts, completeWork, failWork, releaseWork, releaseUndelivered, reclaimExpiredClaims, recordWorkerRecovery, blockKickoffFailure, reassignKickoffToFreshSlot, recordSeatRecovery, retryWork, reassignWork, blockWork, escalateBlockerToHuman, resolveNoRouteBlocker, acknowledgeNotice, deferNotice, cancelNotice, listPendingNotices, enqueueBlockerDelivery, pullBlockerDelivery, ackBlockerDelivery, retryBlockerDelivery, completeExecution, failExecution, queueCoordinatorWake, acknowledgeCoordinatorWake, appendUsageObservation, blockForResource, recordOutputRepair, setRouteFitProposal, dismiss, get, getInProject, list, countActiveOwned, listInProject, listActive, listUndisposedSquadWorktrees, listUnreportedExecutions, listUnreportedBlockers, listActiveClaims, retainedSourceContentRefs, upgradeSourceBundle, events, eventsInProject };
}

/**
 * A run is bound to the Squad as it was at launch. A refresh re-resolves from the LIVE Squad and persona
 * store, so only live facts (provider, model, level, health, ...) may be taken from it. Slot identity and the
 * Squad's constraints (persona, label, roles, skill and MCP allowlists) stay frozen from the first snapshot;
 * a refreshed slot the launch never had is dropped, and a slot whose persona was swapped keeps its frozen entry.
 */
export function mergeFrozenRoster(frozen: ResolvedModelSnapshotV1[] | undefined, refreshed: ResolvedModelSnapshotV1[]): ResolvedModelSnapshotV1[] {
  if (!frozen?.length) return refreshed;
  const live = new Map(refreshed.map((snapshot) => [snapshot.slotId, snapshot]));
  return frozen.map((prior) => {
    const next = live.get(prior.slotId);
    if (!next || (prior.personaId !== undefined && next.personaId !== prior.personaId)) return prior;
    const { personaId, label, roles, skillAllowlist, mcpServers, ...facts } = next;
    void personaId; void label; void roles; void skillAllowlist; void mcpServers;
    return { ...facts, slotId: prior.slotId, provider: next.provider,
      ...(prior.personaId === undefined ? {} : { personaId: prior.personaId }),
      ...(prior.label === undefined ? {} : { label: prior.label }),
      ...(prior.roles === undefined ? {} : { roles: prior.roles }),
      ...(prior.skillAllowlist === undefined ? {} : { skillAllowlist: prior.skillAllowlist }),
      ...(prior.mcpServers === undefined ? {} : { mcpServers: prior.mcpServers }) };
  });
}

function normalizeModelSnapshot(snapshot: ResolvedModelSnapshotV1): ResolvedModelSnapshotV1 {
  const normalized: ResolvedModelSnapshotV1 = {
    slotId: string(snapshot.slotId, 'model slot id'), provider: string(snapshot.provider, 'model provider'),
    ...(snapshot.personaId === undefined ? {} : { personaId: string(snapshot.personaId, 'model persona id') }),
    ...(snapshot.label === undefined ? {} : { label: string(snapshot.label, 'model label') }),
    ...(snapshot.roles === undefined ? {} : { roles: [...(normalizeRoles(snapshot.roles) ?? [])].sort() }),
    ...(snapshot.model === undefined ? {} : { model: string(snapshot.model, 'model') }),
    ...(snapshot.reasoning === undefined ? {} : { reasoning: string(snapshot.reasoning, 'model reasoning') }),
    ...(snapshot.level === undefined ? {} : { level: snapshot.level }),
    ...(snapshot.roleOwnedModel === undefined ? {} : { roleOwnedModel: snapshot.roleOwnedModel }),
    ...(snapshot.capabilities === undefined ? {} : { capabilities: normalizeStringList(snapshot.capabilities, 'model capability') }),
    ...(snapshot.modalities === undefined ? {} : { modalities: normalizeStringList(snapshot.modalities, 'model modality') }),
    ...(snapshot.maxContextBytes === undefined ? {} : { maxContextBytes: nonNegativeInteger(snapshot.maxContextBytes, 'model context ceiling') }),
    ...(snapshot.health === undefined ? {} : { health: snapshot.health }),
    ...(snapshot.observedAt === undefined ? {} : { observedAt: finiteTimestamp(snapshot.observedAt, 'model observation time') }),
    ...(snapshot.maxAgeMs === undefined ? {} : { maxAgeMs: nonNegativeInteger(snapshot.maxAgeMs, 'model max age') }),
    ...(snapshot.skillAllowlist === undefined ? {} : { skillAllowlist: normalizeStringList(snapshot.skillAllowlist, 'model skill allowlist') }),
    ...(snapshot.mcpServers === undefined ? {} : { mcpServers: normalizeStringList(snapshot.mcpServers, 'model MCP allowlist') })
  };
  if (!validModelSnapshot(normalized)) throw new Error('invalid resolved model snapshot');
  return normalized;
}

function normalizeStringList(values: string[], label: string): string[] {
  if (!Array.isArray(values) || values.length > MAX_UNIT_LIST) throw new Error(`invalid execution ${label}`);
  return [...new Set(values.map((value) => string(value, label)))].sort();
}

function nonNegativeInteger(value: number, label: string): number {
  if (!validNonNegativeInteger(value)) throw new Error(`invalid execution ${label}`);
  return value;
}

function finiteTimestamp(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(`invalid execution ${label}`);
  return value;
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let end = value.length;
  while (end > 0 && Buffer.byteLength(value.slice(0, end), 'utf8') > maxBytes) end -= 1;
  return value.slice(0, end);
}

function failActiveDeliveries(record: ExecutionRecord, blockerId: string, reason: string, timestamp: number): void {
  for (const delivery of record.deliveries ?? []) {
    if (delivery.blockerId !== blockerId || delivery.state === 'DELIVERED' || delivery.state === 'FAILED') continue;
    delivery.state = 'FAILED';
    delivery.leaseId = undefined;
    delivery.leaseExpiresAt = undefined;
    delivery.nextAttemptAt = undefined;
    delivery.lastError = truncateUtf8(reason, MAX_DELIVERY_ERROR_BYTES);
    delivery.updatedAt = timestamp;
  }
}

function normalizeRequest(input: ExecutionRequestSnapshotV1): ExecutionRequestSnapshotV1 {
  const objective = (input as { objective?: unknown } | null | undefined)?.objective;
  if (typeof objective === 'string' && objective.length > SQUAD_GOAL_MAX_CHARS) {
    throw new Error(squadStoredFieldTooLong('goal', objective.length));
  }
  if (!validRequestSnapshot(input)) throw new Error('invalid execution request snapshot');
  return { ...clone(input), launchKind: input.launchKind ?? 'team' };
}


function sameLaunchDisplay(left: ExecutionLaunchDisplayV1, right: ExecutionLaunchDisplayV1 | undefined): boolean {
  return left.label === right?.label;
}

function normalizePlan(inputs: ExecutionWorkUnitInput[], requireComplete = false): ExecutionWorkUnit[] {
  return normalizeExecutionPlan(inputs, requireComplete).map((unit) => {
    const input = inputs.find((candidate) => candidate.id.trim() === unit.id)!;
    if (input.onFailure !== undefined && !validFailurePolicy(input.onFailure)) throw new Error('invalid work failure policy');
    const edge = input.onFailure;
    if (edge?.kind === 'retry' && !inputs.some((candidate) => candidate.id.trim() === edge.stepId)) throw new Error('retry target not found');
    if (input.checks !== undefined && !validCheckNames(input.checks)) throw new Error('invalid work checks');
    return { ...unit, ...(input.onFailure ? { onFailure: clone(input.onFailure) } : {}), ...(input.checks ? { checks: [...input.checks] } : {}), state: unit.dependencies.length ? 'PENDING' as const : 'READY' as const, attempt: 0, ...(unit.loop ? { loopRound: 1 } : {}), history: [] };
  });
}

/** The registered plan as inputs, ignoring units a scope re-split added and the dependency links it created. */
function originalPlanInputs(units: readonly ExecutionWorkUnit[]): ExecutionWorkUnitInput[] {
  const children = new Set(units.filter((unit) => unit.splitFrom).map((unit) => unit.id));
  return units.filter((unit) => !children.has(unit.id)).map((unit) => {
    const input = stripWorkUnitState(unit);
    return children.size ? { ...input, dependencies: input.dependencies.filter((dependency) => !children.has(dependency)) } : input;
  });
}

/**
 * Apply a scope re-split in place: add `child` (state derived like a registered unit), re-link every not-yet-finished
 * dependent of `parent` to also wait for the child, and record the lineage. The parent keeps its claim and history.
 */
function applyScopeSplit(record: ExecutionRecord, parentId: string, blockerId: string, childInput: ExecutionWorkUnitInput, timestamp: number): ExecutionWorkUnit {
  const units = record.workUnits ?? [];
  if (units.length >= MAX_WORK_UNITS) throw new Error('execution work unit limit reached; cannot split');
  const parent = findUnit(record, parentId);
  if (parent.state === 'COMPLETED' || parent.state === 'FAILED' || parent.state === 'SKIPPED') throw new Error('work unit is already finished; cannot split');
  if (units.some((unit) => unit.id === childInput.id)) throw new Error('split unit id already exists');
  const dependents = units.filter((unit) => unit.id !== parent.id && unit.dependencies.includes(parent.id) && unit.state !== 'COMPLETED' && unit.state !== 'FAILED' && unit.state !== 'SKIPPED' && unit.state !== 'CLAIMED');
  const relinked = units.map((unit) => (dependents.includes(unit) ? { ...stripWorkUnitState(unit), dependencies: [...unit.dependencies, childInput.id] } : stripWorkUnitState(unit)));
  // Validates scope, verification, DAG and size exactly like a registered plan; only the child is taken from it.
  const child = normalizePlan([...relinked, childInput], isDurableCoordination(record.coordinationMode)).find((unit) => unit.id === childInput.id)!;
  assertHardConstraintsEnforceable([child], record.routingPolicy);
  child.splitFrom = { parentId: parent.id, blockerId, files: [...(childInput.files ?? [])], at: timestamp };
  child.history.push({ action: 'reopened', attempt: 0, at: timestamp, detail: `split from ${parent.id} on blocker ${blockerId}` });
  for (const dependent of dependents) {
    dependent.dependencies.push(child.id);
    if (dependent.state === 'READY') dependent.state = 'PENDING';
  }
  parent.splitChildren = [...(parent.splitChildren ?? []), child.id];
  record.workUnits!.push(child);
  deriveReadiness(record);
  return child;
}

function stripWorkUnitState(unit: ExecutionWorkUnit): ExecutionWorkUnitInput {
  const { state: _state, assignedSlotId: _assignedSlotId, claimGeneration: _claimGeneration, claimId: _claimId, claimedBy: _claimedBy, claimedAt: _claimedAt, leaseExpiresAt: _leaseExpiresAt, heartbeatAt: _heartbeatAt, progressAt: _progressAt, turnCount: _turnCount, lastTurnAt: _lastTurnAt, outputLeaseExpiresAt: _outputLeaseExpiresAt, stallReclaims: _stallReclaims, seatRecovery: _seatRecovery, touched: _touched, touchedTruncated: _touchedTruncated, splitFrom: _splitFrom, splitChildren: _splitChildren, baseline: _baseline, checkpoint: _checkpoint, kickoffFailures: _kickoffFailures, unknownSince: _unknownSince, noProgressSlots: _noProgressSlots, reclaimedClaim: _reclaimedClaim, apiErrorRecovery: _apiErrorRecovery, attempt: _attempt, failureCode: _failureCode, failure: _failure, result: _result, structuredResult: _structuredResult, passedChecks: _passedChecks, retryFeedback: _retryFeedback, failureRetry: _failureRetry, repairDigests: _repairDigests, loopRound: _loopRound, loopExtraRounds: _loopExtraRounds, history: _history, ...input } = unit;
  return input;
}

function usageCounterRegression(previous: ExecutionUsageObservationV1['cumulative'], next: ExecutionUsageObservationV1['cumulative']): boolean {
  return (['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'providerCostUsd'] as const)
    .some((key) => previous[key] !== undefined && next[key] !== undefined && next[key]! < previous[key]!);
}

function usageCounterDelta(previous: ExecutionUsageObservationV1['cumulative'], next: ExecutionUsageObservationV1['cumulative']): ExecutionUsageObservationV1['delta'] {
  const delta: ExecutionUsageObservationV1['delta'] = {};
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'providerCostUsd'] as const) {
    if (next[key] !== undefined) delta[key] = Math.max(0, next[key]! - (previous[key] ?? 0));
  }
  return delta;
}

function findUnit(record: ExecutionRecord, workUnitId: string): ExecutionWorkUnit {
  const unit = record.workUnits?.find((candidate) => candidate.id === string(workUnitId, 'work unit id'));
  if (!unit) throw new Error('work unit not found');
  return unit;
}

function validCheckNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 100 && value.every((name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) && name.length <= 100);
}

function validFailurePolicy(value: unknown): value is PortablePlanFailurePolicy {
  if (!value || typeof value !== 'object') return false;
  const edge = value as Record<string, unknown>;
  if (edge.kind === 'fail-run') return hasOnlyKeys(edge, ['kind']);
  return edge.kind === 'retry' && hasOnlyKeys(edge, ['kind', 'stepId', 'maxRetries', 'maxIterations', 'noProgressLimit'])
    && validString(edge.stepId) && Number.isSafeInteger(edge.maxRetries) && (edge.maxRetries as number) >= 1 && (edge.maxRetries as number) <= 100
    && [edge.maxIterations, edge.noProgressLimit].every((limit) => limit === undefined || Number.isSafeInteger(limit) && (limit as number) > 0);
}

function authorizeWorkOutput(unit: ExecutionWorkUnit, structuredResult: unknown): void {
  if (!unit.output) {
    if (structuredResult !== undefined) throw new Error('structuredResult requires a work output declaration');
    return;
  }
  if (structuredResult === undefined) throw new Error('structuredResult is required by work output declaration');
  const validation = validateStructuredResult(unit.output, structuredResult);
  if (!validation.ok) throw new Error(validation.reason);
}

/** Failure evidence is optional and must not be constrained by a success-output schema. */
function authorizeFailureEvidence(unit: ExecutionWorkUnit, structuredResult: unknown): unknown {
  if (structuredResult === undefined) return undefined;
  if (!unit.output) throw new Error('structuredResult requires a work output declaration');
  const validation = validateStructuredJson(structuredResult);
  if (!validation.ok) throw new Error(validation.reason);
  return validation.value;
}

function applyFailureRetry(record: ExecutionRecord, unit: ExecutionWorkUnit, timestamp: number): void {
  const edge = unit.onFailure;
  if (edge?.kind !== 'retry') return;
  const previous = unit.failureRetry;
  const fingerprint = canonicalJson(unit.structuredResult === undefined ? toEnvelope(unit) : unit.structuredResult);
  const iterations = (previous?.iterations ?? 0) + 1;
  const identicalFailures = previous && isStall(previous.fingerprint, fingerprint) ? previous.identicalFailures + 1 : 0;
  const retries = previous?.retries ?? 0;
  const affected = new Set([edge.stepId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of record.workUnits ?? []) {
      if (!affected.has(candidate.id) && candidate.dependencies.some((dependency) => affected.has(dependency))) {
        affected.add(candidate.id);
        changed = true;
      }
    }
  }
  // Never reset an unrelated live branch, nor leave a self-retry's failed prerequisites behind.
  const stopped = retries >= edge.maxRetries ? 'max-retries' as const
    : iterations >= capIterations(edge.maxIterations) ? 'max-iterations' as const
    : identicalFailures >= (edge.noProgressLimit ?? DEFAULT_NO_PROGRESS_LIMIT) ? 'no-progress' as const
    : (record.workUnits ?? []).some(candidate => affected.has(candidate.id) && candidate.failureRetry?.stopped !== undefined && candidate.failureRetry.stopped !== 'active-descendant') ? 'exhausted-descendant' as const
    : !affected.has(unit.id) || (record.workUnits ?? []).some((candidate) => affected.has(candidate.id) && (candidate.state === 'CLAIMED' || candidate.state === 'BLOCKED')) ? 'active-descendant' as const
    : undefined;
  unit.failureRetry = { retries, iterations, identicalFailures, fingerprint, ...(stopped ? { stopped } : {}) };
  if (stopped) return;
  const feedback = toEnvelope(unit);
  unit.failureRetry.retries += 1;
  for (const candidate of record.workUnits ?? []) {
    if (!affected.has(candidate.id)) continue;
    candidate.state = 'PENDING';
    clearClaim(candidate);
    candidate.claimGeneration = (candidate.claimGeneration ?? 0) + 1;
    candidate.assignedSlotId = undefined;
    candidate.reclaimedClaim = undefined;
    candidate.apiErrorRecovery = undefined;
    candidate.noProgressSlots = undefined;
    candidate.stallReclaims = undefined;
    candidate.seatRecovery = undefined;
    candidate.kickoffFailures = undefined;
    candidate.repairDigests = undefined;
    candidate.result = undefined;
    candidate.passedChecks = undefined;
    candidate.failure = undefined;
    candidate.failureCode = undefined;
    if (candidate.id !== unit.id) candidate.structuredResult = undefined;
    candidate.retryFeedback = undefined;
    candidate.history.push({ action: 'retried', attempt: candidate.attempt, at: timestamp, detail: `Failure edge from ${unit.id}` });
  }
  findUnit(record, edge.stepId).retryFeedback = feedback;
}

function findBlocker(record: ExecutionRecord, blockerId: string): ExecutionBlocker {
  const blocker = record.blockers?.find((candidate) => candidate.id === string(blockerId, 'blocker id'));
  if (!blocker) throw new Error('execution blocker not found');
  return blocker;
}

function assertUnitAuthority(unit: ExecutionWorkUnit, authority: ExecutionCohortAuthority): void {
  if (authority.role === 'worker' && unit.assignedSlotId !== authority.slotId) throw new Error('work unit is assigned to another slot');
}

/** A coordinator pin must be authorized and meet the unit's hard requirements, or dispatch would skip it forever. */
function assertPinSatisfiesRequirements(record: ExecutionRecord, unit: ExecutionWorkUnit, slotId: string): void {
  assertAuthorizedSlot(record, slotId);
  const slot = workerSlotsOf(record).find((candidate) => candidate.slotId === slotId);
  if (!slot) return;
  const { hardFailures } = assignmentRequirementFailures(record, unit, slot);
  if (hardFailures.length) throw new Error(`work unit ${unit.id} cannot run on ${slotId}: ${hardFailures.join('; ')}`);
}

function assertAuthorizedSlot(record: ExecutionRecord, slotId: string): void {
  if (isDurableCoordination(record.coordinationMode) && !record.authorizationContext?.slots.some((slot) => slot.slotId === slotId)) {
    throw new Error('assigned slot is not authorized');
  }
}

function deriveReadiness(record: ExecutionRecord, recoverSkipped = false): void {
  const units = record.workUnits ?? [];
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const reviewOf = new Map(units.filter((unit) => unit.loop).map((unit) => [unit.loop!.fixUnitId, unit]));
  if (recoverSkipped) {
    for (const unit of units) if (unit.state === 'SKIPPED') unit.state = 'PENDING';
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const unit of units) {
      if (unit.state !== 'PENDING') continue;
      const dependencies = unit.dependencies.map((dependency) => byId.get(dependency));
      if (dependencies.some((dependency) => !dependency)) continue;
      const knownDependencies = dependencies.filter((dependency): dependency is ExecutionWorkUnit => dependency !== undefined);
      if (knownDependencies.some((dependency) => dependencyDead(reviewOf, dependency))) {
        unit.state = 'SKIPPED';
        changed = true;
      } else if (knownDependencies.every((dependency) => dependencySatisfied(reviewOf, dependency, unit))) {
        unit.state = 'READY';
        changed = true;
      }
    }
  }
}

function scopesOverlap(left: ExecutionWorkUnit, right: ExecutionWorkUnit): boolean {
  if (left.readOnly || right.readOnly) return false;
  if (!left.files?.length || !right.files?.length) return true;
  return left.files.some((a) => right.files!.some((b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)));
}

function assertScopeAvailable(record: ExecutionRecord, candidate: ExecutionWorkUnit): void {
  const conflict = record.workUnits?.some((unit) => unit.id !== candidate.id && unit.state === 'CLAIMED' && scopesOverlap(candidate, unit));
  if (conflict) throw new Error('overlapping mutating file scope');
}

function assertActive(record: ExecutionRecord): void {
  if (terminalStates.has(record.state)) throw new Error(`execution is ${record.state.toLowerCase()}`);
}

function assertCompletionChecks(record: ExecutionRecord, passedChecks?: readonly string[]): void {
  const units = record.workUnits ?? [];
  if (units.length) {
    for (const unit of units) {
      if (workCheckReferences(record, unit).some(reference => unit.state !== 'COMPLETED' || !unit.passedChecks?.includes(reference) || !record.resolvedChecks?.some(check => check.reference === reference))) throw new Error('required named checks have not passed');
    }
  } else if (record.resolvedLaunch.checks.value.some(name => !passedChecks?.includes(`check:${name}`) || !record.resolvedChecks?.some(check => check.reference === `check:${name}`))) {
    throw new Error('required named checks have not passed');
  }
}

function compactEvents(events: ExecutionEvent[], perExecution: number, global: number): ExecutionEvent[] {
  const byExecution = new Map<string, ExecutionEvent[]>();
  for (const event of events) {
    const group = byExecution.get(event.executionId) ?? [];
    group.push(event);
    byExecution.set(event.executionId, group);
  }
  let retained = [...byExecution.values()].flatMap((group) => retainEvents(group, perExecution));
  if (retained.length > global) retained = retainEvents(retained, global);
  return retained.sort((left, right) => left.createdAt - right.createdAt || left.sequence - right.sequence);
}

function retainEvents(events: ExecutionEvent[], limit: number): ExecutionEvent[] {
  if (events.length <= limit) return events;
  const newestFirst = [...events].sort((left, right) => right.createdAt - left.createdAt || right.sequence - left.sequence);
  const essential = newestFirst.filter((event) => event.kind === 'transition' || event.eventType === 'blocker' || event.eventType === 'outcome');
  const selected = essential.slice(0, limit);
  if (selected.length < limit) {
    const selectedIds = new Set(selected);
    selected.push(...newestFirst.filter((event) => !selectedIds.has(event)).slice(0, limit - selected.length));
  }
  return selected;
}

function append(
  state: ExecutionStateFile,
  record: ExecutionRecord,
  eventState: ExecutionState,
  severity: ExecutionEvent['severity'],
  summary: string,
  createdAt: number,
  metadata: Pick<ExecutionEvent, 'kind' | 'fromState' | 'toState' | 'slotId' | 'eventType' | 'detail'> = {}
): void {
  const sequence = (record.lastEventSequence ?? nextSequence(state, record.id) - 1) + 1;
  record.lastEventSequence = sequence;
  state.events.push({ id: randomUUID(), executionId: record.id, attempt: record.attempt, sequence, state: eventState, stateVersion: record.stateVersion, severity, summary, createdAt, ...metadata });
}

function nextSequence(state: ExecutionStateFile, executionId: string): number {
  return state.events.reduce((highest, event) => event.executionId === executionId ? Math.max(highest, event.sequence) : highest, 0) + 1;
}

function canTransition(from: ExecutionState, to: ExecutionState): boolean {
  return (from === 'READY' && (to === 'STARTING' || to === 'BLOCKED' || to === 'STOPPED' || to === 'FAILED'))
    || (from === 'STARTING' && (to === 'RUNNING' || to === 'COMPLETED' || to === 'BLOCKED' || to === 'FAILED' || to === 'STOPPED'))
    || (from === 'RUNNING' && (to === 'COMPLETED' || to === 'BLOCKED' || to === 'FAILED' || to === 'STOPPED'))
    || (from === 'BLOCKED' && (to === 'RUNNING' || to === 'STOPPED' || to === 'FAILED'));
}
