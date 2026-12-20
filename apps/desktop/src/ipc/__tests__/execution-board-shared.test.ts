import { beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { SHARED_PRODUCT_METHODS } from '@zana-ai/zcc-contracts/shared-product';
const state = vi.hoisted(() => ({ shared: new Map<string, Function>(), windows: new Map<string, Function>(), projects: [{ id: 'registered', path: '/registered' }], teams: [] as Array<{ id: string; name: string }>, lifecycle: [] as unknown[], lifecycleFail: false, lifecycleFailRaw: undefined as unknown }));
const showMessageBox = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ dialog: { showMessageBox } }));
vi.mock('@zana-ai/zcc-server/services/projects/store', () => ({ store: { listProjects: () => state.projects } }));
vi.mock('../shared-product-registry.js', () => ({ registerSharedProduct: (channel: string, fn: Function) => { state.shared.set(channel, fn); } }));
import { bindIpcCtx, ctx } from '../ctx.js';
import { claimSquadWorktreeFollowUp, releaseSquadWorktreeFollowUp, withSquadWorktreeLifecycleLock } from '../../squad-worktree-lifecycle.js';
import { recoverCoordinator } from '../../squad-monitor.js';
import { registerExecutionBoardIpc } from '../execution-board.js';
const snapshot = vi.fn();
const get = vi.fn(), stop = vi.fn(), start = vi.fn(), list = vi.fn(), clear = vi.fn(), recoverTimedOut = vi.fn(), recoverRetained = vi.fn(), exactNativeRecoveryAvailability = vi.fn(), squadWorktreeAction = vi.fn(), dismiss = vi.fn(), retirePlanHandoff = vi.fn(), stopForPlanCorrection = vi.fn(), appendOnce = vi.fn(), logMainError = vi.fn(), getRecord = vi.fn();
const execution = { id: 'execution', projectId: 'registered', teamId: 'team-1', request: {}, jobTitle: 'Job', state: 'RUNNING', attempt: 1, stateVersion: 4, createdAt: 1, updatedAt: 2, workUnits: [] };
beforeEach(() => {
  state.shared.clear(); state.windows.clear(); state.teams = []; state.lifecycle = []; state.lifecycleFail = false; state.lifecycleFailRaw = undefined; vi.clearAllMocks();
   get.mockImplementation(async (projectId: string, id: string) => projectId === 'registered' && id === 'execution' ? { id, projectId, callerPrincipalId: 'stored-owner' } : undefined);
   stop.mockResolvedValue({ ok: false, code: 'CONFLICT', message: 'Version changed' });
   recoverTimedOut.mockResolvedValue({ ok: false, code: 'CONFLICT', message: 'Already recovered' }); recoverRetained.mockResolvedValue({ ok: false, code: 'CONFLICT', message: 'Already recovered' });
   dismiss.mockResolvedValue({ ok: false, code: 'DISMISS_NOT_ALLOWED', message: 'only terminal executions can be dismissed' }); retirePlanHandoff.mockResolvedValue(undefined);
   start.mockResolvedValue({ ok: true }); list.mockResolvedValue({ records: [], hasMore: false }); exactNativeRecoveryAvailability.mockReturnValue({ available: false, restorableSlots: 0 });
     bindIpcCtx({ safeHandle: vi.fn(), safeHandleFromWindow: (channel: string, fn: Function) => state.windows.set(channel, fn), ptys: { list: () => [] }, teams: { list: () => state.teams }, teamLifecycle: { list: async () => { if (state.lifecycleFailRaw !== undefined) throw state.lifecycleFailRaw; if (state.lifecycleFail) throw new Error('corrupt lifecycle store'); return state.lifecycle; } }, personas: { list: () => [] }, windows: new Map([[7, { projectId: 'different' }]]), executionStore: { getInProject: (...a: unknown[]) => (getRecord.getMockImplementation() ? getRecord(...a) : get(...a)) }, inboxStore: { appendOnce }, logMainError, executionResumeTokens: { clear, status: () => ({ state: 'missing' }) }, executionSources: {}, squadExecutionService: { snapshot, stop, stopForPlanCorrection, listProject: list, recoverTimedOut, recoverRetained, dismiss }, startTeamJobFromUi: start, exactNativeRecoveryAvailability, squadWorktreeAction, retirePlanHandoff } as any);
  registerExecutionBoardIpc();
   });
