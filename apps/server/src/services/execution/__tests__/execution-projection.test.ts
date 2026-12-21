import { describe, expect, it } from 'vitest';
import { modernExecutionMembers, projectExecutionProjection } from '../projection.js';
import type { ExecutionRecord } from '../store.js';
import type { TerminalSession } from '@zana-ai/zcc-domain/product';

function record(): ExecutionRecord {
  return {
    id: 'execution-1', callerPrincipalId: 'owner', projectId: 'project-1', teamId: 'team-1', launchKind: 'team', launchDisplay: { label: 'Release execution' }, jobTitle: 'Release train', coordinationMode: 'job-team', origin: 'scheduled', summary: 'Ship safely', requestDigest: 'digest', launchRequestId: 'request', teamLaunchRequestId: 'team-request', request: {
      version: 1,
      launchKind: 'team',
      launchDisplay: { label: 'Release execution' },
      slots: [{ initialTask: 'Ship' }, { initialTask: 'Review' }],
      resolvedModels: [],
      objective: 'Deliver release train',
      sourceBundle: { contentRef: 'execution-1/sources.json', sources: [{ id: 'source-1', name: 'plan.md', mediaType: 'text/markdown', byteSize: 25_000, contentDigest: 'sha256:source', extractionStatus: 'READY', extractionWarnings: ['Normalized line endings'] }] }
    }, attempt: 2, state: 'BLOCKED', stateVersion: 3, resolvedModels: [],
    workUnits: [
      { id: 'build', title: 'Build', task: 'Implement', dependencies: [], state: 'COMPLETED', assignedSlotId: 'builder', attempt: 1, result: 'done', history: [] },
      { id: 'verify', title: 'Verify', task: 'Test', dependencies: ['build'], state: 'BLOCKED', assignedSlotId: 'reviewer', attempt: 1, history: [] }
    ],
    blockers: [
      { id: 'old', workUnitId: 'build', slotId: 'builder', question: 'Old?', response: 'Done', resolved: true, createdAt: 1, resolvedAt: 2 },
      { id: 'current', workUnitId: 'verify', slotId: 'reviewer', question: 'Use staging?', options: ['Yes', 'No'], resolved: false, createdAt: 3 }
    ],
    finalSummary: 'Full coordinator summary', recoveryDeadlineAt: Date.now() + 10_000, createdAt: 1, updatedAt: 2
  };
}

