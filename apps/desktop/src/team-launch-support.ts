import { deferredSeatsOf } from './on-demand-seat.js';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { LaunchProfileId, Persona, Project, Team, TeamJobLaunchResponse, TeamJobRenewedSources } from '@zana-ai/zcc-domain/product';
import type { ExecutionRecord, ResolvedModelSnapshotV1 } from '@zana-ai/zcc-server/services/execution/store';
import type { InboxInput } from '@zana-ai/zcc-server/services/inbox/inbox-store';
import { compatibleNativeRecoverySnapshots, nativeRecoveryLaunchSlot, type ModernSlotExpectation } from './team-native-recovery.js';

type NativeRecoverySnapshots = NonNullable<ExecutionRecord['nativeRecoverySnapshots']>;

/**
 * Native-recovery projection for one Team slot. `nativeRecovery` is the main-issued
 * snapshot for the slot (never renderer-supplied); the slot identity fence lives in
 * `nativeRecoveryLaunchSlot`.
 */
export function slotRecoveryLaunch(input: {
  nativeRecovery?: object;
  slotId: string;
  role: 'worker' | 'orchestrator';
  personaId: string;
  profile: LaunchProfileId;
}) {
  const { nativeRecovery, ...slot } = input;
  return nativeRecoveryLaunchSlot({
    recovery: nativeRecovery ? { mode: 'exact-native', slots: [{ slotId: input.slotId, ...nativeRecovery } as never] } : undefined,
    ...slot
  });
}

export interface DesktopNativeRecoveryDeps {
  projects: { listProjects(): Project[] };
  teams: { list(): Team[] };
  personas: { list(): Persona[] };
  expandTeamSlots(team: Team): ReadonlyArray<{ slotId: string; role: 'worker' | 'orchestrator'; personaId: string }>;
  resolveTeamProfile(project: Project, personas: readonly Persona[], persona: Persona, transport: 'CLI' | 'MODERN'): LaunchProfileId;
  /** Slots of this run whose on-demand seat never got a session, from the lifecycle record. */
  neverStartedSlots?(record: ExecutionRecord): readonly string[];
  /**
   * Modern teams only: the provider/host/worktree a slot must resume on, or undefined when it
   * cannot (provider unresolved, retained worktree missing on disk). Main-side existence check.
   * TODO(delivery-receipt-cap): also return undefined when the member nears the 128 delivery
   * receipt cap (squad-member-runtime); that count lives in the server runtime, not in main.
   */
  modernSlotExpectation?(record: ExecutionRecord, project: Project, profile: LaunchProfileId): ModernSlotExpectation | undefined;
}

type TransportRecord = { resolvedTransport?: { transport: 'CLI' | 'MODERN' } };

/** Recovery and follow-ups share the launch pin. Legacy runs only honor explicit Modern. */
export function recordTeamTransport(team: { transport?: string }, record: TransportRecord) {
  return record.resolvedTransport?.transport ?? (team.transport === 'MODERN' ? 'MODERN' : 'CLI');
}

/** The team as this run launched it: the pinned transport replaces any stored preference. */
export function recordTeam<T extends { transport?: string }>(team: T, record: TransportRecord): T {
  const transport = recordTeamTransport(team, record);
  return team.transport === transport ? team : { ...team, transport };
}