it.each(['CLI', 'MODERN'])('recovers one confirmed %s loss under launch-time consent, without a dialog', async transport => {
  const run = { ...execution, recoveryDeadlineAt: Date.now() + 60000, recoveryGeneration: 0 };
  const seat = { sessionId: 'lead', projectId: run.projectId, process: 'exited', transport, bindingState: 'TERMINAL' };
  const worker = { slotId: 'w1', sessionId: 'active-worker', title: 'Developer', process: 'running' };
  const launch = { state: 'active', autonomy: 'autonomous', outcome: { status: 'completed' },
    launchResult: { orchestratorSessionId: 'lead' }, workers: [seat, worker, { slotId: 'w2' }] };
  ctx.teamLifecycle.findRequest = vi.fn(async () => launch);
  ctx.getTeamLaunch = vi.fn(async () => ({ ok: true, value: launch }));
  ctx.personas.list = () => [{ id: 'builtin:orchestrator', source: 'builtin' }];
  const rotate = ctx.squadExecutionService.rotateRecoveryGrant = vi.fn(async () => {
    run.recoveryGeneration++;
    return { ok: true, value: { token: 'new', generation: 1 } };
  });
  ctx.squadExecutionService.resumeBinding = vi.fn(async () => ({ ok: true }));
  ctx.createTerminalConfined = vi.fn(() => ({ ok: true, value: { id: 'new-lead' } }));
  get.mockResolvedValue(run);
  const attempt = (stopping = false) => recoverCoordinator(run.projectId, run.id, 'lead', () => stopping);
  await expect(attempt(true)).resolves.toMatchObject({ code: 'CANCELED' });
  launch.autonomy = 'supervised';
  await expect(attempt()).resolves.toMatchObject({ code: 'CANCELED' });
  launch.autonomy = 'full-yolo';
  seat.process = 'running';
  await expect(attempt()).resolves.toMatchObject({ code: 'CANCELED' });
  seat.process = 'exited';
  expect(rotate).not.toHaveBeenCalled();
  await expect(attempt()).resolves.toEqual({ ok: true, value: { sessionId: 'new-lead' } });
  expect(ctx.createTerminalConfined).toHaveBeenCalledWith(expect.objectContaining({
    prompt: expect.stringContaining('w1:active-worker:running, w2:not-live:unknown')
  }));
  expect(ctx.squadExecutionService.resumeBinding).toHaveBeenCalledWith('new-lead', run.projectId, run.id, 'new');
  await expect(attempt()).resolves.toMatchObject({ code: 'CANCELED' });
  expect(rotate).toHaveBeenCalledTimes(1);
  expect(showMessageBox).not.toHaveBeenCalled();
});

it('defaults coordinator recovery to Cancel and leaves the run untouched on cancellation', async () => {
  get.mockResolvedValueOnce(execution);
  showMessageBox.mockResolvedValueOnce({ response: 1 });
  const recover = state.windows.get(IPC.executionBoard.relaunchMonitor)!;
  await expect(recover({ id: 8 }, 'registered', execution.id)).resolves.toMatchObject({ ok: false, code: 'CANCELED' });
  expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
    buttons: ['Recover coordinator', 'Cancel'], defaultId: 1, cancelId: 1,
    message: expect.stringContaining('Job'), detail: expect.stringContaining('existing recovery deadline')
  }));
  expect(clear).not.toHaveBeenCalled();
});
it('reflects active follow-up ownership in the authorized snapshot until the agent exits', async () => {
  const read = () => state.windows.get(IPC.executionBoard.snapshot)!({ id: 8 }, 'registered', execution.id);
  snapshot.mockResolvedValue({
    execution: { ...execution, state: 'COMPLETED', squadWorktree: { path: '/registered/.worktrees/test', branch: 'test' } },
    events: [], artifacts: [], nextAfter: 0, truncated: false, artifactsTruncated: false
  });
  await withSquadWorktreeLifecycleLock(execution.id, async () => claimSquadWorktreeFollowUp(execution.id, 'follow'));
  try {
    expect((await read()).execution.retainedWorktree.followUpActive).toBe(true);
  } finally {
    await withSquadWorktreeLifecycleLock(execution.id, async () => releaseSquadWorktreeFollowUp(execution.id, 'follow'));
  }
  expect((await read()).execution.retainedWorktree.followUpActive).toBeUndefined();
});
  it('authorizes typed retained recovery and forwards only valid recovery inputs', async () => {
    const recover = state.windows.get(IPC.executionBoard.recoverRetained)!;
    await expect(recover({ id: 8 }, 'registered', 'execution', 3, 'exact-native')).resolves.toMatchObject({ code: 'CONFLICT' });
    expect(recoverRetained).toHaveBeenCalledWith('interactive:local', 'registered', 'execution', 3, 'exact-native');
    await expect(recover({ id: 8 }, 'registered', 'execution', 3, 'invalid')).resolves.toMatchObject({ code: 'INVALID' });
    await expect(recover({ id: 8 }, 'registered', 'execution', 3.5, 'fresh-plan')).resolves.toMatchObject({ code: 'INVALID' });
  });
