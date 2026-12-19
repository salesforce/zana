import { dialog, type BrowserWindow } from 'electron';
import { z } from 'zod';
import { launchOptionsSchema } from '@zana-ai/zcc-domain/launch-options';
import type { CcApi } from '@zana-ai/zcc-desktop-contract';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { squadWorktreeHasActiveFollowUp } from '../squad-worktree-lifecycle.js';
import { ctx } from './ctx.js';
import { SquadPreviewFixableError } from '../squad-proposals/service.js';
import { createSourcePickerFolders, sourcePickerDialogOptions } from './execution-source-picker.js';
import { registerSharedProduct } from './shared-product-registry.js';
import { store } from '@zana-ai/zcc-server/services/projects/store';
import { projectExecutionProjection, executionBoardProjection, modernExecutionMembers } from '@zana-ai/zcc-server/services/execution/projection';
import { resolveExecutionMessageArgs } from '@zana-ai/zcc-server/services/execution/message-compat';
import { relaunchExecutionMonitor } from '@zana-ai/zcc-server/services/execution/relaunch-monitor';
import { ExecutionSourceError } from '@zana-ai/zcc-server/services/execution/source-registry';
import type { ExecutionRecord } from '@zana-ai/zcc-server/services/execution/store';
import { unitNoticeName } from '@zana-ai/zcc-server/services/execution/visibility-notices';
import type {
  Result,
  TeamJobLaunchInput,
  TeamJobLaunchResponse,
  ExecutionBoardProjection,
  ExecutionBoardSnapshot,
  TerminalSession,
  Team,
  Persona
} from '@zana-ai/zcc-domain/product';

/** Default page size for {@link IPC.executionBoard.listProject} when the caller omits one. */
const DEFAULT_EXECUTION_PAGE_LIMIT = 50;
/** Cap on a single {@link IPC.executionBoard.relaunchMonitor} source read (bytes). */
const RELAUNCH_MONITOR_SOURCE_READ_MAX_BYTES = 64 * 1024;
/** Exponential backoff base (ms) between resume-binding retries during monitor relaunch. */
const RELAUNCH_MONITOR_BIND_RETRY_BASE_MS = 100;
/** Cap on a blocker id crossing IPC (rule 5). */
const STOP_AND_FIX_ID_MAX = 256;
type ExecutionCaller = { kind: 'window'; window: BrowserWindow } | { kind: 'shared-owner' };