/** Trusted desktop-only exact-native snapshots. Native ids never leave main/service. */
export function createDesktopNativeRecovery(deps: DesktopNativeRecoveryDeps) {
  function compatibleSnapshots(record: ExecutionRecord): NativeRecoverySnapshots {
    const project = deps.projects.listProjects().find((candidate) => candidate.id === record.projectId);
    const rawTeam = deps.teams.list().find((candidate) => candidate.id === record.teamId);
    const snapshots = record.nativeRecoverySnapshots ?? [];
    if (!project || !rawTeam || snapshots.length === 0) return [];
    // The run's pinned transport wins; a legacy run derives from its stored team.
    const team = recordTeam(rawTeam, record);
    const personaSnapshot = deps.personas.list();
    const personasById = new Map(personaSnapshot.map((persona) => [persona.id, persona]));
    const slots = deps.expandTeamSlots(team).flatMap((slot) => {
      const persona = personasById.get(slot.personaId);
      if (!persona) return [];
      const profile = deps.resolveTeamProfile(project, personaSnapshot, persona, team.transport === 'MODERN' ? 'MODERN' : 'CLI');
      const modern = team.transport === 'MODERN' ? deps.modernSlotExpectation?.(record, project, profile) : undefined;
      return [{ ...slot, profile, ...(modern ? { modern } : {}) }];
    });
    // A MODERN snapshot is only usable on a Modern team, a CLI snapshot only on a CLI team.
    return compatibleNativeRecoverySnapshots({ snapshots, slots, teamTransport: team.transport === 'MODERN' ? 'MODERN' : 'CLI' });
  }
  /** Total slots of the record's team, or undefined when the team is unknown. */
  function totalSlots(record: ExecutionRecord): number | undefined {
    const rawTeam = deps.teams.list().find((candidate) => candidate.id === record.teamId);
    if (!rawTeam) return undefined;
    const team = recordTeam(rawTeam, record);
    const expanded = deps.expandTeamSlots(team);
    // A seat that starts on demand and never started has no snapshot to restore; it starts again when needed.
    // "Never started" is the lifecycle record's word (no session), not the team row's: a seat that did
    // start but left no snapshot still counts, so Resume is not offered for a worker that would start cold.
    const onDemand = new Set(deferredSeatsOf(team, expanded).map((seat) => seat.slotId));
    // Without a lifecycle record to ask, an on-demand seat with no snapshot is taken as never started.
    const snapshotted = new Set((record.nativeRecoverySnapshots ?? []).map((snapshot) => snapshot.slotId));
    const neverStarted = deps.neverStartedSlots ? new Set(deps.neverStartedSlots(record)) : undefined;
    return expanded.filter((slot) => !(onDemand.has(slot.slotId)
      && (neverStarted ? neverStarted.has(slot.slotId) : !snapshotted.has(slot.slotId)))).length;
  }
  function availability(record: ExecutionRecord): { available: boolean; restorableSlots: number; totalSlots: number; reason?: 'PARTIAL_RESTORE' } {
    const restorableSlots = compatibleSnapshots(record).length;
    const total = totalSlots(record) ?? 0;
    // Resume only when every slot is restorable; a partial restore would start the rest cold.
    if (restorableSlots > 0 && restorableSlots < total) return { available: false, restorableSlots, totalSlots: total, reason: 'PARTIAL_RESTORE' };
    return { available: restorableSlots > 0 && restorableSlots === total, restorableSlots, totalSlots: total };
  }
  return { compatibleSnapshots, availability, totalSlots };
}

interface UnitRequires { requires?: { skills?: string[]; mcpServers?: string[] } }

/**
 * Capability requirements a Squad admission check must verify. Persona MCP allowlist
 * entries are advisory (plan D10): they widen the inventory probe so warnings can be
 * computed but never become required capabilities, so an allowlisted-but-missing server
 * cannot fail admission. Work-unit MCP servers likewise widen the probe only.
 */
export function teamAdmissionRequirements(
  slotPersonas: ReadonlyArray<Pick<Persona, 'mcpServers'>>,
  workUnits: ReadonlyArray<UnitRequires> | undefined
): { requiredSkills: string[]; requiredMcpServers: string[]; inventoryMcpServers: string[] } {
  const units = workUnits ?? [];
  const personaServers = slotPersonas.flatMap((persona) => persona.mcpServers ?? []);
  return {
    requiredSkills: [...new Set(units.flatMap((unit) => unit.requires?.skills ?? []))].sort(),
    requiredMcpServers: [],
    inventoryMcpServers: [...new Set([...personaServers, ...units.flatMap((unit) => unit.requires?.mcpServers ?? [])])].sort()
  };
}