describe('projectExecutionProjection', () => {
  it('projects failedWorkers only when slots failed to spawn, retaining the sanitized reason', () => {
    expect(projectExecutionProjection([record()], [])[0]).not.toHaveProperty('failedWorkers');
    const withFailed = { ...record(), failedWorkerSlots: [{ slotId: 'w:2', reason: 'injected worker spawn fault' }] } as ExecutionRecord;
    expect(projectExecutionProjection([withFailed], [])[0]?.failedWorkers).toEqual([{ slotId: 'w:2', reason: 'injected worker spawn fault' }]);
    expect(projectExecutionProjection([{ ...record(), failedWorkerSlots: [] } as ExecutionRecord], [])[0]).not.toHaveProperty('failedWorkers');
  });

  it('projects effective run limits from the persisted policy', () => {
    const withPolicy = (policy?: Record<string, number>) => ({ ...record(), request: { ...record().request, ...(policy ? { policy } : {}) } }) as ExecutionRecord;
    expect(projectExecutionProjection([withPolicy({ maxConcurrent: 2, maxClaimWallClockMs: 600_000, maxClaimStallMs: 120_000 })], [])[0]?.limits)
      .toEqual({ maxConcurrent: 2, claimWallClockMs: 600_000, claimStallMs: 120_000 });
    expect(projectExecutionProjection([withPolicy()], [])[0]?.limits).toEqual({ maxConcurrent: 32 });
    expect(projectExecutionProjection([withPolicy({ maxConcurrent: 9, maxLaunches: 4 })], [])[0]?.limits).toEqual({ maxConcurrent: 4 });
  });

  it('projects non-secret project execution state and finds only a live orchestrator', () => {
    const session = { id: 'orch', status: 'running', cohort: { executionId: 'execution-1', role: 'orchestrator' } } as TerminalSession;
    expect(projectExecutionProjection([record()], [session])[0]).toMatchObject({
      executionId: 'execution-1', projectId: 'project-1', teamId: 'team-1', launchKind: 'team', launchDisplay: { label: 'Release execution' }, jobTitle: 'Release train', coordinationMode: 'job-team', origin: 'scheduled',
      objective: 'Deliver release train', summary: 'Ship safely', state: 'BLOCKED', attempt: 2,
      orchestratorSessionId: 'orch', coordinator: { status: 'live', sessionId: 'orch' },
      sources: [{ name: 'plan.md', contentDigest: 'sha256:source', extractionWarnings: ['Normalized line endings'] }],
      work: {
        total: 2, completed: 1, counts: { PENDING: 0, READY: 0, CLAIMED: 0, BLOCKED: 1, COMPLETED: 1, FAILED: 0, SKIPPED: 0 },
        assignments: [
          { workUnitId: 'build', dependencies: [], slotId: 'builder', state: 'COMPLETED' },
          { workUnitId: 'verify', dependencies: ['build'], slotId: 'reviewer', state: 'BLOCKED' }
        ]
      },
      currentBlocker: { id: 'current', workUnitId: 'verify', slotId: 'reviewer', question: 'Use staging?', options: ['Yes', 'No'] },
      blockers: [
        { id: 'old', resolved: true },
        { id: 'current', resolved: false }
      ],
      finalSummary: 'Full coordinator summary', eventCursor: 0, recoveryAttention: false
    });
    expect(projectExecutionProjection([record()], [session])[0].usage).toEqual({ version: 1, completeness: 'unavailable', observationCount: 0, gapCount: 0, byRole: [] });
  });

  it('projects bounded usage, assembled result, and inactive fit proposal', () => {
    const input = record();
    input.usageObservations = [{
      version: 1, observationId: 'o', executionAttempt: 2, role: 'worker', slotId: 'builder', sessionId: 's', workUnitId: 'build', workAttempt: 1,
      claimGeneration: 1, adapterEpoch: 0, sampleKind: 'outcome', sequence: 1, provider: 'p', model: 'm', routingIdentity: 'r',
      cumulative: { inputTokens: 4, outputTokens: 2 }, delta: { inputTokens: 4, outputTokens: 2 }, completeness: 'complete', observedAt: 2
    }];
    input.assembledResult = { version: 1, outcome: 'partial', summary: 'summary', units: [], failures: [], artifacts: [], verification: [], usage: { version: 1, completeness: 'complete', observationCount: 1, gapCount: 0, inputTokens: 4, outputTokens: 2, byRole: [{ role: 'worker', inputTokens: 4, outputTokens: 2 }] }, digest: `sha256:${'1'.repeat(64)}` };
    input.routeFitProposal = { version: 1, evaluatorVersion: 'route-fit-v1', active: false, outcome: 'partial', fit: 'indeterminate', reason: 'unknown', evaluatedAt: 3, samples: 0, selected: [] };
    expect(projectExecutionProjection([input], [])[0]).toMatchObject({
      usage: { completeness: 'complete', inputTokens: 4, outputTokens: 2, byRole: [{ role: 'worker' }] },
      assembledResult: { outcome: 'partial', summary: 'summary' }, routeFitProposal: { active: false, fit: 'indeterminate' }
    });
  });

  it('projects durable deadline reason without exposing recovery authority', () => {
    const input = record();
    input.state = 'STOPPED';
    input.timeoutReason = 'unresolved-blocker';
    input.successorExecutionId = 'execution-2';
    input.noticeIntents = [{ key: 'execution-blocker:execution-1:current', blockerId: 'current', status: 'ACKNOWLEDGED', attempts: 1, inboxItemId: 'inbox-1', nextAttemptAt: 1, createdAt: 1, updatedAt: 1 }];
    expect(projectExecutionProjection([input], [])[0]).toMatchObject({
      state: 'STOPPED', timeoutReason: 'unresolved-blocker', successorExecutionId: 'execution-2', recovery: { status: 'terminal' }
    });
    expect(projectExecutionProjection([input], [])[0].currentBlocker?.notice).toMatchObject({ status: 'ACKNOWLEDGED', inboxItemId: 'inbox-1' });
  });
  it('projects aggregate recovery action availability without native identifiers', () => {
    const input = record();
    input.state = 'FAILED';
    input.nativeRecoverySnapshots = [{ version: 1, attempt: input.attempt, slotId: 'builder', role: 'worker', personaId: 'builder', nativeConversationId: 'native-secret', capturedAt: 4 }];
    const projected = projectExecutionProjection([input], [])[0];
    expect(projected.recovery?.actions).toEqual({
      freshPlan: { available: true },
      exactNative: { available: false, restorableSlots: 1, reason: 'NATIVE_RESTORE_UNAVAILABLE' }
    });
    expect(JSON.stringify(projected)).not.toContain('native-secret');
  });

  it('retains aggregate native recovery availability after a replacement launch fails', () => {
    const input = record();
    input.state = 'FAILED';
    input.attempt = 2;
    input.nativeRecoverySnapshots = [{ version: 1, attempt: 1, slotId: 'builder', role: 'worker', personaId: 'builder', nativeConversationId: 'native-secret', capturedAt: 4 }];

    const projected = projectExecutionProjection([input], [])[0];
    expect(projected.recovery?.actions.exactNative).toEqual({
      available: false, restorableSlots: 1, reason: 'NATIVE_RESTORE_UNAVAILABLE'
    });
    expect(JSON.stringify(projected)).not.toContain('native-secret');
  });

  it('projects bounded assembled detail without raw structured result', () => {
    const input = record();
    input.assembledResult = { version: 1, outcome: 'partial', summary: 'summary', units: [{ id: 'build', title: 'Build', state: 'COMPLETED', result: 'ok', structuredResult: { secret: 'x'.repeat(10_000) } }], failures: [], artifacts: [], verification: [], usage: { version: 1, completeness: 'unavailable', observationCount: 0, gapCount: 0, byRole: [] }, digest: `sha256:${'1'.repeat(64)}` };
    const assembled = projectExecutionProjection([input], [])[0].assembledResult!;
    expect(assembled.units[0]).not.toHaveProperty('structuredResult');
    expect(JSON.stringify(assembled).length).toBeLessThan(10_000);
  });

  it('allowlists assembled projection fields instead of spreading durable extras', () => {
    const input = record();
    input.assembledResult = { version: 1, outcome: 'success', summary: 'summary', units: [], failures: [], artifacts: [], verification: [], usage: { version: 1, completeness: 'unavailable', observationCount: 0, gapCount: 0, byRole: [] }, digest: `sha256:${'1'.repeat(64)}`, rawInternal: 'secret' } as never;
    expect(projectExecutionProjection([input], [])[0].assembledResult).not.toHaveProperty('rawInternal');
  });

  it('projects typed resource block for UI controls', () => {
    const input = record();
    input.resourceBlock = { version: 1, kind: 'usage-budget', reason: 'budget exhausted', blockedAt: 2 };
    expect(projectExecutionProjection([input], [])[0].resourceBlock).toEqual(input.resourceBlock);
  });

  it('projects bounded failure details and source-backed baseline metrics', () => {
    const input = record();
    input.state = 'FAILED';
    input.createdAt = 10;
    input.updatedAt = 35;
    input.resolvedModels = Array.from({ length: 101 }, (_, index) => ({
      slotId: `slot-${index}`, provider: 'provider', model: 'model', reasoning: 'not projected'
    }));
    input.workUnits = [
      { id: 'failed', title: 'Failed', task: 'Work', dependencies: [], state: 'FAILED', assignedSlotId: 'slot-1', attempt: 2, failureCode: 'VALIDATION_FAILED', failure: `bad input\n${'x'.repeat(2_000)}`, history: [] },
      { id: 'skipped', title: 'Skipped', task: 'Wait', dependencies: ['failed'], state: 'SKIPPED', attempt: 0, history: [] }
    ];
    const projected = projectExecutionProjection([input], [])[0];
    expect(projected.work).toMatchObject({
      counts: { FAILED: 1, SKIPPED: 1 }
    });
    expect(projected.work?.assignments).toContainEqual(expect.objectContaining({ failureCode: 'VALIDATION_FAILED' }));
    expect(projected.work?.assignments[0]).not.toHaveProperty('failureDetail');
    expect(projected.baselineMetrics).toEqual({
      version: 1, terminalAt: 35, wallDurationMs: 25,
      workUnitCount: 2, completedWorkUnitCount: 0, failedWorkUnitCount: 1, skippedWorkUnitCount: 1,
      workAttemptCount: 2, blockerCount: 2, resolvedBlockerCount: 1,
      resolvedModels: expect.any(Array)
    });
    expect(projected.baselineMetrics?.resolvedModels).toHaveLength(100);
    expect(projected.baselineMetrics?.resolvedModels[0]).toEqual({ slotId: 'slot-0', provider: 'provider', model: 'model' });
  });

  it('never projects raw work failure details to the renderer', () => {
    const input = record();
    input.workUnits = [{ id: 'failed', title: 'Failed', task: 'Work', dependencies: [], state: 'FAILED', attempt: 1, failureCode: 'PERMISSION_DENIED', failure: 'Bearer secret-value', history: [] }];
    const assignment = projectExecutionProjection([input], [])[0].work?.assignments[0];
    expect(assignment).toMatchObject({ failureCode: 'PERMISSION_DENIED' });
    expect(assignment).not.toHaveProperty('failureDetail');
  });

  it('omits terminal timing for active or invalid-duration records', () => {
    const active = record();
    expect(projectExecutionProjection([active], [])[0].baselineMetrics).not.toHaveProperty('terminalAt');
    const terminal = record();
    terminal.state = 'FAILED';
    terminal.createdAt = 3;
    terminal.updatedAt = 2;
    expect(projectExecutionProjection([terminal], [])[0].baselineMetrics).not.toHaveProperty('terminalAt');
    expect(projectExecutionProjection([terminal], [])[0].baselineMetrics).not.toHaveProperty('wallDurationMs');
  });

  it('exposes a completed unit result on its assignment, bounded to 2 KiB, and omits it when absent', () => {
    const input = record();
    input.workUnits![0].result = 'z'.repeat(3_000);
    const assignments = projectExecutionProjection([input], [])[0].work!.assignments;
    const build = assignments.find((a) => a.workUnitId === 'build')!;
    const verify = assignments.find((a) => a.workUnitId === 'verify')!;
    expect(build.result).toHaveLength(2_048);
    expect(verify).not.toHaveProperty('result'); // verify has no stored result
  });

  it('exposes the latest chosen worker and reason from routing decisions, and omits them when none', () => {
    const input = record();
    input.routingDecisions = [
      { workUnitId: 'build', attempt: 1, policyVersion: 1, chosenSlotId: 'slot-old', chosenReason: 'first' },
      { workUnitId: 'build', attempt: 2, policyVersion: 1, chosenSlotId: 'slot-b', chosenReason: 'cheapest qualified' },
      { workUnitId: 'verify', attempt: 1, policyVersion: 1 }
    ] as ExecutionRecord['routingDecisions'];
    const assignments = projectExecutionProjection([input], [])[0].work!.assignments;
    expect(assignments.find((a) => a.workUnitId === 'build')).toMatchObject({ chosenSlotId: 'slot-b', chosenReason: 'cheapest qualified' });
    expect(assignments.find((a) => a.workUnitId === 'verify')).not.toHaveProperty('chosenSlotId');
  });

  it('exposes claim liveness timestamps on an assignment and omits them when unclaimed', () => {
    const input = record();
    input.workUnits = [
      { id: 'claimed', title: 'Claimed', task: 'Work', dependencies: [], state: 'CLAIMED', assignedSlotId: 'slot-a', attempt: 1, claimedAt: 1_000, heartbeatAt: 1_500, leaseExpiresAt: 2_000, history: [] },
      { id: 'pending', title: 'Pending', task: 'Later', dependencies: ['claimed'], state: 'PENDING', attempt: 0, history: [] }
    ];
    const assignments = projectExecutionProjection([input], [])[0].work!.assignments;
    const claimed = assignments.find((a) => a.workUnitId === 'claimed')!;
    const pending = assignments.find((a) => a.workUnitId === 'pending')!;
    expect(claimed).toMatchObject({ claimedAt: 1_000, heartbeatAt: 1_500, leaseExpiresAt: 2_000 });
    expect(pending).not.toHaveProperty('claimedAt');
    expect(pending).not.toHaveProperty('leaseExpiresAt');
  });

  it('projects bounded unit-local no-progress health without free-text recovery evidence', () => {
    const input = record();
    input.workUnits = [{
      id: 'claimed', title: 'Claimed', task: 'Work', dependencies: [], state: 'READY', attempt: 2,
      history: [{ action: 'claimed', slotId: 'slot-a', attempt: 1, at: 1 }],
      noProgressSlots: [{ slotId: 'slot-a', executionAttempt: 2, unitAttempt: 1, claimGeneration: 1, reason: 'Claim reclaimed: worker alive but produced no output progress within the stall limit', reclaimedAt: 2 }]
    }];
    const assignment = projectExecutionProjection([input], [])[0].work!.assignments[0];
    expect(assignment).toMatchObject({ healthState: 'NO_PROGRESS', reclaimCount: 1, attemptedSlots: ['slot-a'], quarantinedSlots: ['slot-a'] });
    expect(JSON.stringify(assignment)).not.toContain('worker alive');
  });

  it('does not claim an exited orchestrator as live', () => {
    const session = { id: 'orch', status: 'exited', cohort: { executionId: 'execution-1', role: 'orchestrator' } } as TerminalSession;
    expect(projectExecutionProjection([record()], [session])[0].orchestratorSessionId).toBeUndefined();
    expect(projectExecutionProjection([record()], [session])[0]).toMatchObject({
      coordinator: { status: 'lost' }, recoveryAttention: true, recovery: { status: 'available', deadlineAt: expect.any(Number) }
    });
  });

  it('distinguishes a parked live coordinator but still surfaces a lost parked session', () => {
    const input = record();
    input.coordinatorState = 'PARKED';
    const session = { id: 'orch', status: 'running', cohort: { executionId: input.id, role: 'orchestrator' } } as TerminalSession;
    expect(projectExecutionProjection([input], [session])[0]).toMatchObject({
      coordinator: { status: 'parked', sessionId: 'orch' }, recoveryAttention: false
    });
    expect(projectExecutionProjection([input], [])[0]).toMatchObject({
      coordinator: { status: 'lost' }, recoveryAttention: true
    });
  });

  it('does not let an unbound recovery monitor suppress recovery attention', () => {
    const input = record();
    const unbound = { id: 'recovery-unbound', status: 'running', cohort: { executionId: input.id, role: 'orchestrator', slotId: 'orchestrator:recovery' } } as TerminalSession;
    expect(projectExecutionProjection([input], [unbound])[0]).toMatchObject({ coordinator: { status: 'lost' }, recoveryAttention: true });
    input.effectiveOwnerPrincipalIds = ['recovery-bound'];
    const bound = { ...unbound, id: 'recovery-bound' } as TerminalSession;
    expect(projectExecutionProjection([input], [bound])[0]).toMatchObject({ coordinator: { status: 'live', sessionId: 'recovery-bound' }, recoveryAttention: false });
  });

  it('projects empty terminal state without optional signal fields', () => {
    const terminal = record();
    terminal.state = 'COMPLETED';
    terminal.request = { version: 1, slots: [], resolvedModels: [] };
    terminal.summary = undefined;
    terminal.finalSummary = undefined;
    terminal.workUnits = undefined;
    terminal.blockers = undefined;
    const projected = projectExecutionProjection([terminal], [
      { id: 'worker', status: 'running', cohort: { executionId: terminal.id, role: 'worker' } } as TerminalSession
    ])[0];
    expect(projected).toMatchObject({
      sources: [], work: { total: 0, completed: 0, assignments: [] }, coordinator: { status: 'complete' }, recoveryAttention: false
    });
    expect(projected).not.toHaveProperty('goal');
    expect(projected).not.toHaveProperty('summary');
    expect(projected).not.toHaveProperty('currentBlocker');
    expect(projected).not.toHaveProperty('finalSummary');
  });

  it('projects legacy records with no resolved model snapshot', () => {
    const legacy = record();
    legacy.resolvedModels = undefined as unknown as ExecutionRecord['resolvedModels'];
    expect(projectExecutionProjection([legacy], [])[0].baselineMetrics?.resolvedModels).toEqual([]);
  });

  it('keeps first live orchestrator and returns newest unresolved blocker response', () => {
    const input = record();
    input.blockers!.push({ id: 'newest', workUnitId: 'verify', slotId: 'reviewer', question: 'Proceed?', response: 'Yes', resolved: false, createdAt: 4 });
    const projected = projectExecutionProjection([input], [
      { id: 'first', status: 'running', cohort: { executionId: input.id, role: 'orchestrator' } } as TerminalSession,
      { id: 'second', status: 'idle', cohort: { executionId: input.id, role: 'orchestrator' } } as unknown as TerminalSession
    ])[0];
    expect(projected.orchestratorSessionId).toBe('first');
    expect(projected.currentBlocker).toMatchObject({ id: 'newest', response: 'Yes' });
  });

  it('projects blocker audience when set and omits it when absent (audience-aware UI)', () => {
    const withAudience = record();
    withAudience.blockers = [{ id: 'current', workUnitId: 'verify', slotId: 'reviewer', question: 'Which?', audience: 'coordinator', resolved: false, createdAt: 3 }];
    expect(projectExecutionProjection([withAudience], [])[0].currentBlocker).toMatchObject({ id: 'current', audience: 'coordinator' });

    // The base fixture's current blocker carries no audience → the field is omitted, not set to undefined.
    expect(projectExecutionProjection([record()], [])[0].currentBlocker).not.toHaveProperty('audience');
  });

  it.each([
    ['PENDING', 0, undefined, false],
    ['LEASED', 2, undefined, false],
    ['FAILED', 7, 'x'.repeat(1_500), true],
    ['FAILED', 8, 'terminal failure', true],
    ['DELIVERED', 1, undefined, false]
  ] as const)('projects %s blocker delivery status without payload text', (state, attempt, lastError, retryEligible) => {
    const input = record();
    input.deliveries = [{
      id: 'delivery-1', clientRequestId: 'client-1', blockerId: 'current', workUnitId: 'verify', slotId: 'reviewer',
      payload: { text: 'secret response text' }, state, attempt, manualRetryCount: 0, ...(lastError ? { lastError } : {}), createdAt: 3, updatedAt: 4
    }];
    const blocker = projectExecutionProjection([input], [])[0].currentBlocker;
    expect(blocker?.delivery).toEqual({
      id: 'delivery-1', state, attempt, maxAttempts: 8, retryEligible,
      ...(lastError ? { error: lastError.slice(0, 1_024) } : {})
    });
    expect(JSON.stringify(blocker)).not.toContain('secret response text');
    expect(blocker?.delivery?.error?.length ?? 0).toBeLessThanOrEqual(1_024);
  });

  it('projects delivery state for every bounded blocker, not only the newest unresolved blocker', () => {
    const input = record();
    input.blockers!.push({ id: 'newest', workUnitId: 'verify', slotId: 'reviewer', question: 'Proceed?', resolved: false, createdAt: 5 });
    input.deliveries = [
      { id: 'delivery-current', clientRequestId: 'client-current', blockerId: 'current', workUnitId: 'verify', slotId: 'reviewer', payload: { text: 'queued' }, state: 'PENDING', attempt: 0, createdAt: 3, updatedAt: 4 },
      { id: 'delivery-newest', clientRequestId: 'client-newest', blockerId: 'newest', workUnitId: 'verify', slotId: 'reviewer', payload: { text: 'failed' }, state: 'FAILED', attempt: 1, createdAt: 5, updatedAt: 6 }
    ];

    expect(projectExecutionProjection([input], [])[0].blockers).toEqual([
      { id: 'old', resolved: true },
      { id: 'current', resolved: false, deliveryState: 'PENDING' },
      { id: 'newest', resolved: false, deliveryState: 'FAILED' }
    ]);
  });

  it('projects per-unit claim-churn diagnostics and omits the fence fields when never claimed', () => {
    const input = record();
    input.workUnits = [
      { id: 'churny', title: 'Churny', task: 'Work', dependencies: [], state: 'CLAIMED', assignedSlotId: 'slot-a', attempt: 3, turnCount: 7, claimGeneration: 4, claimId: 'claim-xyz', claimedAt: 1_000, progressAt: 1_000, leaseExpiresAt: 9_999, history: [] },
      { id: 'fresh', title: 'Fresh', task: 'Later', dependencies: ['churny'], state: 'PENDING', attempt: 0, history: [] }
    ];
    const assignments = projectExecutionProjection([input], [])[0].work!.assignments;
    const churny = assignments.find((a) => a.workUnitId === 'churny')!;
    const fresh = assignments.find((a) => a.workUnitId === 'fresh')!;
    expect(churny).toMatchObject({ attempt: 3, turnCount: 7, claimGeneration: 4, claimId: 'claim-xyz' });
    // A never-claimed unit carries the required attempt but no fence/turn diagnostics.
    expect(fresh).toMatchObject({ attempt: 0 });
    expect(fresh).not.toHaveProperty('turnCount');
    expect(fresh).not.toHaveProperty('claimGeneration');
    expect(fresh).not.toHaveProperty('claimId');
  });

  it('projects delivery strands as metadata only — never the payload text — newest-first and bounded', () => {
    const input = record();
    input.deliveries = Array.from({ length: 60 }, (_, index) => ({
      id: `delivery-${index}`, clientRequestId: `client-${index}`, blockerId: 'current', workUnitId: 'verify', slotId: 'reviewer',
      payload: { text: `secret answer ${index}` }, state: 'FAILED' as const, attempt: 8, manualRetryCount: 2,
      lastError: 'apply failed', createdAt: index, updatedAt: index
    }));
    const projected = projectExecutionProjection([input], [])[0];
    const deliveries = projected.deliveries!;
    // Bounded to the newest 50 (Rule 5), newest-first by updatedAt.
    expect(deliveries).toHaveLength(50);
    expect(deliveries[0].id).toBe('delivery-59');
    expect(deliveries[49].id).toBe('delivery-10');
    expect(deliveries[0]).toEqual({
      id: 'delivery-59', blockerId: 'current', workUnitId: 'verify', slotId: 'reviewer',
      state: 'FAILED', attempt: 8, maxAttempts: 8, manualRetryCount: 2, updatedAt: 59, error: 'apply failed'
    });
    // Payload body must never reach the renderer projection (Rule 1).
    expect(JSON.stringify(deliveries)).not.toContain('secret answer');
    expect(deliveries[0]).not.toHaveProperty('payload');
  });

  it('omits deliveries and coordinatorWakes entirely when there are none', () => {
    const projected = projectExecutionProjection([record()], [])[0];
    expect(projected).not.toHaveProperty('deliveries');
    expect(projected).not.toHaveProperty('coordinatorWakes');
  });

  it('projects a coordinator-wake total with a bounded newest-first tail and no free-text message', () => {
    const input = record();
    input.coordinatorWakes = Array.from({ length: 30 }, (_, index) => ({
      version: 1 as const, id: `wake-${index}`, key: `key-${index}`,
      cause: 'HUMAN_BLOCKER' as const, message: `secret wake reason ${index}`,
      workUnitId: 'verify', stateOrClaimGeneration: `gen-${index}`, createdAt: index
    }));
    const wakes = projectExecutionProjection([input], [])[0].coordinatorWakes!;
    expect(wakes.total).toBe(30);
    expect(wakes.recent).toHaveLength(25);
    expect(wakes.recent[0]).toEqual({
      id: 'wake-29', cause: 'HUMAN_BLOCKER', workUnitId: 'verify', stateOrClaimGeneration: 'gen-29', createdAt: 29
    });
    // The free-text wake message is diagnostic-only main state; not projected.
    expect(JSON.stringify(wakes)).not.toContain('secret wake reason');
    expect(wakes.recent[0]).not.toHaveProperty('message');
  });

  it('surfaces a delivery error as a first-line message, never a multi-line stack trace', () => {
    const input = record();
    input.deliveries = [{
      id: 'delivery-1', clientRequestId: 'client-1', blockerId: 'current', workUnitId: 'verify', slotId: 'reviewer',
      payload: { text: 'secret response text' }, state: 'FAILED', attempt: 8, manualRetryCount: 0,
      lastError: '  Cannot apply answer: file locked  \n    at Worker.run (worker.js:42:7)\n    at process._tickCallback',
      createdAt: 3, updatedAt: 4
    }];
    const error = projectExecutionProjection([input], [])[0].currentBlocker?.delivery?.error;
    expect(error).toBe('Cannot apply answer: file locked');
    expect(error).not.toContain('\n');
    expect(error).not.toContain('worker.js');
  });
});