export function registerExecutionBoardIpc(): void {
  const { safeHandle, safeHandleFromWindow, ptys, teams, personas, windows,
    executionStore, executionResumeTokens, executionSources, squadProposals, squadExecutionService, teamLifecycle,
    startTeamJobFromUi, getTeamLaunch, createTerminalConfined, exactNativeRecoveryAvailability, squadWorktreeAction, retirePlanHandoff } = ctx;

  // The product-server credential identifies the authenticated instance owner.
  // A remote caller never supplies a window or receives a fabricated local one.
  const handleFromCaller = <A extends unknown[], R>(channel: string,
    handler: (caller: ExecutionCaller, ...args: A) => R | Promise<R>,
    fallback: (error: unknown) => R
  ) => {
    safeHandleFromWindow<A, R>(channel, (window, ...args) => handler({ kind: 'window', window }, ...args), (error, ..._args: A) => fallback(error));
    registerSharedProduct(channel, async (...args: A) => {
      try { return await handler({ kind: 'shared-owner' }, ...args); } catch (error) { return fallback(error); }
    });
  };
  const isExecutionProjectAllowed = (caller: ExecutionCaller, projectId: string) => {
    if (caller.kind === 'shared-owner') return typeof projectId === 'string' && store.listProjects().some(project => project.id === projectId);
    const scopedProjectId = windows.get(caller.window.id)?.projectId;
    return !scopedProjectId || scopedProjectId === projectId;
  };

  const withDesktopExactNativeAvailability = (record: ExecutionRecord, projection: ExecutionBoardProjection): ExecutionBoardProjection => {
    if (projection.recovery?.actions.exactNative.reason !== 'NATIVE_RESTORE_UNAVAILABLE') return projection;
    const exactNative = exactNativeRecoveryAvailability(record) as { available: boolean; restorableSlots: number; totalSlots?: number; reason?: 'PARTIAL_RESTORE' };
    return {
      ...projection,
      recovery: {
        ...projection.recovery,
        actions: {
          ...projection.recovery.actions,
          exactNative: exactNative.available ? exactNative : { ...exactNative, reason: exactNative.reason ?? 'NATIVE_RESTORE_UNAVAILABLE' }
        }
      }
    };
  };
  const executionProjection = (record: ExecutionRecord): ExecutionBoardProjection => {
    const live = (ptys.list(record.projectId) as TerminalSession[]).find((session) => session.cohort?.executionId === record.id
      && session.cohort.role === 'orchestrator' && session.status !== 'exited');
    return withDesktopExactNativeAvailability(record, executionBoardProjection(record, live?.id));
  };
  const executionBoardOwner = async (projectId: string, executionId: string) =>
    (await executionStore.getInProject(projectId, executionId))?.callerPrincipalId;

  // Team job launch (Job Team). main authorizes the whole launch and stamps the
  // originating window; a project the window is not scoped to is rejected (Rule 1).
  handleFromCaller<[TeamJobLaunchInput], TeamJobLaunchResponse>(
    IPC.teams.startJob,
    (win, input) => !isExecutionProjectAllowed(win, input?.projectId)
      ? { ok: false, code: 'NOT_FOUND', message: 'project not found' }
      : startTeamJobFromUi(input, win.kind === 'window' ? { windowId: win.window.id } : undefined),
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'Team job launch unavailable' })
  );

  const previewInput = launchOptionsSchema.extend({
    teamId: z.string().min(1).max(256), projectId: z.string().min(1).max(256), goal: z.string().max(2048),
    coordinationMode: z.enum(['structured', 'freeform']).optional(),
    sourceCapabilityIds: z.array(z.string().min(1).max(256)).max(16).optional()
  });
  handleFromCaller<[Parameters<CcApi['teams']['preview']>[0]], Awaited<ReturnType<CcApi['teams']['preview']>>>(
    IPC.teams.preview,
    async (caller, input) => {
      const parsed = previewInput.safeParse(input);
      if (!parsed.success) return { ok: false, code: 'INVALID', message: 'Invalid launch preview input' };
      if (!isExecutionProjectAllowed(caller, parsed.data.projectId)
        || !store.listProjects().some(project => project.id === parsed.data.projectId)) {
        return { ok: false, code: 'NOT_FOUND', message: 'project not found' };
      }
      try {
        const value = await ctx.resolveSquadComposerPreview(parsed.data, caller.kind === 'window'
          ? { kind: 'window', windowId: caller.window.id } : { kind: 'shared-owner' });
        return { ok: true, value };
      } catch (error) {
        ctx.logMainError(`teams preview (teamId=${parsed.data.teamId}, projectId=${parsed.data.projectId})`, error);
        // Checkout-setting refusals name the cause and the fix; every other error, including other admission errors, stays sanitized.
        if (error instanceof SquadPreviewFixableError) return { ok: false, code: 'INVALID', message: error.message };
        return { ok: false, code: 'UNAVAILABLE', message: 'Launch preview could not validate the plan, sources, or target. Retry after correcting them.' };
      }
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'Launch preview unavailable' })
  );

  handleFromCaller<[string, number | undefined, number | undefined], { executions: ExecutionBoardProjection[]; hasMore: boolean }>(
    IPC.executionBoard.listProject,
    async (win, projectId, before, limit = DEFAULT_EXECUTION_PAGE_LIMIT) => {
      if (typeof projectId !== 'string' || !projectId.trim()) return { executions: [], hasMore: false };
      if (!isExecutionProjectAllowed(win, projectId)) return { executions: [], hasMore: false };
      const project = store.listProjects().find((candidate) => candidate.id === projectId);
      if (!project) return { executions: [], hasMore: false };
      const page = await squadExecutionService.listProject(project.id, before, limit);
      // A corrupt lifecycle store must not blank the whole Jobs page (CLI squads included).
      let modernMembers: ReturnType<typeof modernExecutionMembers>;
      try {
        modernMembers = modernExecutionMembers(await teamLifecycle.list(), project.id);
      } catch (error) {
        console.error(`[main] execution board modern members: ${error instanceof Error ? error.message : String(error)}`);
        modernMembers = new Map();
      }
      const executions = projectExecutionProjection(page.records, ptys.list(project.id)).map((projection, index) => {
        const execution = withDesktopExactNativeAvailability(page.records[index]!, projection);
        // Hidden worker threads aren't in the renderer's thread list. Surface
        // only the pending flag from the existing status poll, never the prompt.
        const members = modernMembers.get(execution.executionId)?.map(member =>
          member.live && ctx.squadMemberNeedsInput(project.id, member.threadId)
            ? { ...member, hasPendingInteraction: true } : member);
        return {
          ...execution,
          ...(members ? { modernMembers: members } : {}),
          hasResumeToken: executionResumeTokens.status(project.id, execution.executionId).state === 'available',
          teamName: (teams.list() as Team[]).find((team) => team.id === execution.teamId)?.name ?? execution.teamId
        };
      });
      return { executions, hasMore: page.hasMore };
    },
    () => ({ executions: [], hasMore: false })
  );

  handleFromCaller<[string, string, number | undefined], ExecutionBoardSnapshot | undefined>(
    IPC.executionBoard.snapshot,
    async (win, projectId, executionId, after) => {
      if (typeof projectId !== 'string' || typeof executionId !== 'string'
        || !isExecutionProjectAllowed(win, projectId)
        || !store.listProjects().some((project) => project.id === projectId)) return undefined;
      const record = await executionStore.getInProject(projectId, executionId);
      if (!record) return undefined;
      const snapshot = await squadExecutionService.snapshot(record.callerPrincipalId, projectId, executionId,
        typeof after === 'number' && Number.isInteger(after) && after >= 0 ? after : 0);
      if (!snapshot) return undefined;
      const execution = executionProjection(snapshot.execution);
      if (execution.retainedWorktree && squadWorktreeHasActiveFollowUp(executionId)) {
        execution.retainedWorktree.followUpActive = true;
      }
      return {
        execution,
        events: (snapshot.events as ExecutionBoardSnapshot['events']).map(({ id, sequence, severity, summary, createdAt, detail, blocker, progress, slotId, producerRole, eventType, references }) =>
          ({ id, sequence, severity, summary, createdAt, ...(detail ? { detail } : {}), ...(blocker ? { blocker } : {}), ...(progress ? { progress } : {}), ...(slotId ? { slotId } : {}), ...(producerRole ? { producerRole } : {}), ...(eventType ? { eventType } : {}), ...(references ? { references } : {}) })),
        nextAfter: snapshot.nextAfter,
        truncated: snapshot.truncated,
        artifacts: (snapshot.artifacts as ExecutionBoardSnapshot['artifacts']).map(({ id, name, mediaType, contentDigest, attempt, createdAt, producerRole, producerSlotId }) =>
          ({ id, name, mediaType, contentDigest, attempt, createdAt, ...(producerRole ? { producerRole } : {}), ...(producerSlotId ? { producerSlotId } : {}) })),
        artifactsTruncated: snapshot.artifactsTruncated
      };
    },
    () => undefined
  );

  handleFromCaller<[string, string, string], Result<{ content: string }>>(
    IPC.executionBoard.readArtifact,
    async (win, projectId, executionId, artifactId) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution artifact not found' };
      const record = await executionStore.getInProject(projectId, executionId);
      if (!record) return { ok: false, code: 'NOT_FOUND', message: 'execution artifact not found' };
      const artifact = await squadExecutionService.readArtifact(record.callerPrincipalId, projectId, executionId, artifactId);
      return artifact ? { ok: true, value: { content: artifact.content } } : { ok: false, code: 'NOT_FOUND', message: 'execution artifact not found' };
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'Execution artifact unavailable' })
  );

  handleFromCaller<[string, string], Result<{ dismissedSessionIds: string[] }>>(
    IPC.executionBoard.dismiss,
    async (win, projectId, executionId) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      const owner = await executionBoardOwner(projectId, executionId);
      if (!owner) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      const result = await squadExecutionService.dismiss(owner, projectId, executionId);
      // A dismissed run is never relaunched, so a kept inferred plan file goes too.
      if (result.ok) await retirePlanHandoff(projectId, executionId);
      return result.ok ? { ok: true, value: result.value } : { ok: false, code: result.code, message: result.message };
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution dismissal unavailable' })
  );


  handleFromCaller<[string, string, number, boolean?], Result<ExecutionBoardProjection>>(
    IPC.executionBoard.stop,
    async (win, projectId, executionId, expectedStateVersion, force) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      if (!Number.isInteger(expectedStateVersion) || (force !== undefined && typeof force !== 'boolean')) {
        return { ok: false, code: 'INVALID', message: 'invalid execution control request' };
      }
      const owner = await executionBoardOwner(projectId, executionId);
      if (!owner) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      const result = force === true
        ? await squadExecutionService.stop(owner, projectId, executionId, expectedStateVersion, { force: true })
        : await squadExecutionService.stop(owner, projectId, executionId, expectedStateVersion);
      return result.ok
        ? { ok: true, value: executionProjection(result.value) }
        : { ok: false, code: result.code, message: result.message };
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution control unavailable' })
  );

  // "Stop and fix the plan" on the runtime no-route blocker. Main re-reads the run and the blocker: the renderer only
  // hints that a card is a no-route card. Work already done stays on the record; only the run stops.
  handleFromCaller<[string, string, string], Result<ExecutionBoardProjection>>(
    IPC.executionBoard.stopAndFixPlan,
    async (win, projectId, executionId, blockerId) => {
      if (typeof projectId !== 'string' || typeof executionId !== 'string' || typeof blockerId !== 'string'
        || !blockerId.trim() || blockerId.length > STOP_AND_FIX_ID_MAX) {
        return { ok: false, code: 'INVALID', message: 'invalid execution control request' };
      }
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      const record = await executionStore.getInProject(projectId, executionId);
      if (!record) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      const blocker = record.blockers?.find((candidate: { id: string }) => candidate.id === blockerId);
      if (!blocker || blocker.resolved || blocker.noRoute !== true) {
        return { ok: false, code: 'INVALID', message: 'This step is no longer waiting on a plan fix.' };
      }
      if (record.state === 'COMPLETED' || record.state === 'FAILED' || record.state === 'STOPPED') {
        return { ok: false, code: 'INVALID', message: 'This run has already ended.' };
      }
      const stopped = await squadExecutionService.stopForPlanCorrection(executionId);
      if (!stopped) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      try {
        await ctx.inboxStore.appendOnce({
          projectId,
          executionId,
          subject: 'Fix the plan, then launch again',
          comments: `You stopped the run so the plan can be fixed. Work already done is kept. Step ${unitNoticeName(record.workUnits?.find((unit: { id: string }) => unit.id === blocker.workUnitId) ?? { id: blocker.workUnitId })} could not be given to anyone in the Squad: ${blocker.question}\n\nFix the plan (or ask the agent that wrote it to revise it), then launch the Squad again.`,
          dedupeKey: `plan-fix:${executionId}:${blockerId}`
        });
      } catch (error) {
        ctx.logMainError(`stop and fix plan inbox card (executionId=${executionId})`, error);
      }
      return { ok: true, value: executionProjection(stopped) };
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution control unavailable' })
  );

  const executionMessageControl = async (
    action: 'respond' | 'resume', projectId: string, executionId: string,
    expectedStateVersion: number, blockerId: string, clientRequestId: string, message: string
  ): Promise<Result<ExecutionBoardProjection>> => {
    if (!Number.isInteger(expectedStateVersion) || typeof blockerId !== 'string' || !blockerId.trim()
      || typeof clientRequestId !== 'string' || !clientRequestId.trim() || typeof message !== 'string') {
      return { ok: false, code: 'INVALID', message: 'invalid execution message request' };
    }
    const owner = await executionBoardOwner(projectId, executionId);
    if (!owner) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
    const result = action === 'respond'
      ? await squadExecutionService.respondToBlocker(owner, projectId, executionId, expectedStateVersion, blockerId, clientRequestId, message)
      : await squadExecutionService.resumeBlocker(owner, projectId, executionId, expectedStateVersion, blockerId, clientRequestId, message);
    return result.ok
      ? { ok: true, value: executionProjection(result.value) }
      : { ok: false, code: result.code, message: result.message };
  };
  // `expectedStateVersion === -1` is a deliberate "use the execution's current
  // stateVersion" sentinel — the Inbox reply flow (apps/app/src/lib/inboxBlockerRespond.ts)
  // doesn't track an execution's live stateVersion, so it can't supply a real one.
  // Silently honoring -1 for EVERY caller would let any renderer code bypass
  // optimistic concurrency by just passing -1, so the sentinel is only ever
  // honored when the caller passes an explicit trailing `allowLatestVersion: true`.
  // The trailing flag is optional and (unlike blockerId/clientRequestId/message)
  // never a string, so it can be popped off the compat-shaped variadic tail
  // without disturbing the existing 2-arg (slotId, message) / 3-arg
  // (blockerId, clientRequestId, message) shapes resolveExecutionMessageArgs parses.
  const executionMessageHandler = (action: 'respond' | 'resume') => async (win: ExecutionCaller, projectId: string, executionId: string, expectedStateVersion: number, ...rawArgs: Array<string | boolean>) => {
    if (!isExecutionProjectAllowed(win, projectId)) return { ok: false as const, code: 'NOT_FOUND', message: 'execution not found' };
    const record = await executionStore.getInProject(projectId, executionId) as ExecutionRecord | undefined;
    if (!record) return { ok: false as const, code: 'NOT_FOUND', message: 'execution not found' };

    const allowLatestVersion = rawArgs.length > 0 && typeof rawArgs[rawArgs.length - 1] === 'boolean'
      ? (rawArgs.pop() as boolean)
      : false;
    const args = rawArgs as string[];

    let effectiveStateVersion = expectedStateVersion;
    if (expectedStateVersion === -1) {
      if (!allowLatestVersion) {
        return { ok: false as const, code: 'INVALID', message: 'expectedStateVersion -1 requires allowLatestVersion' };
      }
      effectiveStateVersion = record.stateVersion;
    }

    const resolved = resolveExecutionMessageArgs(executionId, effectiveStateVersion, record.blockers ?? [], args);
    if (!resolved) return { ok: false as const, code: 'NOT_FOUND', message: 'execution blocker not found' };
    if ('error' in resolved) return { ok: false as const, code: 'CONFLICT', message: resolved.error ?? 'execution blocker is ambiguous' };

    const blocker = record.blockers?.find((b) => b.id === resolved.blockerId);
    if (!blocker) return { ok: false as const, code: 'NOT_FOUND', message: 'execution blocker not found' };
    if (blocker.resolved) return { ok: false as const, code: 'CONFLICT', message: 'execution blocker is already resolved' };

    return executionMessageControl(action, projectId, executionId, effectiveStateVersion, resolved.blockerId, resolved.clientRequestId, resolved.message);
  };
  handleFromCaller<[string, string, number, ...Array<string | boolean>], Result<ExecutionBoardProjection>>(IPC.executionBoard.respond,
    executionMessageHandler('respond'),
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution control unavailable' })
  );
  handleFromCaller<[string, string, number, ...Array<string | boolean>], Result<ExecutionBoardProjection>>(IPC.executionBoard.resume,
    executionMessageHandler('resume'),
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution control unavailable' })
  );

  handleFromCaller<[string, string, number, string, string], Result<ExecutionBoardProjection>>(
    IPC.executionBoard.retryDelivery,
    async (win, projectId, executionId, expectedStateVersion, blockerId, deliveryId) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      if (!Number.isInteger(expectedStateVersion) || typeof blockerId !== 'string' || !blockerId.trim()
        || typeof deliveryId !== 'string' || !deliveryId.trim()) {
        return { ok: false, code: 'INVALID', message: 'invalid execution delivery retry request' };
      }
      const owner = await executionBoardOwner(projectId, executionId);
      if (!owner) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      const result = await squadExecutionService.retryBlockerDelivery(owner, projectId, executionId, expectedStateVersion, blockerId, deliveryId);
      return result.ok ? { ok: true, value: executionProjection(result.value) }
        : { ok: false, code: result.code, message: result.message };
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution control unavailable' })
  );

  handleFromCaller<[string, string, number], Result<ExecutionBoardProjection>>(
    IPC.executionBoard.retry,
    async (win, projectId, executionId, expectedStateVersion) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      if (!Number.isInteger(expectedStateVersion)) {
        return { ok: false, code: 'INVALID', message: 'invalid execution control request' };
      }
      const owner = await executionBoardOwner(projectId, executionId);
      if (!owner) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      const result = await squadExecutionService.retry(owner, projectId, executionId, expectedStateVersion);
      return result.ok
        ? { ok: true, value: executionProjection(result.value) }
        : { ok: false, code: result.code, message: result.message };
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution control unavailable' })
  );

  handleFromCaller<[string, string, number, string], Result<ExecutionBoardProjection>>(
    IPC.executionBoard.recoverTimedOut,
    async (win, projectId, executionId, expectedStateVersion, clientRequestId) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      if (!Number.isInteger(expectedStateVersion) || typeof clientRequestId !== 'string' || !clientRequestId.trim()) {
        return { ok: false, code: 'INVALID', message: 'invalid timeout recovery request' };
      }
      // Interactive product routes identify the authenticated instance owner;
      // never derive authority from the requested execution record.
      const result = await squadExecutionService.recoverTimedOut('interactive:local', projectId, executionId, expectedStateVersion, clientRequestId);
      // The successor runs under its own id; the timed-out run's kept plan file is no longer read.
      if (result.ok) await retirePlanHandoff(projectId, executionId);
      return result.ok
        ? { ok: true, value: executionProjection(result.value) }
        : { ok: false, code: result.code, message: result.message };
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'timeout recovery unavailable' })
  );

  handleFromCaller<[string, string, number, 'exact-native' | 'fresh-plan'], Result<ExecutionBoardProjection>>(
    IPC.executionBoard.recoverRetained,
    async (win, projectId, executionId, expectedStateVersion, mode) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      if (!Number.isInteger(expectedStateVersion) || (mode !== 'exact-native' && mode !== 'fresh-plan')) {
        return { ok: false, code: 'INVALID', message: 'invalid retained recovery request' };
      }
      const result = await squadExecutionService.recoverRetained('interactive:local', projectId, executionId, expectedStateVersion, mode);
      return result.ok ? { ok: true, value: executionProjection(result.value) } : { ok: false, code: result.code, message: result.message };
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'retained recovery unavailable' })
  );

  handleFromCaller<[string, string, number, 'leave' | 'instruct' | 'delete' | 'force-delete', string | undefined, string | undefined], Result<true>>(
    IPC.executionBoard.worktreeAction,
    async (win, projectId, executionId, expectedStateVersion, action, instruction, personaId) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
      if (!Number.isInteger(expectedStateVersion) || !['leave', 'instruct', 'delete', 'force-delete'].includes(action)
        || instruction !== undefined && typeof instruction !== 'string'
        || personaId !== undefined && (typeof personaId !== 'string' || !personaId.trim() || personaId.length > 200)) {
        return { ok: false, code: 'INVALID', message: 'invalid squad worktree action' };
      }
      return squadWorktreeAction(projectId, executionId, expectedStateVersion, action, instruction, personaId);
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'squad worktree action unavailable' })
  );

  const executionWorkControl = async (
    action: 'retry' | 'release' | 'reassign', projectId: string, executionId: string,
    expectedStateVersion: number, workUnitId: string, assignedSlotId?: string
  ): Promise<Result<ExecutionBoardProjection>> => {
    if (!Number.isInteger(expectedStateVersion) || typeof workUnitId !== 'string' || !workUnitId.trim()
      || assignedSlotId !== undefined && (typeof assignedSlotId !== 'string' || !assignedSlotId.trim())) {
      return { ok: false, code: 'INVALID', message: 'invalid execution work control request' };
    }
    const owner = await executionBoardOwner(projectId, executionId);
    if (!owner) return { ok: false, code: 'NOT_FOUND', message: 'execution not found' };
    const result = action === 'retry'
      ? await squadExecutionService.retryWorkFromBoard(owner, projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId)
      : action === 'release'
        ? await squadExecutionService.releaseWorkFromBoard(owner, projectId, executionId, expectedStateVersion, workUnitId)
        : await squadExecutionService.reassignWorkFromBoard(owner, projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId!);
    return result.ok ? { ok: true, value: executionProjection(result.value) }
      : { ok: false, code: result.code, message: result.message };
  };
  handleFromCaller<[string, string, number, string, string | undefined], Result<ExecutionBoardProjection>>(
    IPC.executionBoard.retryWork,
    (win, projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId) => isExecutionProjectAllowed(win, projectId)
      ? executionWorkControl('retry', projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId)
      : { ok: false as const, code: 'NOT_FOUND', message: 'execution not found' },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution control unavailable' })
  );
  handleFromCaller<[string, string, number, string], Result<ExecutionBoardProjection>>(
    IPC.executionBoard.releaseWork,
    (win, projectId, executionId, expectedStateVersion, workUnitId) => isExecutionProjectAllowed(win, projectId)
      ? executionWorkControl('release', projectId, executionId, expectedStateVersion, workUnitId)
      : { ok: false as const, code: 'NOT_FOUND', message: 'execution not found' },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution control unavailable' })
  );
  handleFromCaller<[string, string, number, string, string], Result<ExecutionBoardProjection>>(
    IPC.executionBoard.reassignWork,
    (win, projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId) => isExecutionProjectAllowed(win, projectId)
      ? executionWorkControl('reassign', projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId)
      : { ok: false as const, code: 'NOT_FOUND', message: 'execution not found' },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution control unavailable' })
  );

  handleFromCaller<[string, string], Result<true>>(
    IPC.executionBoard.clearResumeToken,
    async (win, projectId, executionId) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found for project' };
      const project = store.listProjects().find((candidate) => candidate.id === projectId);
      const record = project ? await executionStore.getInProject(project.id, executionId) : undefined;
      if (!project || !record) return { ok: false, code: 'NOT_FOUND', message: 'execution not found for project' };
      try {
        executionResumeTokens.clear(project.id, record.id);
        return { ok: true, value: true };
      } catch (error) {
        return { ok: false, code: 'INVALID', message: error instanceof Error ? error.message : String(error) };
      }
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'execution token unavailable' })
  );

  handleFromCaller<[string, string], Result<{ sessionId: string }>>(
    IPC.executionBoard.relaunchMonitor,
    async (win, projectId, executionId) => {
      if (!isExecutionProjectAllowed(win, projectId)) return { ok: false, code: 'NOT_FOUND', message: 'execution not found for project' };
      return relaunchExecutionMonitor({
        findProject: (id) => store.listProjects().find((candidate) => candidate.id === id),
        getExecution: (id, execution) => executionStore.getInProject(id, execution),
        confirm: async (record) => (await dialog.showMessageBox({
          type: 'question', buttons: ['Recover coordinator', 'Cancel'], defaultId: 1, cancelId: 1,
          title: 'Recover coordinator', message: `Start a replacement coordinator for "${record.jobTitle}"?`,
          detail: 'Recovery invalidates all previous credentials and gives the replacement coordinator access until the existing recovery deadline.'
        })).response === 0,
        rotateRecovery: async (id, execution, expectedStateVersion, expectedGeneration) => {
          const rotated = await squadExecutionService.rotateRecoveryGrant(id, execution, expectedStateVersion, expectedGeneration);
          return rotated.ok
            ? { ok: true as const, value: { token: rotated.value.token, generation: rotated.value.generation } }
            : rotated;
        },
        readSource: (contentRef, sourceId, offset) => executionSources.read(contentRef, sourceId, { offset, maxBytes: RELAUNCH_MONITOR_SOURCE_READ_MAX_BYTES }),
        getWorkerRoster: async (record) => {
          const result = await getTeamLaunch(record.callerPrincipalId, record.teamLaunchRequestId);
          const lifecycle = (result.ok ? result.value : undefined) as {
            workers?: Array<{ slotId?: string; sessionId?: string; title?: string; process?: string }>;
          } | undefined;
          return (lifecycle?.workers ?? []).filter((worker) => worker.slotId).map((worker) => ({
            slotId: worker.slotId!, ...(worker.sessionId ? { sessionId: worker.sessionId } : {}),
            ...(worker.title ? { label: worker.title } : {}), ...(worker.process ? { status: worker.process } : {})
          }));
        },
        findOrchestratorPersona: () => (personas.list() as Persona[]).find((candidate) => candidate.id === 'builtin:orchestrator'),
        resolveTeamName: (teamId) => (teams.list() as Team[]).find((team) => team.id === teamId)?.name ?? teamId,
        createMonitor: createTerminalConfined,
        bindMonitor: (sessionId, id, execution, token) => squadExecutionService.resumeBinding(sessionId, id, execution, token),
        closeMonitor: (sessionId) => ptys.close(sessionId),
        clearToken: (id, execution) => executionResumeTokens.clear(id, execution),
        revokeBinding: (sessionId, id, execution) => squadExecutionService.abandonResumeBinding(id, execution, sessionId),
        waitBeforeBindRetry: (attempt) => new Promise((resolve) => setTimeout(resolve, RELAUNCH_MONITOR_BIND_RETRY_BASE_MS * 2 ** (attempt - 1)))
      }, projectId, executionId);
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'monitor relaunch unavailable' })
  );

  const sourcePickerFolders = createSourcePickerFolders();
  safeHandleFromWindow<[string], Result<Awaited<ReturnType<typeof executionSources.issue>>>>(
    IPC.executionSources.pick,
    async (win, projectId) => {
      const project = typeof projectId === 'string' ? store.listProjects().find((candidate) => candidate.id === projectId) : undefined;
      if (!project) {
        return { ok: false, code: 'NOT_FOUND', message: 'project not found' };
      }
      const scopedProjectId = windows.get(win.id)?.projectId;
      if (scopedProjectId && scopedProjectId !== projectId) {
        return { ok: false, code: 'NOT_FOUND', message: 'project not found' };
      }
      const pick = await dialog.showOpenDialog(win, sourcePickerDialogOptions(await sourcePickerFolders.defaultPathFor(project)));
      if (pick.canceled) return { ok: true, value: [] };
      try {
        const issued = await executionSources.issue({ windowId: win.id, projectId, paths: pick.filePaths });
        sourcePickerFolders.remember(projectId, pick.filePaths);
        return { ok: true, value: issued };
      } catch (error) {
        return error instanceof ExecutionSourceError
          ? { ok: false, code: error.code, message: error.message }
          : { ok: false, code: 'SOURCE_SELECTION_FAILED', message: error instanceof Error ? error.message : String(error) };
      }
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'Execution source chooser unavailable' })
  );

  // Resolve a stored Squad proposal into a composer pre-fill. Main re-checks the
  // proposal's project against this window's scope; the renderer only supplies an id.
  safeHandleFromWindow<[string], { ok: boolean; [key: string]: unknown }>(
    IPC.teams.reviewProposal,
    async (win, proposalId) => {
      if (typeof proposalId !== 'string' || !proposalId) {
        return { ok: false, code: 'INVALID', message: 'proposal id is required' };
      }
      return squadProposals.review(win.id, proposalId, (projectId: string) =>
        isExecutionProjectAllowed({ kind: 'window', window: win }, projectId));
    },
    () => ({ ok: false, code: 'UNAVAILABLE', message: 'Squad launch review unavailable' })
  );

  // Re-read the proposal's plan files and message the proposing conversation. The renderer supplies only the id;
  // main re-checks project scope and builds any message text itself.
  for (const [channel, run, unavailable] of [
    [IPC.teams.recheckProposalPlan, (id: string, allow: (projectId: string) => boolean) => squadProposals.recheck(id, allow), 'Plan re-check unavailable'],
    [IPC.teams.messageProposer, (id: string, allow: (projectId: string) => boolean) => squadProposals.messageProposer(id, allow), 'Messaging the conversation is unavailable']
  ] as const) {
    safeHandleFromWindow<[string], { ok: boolean; [key: string]: unknown }>(
      channel,
      async (win, proposalId) => {
        if (typeof proposalId !== 'string' || !proposalId) {
          return { ok: false, code: 'INVALID', message: 'proposal id is required' };
        }
        return run(proposalId, (projectId: string) => isExecutionProjectAllowed({ kind: 'window', window: win }, projectId));
      },
      () => ({ ok: false, code: 'UNAVAILABLE', message: unavailable })
    );
  }
}