type FailedLaunch = {
  code: string;
  message: string;
  availabilityUnknown?: unknown;
  requirementFailure?: unknown;
};

/** Map a failed Squad start onto the typed Team-job UI response. */
export function teamJobFailureResponse(result: FailedLaunch): TeamJobLaunchResponse {
  if (result.availabilityUnknown) {
    return { ok: false, code: 'CAPABILITY_AVAILABILITY_UNKNOWN', message: result.message, availabilityUnknown: result.availabilityUnknown } as TeamJobLaunchResponse;
  }
  if (result.requirementFailure) {
    return { ok: false, code: 'REQUIREMENT_UNAVAILABLE', message: result.message, requirementFailure: result.requirementFailure } as TeamJobLaunchResponse;
  }
  return { ok: false, code: result.code, message: result.message } as TeamJobLaunchResponse;
}

export interface ProposalLaunchDeps<P> {
  beginLaunch(proposalId: string, projectId: string): Promise<{ ok: true; value: { proposal: P; sourcePaths?: readonly string[] } } | { ok: false; code: string; message: string }>;
  markLaunched(proposalId: string, executionId: string): Promise<void>;
  releaseLaunch(proposalId: string): void;
  logError(context: string, error: unknown): void;
}

/**
 * Hold a proposal for exactly one launch. `start` receives the proposal (undefined for an
 * ordinary launch) and the realpaths of the sources the reviewed card listed (empty for an ordinary launch). Every exit before a Squad starts (a refused source or plan, a failed or
 * throwing start) releases the hold so the user can retry at once; a started Squad is
 * recorded and never launched again from the same proposal.
 */
export async function withProposalLaunch<P>(
  deps: ProposalLaunchDeps<P>,
  proposalId: string | undefined,
  projectId: string,
  start: (proposal: P | undefined, reviewedSourcePaths: readonly string[]) => Promise<TeamJobLaunchResponse>
): Promise<TeamJobLaunchResponse> {
  if (proposalId === undefined) return start(undefined, []);
  const begun = await deps.beginLaunch(proposalId, projectId);
  if (!begun.ok) return { ok: false, code: begun.code, message: begun.message } as TeamJobLaunchResponse;
  let launched = false;
  try {
    const response = await start(begun.value.proposal, begun.value.sourcePaths ?? []);
    if (response.ok) {
      launched = true;
      // The Squad is already running; a ledger failure is logged, never surfaced as a failed launch.
      try { await deps.markLaunched(proposalId, response.value.executionId); }
      catch (error) { deps.logError(`squad proposal ${proposalId} markLaunched`, error); }
    }
    return response;
  } finally {
    if (!launched) deps.releaseLaunch(proposalId);
  }
}

/** A goal-named file as discovery reports it; only its realpath matters here. */
export interface GoalSourceFile { canonicalPath: string }

/**
 * A proposed launch attaches the files its goal names only when the user saw them. Inside the
 * Project they are attached as for a manual launch. Outside it, a file must be one the reviewed
 * card listed (`reviewedPaths`, realpaths), which is already attached through the card's own
 * source capability: it is kept out of `attach` (attaching it twice is refused) but stays in
 * `known` so the goal's wording is still redacted. Any other outside file is `refused`: the goal
 * is agent-written, the file never appeared on the card, and it could even be created after the review.
 */
export function splitProposedGoalSources<D extends GoalSourceFile>(
  descriptors: readonly D[], projectRealPath: string | undefined, reviewedPaths: readonly string[]
): { attach: D[]; known: D[]; refused?: D } {
  const reviewed = new Set(reviewedPaths);
  const attach: D[] = [];
  const known: D[] = [];
  for (const descriptor of descriptors) {
    const rel = projectRealPath === undefined ? undefined : relative(projectRealPath, descriptor.canonicalPath);
    const inside = rel !== undefined && rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    if (inside) { attach.push(descriptor); known.push(descriptor); continue; }
    if (!reviewed.has(descriptor.canonicalPath)) return { attach: [], known: [], refused: descriptor };
    known.push(descriptor);
  }
  return { attach, known };
}