it('denies every shared execution operation for an unregistered project before reading execution state', async () => {
  for (const [method, channel] of SHARED_PRODUCT_METHODS) {
    if (!method.startsWith('executionBoard.')) continue;
    await state.shared.get(channel)!('foreign-project', 'execution', 1, 'work', 'slot');
  }
  expect(await state.shared.get(IPC.teams.startJob)!({ projectId: 'foreign-project' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  expect(get).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(list).not.toHaveBeenCalled(); expect(start).not.toHaveBeenCalled(); expect(clear).not.toHaveBeenCalled();
});
  it('uses the execution store owner and project binding for a shared control', async () => {
  expect(await state.shared.get(IPC.executionBoard.stop)!('registered', 'execution', 3)).toMatchObject({ code: 'CONFLICT' });
  expect(stop).toHaveBeenCalledExactlyOnceWith('stored-owner', 'registered', 'execution', 3);
  expect(await state.shared.get(IPC.executionBoard.stop)!('registered', 'foreign-execution', 3)).toMatchObject({ code: 'NOT_FOUND' });
  expect(await state.shared.get(IPC.executionBoard.stop)!('registered', 'execution', '3')).toMatchObject({ code: 'INVALID' });
  expect(await state.shared.get(IPC.executionBoard.stop)!('registered', 'execution', 3, 'yes')).toMatchObject({ code: 'INVALID' });
  stop.mockClear();
  await state.shared.get(IPC.executionBoard.stop)!('registered', 'execution', 3, true);
  expect(stop).toHaveBeenCalledExactlyOnceWith('stored-owner', 'registered', 'execution', 3, { force: true });
  expect(stop).toHaveBeenCalledOnce();
    expect(await state.shared.get(IPC.executionBoard.listProject)!('registered')).toEqual({ executions: [], hasMore: false });
  });
  it('logs a non-Error lifecycle failure as a string and still lists executions', async () => {
    state.lifecycleFailRaw = 'lifecycle store offline';
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    list.mockResolvedValueOnce({ records: [{ ...execution, id: 'execution', projectId: 'registered', callerPrincipalId: 'stored-owner' }], hasMore: false });
    const result = await state.shared.get(IPC.executionBoard.listProject)!('registered') as { executions: unknown[] };
    expect(result.executions).toHaveLength(1);
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('lifecycle store offline'));
    errorLog.mockRestore();
  });
  it('still lists executions when the team lifecycle store is unreadable', async () => {
    state.lifecycleFail = true;
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    list.mockResolvedValueOnce({ records: [{ ...execution, id: 'execution', projectId: 'registered', callerPrincipalId: 'stored-owner' }], hasMore: false });
    const result = await state.shared.get(IPC.executionBoard.listProject)!('registered') as { executions: Array<{ executionId: string; modernMembers?: unknown }> };
    expect(result.executions).toHaveLength(1);
    expect(result.executions[0]!.modernMembers).toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('corrupt lifecycle store'));
    errorLog.mockRestore();
  });
  it('authorizes local timeout recovery and forwards only validated recovery inputs', async () => {
    const recover = state.windows.get(IPC.executionBoard.recoverTimedOut)!;

    expect(await recover({ id: 8 }, 'registered', 'execution', 3, 'request-1')).toMatchObject({ code: 'CONFLICT' });
    expect(recoverTimedOut).toHaveBeenCalledExactlyOnceWith('interactive:local', 'registered', 'execution', 3, 'request-1');

    expect(await recover({ id: 8 }, 'registered', 'execution', 3, '   ')).toMatchObject({ code: 'INVALID' });
    expect(await recover({ id: 8 }, 'registered', 'execution', 3.5, 'request-2')).toMatchObject({ code: 'INVALID' });
    expect(recoverTimedOut).toHaveBeenCalledOnce();
  });
  it('projects successful timeout recovery and returns unavailable when service throws', async () => {
    const recover = state.windows.get(IPC.executionBoard.recoverTimedOut)!;
    recoverTimedOut.mockResolvedValueOnce({ ok: true, value: execution });

    await expect(recover({ id: 8 }, 'registered', 'execution', 4, 'request-1')).resolves.toMatchObject({
      ok: true, value: { executionId: 'execution', state: 'RUNNING' }
    });
    recoverTimedOut.mockRejectedValueOnce(new Error('offline'));
    await expect(state.shared.get(IPC.executionBoard.recoverTimedOut)!('registered', 'execution', 4, 'request-2')).resolves.toEqual({
      ok: false, code: 'UNAVAILABLE', message: 'timeout recovery unavailable'
    });
  });
it('retires a kept plan handoff only after a dismissal succeeds', async () => {
  const dismissRun = state.windows.get(IPC.executionBoard.dismiss)!;
  expect(await dismissRun({ id: 8 }, 'registered', 'execution')).toMatchObject({ ok: false, code: 'DISMISS_NOT_ALLOWED' });
  expect(retirePlanHandoff).not.toHaveBeenCalled();
  dismiss.mockResolvedValueOnce({ ok: true, value: { dismissedSessionIds: ['worker-1'] } });
  expect(await dismissRun({ id: 8 }, 'registered', 'execution')).toEqual({ ok: true, value: { dismissedSessionIds: ['worker-1'] } });
  expect(dismiss).toHaveBeenLastCalledWith('stored-owner', 'registered', 'execution');
  expect(retirePlanHandoff).toHaveBeenCalledExactlyOnceWith('registered', 'execution');
  // An execution main cannot find in the project is never cleaned up.
  expect(await dismissRun({ id: 8 }, 'registered', 'foreign-execution')).toMatchObject({ code: 'NOT_FOUND' });
  expect(retirePlanHandoff).toHaveBeenCalledOnce();
});
it('retires the timed-out run plan handoff only after its successor starts', async () => {
  const recover = state.windows.get(IPC.executionBoard.recoverTimedOut)!;
  await recover({ id: 8 }, 'registered', 'execution', 3, 'request-1');
  expect(retirePlanHandoff).not.toHaveBeenCalled();
  recoverTimedOut.mockResolvedValueOnce({ ok: true, value: { ...execution, id: 'successor' } });
  await expect(recover({ id: 8 }, 'registered', 'execution', 4, 'request-1')).resolves.toMatchObject({ ok: true, value: { executionId: 'successor' } });
  expect(retirePlanHandoff).toHaveBeenCalledExactlyOnceWith('registered', 'execution');
});
it('does not fabricate a native window for shared launches and preserves local window confinement', async () => {
  const input = { projectId: 'registered' };
  await state.shared.get(IPC.teams.startJob)!(input);
  expect(start).toHaveBeenCalledExactlyOnceWith(input, undefined);
  expect(await state.windows.get(IPC.teams.startJob)!({ id: 7 }, input)).toMatchObject({ code: 'NOT_FOUND' });
  expect(start).toHaveBeenCalledOnce();
  await state.windows.get(IPC.teams.startJob)!({ id: 8 }, input);
  expect(start).toHaveBeenLastCalledWith(input, { windowId: 8 });
  expect(SHARED_PRODUCT_METHODS.has('executionBoard.relaunchMonitor')).toBe(false);
  expect(SHARED_PRODUCT_METHODS.has('executionSources.pick')).toBe(false);
});
it('preserves resolved requirement guidance from host launch response', async () => {
  start.mockResolvedValueOnce({
    ok: false,
    code: 'REQUIREMENT_UNAVAILABLE',
    message: 'work unit build requirement unavailable: skills: review',
    requirementFailure: { workUnits: [{ id: 'build', title: 'Build UI', missingSkills: ['review'], missingMcpServers: [] }] }
  });

  await expect(state.windows.get(IPC.teams.startJob)!({ id: 8 }, { projectId: 'registered' })).resolves.toEqual({
    ok: false,
    code: 'REQUIREMENT_UNAVAILABLE',
    message: 'work unit build requirement unavailable: skills: review',
    requirementFailure: { workUnits: [{ id: 'build', title: 'Build UI', missingSkills: ['review'], missingMcpServers: [] }] }
  });
});
it('preserves availability-unknown guidance from host launch response', async () => {
  start.mockResolvedValueOnce({
    ok: false,
    code: 'CAPABILITY_AVAILABILITY_UNKNOWN',
    message: 'Project capability availability could not be verified',
    availabilityUnknown: { failedSources: ['skills', 'mcpServers'] }
  });

  await expect(state.windows.get(IPC.teams.startJob)!({ id: 8 }, { projectId: 'registered' })).resolves.toEqual({
    ok: false,
    code: 'CAPABILITY_AVAILABILITY_UNKNOWN',
    message: 'Project capability availability could not be verified',
    availabilityUnknown: { failedSources: ['skills', 'mcpServers'] }
  });
});
it('contains a shared service failure without allowing any fallback launch', async () => {
  start.mockRejectedValueOnce(new Error('offline'));
  expect(await state.shared.get(IPC.teams.startJob)!({ projectId: 'registered' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' });
  expect(start).toHaveBeenCalledOnce();
});

it('aligns desktop exact-native action with host-confirmed compatible slots without native ids', async () => {
  const retained = {
    ...execution,
    state: 'FAILED',
    nativeRecoverySnapshots: [{ attempt: 1, slotId: 'slot', role: 'worker', nativeConversationId: 'native-secret' }]
  };
  list.mockResolvedValueOnce({ records: [retained], hasMore: false });
  exactNativeRecoveryAvailability.mockReturnValueOnce({ available: true, restorableSlots: 1 });
  const enabled = await state.windows.get(IPC.executionBoard.listProject)!({ id: 8 }, 'registered');
  expect(enabled.executions[0].recovery.actions.exactNative).toEqual({ available: true, restorableSlots: 1 });
  expect(JSON.stringify(enabled)).not.toContain('native-secret');

  list.mockResolvedValueOnce({ records: [retained], hasMore: false });
  // Durable snapshots alone do not enable recovery: host rejects former persona/profile slots.
  exactNativeRecoveryAvailability.mockReturnValueOnce({ available: false, restorableSlots: 0 });
  const unsupported = await state.windows.get(IPC.executionBoard.listProject)!({ id: 8 }, 'registered');
  expect(unsupported.executions[0].recovery.actions.exactNative).toEqual({ available: false, restorableSlots: 0, reason: 'NATIVE_RESTORE_UNAVAILABLE' });
});

it('passes PARTIAL_RESTORE reason and counts through the desktop override', async () => {
  const retained = { ...execution, state: 'FAILED', nativeRecoverySnapshots: [{ attempt: 1, slotId: 'slot', role: 'worker', nativeConversationId: 'native-secret' }] };
  list.mockResolvedValueOnce({ records: [retained], hasMore: false });
  exactNativeRecoveryAvailability.mockReturnValueOnce({ available: false, restorableSlots: 1, totalSlots: 3, reason: 'PARTIAL_RESTORE' });
  const partial = await state.windows.get(IPC.executionBoard.listProject)!({ id: 8 }, 'registered');
  expect(partial.executions[0].recovery.actions.exactNative).toEqual({ available: false, restorableSlots: 1, totalSlots: 3, reason: 'PARTIAL_RESTORE' });
  expect(JSON.stringify(partial)).not.toContain('native-secret');
});

it('keeps native recovery available after a replacement launch fails without projecting snapshot ids', async () => {
  const retained = {
    ...execution,
    state: 'FAILED',
    attempt: 2,
    nativeRecoverySnapshots: [{ attempt: 1, slotId: 'slot', role: 'worker', nativeConversationId: 'native-secret' }]
  };
  list.mockResolvedValueOnce({ records: [retained], hasMore: false });
  exactNativeRecoveryAvailability.mockReturnValueOnce({ available: true, restorableSlots: 1 });

  const result = await state.windows.get(IPC.executionBoard.listProject)!({ id: 8 }, 'registered');
  expect(result.executions[0].recovery.actions.exactNative).toEqual({ available: true, restorableSlots: 1 });
  expect(JSON.stringify(result)).not.toContain('native-secret');
});

it('rejects retained recovery and worktree action outside the window project scope', async () => {
  const scoped = { id: 7 };
  for (const channel of [IPC.executionBoard.recoverRetained, IPC.executionBoard.worktreeAction]) {
    expect(await state.windows.get(channel)!(scoped, 'registered', 'execution', 3, 'fresh-plan')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  }
  expect(recoverRetained).not.toHaveBeenCalled(); expect(squadWorktreeAction).not.toHaveBeenCalled();
});

it('maps retained recovery success and service failure', async () => {
  recoverRetained.mockResolvedValueOnce({ ok: true, value: execution });
  await expect(state.windows.get(IPC.executionBoard.recoverRetained)!({ id: 8 }, 'registered', 'execution', 4, 'fresh-plan'))
    .resolves.toMatchObject({ ok: true, value: { executionId: 'execution' } });
  recoverRetained.mockRejectedValueOnce(new Error('boom'));
  await expect(state.shared.get(IPC.executionBoard.recoverRetained)!('registered', 'execution', 4, 'fresh-plan'))
    .resolves.toEqual({ ok: false, code: 'UNAVAILABLE', message: 'retained recovery unavailable' });
});

it('validates and forwards squad worktree actions', async () => {
  const act = state.windows.get(IPC.executionBoard.worktreeAction)!;
  squadWorktreeAction.mockResolvedValueOnce({ ok: true, value: true });
  await expect(act({ id: 8 }, 'registered', 'execution', 3, 'instruct', 'do it')).resolves.toEqual({ ok: true, value: true });
  expect(squadWorktreeAction).toHaveBeenCalledWith('registered', 'execution', 3, 'instruct', 'do it', undefined);
  squadWorktreeAction.mockResolvedValueOnce({ ok: true, value: true });
  await act({ id: 8 }, 'registered', 'execution', 3, 'instruct', 'do it', 'persona-1');
  expect(squadWorktreeAction).toHaveBeenLastCalledWith('registered', 'execution', 3, 'instruct', 'do it', 'persona-1');
  for (const bad of [5, '', '  ', 'x'.repeat(201)]) {
    await expect(act({ id: 8 }, 'registered', 'execution', 3, 'instruct', 'do it', bad)).resolves.toMatchObject({ code: 'INVALID' });
  }
  expect(squadWorktreeAction).toHaveBeenCalledTimes(2);
  await expect(act({ id: 8 }, 'registered', 'execution', 3.5, 'leave')).resolves.toMatchObject({ code: 'INVALID' });
  await expect(act({ id: 8 }, 'registered', 'execution', 3, 'nuke')).resolves.toMatchObject({ code: 'INVALID' });
  await expect(act({ id: 8 }, 'registered', 'execution', 3, 'leave', 5)).resolves.toMatchObject({ code: 'INVALID' });
  expect(squadWorktreeAction).toHaveBeenCalledTimes(2);
  squadWorktreeAction.mockRejectedValueOnce(new Error('x'));
  await expect(state.shared.get(IPC.executionBoard.worktreeAction)!('registered', 'execution', 3, 'delete'))
    .resolves.toEqual({ ok: false, code: 'UNAVAILABLE', message: 'squad worktree action unavailable' });
});


it('falls back to an empty page when the project listing throws', async () => {
  list.mockRejectedValueOnce(new Error('x'));
  await expect(state.shared.get(IPC.executionBoard.listProject)!('registered')).resolves.toEqual({ executions: [], hasMore: false });
});

it('labels listed executions with the team name when the team exists', async () => {
  state.teams = [{ id: 'other', name: 'Other' }, { id: 'team-1', name: 'Alpha Squad' }];
  list.mockResolvedValueOnce({ records: [execution], hasMore: false });
  const page = await state.shared.get(IPC.executionBoard.listProject)!('registered');
  expect(page.executions[0].teamName).toBe('Alpha Squad');
});

it.each([
  [IPC.executionBoard.retry, 'retry', []],
  [IPC.executionBoard.retryDelivery, 'retryBlockerDelivery', ['blocker', 'delivery']],
  [IPC.executionBoard.retryWork, 'retryWorkFromBoard', ['unit']]
] as const)('returns the updated execution after %s and preserves a service conflict', async (channel, method, args) => {
  const command = vi.fn()
    .mockResolvedValueOnce({ ok: true, value: { ...execution, stateVersion: 5 } })
    .mockResolvedValueOnce({ ok: false, code: 'CONFLICT', message: 'changed' });
  Object.assign(ctx.squadExecutionService, { [method]: command });
  const invoke = () => state.windows.get(channel)!({ id: 8 }, 'registered', 'execution', 4, ...args);
  await expect(invoke()).resolves.toMatchObject({ ok: true, value: { executionId: 'execution', stateVersion: 5 } });
  await expect(invoke()).resolves.toEqual({ ok: false, code: 'CONFLICT', message: 'changed' });
  expect(command.mock.calls[0].slice(0, 4)).toEqual(['stored-owner', 'registered', 'execution', 4]);
});

it('projects Modern squad members from the team lifecycle onto their execution only', async () => {
  const worker = (threadId: string, executionId: string, projectId = 'registered') => ({
    transport: 'MODERN', threadId, generation: 1, slotId: 'slot', personaId: 'persona', projectId, bindingState: 'BOUND', process: 'running',
    capacityReleased: false, modernContext: { role: 'worker', executionId }
  });
  state.lifecycle = [{ workers: [worker('t1', 'execution'), worker('t2', 'other-execution'), worker('t3', 'execution', 'foreign')] }];
  ctx.squadMemberStatus = vi.fn().mockReturnValueOnce(undefined).mockReturnValue({
    projectId: 'registered', live: true, status: 'active', generation: 1, hasPendingInteraction: true
  });
  list.mockResolvedValueOnce({ records: [execution], hasMore: false });
  const page = await state.shared.get(IPC.executionBoard.listProject)!('registered');
  expect(page.executions[0].modernMembers).toEqual([{ threadId: 't1', slotId: 'slot', personaId: 'persona', role: 'worker', live: true }]);
  list.mockResolvedValueOnce({ records: [execution], hasMore: false });
  const pending = await state.shared.get(IPC.executionBoard.listProject)!('registered');
  expect(pending.executions[0].modernMembers).toMatchObject([{ threadId: 't1', hasPendingInteraction: true }]);
  expect(ctx.squadMemberStatus).toHaveBeenCalledWith('t1');
  state.lifecycle = [];
  list.mockResolvedValueOnce({ records: [execution], hasMore: false });
  expect((await state.shared.get(IPC.executionBoard.listProject)!('registered')).executions[0]).not.toHaveProperty('modernMembers');
});

it('resolves the same parked coordinator and hidden worker activity for Overview and Details without PTYs', async () => {
  const run = { ...execution, coordinatorState: 'PARKED' };
  const member = (role: string) => ({
    transport: 'MODERN', threadId: role, generation: 2, slotId: role, personaId: role, projectId: 'registered',
    bindingState: 'BOUND', process: 'running', capacityReleased: false, modernContext: { role, executionId: run.id }
  });
  const coordinator = member('orchestrator');
  state.lifecycle = [{ workers: [member('worker'), coordinator] }];
  ctx.squadMemberStatus = vi.fn().mockImplementation((threadId: string) => ({
    projectId: 'registered', generation: 2, live: true, status: threadId === 'worker' ? 'active' : 'idle',
    providerThreadId: 'private'
  }));
  list.mockResolvedValueOnce({ records: [run], hasMore: false });
  snapshot.mockResolvedValue({ execution: run, events: [], artifacts: [], nextAfter: 0 });
  const read = async () => (await state.windows.get(IPC.executionBoard.snapshot)!({ id: 8 }, 'registered', run.id)).execution;
  const overview = (await state.shared.get(IPC.executionBoard.listProject)!('registered')).executions[0];
  const details = await read();
  for (const projection of [overview, details]) {
    expect(projection).toMatchObject({ coordinator: { status: 'parked', sessionId: 'orchestrator' }, recoveryAttention: false });
    expect(projection.modernMembers).toContainEqual({
      threadId: 'worker', role: 'worker', slotId: 'worker', personaId: 'worker', live: true, active: true
    });
    expect(JSON.stringify(projection)).not.toContain('private');
  }
  // Even a stale recovery request must not rotate credentials on a live run.
  get.mockResolvedValueOnce(run).mockResolvedValueOnce(run);
  showMessageBox.mockResolvedValueOnce({ response: 0 });
  const recover = state.windows.get(IPC.executionBoard.relaunchMonitor)!;
  await expect(recover({ id: 8 }, 'registered', run.id)).resolves.toMatchObject({ ok: false, code: 'CONFLICT' });
  expect(clear).not.toHaveBeenCalled();
  coordinator.capacityReleased = true;
  expect(await read()).toMatchObject({ coordinator: { status: 'lost' }, recoveryAttention: true });
});

it('does not offer a replacement for a Modern coordinator when lifecycle data is unavailable', async () => {
  state.lifecycleFail = true;
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const run = { ...execution, resolvedTransport: { transport: 'MODERN', source: 'squad' } };
    list.mockResolvedValueOnce({ records: [run], hasMore: false });
    const [row] = (await state.shared.get(IPC.executionBoard.listProject)!('registered')).executions;
    expect(row.recoveryAttention).toBe(false);
    expect(row.coordinator).toBeUndefined();
  } finally { log.mockRestore(); }
});

it('stop and fix the plan: main re-validates project, run and blocker before stopping, and keeps the run record', async () => {
  const channel = state.windows.get(IPC.executionBoard.stopAndFixPlan)!;
  const run = { ...execution, id: 'execution', projectId: 'registered', state: 'BLOCKED', stateVersion: 5, workUnits: [{ id: 'a', title: 'Write A', dependencies: [], history: [] }], blockers: [
    { id: 'no-route:1:a:1:0', workUnitId: 'a', question: 'No worker can do step a.', noRoute: true, resolved: false },
    { id: 'plain', workUnitId: 'a', question: 'q', resolved: false },
    { id: 'done', workUnitId: 'a', question: 'q', noRoute: true, resolved: true }
  ] };
  getRecord.mockImplementation(async (projectId: string, id: string) => projectId === 'registered' && id === 'execution' ? run : undefined);
  stopForPlanCorrection.mockResolvedValue({ ...run, state: 'STOPPED' });
  appendOnce.mockResolvedValue({ id: 'card' });
  // A window scoped to another project, malformed ids and an unknown run are refused before anything stops.
  await expect(channel({ id: 7 }, 'registered', 'execution', 'no-route:1:a:1:0')).resolves.toMatchObject({ code: 'NOT_FOUND' });
  await expect(channel({ id: 8 }, 'registered', 'execution', '  ')).resolves.toMatchObject({ code: 'INVALID' });
  await expect(channel({ id: 8 }, 'registered', 'execution', 'x'.repeat(257))).resolves.toMatchObject({ code: 'INVALID' });
  await expect(channel({ id: 8 }, 'registered', 42, 'a')).resolves.toMatchObject({ code: 'INVALID' });
  await expect(channel({ id: 8 }, 'registered', 'missing', 'no-route:1:a:1:0')).resolves.toMatchObject({ code: 'NOT_FOUND' });
  // A forged or stale blocker id cannot stop a run: only an open no-route blocker qualifies.
  for (const id of ['plain', 'done', 'unknown']) await expect(channel({ id: 8 }, 'registered', 'execution', id)).resolves.toMatchObject({ code: 'INVALID' });
  expect(stopForPlanCorrection).not.toHaveBeenCalled();
  const ok = await channel({ id: 8 }, 'registered', 'execution', 'no-route:1:a:1:0');
  expect(ok).toMatchObject({ ok: true, value: { executionId: 'execution' } });
  expect(stopForPlanCorrection).toHaveBeenCalledExactlyOnceWith('execution');
  expect(appendOnce).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'registered', executionId: 'execution', dedupeKey: 'plan-fix:execution:no-route:1:a:1:0', comments: expect.stringContaining('a: Write A') }));
  // A failing Inbox append does not undo the stop.
  appendOnce.mockRejectedValueOnce(new Error('inbox down'));
  await expect(channel({ id: 8 }, 'registered', 'execution', 'no-route:1:a:1:0')).resolves.toMatchObject({ ok: true });
  expect(logMainError).toHaveBeenCalled();
  // A blocker whose unit is no longer on the run (or a run with no units) still names the step by its id.
  for (const workUnits of [[], undefined]) {
    appendOnce.mockClear();
    getRecord.mockImplementation(async () => ({ ...run, workUnits }));
    await expect(channel({ id: 8 }, 'registered', 'execution', 'no-route:1:a:1:0')).resolves.toMatchObject({ ok: true });
    expect(appendOnce).toHaveBeenCalledWith(expect.objectContaining({ comments: expect.stringMatching(/Step a could not be given/) }));
  }
  getRecord.mockImplementation(async (projectId: string, id: string) => projectId === 'registered' && id === 'execution' ? run : undefined);
  // A vanished run after the stop reports not found; an ended run is refused without stopping again.
  stopForPlanCorrection.mockResolvedValueOnce(undefined);
  await expect(channel({ id: 8 }, 'registered', 'execution', 'no-route:1:a:1:0')).resolves.toMatchObject({ code: 'NOT_FOUND' });
  getRecord.mockImplementation(async () => ({ ...run, state: 'STOPPED' }));
  stopForPlanCorrection.mockClear();
  await expect(channel({ id: 8 }, 'registered', 'execution', 'no-route:1:a:1:0')).resolves.toMatchObject({ code: 'INVALID' });
  expect(stopForPlanCorrection).not.toHaveBeenCalled();
});