describe('modernExecutionMembers', () => {
  const worker = (patch: Record<string, unknown> = {}) => ({
    transport: 'MODERN', threadId: 't1', slotId: `slot-${String(patch.threadId ?? 't1')}`, personaId: 'p1', projectId: 'project-1', bindingState: 'BOUND',
    process: 'running', capacityReleased: false, modernContext: { role: 'worker', executionId: 'e1' }, ...patch
  });
  const records = (workers: unknown[]) => [{ workers }] as never;

  it('groups Modern members by execution and derives liveness', () => {
    const members = modernExecutionMembers(records([
      worker(),
      worker({ threadId: 't2', modernContext: { role: 'orchestrator', executionId: 'e1' }, process: 'exited' }),
      worker({ threadId: 't3', capacityReleased: true }),
      worker({ threadId: 't4', bindingState: 'RESERVED' }),
      worker({ threadId: 't5', modernContext: { role: 'worker', executionId: 'e2' } })
    ]), 'project-1');
    expect(members.get('e1')?.map(({ threadId, live, role }) => ({ threadId, live, role }))).toEqual([
      { threadId: 't1', live: true, role: 'worker' },
      { threadId: 't2', live: false, role: 'orchestrator' },
      { threadId: 't3', live: false, role: 'worker' },
      { threadId: 't4', live: false, role: 'worker' }
    ]);
    expect(members.get('e2')).toHaveLength(1);
  });

  it('only reports activity and input for a live matching generation and project', () => {
    const rows = records([worker({ generation: 2 })]);
    const current = { generation: 2, projectId: 'project-1', status: 'active' as const, live: true, hasPendingInteraction: true };
    for (const stale of [{ generation: 1 }, { projectId: 'foreign' }, { live: false }]) {
      const [member] = modernExecutionMembers(rows, 'project-1', () => ({ ...current, ...stale })).get('e1')!;
      expect(member).not.toHaveProperty('active');
      expect(member).not.toHaveProperty('hasPendingInteraction');
    }
  });

  it('keeps a live coordinator above the display cap and respects a bound recovery session', () => {
    const input = record();
    input.id = 'e1';
    const members = modernExecutionMembers(records([
      ...Array.from({ length: 32 }, (_, i) => worker({ threadId: 'w' + i })),
      worker({ threadId: 'lead', modernContext: { role: 'orchestrator', executionId: 'e1' } })
    ]), 'project-1');
    expect(projectExecutionProjection([input], [], members)[0]).toMatchObject({
      coordinator: { status: 'live', sessionId: 'lead' }, recoveryAttention: false
    });
    input.effectiveOwnerPrincipalIds = ['replacement'];
    const session = { id: 'replacement', status: 'running', cohort: {
      executionId: input.id, role: 'orchestrator', slotId: 'orchestrator:recovery'
    } } as TerminalSession;
    expect(projectExecutionProjection([input], [session], members)[0].coordinator?.sessionId).toBe('replacement');
    expect(projectExecutionProjection([{ ...input, state: 'COMPLETED' }], [], members)[0]).toMatchObject({
      coordinator: { status: 'complete' }, recoveryAttention: false
    });
  });

  it('skips non-Modern, unbound, foreign-project and duplicate workers and caps each execution', () => {
    const members = modernExecutionMembers(records([
      worker({ transport: 'CLI' }), worker({ threadId: undefined }), worker({ modernContext: undefined }),
      worker({ projectId: 'other' }), worker({ threadId: 'dup' }), worker({ threadId: 'dup' }),
      ...Array.from({ length: 40 }, (_, index) => worker({ threadId: `bulk-${index}` }))
    ]), 'project-1');
    const e1 = members.get('e1')!;
    expect(e1).toHaveLength(32);
    expect(e1.filter((member) => member.threadId === 'dup')).toHaveLength(1);
    expect(e1.some((member) => member.threadId === 't1')).toBe(false);
  });

  it('keeps live members under the cap and only the newest entry per slot after a relaunch', () => {
    const stamped = (updatedAt: number, workers: unknown[]) => ({ createdAt: updatedAt, updatedAt, workers });
    const members = modernExecutionMembers([
      stamped(1, [
        worker({ threadId: 'old-a', slotId: 'a', process: 'exited', capacityReleased: true }),
        ...Array.from({ length: 40 }, (_, index) => worker({ threadId: `dead-${index}`, process: 'exited', capacityReleased: true }))
      ]),
      stamped(5, [worker({ threadId: 'new-a', slotId: 'a' })])
    ] as never, 'project-1').get('e1')!;
    expect(members).toHaveLength(32);
    expect(members[0]).toMatchObject({ threadId: 'new-a', live: true });
    expect(members.some((member) => member.threadId === 'old-a')).toBe(false);
    expect(members.filter((member) => member.slotId === 'a')).toHaveLength(1);
  });
});

describe('failure reason projection', () => {
  it('projects failureReason only for FAILED runs', () => {
    const failed = { ...record(), state: 'FAILED' as const, failureReason: 'launch broke' };
    expect(projectExecutionProjection([failed], [])[0]).toMatchObject({ failureReason: 'launch broke' });
    expect(projectExecutionProjection([{ ...failed, state: 'RUNNING' as const }], [])[0]).not.toHaveProperty('failureReason');
    expect(projectExecutionProjection([record()], [])[0]).not.toHaveProperty('failureReason');
  });
});