/** Newest executions first, bounded to 5 pages (Rule 5); a proposal's run is always recent. */
export async function findProposalExecution(
  store: { listInProject(projectId: string, before?: number, limit?: number): Promise<{ records: ExecutionRecord[]; hasMore: boolean }> },
  projectId: string,
  proposalId: string
): Promise<string | undefined> {
  let before: number | undefined;
  for (let page = 0; page < 5; page += 1) {
    const { records, hasMore } = await store.listInProject(projectId, before, 100);
    const match = records.find((record) => record.proposal?.id === proposalId);
    if (match) return match.id;
    if (!hasMore || records.length === 0) return undefined;
    before = records[records.length - 1]!.createdAt;
  }
  return undefined;
}

export interface ProvidedPlanGateDeps {
  inboxStore: { append(input: InboxInput): Promise<unknown> };
  planCorrectionLaunchBinding: { beginLaunch(launchRequestId: string, reason: string): void };
}

/**
 * An invalid "Plan provided in goal" either parks for operator correction (attended
 * launch) or, when no operator window launched it, notifies and refuses.
 * Returns the refusal response, or undefined to continue launching.
 */
export async function gateInvalidProvidedPlan(
  deps: ProvidedPlanGateDeps,
  args: { planError: string | undefined; unattended: boolean; viaTrigger?: boolean; projectId: string; projectName: string; launchRequestId: string }
): Promise<TeamJobLaunchResponse | undefined> {
  if (!args.planError) return undefined;
  if (args.unattended) {
    // Reasons end in a full stop already; do not add a second one before our next sentence.
    const reason = args.planError.replace(/[.\s]+$/, '');
    await deps.inboxStore.append({
      projectId: args.projectId,
      projectLabel: args.projectName,
      subject: 'Squad plan needed correction',
      comments: args.viaTrigger
        ? `Provided Squad plan is invalid: ${reason}. Update plan, then run trigger again.`
        : `Provided Squad plan is invalid: ${reason}. Put a complete plan in the goal and launch again, or launch with the infer (freeform) mode to let the coordinator plan.`,
      notify: 'loud'
    });
    return { ok: false, code: 'INVALID_PLAN', message: 'provided structured plan is invalid' } as TeamJobLaunchResponse;
  }
  deps.planCorrectionLaunchBinding.beginLaunch(args.launchRequestId, args.planError);
  return undefined;
}

export interface RetainedWorktreeSweepDeps {
  executionStore: { listUndisposedSquadWorktrees(): Promise<Array<{ projectId: string; squadWorktree?: { path: string } }>> };
  projects: { listProjects(): Array<{ id: string; path: string; remote?: unknown }> };
  sweepManagedWorktrees(projectPath: string, base: string, retained: string[]): Promise<unknown>;
  logError(context: string, error: unknown): void;
}

/**
 * Boot cleanup of managed worktrees no live or resumable execution owns. The sweep
 * helper itself requires Zana's hook marker and a clean, no-unique-commit checkout.
 */
export async function sweepUnretainedSquadWorktrees(deps: RetainedWorktreeSweepDeps): Promise<void> {
  try {
    const retainedWorktrees = await deps.executionStore.listUndisposedSquadWorktrees();
    for (const project of deps.projects.listProjects()) {
      if (project.remote) continue;
      const retained = retainedWorktrees
        .filter((record) => record.projectId === project.id)
        .flatMap((record) => record.squadWorktree ? [record.squadWorktree.path] : []);
      await deps.sweepManagedWorktrees(project.path, join(project.path, '.worktrees'), retained);
    }
  } catch (err) {
    deps.logError('squadWorktree.bootSweep', err);
  }
}

