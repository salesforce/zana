import { dialog } from 'electron';
import type { Persona, Team } from '@zana-ai/zcc-domain/product';
import { store } from '@zana-ai/zcc-server/services/projects/store';
import { projectExecutionProjection, modernExecutionMembers } from '@zana-ai/zcc-server/services/execution/projection';
import { relaunchExecutionMonitor } from '@zana-ai/zcc-server/services/execution/relaunch-monitor';
import type { ExecutionRecord } from '@zana-ai/zcc-server/services/execution/store';
import type { TeamLifecycleRecord } from '@zana-ai/zcc-server/services/launch/team-lifecycle-store';
import { ctx } from './ipc/ctx.js';

/** Cap on a single monitor source read (bytes). */
const RELAUNCH_MONITOR_SOURCE_READ_MAX_BYTES = 64 * 1024;
/** Exponential backoff base (ms) between resume-binding retries during monitor relaunch. */
const RELAUNCH_MONITOR_BIND_RETRY_BASE_MS = 100;

/** Only main's terminal event handlers supply lostSessionId. The IPC path always asks. */
export async function recoverCoordinator(projectId: string, executionId: string, lostSessionId?: string, stopping = () => false) {
  const { ptys, teams, personas, executionStore, executionResumeTokens, executionSources,
    squadExecutionService, teamLifecycle, getTeamLaunch, createTerminalConfined } = ctx;
  const eligible = async (record: ExecutionRecord) => {
    if (stopping() || record.state !== 'RUNNING' || (record.recoveryGeneration ?? 0) !== 0
      || record.effectiveOwnerPrincipalIds?.length || !record.recoveryDeadlineAt || Date.now() >= record.recoveryDeadlineAt) return false;
    // A project can shadow a built-in id. It cannot choose a replacement.
    if (!(personas.list() as Persona[]).some(persona => persona.id === 'builtin:orchestrator' && persona.source === 'builtin')) return false;
    const launch: TeamLifecycleRecord | undefined = await teamLifecycle.findRequest(record.callerPrincipalId, record.teamLaunchRequestId);
    if (!launch || launch.state !== 'active' || launch.outcome.status !== 'completed'
      || (launch.autonomy !== 'autonomous' && launch.autonomy !== 'full-yolo')
      || launch.launchResult.orchestratorSessionId !== lostSessionId) return false;
    return launch.workers.some(seat => seat.sessionId === lostSessionId && seat.projectId === projectId
      && seat.process === 'exited' && (seat.transport !== 'MODERN' || seat.bindingState === 'TERMINAL'));
  };
  const coordinatorAbsent = async (record: ExecutionRecord) => {
    const members = modernExecutionMembers(await teamLifecycle.list(), projectId, ctx.squadMemberStatus);
    return projectExecutionProjection([record], ptys.list(projectId), members)[0]?.recoveryAttention === true;
  };
  return relaunchExecutionMonitor({
    findProject: (id) => store.listProjects().find((candidate) => candidate.id === id),
    getExecution: (id, execution) => executionStore.getInProject(id, execution),
    confirm: async (record) => lostSessionId ? eligible(record) : (await dialog.showMessageBox({
      type: 'question', buttons: ['Recover coordinator', 'Cancel'], defaultId: 1, cancelId: 1,
      title: 'Recover coordinator', message: `Start a replacement coordinator for "${record.jobTitle}"?`,
      detail: 'Recovery invalidates all previous credentials and gives the replacement coordinator access until the existing recovery deadline.'
    })).response === 0,
    rotateRecovery: async (id, execution, expectedStateVersion, expectedGeneration) => {
      // A stale Details page or an open confirmation dialog can outlive a reconnect.
      const current = await executionStore.getInProject(id, execution);
      if (!current || (lostSessionId && !await eligible(current)) || !await coordinatorAbsent(current)) {
        return { ok: false, code: 'CONFLICT', message: 'Coordinator loss could not be confirmed. Refresh Squad details.' };
      }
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
    findOrchestratorPersona: () => (personas.list() as Persona[]).find((candidate) => candidate.id === 'builtin:orchestrator' && (!lostSessionId || candidate.source === 'builtin')),
    resolveTeamName: (teamId) => (teams.list() as Team[]).find((team) => team.id === teamId)?.name ?? teamId,
    createMonitor: request => stopping()
      ? { ok: false, code: 'CANCELED', message: 'Desktop shutting down' }
      : createTerminalConfined(request),
    bindMonitor: (sessionId, id, execution, token) => squadExecutionService.resumeBinding(sessionId, id, execution, token),
    closeMonitor: (sessionId) => ptys.close(sessionId),
    clearToken: (id, execution) => executionResumeTokens.clear(id, execution),
    revokeBinding: (sessionId, id, execution) => squadExecutionService.abandonResumeBinding(id, execution, sessionId),
    waitBeforeBindRetry: (attempt) => new Promise((resolve) => setTimeout(resolve, RELAUNCH_MONITOR_BIND_RETRY_BASE_MS * 2 ** (attempt - 1)))
  }, projectId, executionId);
}