/** Boot recovery order: follow-up claims, terminal replay, deadlines, plan corrections. */
export async function recoverSquadStateAtBoot(deps: {
  squadFollowUpClaims: { restoreSurvivingClaims(): Promise<void> };
  squadWorktreeRuntime: { replayUndisposedTerminalEffects(): Promise<void> };
  squadExecutionService: { restoreDeadlines(): Promise<unknown> };
  planCorrection: { recoverCancelledExecutions(): Promise<Array<{ executionId: string; error: unknown }>> };
  logError(context: string, error: unknown): void;
}): Promise<void> {
  // Rebuild retained follow-up ownership before recovery can resume, merge, or
  // delete worktrees. Renderer reattach repeats this under the same lock.
  await deps.squadFollowUpClaims.restoreSurvivingClaims();
  await deps.squadWorktreeRuntime.replayUndisposedTerminalEffects();
  await deps.squadExecutionService.restoreDeadlines();
  for (const { executionId, error } of await deps.planCorrection.recoverCancelledExecutions()) {
    deps.logError(`planCorrection.recoverCancelledExecutions:${executionId}`, error);
  }
}

/** Spawn wrapper: run `spawn` inside the optional lifecycle lock. */
export function runSpawnLifecycle<T>(
  lifecycle: { withSpawnLock?: <R>(spawn: () => Promise<R>) => Promise<R> } | undefined,
  spawn: () => Promise<T>
): Promise<T> {
  return lifecycle?.withSpawnLock ? lifecycle.withSpawnLock(spawn) : spawn();
}

type ScopedSourceInput = { windowId: number; projectId: string; capabilityIds: string[] };

/** Bind the registry's re-issue and discard to one window and Project for `withRenewedSources`. */
export function scopedSourceRenewal(
  registry: { reissue(input: ScopedSourceInput): Promise<TeamJobRenewedSources>; discardRetired(input: ScopedSourceInput): void },
  windowId: number | undefined,
  projectId: string
): { reissue: (ids: string[]) => Promise<TeamJobRenewedSources>; discardRetired: (ids: string[]) => void } {
  // Ids reach the helper only from a trusted window (startTeamJobFromUi checks this first).
  return {
    reissue: (ids) => registry.reissue({ windowId: windowId!, projectId, capabilityIds: ids }),
    discardRetired: (ids) => registry.discardRetired({ windowId: windowId!, projectId, capabilityIds: ids })
  };
}

/** Ids of launches still running, so an overlapping launch cannot trade a replayed id for a new one. */
const inFlightSourceIds = new Set<string>();
/** In-flight ids another launch also submitted; whichever launch consumed them, neither may renew them. */
const contestedSourceIds = new Set<string>();

/**
 * A failed launch may already have consumed the attached source capabilities, so the
 * renderer would be left with dead chips. Hand back freshly re-issued ones with every
 * failure; a throwing launch with attachments becomes a LAUNCH_FAILED response.
 * A second launch that reuses ids of one still running gets its failure back unchanged,
 * and the first then renews nothing either, whichever of the two consumed the ids.
 */
export async function withRenewedSources(
  launch: () => Promise<TeamJobLaunchResponse>,
  capabilityIds: readonly string[],
  reissue: (ids: string[]) => Promise<TeamJobRenewedSources>,
  logError: (context: string, error: unknown) => void,
  discardRetired?: (ids: string[]) => void
): Promise<TeamJobLaunchResponse> {
  const overlapping = capabilityIds.some((id) => inFlightSourceIds.has(id));
  const owned = overlapping ? [] : [...new Set(capabilityIds)];
  for (const id of owned) inFlightSourceIds.add(id);
  if (overlapping) for (const id of capabilityIds) if (inFlightSourceIds.has(id)) contestedSourceIds.add(id);
  try {
    let failure: Exclude<TeamJobLaunchResponse, { ok: true }>;
    try {
      const result = await launch();
      if (result.ok) {
        // The files were consumed for good; forget them so a replayed id cannot be exchanged for a new one.
        if (capabilityIds.length) {
          try { discardRetired?.([...capabilityIds]); } catch (error) { logError('team-job-discard-sources', error); }
        }
        return result;
      }
      if (!capabilityIds.length) return result;
      failure = result;
    } catch (error) {
      if (!capabilityIds.length) throw error;
      logError('team-job-launch', error);
      failure = { ok: false, code: 'LAUNCH_FAILED', message: error instanceof Error ? error.message : String(error) };
    }
    if (overlapping || owned.some((id) => contestedSourceIds.has(id))) return failure;
    try {
      return { ...failure, sources: await reissue([...capabilityIds]) };
    } catch (error) {
      logError('team-job-renew-sources', error);
      return failure;
    }
  } finally {
    for (const id of owned) { inFlightSourceIds.delete(id); contestedSourceIds.delete(id); }
  }
}

/** The text shown for a slot whose persona is not in the live store (editor, list, preflight and launch share it). */
export function unknownPersonaMessage(personaId: string): string {
  return `unknown persona: ${personaId}`;
}

/**
 * Launch admission's route facts for one resolved slot. `resolvedModels` arrives from the caller,
 * so the label and roles that decide `Required role` routing come only from the host's configured
 * slot (its label, and `slot.roles ?? persona.roles`), never from the snapshot. With the roles
 * carried, a step routes at launch exactly as it did in preview.
 */
export function admissionSlotRouteFacts(
  model: ResolvedModelSnapshotV1,
  configured: { label?: string; roles?: readonly string[] } | undefined
) {
  return {
    slotId: model.slotId, personaId: model.personaId ?? '', provider: model.provider, model: model.model,
    ...(configured?.label !== undefined ? { label: configured.label } : {}),
    ...(configured?.roles !== undefined ? { roles: [...configured.roles] } : {}),
    level: model.level, roleOwnedModel: model.roleOwnedModel, capabilities: model.capabilities,
    modalities: model.modalities, maxContextBytes: model.maxContextBytes, health: model.health,
    observedAt: model.observedAt, maxAgeMs: model.maxAgeMs
  };
}

/**
 * Admission refusal for a Squad whose worker personas are not in the live store. `safeMessage` names the
 * missing persona ids (control characters stripped, bounded) so the launch dialog can show them.
 */
export class UnknownPersonaError extends Error {
  readonly safeMessage: string;
  constructor(personaIds: readonly string[]) {
    const ids = [...new Set(personaIds)]
      .map((id) => id.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80))
      .slice(0, 5);
    const more = new Set(personaIds).size - ids.length;
    const list = ids.join(', ') + (more > 0 ? ` and ${more} more` : '');
    super(`unknown persona: ${list}`);
    this.name = 'UnknownPersonaError';
    this.safeMessage = `Squad launch refused: ${ids.length > 1 || more > 0 ? 'these personas are' : 'this persona is'} not available: ${list}. Fix or remove the slot in Settings > Squads.`;
  }
}

/**
 * CLI launch guard. Structured: a launch whose every worker slot names an unresolved
 * persona fails before anything opens; a partial miss launches the resolved slots
 * and reports the others as failed. Freeform: any unresolved persona fails the launch,
 * as Modern does. Returns the joined per-slot reasons, or
 * undefined when the launch may proceed.
 */
export function allWorkersUnresolvedReasons(
  expectedSlots: ReadonlyArray<{ slotId: string; personaId: string; role: 'worker' | 'orchestrator' }>,
  knownPersonaIds: ReadonlySet<string>,
  /** `all` (structured): refuse only when no worker resolves. `any` (freeform, Modern parity): refuse on the first miss. */
  refuseWhen: 'all' | 'any' = 'all'
): string | undefined {
  const workers = expectedSlots.filter((slot) => slot.role === 'worker');
  if (workers.length === 0) return undefined;
  const unresolved = workers.filter((slot) => !knownPersonaIds.has(slot.personaId));
  if (unresolved.length === 0 || (refuseWhen === 'all' && unresolved.length !== workers.length)) return undefined;
  return unresolved.map((slot) => `${slot.slotId}: ${unknownPersonaMessage(slot.personaId)}`).join('; ');
}
